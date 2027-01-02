import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import {
  REDRAW_WINDOW_MS,
  createTerminalDataReader,
  type AgentLaunchFailure,
  type SessionUnexpectedExit,
} from "@roubo/shared";
import {
  useTerminalConnection,
  type PtySize,
  type ReplaySize,
} from "../hooks/useTerminalConnection";
import ReconnectBanner from "./ReconnectBanner";
import WaitingBanner from "./WaitingBanner";
import AgentLaunchFailurePanel from "./AgentLaunchFailurePanel";
import AgentUnexpectedExitPanel from "./AgentUnexpectedExitPanel";
import { describeExitCause } from "../lib/unexpected-exit";
import { parseOsc52 } from "../lib/osc52";
import { writeClipboard } from "../lib/clipboard";
import { LEAVE_TERMINAL_KEY, isLeaveTerminalKey } from "../lib/leave-terminal-key";

// Every colour is a DESIGN.md terminal role. design-tokens/semantic-dark.css
// switches each variable under `.dark`, but xterm parses its theme colours
// itself and cannot take a `var(...)` string the way CodeMirror can, so the
// roles are resolved to values here and re-resolved when the theme changes.
// The well in TerminalTabs paints the same `terminal-ground`, so the host
// padding shows no rim.
const TERMINAL_THEME_ROLES = {
  background: "terminal-ground",
  foreground: "terminal-text",
  cursor: "terminal-cursor",
  selectionBackground: "terminal-selection",
  black: "terminal-ansi-black",
  red: "terminal-ansi-red",
  green: "terminal-ansi-green",
  yellow: "terminal-ansi-yellow",
  blue: "terminal-ansi-blue",
  magenta: "terminal-ansi-magenta",
  cyan: "terminal-ansi-cyan",
  white: "terminal-ansi-white",
  brightBlack: "terminal-ansi-bright-black",
  brightRed: "terminal-ansi-bright-red",
  brightGreen: "terminal-ansi-bright-green",
  brightYellow: "terminal-ansi-bright-yellow",
  brightBlue: "terminal-ansi-bright-blue",
  brightMagenta: "terminal-ansi-bright-magenta",
  brightCyan: "terminal-ansi-bright-cyan",
  brightWhite: "terminal-ansi-bright-white",
} as const satisfies Partial<Record<keyof ITheme, string>>;

function terminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const theme: ITheme = {};
  for (const [key, role] of Object.entries(TERMINAL_THEME_ROLES)) {
    theme[key as keyof typeof TERMINAL_THEME_ROLES] = style
      .getPropertyValue(`--color-${role}`)
      .trim();
  }
  return theme;
}

/**
 * Whether a terminal's container has a size to fit to. Under a display:none
 * ancestor it measures 0x0; a container with either dimension at 0 cannot be
 * fitted either, so every caller treats that the same way.
 */
function canFit(el: HTMLElement): boolean {
  return el.offsetWidth > 0 && el.offsetHeight > 0;
}

/** Whether the user can see the browser page: not in a background tab or window. */
function pageVisible(): boolean {
  return document.visibilityState === "visible";
}

/**
 * Whether the element can still scroll the way the wheel turns. The axis with the
 * larger delta decides, because a trackpad sends a little of the other one too.
 * With Shift a browser scrolls sideways, and some still report `deltaY`.
 */
function canScroll(el: HTMLElement, { deltaX, deltaY, shiftKey }: WheelEvent): boolean {
  const sideways = Math.abs(deltaX) > Math.abs(deltaY) || shiftKey;
  const [delta, position, end] = sideways
    ? [deltaX || deltaY, el.scrollLeft, el.scrollWidth - el.clientWidth]
    : [deltaY, el.scrollTop, el.scrollHeight - el.clientHeight];
  // A position can be a fraction of a pixel short of the end.
  return delta < 0 ? position > 0 : delta > 0 && position < end - 1;
}

/** A terminal dimension the PTY can have: a positive whole number of cells. */
function isCellCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * The line written into the scrollback when the process ends. An unexpected exit
 * names its cause in red, so scrolling back to the end of a session that was
 * killed says so without the panel; any other end keeps the plain grey code.
 */
function exitLine(code: number | undefined, unexpected?: SessionUnexpectedExit): string {
  if (unexpected) {
    return `\r\n\x1b[31m[Process ended unexpectedly: ${describeExitCause(unexpected)}]\x1b[0m\r\n`;
  }
  return `\r\n\x1b[90m[Process exited with code ${code}]\x1b[0m\r\n`;
}

const STRINGS = {
  leave: `${LEAVE_TERMINAL_KEY} to leave`,
};

// How far the pointer may move between press and release and still click a link.
const LINK_CLICK_SLOP_PX = 4;
// How long after a click a second one still makes it a double click.
const MULTI_CLICK_MS = 500;

export default function Terminal({
  sessionId,
  active,
  isShownByPile = false,
  waitingNotificationId,
  launchFailure: initialLaunchFailure,
  onRetry,
  onLeave,
}: {
  sessionId: string;
  active: boolean;
  /**
   * The page shows this terminal by itself, in the top card of the pile. It then keeps the
   * size that another viewer gave the PTY until the user takes it in use, because that viewer
   * can be in use. The value is the same for the whole life of the terminal.
   */
  isShownByPile?: boolean;
  /**
   * The id of the agent-waiting/terminal-waiting notification the session
   * carries, or `undefined` when it carries none. It stays after the user has seen
   * it, so a terminal that mounts later shows the strip too (#1119).
   *
   * The id, not a boolean: the server dismisses a waiting notification on fresh
   * output and raises a fresh one after the quiescence debounce, and both can
   * land inside one poll gap. A boolean would stay continuously true across
   * that, so the strip would stay hidden while the session really is waiting.
   */
  waitingNotificationId?: string;
  /**
   * A failure that happened before any session existed (a blocked below-floor
   * launch, a missing binary), so there is no socket to learn it from. A failure
   * detected after spawn arrives over the socket instead.
   */
  launchFailure?: AgentLaunchFailure;
  onRetry?: () => void;
  /**
   * Moves the focus to a control outside the terminal, from where Tab goes on. The terminal
   * keeps Tab for its program, so without this the keyboard could not get out of it.
   */
  onLeave: () => void;
}) {
  const [socketFailure, setSocketFailure] = useState<AgentLaunchFailure | null>(null);
  const launchFailure = socketFailure ?? initialLaunchFailure;
  // An agent that launched fine and then died on its own. Like the failure above
  // it arrives on the replay and the exit frame, so a tab opened after the fact
  // (or after a server restart) still says why the session ended. The panel can
  // be dismissed locally: it overlays the top of the scrollback, which stays the
  // thing worth reading on a session that ran a long time.
  const [unexpectedExit, setUnexpectedExit] = useState<SessionUnexpectedExit | null>(null);
  const [unexpectedExitDismissed, setUnexpectedExitDismissed] = useState(false);
  // The session waits while it carries a waiting notification, which the server keeps until
  // the user typed, the process ended, or live output came that is not a redraw. It also ends
  // when the agent reports that it waits for its own work, which only the server sees. This
  // terminal sees each of the others first, so it notes which wait is over and does not show the
  // strip until the page has the change. A new wait has another id.
  const [endedWaitingId, setEndedWaitingId] = useState<string>();
  const waiting = waitingNotificationId !== undefined && waitingNotificationId !== endedWaitingId;
  // A layout effect, so that output which comes right after the commit ends the
  // wait that the strip shows, and not the one before it.
  const waitingIdRef = useRef(waitingNotificationId);
  useLayoutEffect(() => {
    waitingIdRef.current = waitingNotificationId;
  }, [waitingNotificationId]);
  const endWait = useCallback(() => {
    // With no wait, the last one stays noted: a read from before its end can still bring it.
    if (waitingIdRef.current !== undefined) setEndedWaitingId(waitingIdRef.current);
  }, []);
  // When this terminal last sent or got a size, or reported a look. The program
  // can answer with a redraw, which does not end the wait. The server then keeps
  // the notification, so no fresh id would show the strip again. The server leaves
  // out a size that the PTY had already, which this terminal does not always know.
  // A redraw that another viewer or the server caused has a mark on its frames (`redraw`),
  // and so has the output of an agent after it reported a wait, until it shows work.
  const redrawAskedAtRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // Only fits when the container has non-zero dimensions: prevents sending
  // tiny cols to the PTY when mounted inside a display:none ancestor.
  const safeFitRef = useRef<(() => boolean) | null>(null);
  // Set while the terminal takes the PTY's size, so term.onResize does not send
  // that size back to a PTY that already has it.
  const adoptingPtySizeRef = useRef(false);
  // Set while the terminal has the size of another viewer, until it fits its
  // container again. The container has the attribute `data-adopted` for as long,
  // and scrolls, because that size can be larger than the container.
  const adoptedRef = useRef(false);
  // Whether another viewer gave the PTY its size and the user has not taken this terminal
  // in use since. Null until the replay of this connection.
  const sizedByOtherRef = useRef<boolean | null>(null);
  // How many `resize-applied` frames this connection has received.
  const resizesSeenRef = useRef(0);
  // How many sizes this terminal has sent. A size that it has yet to take is out
  // of date once it has sent its own.
  const resizesSentRef = useRef(0);
  // Set when a fit ended the size of another viewer, or a new connection opened,
  // and this terminal has not sent its own size since. The next fit can give the
  // size that the terminal already had, which xterm does not report, and the
  // server would have an older size of this viewer or none.
  const sizeUnsentRef = useRef(false);
  // Set when the user took this terminal in use, by focus, a click or a key, and it
  // still has to send its size.
  const announceDueRef = useRef(false);
  const announceSizeRef = useRef<() => void>(() => {});
  // What the server knows of this terminal on this connection: the size it has of
  // it, and whether the user cannot see it. It takes a new one for visible.
  const toldSizeRef = useRef<PtySize | null>(null);
  const toldHiddenRef = useRef(false);
  const reportViewRef = useRef<(size?: PtySize) => void>(() => {});

  // Whether this terminal must leave the size of the PTY as it is. Before the replay it does
  // not know, but a user who gave it the focus takes it in use. A window that lost the focus
  // keeps its active element, and the user can then be in another one.
  const mustYield = useCallback(() => {
    if (!isShownByPile) return false;
    const hasFocus = () =>
      document.hasFocus() && containerRef.current?.contains(document.activeElement) === true;
    return sizedByOtherRef.current ?? !hasFocus();
  }, [isShownByPile]);
  // Tells the server the size that this terminal would have. The PTY gets it a moment later
  // only when it has the size of no other viewer that the user can see.
  const offerSize = useCallback(() => {
    const el = containerRef.current;
    const own = el && canFit(el) ? fitRef.current?.proposeDimensions() : undefined;
    if (!own) return;
    const told = toldSizeRef.current;
    if (told?.cols !== own.cols || told.rows !== own.rows) reportViewRef.current(own);
  }, []);
  // Marks the terminal as one with the size of another viewer, unless that is its own.
  const noteAdopted = useCallback(({ cols, rows }: PtySize) => {
    const el = containerRef.current;
    const own = el && canFit(el) ? fitRef.current?.proposeDimensions() : undefined;
    adoptedRef.current = own?.cols !== cols || own.rows !== rows;
    el?.toggleAttribute("data-adopted", adoptedRef.current);
  }, []);

  const leaveHintId = useId();
  const onLeaveRef = useRef(onLeave);
  useLayoutEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  // Initialize xterm instance
  useEffect(() => {
    if (!containerRef.current) return;

    // xterm's own link handlers call `window.open()` with no arguments, then
    // assign `location.href`. Electron's windowOpenHandler only resolves
    // `about:blank` (what a no-arg window.open produces) to a deny, so the
    // new window never navigates: links render but are never clickable.
    // Passing the real URL up front lets the host route it to the system
    // browser instead.
    //
    // xterm activates a link on every mouseup that ends on the link it began
    // on, whatever the button and however far the pointer moved between. Only
    // a plain click opens: not a right or middle click, not a drag that selects
    // part of the link, and not the second click of a double-click.
    const container = containerRef.current;
    let pressedAt: { x: number; y: number } | null = null;
    const onMouseDown = (event: MouseEvent) => {
      pressedAt = { x: event.clientX, y: event.clientY };
    };
    container.addEventListener("mousedown", onMouseDown, true);
    const openLink = (event: MouseEvent, uri: string) => {
      if (event.button !== 0 || event.detail > 1) return;
      if (
        pressedAt &&
        Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > LINK_CLICK_SLOP_PX
      ) {
        return;
      }
      window.open(uri, "_blank", "noopener,noreferrer");
    };

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: '"JetBrains Mono", "Fira Code", monospace',
      fontSize: 13,
      lineHeight: 1.4,
      theme: terminalTheme(),
      // The roles above only reach the sixteen ANSI colours. An agent left on
      // its own dark theme paints near-white truecolor on the light ground, so
      // xterm moves text under the 4.5:1 floor toward it, against whatever
      // theme is current.
      minimumContrastRatio: 4.5,
      scrollback: 5000,
      allowProposedApi: true,
      // An agent TUI turns on mouse reporting (DECSET ?1000/?1002/?1006),
      // after which xterm routes click-drag to the program instead of
      // selecting. Off macOS, Shift-drag always overrides that; on macOS the
      // override is Option-drag, and xterm gates it behind this option, which
      // defaults to false. Left at the default there is no modifier at all
      // that selects text in such a pane.
      macOptionClickForcesSelection: true,
      // OSC 8 hyperlinks, which WebLinksAddon does not handle. The default
      // also asks with a confirm() that names the destination. The title keeps
      // the destination visible, since a label can differ from its URL. It is
      // the parsed URL, so a look-alike Unicode host shows as the punycode host
      // the browser resolves. xterm ignores a URL that does not parse, and any
      // protocol but http and https unless told otherwise.
      linkHandler: {
        activate: openLink,
        hover: (_event, uri) => term.element?.setAttribute("title", new URL(uri).href),
        leave: () => term.element?.removeAttribute("title"),
      },
    });

    const fit = new FitAddon();
    const webLinks = new WebLinksAddon(openLink);
    term.loadAddon(fit);
    term.loadAddon(webLinks);

    term.open(containerRef.current);
    term.textarea?.setAttribute("aria-describedby", leaveHintId);

    // The keys that went down in this terminal since it got the focus. The user can still
    // hold the key that moved the focus here, such as Enter on a session tab. Its repeats,
    // and the text that it gives, are not for the program.
    const pressedHere = new Set<string>();
    const onBlur = () => pressedHere.clear();
    container.addEventListener("focusout", onBlur);

    // `false` keeps each event of the key from xterm, and so from the program.
    term.attachCustomKeyEventHandler((event) => {
      if (!isLeaveTerminalKey(event)) {
        // xterm sends nothing on the release of a key.
        if (event.type === "keyup") return true;
        if (event.type === "keydown" && !event.repeat) pressedHere.add(event.code);
        if (pressedHere.has(event.code)) return true;
        // Without this the browser puts the text in the text area, which xterm reads.
        event.preventDefault();
        return false;
      }
      // Browsers have a command on this key too.
      event.preventDefault();
      if (event.type === "keydown") onLeaveRef.current();
      return false;
    });

    // xterm's core registers OSC handlers for 0, 1, 2, 4, 8, 10-12, 104 and
    // 110-112, but not 52, so an agent's `OSC 52 ; c ; <base64>` clipboard
    // write was consumed by the OSC state machine and dropped: the agent
    // reported a successful copy and nothing ever reached the clipboard.
    //
    // The callback is deliberately synchronous. xterm honours a returned
    // promise by suspending its parser until the promise settles, so awaiting
    // the clipboard round trip here would stall every following byte of PTY
    // output behind an IPC call.
    const oscDisposable = term.parser.registerOscHandler(52, (payload) => {
      const parsed = parseOsc52(payload);
      if (parsed.kind === "write") void writeClipboard(parsed.text);
      return parsed.kind !== "unhandled";
    });

    const safeFit = () => {
      const el = containerRef.current;
      if (!el || !canFit(el)) return false;
      if (adoptedRef.current) sizeUnsentRef.current = true;
      adoptedRef.current = false;
      // Not in a render: the fit measures the container at once.
      el.removeAttribute("data-adopted");
      fit.fit();
      return true;
    };

    safeFit();

    termRef.current = term;
    fitRef.current = fit;
    safeFitRef.current = safeFit;

    let { offsetWidth: width, offsetHeight: height } = containerRef.current;
    // The terminal keeps the size of the viewer in use, also when its own space changes.
    const keepSize = () => {
      if (!sizedByOtherRef.current || !mustYield()) return false;
      noteAdopted(term);
      offerSize();
      return true;
    };
    const observer = new ResizeObserver(() => {
      const el = containerRef.current;
      if (!el) return;
      const sameSize = el.offsetWidth === width && el.offsetHeight === height;
      ({ offsetWidth: width, offsetHeight: height } = el);
      if (keepSize()) return;
      // A scrollbar changes only the space inside the container. A terminal that
      // took the size of another viewer can show one, and keeps that size then: a
      // fit would take the PTY back from the viewer in use.
      if (adoptedRef.current && sameSize) return;
      safeFit();
    });
    observer.observe(containerRef.current);

    const onVisibilityChange = () => {
      if (!pageVisible()) return;
      // The viewer in use can be hidden since, so the server gets the size once more.
      if (isShownByPile) toldSizeRef.current = null;
      if (!keepSize()) safeFit();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // xterm takes each wheel event for its scrollback, or for a program that
    // reads the mouse. A container that can scroll comes first, or the wheel would
    // not reach the rows and columns outside it.
    const onWheel = (event: WheelEvent) => {
      if (adoptedRef.current && canScroll(container, event)) event.stopPropagation();
    };
    container.addEventListener("wheel", onWheel, { capture: true, passive: true });

    const themeObserver = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      container.removeEventListener("mousedown", onMouseDown, true);
      container.removeEventListener("focusout", onBlur);
      container.removeEventListener("wheel", onWheel, true);
      oscDisposable.dispose();
      observer.disconnect();
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      safeFitRef.current = null;
      adoptedRef.current = false;
      container.removeAttribute("data-adopted");
    };
  }, [sessionId, leaveHintId, isShownByPile, mustYield, noteAdopted, offerSize]);

  // A terminal mounted under display:none (an inactive session tab, or the
  // force-mounted Terminal panel while another bench tab is open) cannot fit
  // its container, so xterm stays at its 80x24 default. Output drawn for a
  // wider PTY and parsed at 80x24 stays garbled once the panel is shown: the
  // fit then matches the PTY's size, so the agent gets no SIGWINCH and never
  // redraws (#1661). Until it can fit, the terminal takes the PTY's size. In a
  // background page it does so too when another viewer has given the PTY its size.
  //
  // A terminal that can fit takes it too when another viewer resizes the PTY,
  // since the output is then drawn for that viewer's size. It fits its container
  // again, and sends that size, when its container changes size, it is shown
  // again, it takes focus, or the user clicks or types in it. Until then its
  // container scrolls when it is too small. A moment after the viewer in use
  // closed, the server sends the size of a remaining viewer, marked as `restored`.
  //
  // A terminal that the pile shows by itself does the same, but only the user ends it: it
  // also takes the size of another viewer when it connects, and keeps it when its container
  // changes. It tells the server its own size meanwhile, so that it gets that one back.
  const adoptPtySize = useCallback(
    (size: Partial<PtySize> | undefined, restored = false) => {
      const term = termRef.current;
      if (!term) return;
      const { cols, rows } = size ?? {};
      if (!isCellCount(cols) || !isCellCount(rows)) return;
      // xterm parses what it is given later, and resizes at once. The size waits
      // its turn, so the output before it is parsed at the size it was drawn for.
      const sent = resizesSentRef.current;
      term.write("", () => {
        if (termRef.current !== term || resizesSentRef.current !== sent) return;
        // The other viewer resized last, so an older claim of this one ends. A size
        // that no viewer sent just now (`restored`) is no claim of another one.
        if (!restored) announceDueRef.current = false;
        if (term.cols !== cols || term.rows !== rows) {
          // The size that the container fits is this terminal's own: the PTY got it
          // back because the viewer in use closed.
          noteAdopted({ cols, rows });
          adoptingPtySizeRef.current = true;
          try {
            term.resize(cols, rows);
          } finally {
            adoptingPtySizeRef.current = false;
          }
          // Its container can have changed in a background page, where no observer
          // runs. The server then still has the size from before.
          if (!adoptedRef.current) offerSize();
        }
        if (restored && !adoptedRef.current) sizedByOtherRef.current = false;
        if (mustYield()) offerSize();
      });
    },
    [mustYield, noteAdopted, offerSize],
  );

  const onOpen = useCallback(() => {
    resizesSeenRef.current = 0;
    sizeUnsentRef.current = true;
    sizedByOtherRef.current = null;
    toldSizeRef.current = null;
    toldHiddenRef.current = false;
  }, []);

  // The failure is replayed, not just pushed live, so reattaching to an already
  // dead session still shows the panel rather than a bare exit code.
  const onReplay = useCallback(
    (
      lines: string[],
      exitCode?: number,
      failure?: AgentLaunchFailure,
      unexpected?: SessionUnexpectedExit,
      size?: ReplaySize,
    ) => {
      const term = termRef.current;
      if (!term) return;
      // A terminal that can fit in a visible page sends its own size when it
      // connects. In a background page that would take the PTY from the viewer in
      // use, so there it does so only when no attached viewer has sent a size:
      // the PTY then still has the size it started with, or that of a viewer that
      // left. The same holds for a terminal that the pile shows by itself. A terminal
      // that was hidden after it sent its size keeps it, because the replay is then
      // older.
      const el = containerRef.current;
      if (el && sizeUnsentRef.current) {
        const yields = mustYield();
        sizedByOtherRef.current = yields && size?.sizedByView === true;
        if (!canFit(el)) adoptPtySize(size);
        else if (!pageVisible() || yields) {
          if (size?.sizedByView) adoptPtySize(size);
          else if (size) announceSizeRef.current();
        }
      }
      for (const line of lines) {
        term.write(line);
      }
      if (exitCode !== undefined) {
        // Only an exit-bearing replay ends the wait: reattaching to an
        // already-dead session must not leave the strip pinned over a terminal
        // that has gone, but a plain reconnect replay (no exit code) still
        // leaves a legitimate waiting strip alone.
        endWait();
        term.write(exitLine(exitCode, unexpected));
      }
      if (failure) setSocketFailure(failure);
      if (unexpected) setUnexpectedExit(unexpected);
    },
    [adoptPtySize, endWait, mustYield],
  );

  const onMessage = useCallback(
    (msg: {
      type: string;
      data?: string;
      code?: number;
      cols?: number;
      rows?: number;
      restored?: boolean;
      redraw?: boolean;
      launchFailure?: AgentLaunchFailure;
      unexpectedExit?: SessionUnexpectedExit;
    }) => {
      const term = termRef.current;
      if (!term) return;
      if (msg.type === "output" && msg.data) {
        // Live output only: `onReplay` deliberately does not end the wait,
        // since a replay fires again on every WS reconnect and would otherwise
        // erase a legitimate waiting strip.
        const askedAt = redrawAskedAtRef.current;
        const redraw = msg.redraw || (askedAt !== null && Date.now() - askedAt < REDRAW_WINDOW_MS);
        if (!redraw) endWait();
        term.write(msg.data);
      } else if (msg.type === "exit") {
        // A dead process is not waiting on anyone. The exit frame does not close
        // the socket, so the connection state stays `connected` and the
        // reconnect banner never takes the strip's place: without this the
        // waiting strip would stay pinned over a terminal that has gone.
        endWait();
        term.write(exitLine(msg.code, msg.unexpectedExit));
        if (msg.launchFailure) setSocketFailure(msg.launchFailure);
        if (msg.unexpectedExit) setUnexpectedExit(msg.unexpectedExit);
      } else if (msg.type === "resize-applied") {
        // Another viewer resized the shared PTY or left it, or a resize sent from
        // here crossed such a frame and the server repeats the size it applied.
        resizesSeenRef.current += 1;
        redrawAskedAtRef.current = Date.now();
        sizedByOtherRef.current = true;
        adoptPtySize(msg, msg.restored);
      }
    },
    [adoptPtySize, endWait],
  );

  const { wsRef, state, attempt, retry } = useTerminalConnection({
    sessionId,
    onOpen,
    onReplay,
    onMessage,
  });

  // The count of frames seen tells the server whether one is still on its way.
  // This terminal takes the older size of that frame when it arrives, so the
  // server then sends the size it applied once more.
  const sendResize = useCallback(
    (cols: number, rows: number) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      resizesSentRef.current += 1;
      redrawAskedAtRef.current = Date.now();
      sizeUnsentRef.current = false;
      sizedByOtherRef.current = false;
      toldSizeRef.current = { cols, rows };
      const resizesSeen = resizesSeenRef.current || undefined;
      ws.send(JSON.stringify({ type: "resize", cols, rows, resizesSeen }));
    },
    [wsRef],
  );

  // Tells the server whether the user can see this terminal, when that changed, and
  // the size that is its own when the server has another one. Neither resizes the
  // PTY at once. The server prefers the size of a visible viewer when it restores one.
  const reportView = useCallback(
    (size?: PtySize) => {
      const el = containerRef.current;
      const ws = wsRef.current;
      if (!el || !ws || ws.readyState !== WebSocket.OPEN) return;
      const hidden = !pageVisible() || !canFit(el);
      if (hidden === toldHiddenRef.current && !size) return;
      toldHiddenRef.current = hidden;
      if (size) toldSizeRef.current = size;
      ws.send(JSON.stringify({ type: "view", hidden, ...size }));
    },
    [wsRef],
  );
  useEffect(() => {
    reportViewRef.current = reportView;
  }, [reportView]);
  useEffect(() => {
    if (state === "connected") reportView();
  }, [state, reportView]);

  // Send input and resize to server
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    const readData = createTerminalDataReader();
    const inputDisposable = term.onData((data) => {
      // The user replying is the other end of "waiting for your input". A report
      // of a look, such as that xterm gained focus or that the mouse moved over
      // it, is not. The server tells them apart in the same way.
      const kind = readData(data);
      // Without a connection nothing reaches the server, so the wait goes on.
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (kind === "input") endWait();
      else if (kind !== "reply") redrawAskedAtRef.current = Date.now();
      ws.send(JSON.stringify({ type: "input", data }));
    });

    const resizeDisposable = term.onResize(({ cols, rows }) => {
      if (adoptingPtySizeRef.current || mustYield()) return;
      sendResize(cols, rows);
    });

    return () => {
      inputDisposable.dispose();
      resizeDisposable.dispose();
    };
  }, [sessionId, wsRef, sendResize, endWait, mustYield]);

  // Send initial resize when connected: only if container has real dimensions.
  // If not yet sized, the ResizeObserver will fit once layout settles and
  // term.onResize will forward the correct cols to the PTY automatically.
  // A page in the background also reconnects. It decides when the replay arrives,
  // which says whether another viewer gave the PTY its size. So does a terminal that
  // the pile shows by itself.
  useEffect(() => {
    if (state !== "connected" || !pageVisible() || mustYield()) return;
    const fit = fitRef.current;
    if (!fit) return;

    if (!safeFitRef.current?.()) return;
    const dims = fit.proposeDimensions();
    if (dims) sendResize(dims.cols, dims.rows);
  }, [state, sendResize, mustYield]);

  // A session can have several viewers (the Terminal tab open in two windows),
  // all sharing one PTY, and the server applies the last size any of
  // them sent. term.onResize fires only when this xterm's own size changes, so
  // a viewer that comes back into view at the size it already had would leave
  // the PTY at another viewer's size. Each viewer therefore re-sends its current
  // size whenever it becomes active, is shown again, or takes focus, and when the
  // user clicks or types in it while it has the size of another viewer.
  const announceSize = useCallback(() => {
    const term = termRef.current;
    const ws = wsRef.current;
    if (!term || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (!safeFitRef.current?.()) return;
    sendResize(term.cols, term.rows);
  }, [wsRef, sendResize]);
  useEffect(() => {
    announceSizeRef.current = announceSize;
  }, [announceSize]);

  // Re-fit and re-send the size when the tab becomes active.
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      if (!mustYield()) announceSize();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, announceSize, mustYield]);

  // Re-send the size when the container is shown again after being hidden (a
  // force-mounted tab panel coming back into view keeps `active` unchanged), when
  // the page is shown and the terminal has a size that it did not send, when focus
  // moves into the terminal, and when the user takes it in use again while it still
  // has focus.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let shown = canFit(el);
    const observer = new ResizeObserver(() => {
      const nowShown = canFit(el);
      reportView();
      // The observer that fits the terminal was made first, so it has run.
      if (nowShown && (!shown || sizeUnsentRef.current) && !mustYield()) announceSize();
      shown = nowShown;
    });
    observer.observe(el);

    // The listener that fits the terminal was added first, so it has run.
    const onVisibilityChange = () => {
      reportView();
      if (pageVisible() && sizeUnsentRef.current && !mustYield()) announceSize();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // A terminal that has the size of another viewer changes its grid when it
    // fits again. xterm then drops the link under the pointer and the selection,
    // and a second click lands on text that has moved. A click also gives focus,
    // so the fit waits until the click is over and nothing is selected.
    let pressed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const takeInUse = () => {
      sizedByOtherRef.current = false;
      announceSize();
    };
    const announceWhenFree = () => {
      if (!announceDueRef.current || pressed || termRef.current?.hasSelection()) return;
      announceDueRef.current = false;
      takeInUse();
    };
    const waitForClicks = () => {
      clearTimeout(timer);
      if (announceDueRef.current) timer = setTimeout(announceWhenFree, MULTI_CLICK_MS);
    };
    const onFocusIn = () => {
      if (!adoptedRef.current) return takeInUse();
      announceDueRef.current = true;
      waitForClicks();
    };
    const onFocusOut = () => {
      announceDueRef.current = false;
    };
    const onPress = (event: MouseEvent) => {
      pressed = true;
      // On the container itself the press is on its scrollbar or beside the
      // terminal, and the user scrolls to see the rest of the other viewer's size.
      if (adoptedRef.current && event.target !== el) announceDueRef.current = true;
    };
    // Not term.onData: xterm also answers a query of the program there, in each
    // viewer, and that is not the user.
    const onUserInput = () => {
      if (!adoptedRef.current) return;
      announceDueRef.current = true;
      announceWhenFree();
    };
    // A native context menu can take the release, so its event counts as one.
    const onRelease = () => {
      pressed = false;
      waitForClicks();
    };
    el.addEventListener("focusin", onFocusIn);
    el.addEventListener("focusout", onFocusOut);
    el.addEventListener("mousedown", onPress, true);
    window.addEventListener("mouseup", onRelease, true);
    window.addEventListener("contextmenu", onRelease, true);
    // Text that comes with no key: a paste, dictation or an input method.
    el.addEventListener("paste", onUserInput, true);
    el.addEventListener("input", onUserInput, true);
    const key = termRef.current?.onKey(onUserInput);
    const selection = termRef.current?.onSelectionChange(waitForClicks);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearTimeout(timer);
      el.removeEventListener("focusin", onFocusIn);
      el.removeEventListener("focusout", onFocusOut);
      el.removeEventListener("mousedown", onPress, true);
      window.removeEventListener("mouseup", onRelease, true);
      window.removeEventListener("contextmenu", onRelease, true);
      el.removeEventListener("paste", onUserInput, true);
      el.removeEventListener("input", onUserInput, true);
      key?.dispose();
      selection?.dispose();
    };
  }, [sessionId, announceSize, reportView, mustYield]);

  const showBanner = state === "reconnecting" || state === "ended";
  // Both strips are absolutely positioned at the top of the pane, so the
  // connection state wins and they never stack.
  const showWaiting = waiting && !showBanner;
  // The strip of a lost connection can have a Retry button at the place of the hint.
  const showLeaveHint = state !== "reconnecting";

  // The free space and the waiting strip look like a part of the terminal, so a
  // press there must not take the focus from it.
  const focusTerminal = (event: ReactMouseEvent) => {
    event.preventDefault();
    termRef.current?.focus();
  };

  // The padding at the top is the space of the strips, and it stays when none
  // shows. A terminal that gave up rows for a strip would resize the PTY each time
  // that one comes or goes, and the program would then redraw. The padding is not on
  // the container of the terminal, because FitAddon counts the padding of the
  // container as space for rows. The pane has no minimum height: the area around it
  // cuts off what does not fit, so in a short window the last rows would be hidden.
  //
  // While the terminal has the focus, the hint is in that space too, left of the pane menu.
  // In a narrow pane it covers the end of the name or of the text of a strip, which stays on
  // one line: a second one would hide a row. The hint is always on the page, because it also
  // describes the terminal to a screen reader.
  return (
    <div
      className={`group/terminal relative h-full w-full px-1 pt-9 pb-1 ${
        showLeaveHint ? "[&_[role=status]]:overflow-hidden [&_[role=status]]:whitespace-nowrap" : ""
      }`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) focusTerminal(event);
      }}
    >
      <ReconnectBanner state={state} attempt={attempt} onRetry={retry} />
      {showWaiting && <WaitingBanner onMouseDown={focusTerminal} />}
      <div ref={containerRef} className="h-full w-full data-adopted:overflow-auto" />
      <span
        id={leaveHintId}
        className={`pointer-events-none invisible absolute top-1.5 right-10 z-20 max-w-[calc(100%-2.5rem)] truncate rounded-control bg-bg-surface px-1.5 py-0.5 text-12 text-text-secondary ${
          showLeaveHint ? "group-has-[textarea:focus]/terminal:visible" : ""
        }`}
      >
        {STRINGS.leave}
      </span>
      {unexpectedExit && !unexpectedExitDismissed && (
        <AgentUnexpectedExitPanel
          exit={unexpectedExit}
          onDismiss={() => setUnexpectedExitDismissed(true)}
        />
      )}
      {launchFailure && (
        <AgentLaunchFailurePanel
          failure={launchFailure}
          {...(onRetry !== undefined && { onRetry })}
        />
      )}
    </div>
  );
}
