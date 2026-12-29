// What a terminal sends to its program by itself, and not because the user typed.
//
// The client uses it to keep the "Waiting for your input" strip, and the server
// to keep the notifications of the session. xterm.js gives a reply and a key to
// the same `onData` listener, and only its private API says which of the two it
// was, so the form of the data has to tell.
//
// A string and not a literal, because `no-control-regex` forbids ESC in one.
const REPLY = new RegExp(
  [
    "\\u001b\\[[IO]", // focus gained and lost (DECSET 1004)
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

/**
 * Whether one chunk of terminal data is a report of the terminal itself: that it
 * gained or lost focus, or the answer to a query of the program. The program must
 * get it, but it is no input of the user, so it answers no wait.
 *
 * F3 with a modifier sends the same bytes as a cursor on the first row, and reads
 * as a report too. The program still gets the key.
 */
export function isTerminalReply(data: string): boolean {
  return REPLY.test(data);
}

/**
 * Whether one chunk of terminal data is the report that the terminal gained or
 * lost focus. An agent can draw its whole screen again when it gets one.
 */
export function isFocusReport(data: string): boolean {
  return data === "\u001b[I" || data === "\u001b[O";
}

/**
 * How long after a new size or a focus report the output of a program counts as
 * the redraw that it caused, and not as a sign that the session went on. A
 * program starts to redraw within milliseconds, and the rest is for a busy
 * machine. Output that goes on for longer counts again.
 */
export const REDRAW_WINDOW_MS = 1000;
