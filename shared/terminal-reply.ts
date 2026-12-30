// What a terminal sends to its program without an answer of the user in it: a report
// of the terminal itself, or of a mouse that only looks around.
//
// The client uses it to keep the "Waiting for your input" strip, and the server
// to keep the notifications of the session. xterm.js gives a reply and a key to
// the same `onData` listener, and only its private API says which of the two it
// was, so the form of the data has to tell.
//
// A string and not a literal, because `no-control-regex` forbids ESC in one.
const REPLY = new RegExp(
  [
    "\\u001b\\[[?>][\\d;]+c", // device attributes
    "\\u001b\\[0n", // device status
    "\\u001b\\[\\??\\d+;\\d+R", // cursor position
    "\\u001b\\[\\??\\d+;\\d\\$y", // the state of a mode
    "\\u001b\\](?:4;\\d+|1[0-2]);rgb:[\\da-f/]+\\u001b\\\\", // a colour
    "\\u001bP[01]\\$r[^\\u001b]*\\u001b\\\\", // a setting (DECRQSS)
  ]
    .map((form) => `^${form}$`)
    .join("|"),
);

// A report of the mouse (DECSET 1000, 1002 or 1003, with 1006). The first number
// has the button and the kind of the event, and the last letter says whether a
// button went up. xterm.js gives a report in the older form, without 1006, to
// `onBinary`, which Roubo does not send.
const MOUSE_FORM = "^\\u001b\\[<(\\d+);\\d+;\\d+([Mm])$";
const MOUSE_REPORT = new RegExp(MOUSE_FORM);
const MOUSE_MOVED = 32;
const MOUSE_WHEEL = 64;

/**
 * How long after a focus report a press of the mouse counts as the click that gave
 * the focus. The terminal sends the two within a millisecond, and the rest is for a
 * window that gains focus from the same click.
 */
const FOCUS_CLICK_MS = 250;

/**
 * What one chunk of terminal data is:
 *
 * - `input`: the user typed, pasted or clicked in a terminal that has the focus.
 * - `look`: the user only looked at the terminal. It gained or lost focus, or the
 *   mouse moved, scrolled or let a button go. The click that gives the focus is a
 *   look too. An agent can draw its screen again when it gets one.
 * - `unclear`: a click when the program asks for no focus reports. It is an answer or
 *   only gives the focus, and the output after it tells which.
 * - `reply`: the terminal answered a query of the program.
 *
 * The program must get each of them, but only `input` answers a wait.
 */
export type TerminalDataKind = "input" | "look" | "unclear" | "reply";

/**
 * Make the function that says what each chunk of one terminal is. Give it all the
 * chunks of that terminal in their order, because only the focus report before it
 * shows that a click gave the focus. A program that does not ask for focus reports
 * (DECSET 1004) gives no such sign, so no click in it reads as an answer: when one is,
 * the program goes on, and its output says so once it goes on for longer than a redraw
 * (REDRAW_WINDOW_MS). xterm.js sends a report as soon as a
 * program asks for them, so a program that does is known before the first click.
 *
 * F3 with a modifier sends the same bytes as a cursor on the first row, and reads
 * as a reply.
 */
export function createTerminalDataReader(): (data: string) => TerminalDataKind {
  let reportsFocus = false;
  let focusedAt: number | null = null;
  return (data) => {
    if (data === "\u001b[I" || data === "\u001b[O") {
      reportsFocus = true;
      focusedAt = data === "\u001b[I" ? Date.now() : null;
      return "look";
    }
    const mouse = MOUSE_REPORT.exec(data);
    if (!mouse) return REPLY.test(data) ? "reply" : "input";
    const isPress = mouse[2] === "M" && !(Number(mouse[1]) & (MOUSE_MOVED | MOUSE_WHEEL));
    if (!isPress) return "look";
    if (!reportsFocus) return "unclear";
    const gaveFocus = focusedAt !== null && Date.now() - focusedAt < FOCUS_CLICK_MS;
    focusedAt = null;
    return gaveFocus ? "look" : "input";
  };
}

/**
 * How long after a new size, a look or an unclear click the output of a program counts as the redraw
 * that it caused, and not as a sign that the session went on. A program starts to
 * redraw within milliseconds, and the rest is for a busy machine. Output that goes
 * on for longer counts again. Each look starts the time again, so while the mouse
 * moves over a program that asks for its moves, output does not count.
 */
export const REDRAW_WINDOW_MS = 1000;
