import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { useSyncExternalStore, type ComponentProps } from "react";
import { render, screen, act, fireEvent } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ILinkHandler } from "@xterm/xterm";
import { passTime, useFakeClockUser } from "../test/fake-clock";
import { nextFrame } from "../test/frames";
import { useResizes } from "../test/resize-observer";
import TerminalPane from "./Terminal";

type XTermOptions = {
  linkHandler?: ILinkHandler | null;
  theme?: Record<string, string>;
  minimumContrastRatio?: number;
  macOptionClickForcesSelection?: boolean;
};

const xtermOptions = vi.hoisted(() => [] as XTermOptions[]);
const webLinksHandlers = vi.hoisted(() => [] as Array<(event: MouseEvent, uri: string) => void>);

const mockOscHandlerDisposable = { dispose: vi.fn() };
const mockTerminalInstance = {
  element: undefined as HTMLElement | undefined,
  options: {} as { theme?: Record<string, string> },
  parser: {
    registerOscHandler: vi.fn(
      (_ident: number, _callback: (payload: string) => boolean | Promise<boolean>) =>
        mockOscHandlerDisposable,
    ),
  },
  loadAddon: vi.fn(),
  open: vi.fn((_parent: HTMLElement) => {}),
  textarea: undefined as HTMLTextAreaElement | undefined,
  attachCustomKeyEventHandler: vi.fn((_handler: (event: KeyboardEvent) => boolean) => {}),
  onData: vi.fn(() => ({ dispose: vi.fn() })),
  onResize: vi.fn(() => ({ dispose: vi.fn() })),
  dispose: vi.fn(),
  // Parses at once. A test that needs the queue of xterm keeps the callbacks.
  write: vi.fn((_data: string, parsed?: () => void) => parsed?.()),
  resize: vi.fn(),
  focus: vi.fn(),
  hasSelection: vi.fn(() => false),
  onKey: vi.fn((_pressed: () => void) => ({ dispose: vi.fn() })),
  onSelectionChange: vi.fn((_changed: () => void) => ({ dispose: vi.fn() })),
  cols: 80,
  rows: 24,
};
const mockFitAddonInstance = {
  fit: vi.fn(),
  proposeDimensions: vi.fn().mockReturnValue({ cols: 80, rows: 24 }),
  dispose: vi.fn(),
};

vi.mock("@xterm/xterm", () => ({
  Terminal: function MockXTerm(options: XTermOptions) {
    xtermOptions.push(options);
    return mockTerminalInstance;
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: function MockFitAddon() {
    return mockFitAddonInstance;
  },
}));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: function MockWebLinks(handler?: (event: MouseEvent, uri: string) => void) {
    if (handler) webLinksHandlers.push(handler);
    return { dispose: vi.fn() };
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

vi.mock("../hooks/useTerminalConnection");
vi.mock("./ReconnectBanner", () => ({
  default: ({ state }: { state: string }) =>
    state === "reconnecting" || state === "ended" ? <div data-testid="reconnect-banner" /> : null,
}));
vi.mock("../lib/clipboard", () => ({ writeClipboard: vi.fn().mockResolvedValue(true) }));

import { useTerminalConnection, type TerminalSocketMessage } from "../hooks/useTerminalConnection";
import { writeClipboard } from "../lib/clipboard";

const mockUseTerminalConnection = vi.mocked(useTerminalConnection);

/** The terminal, with a parent that needs nothing of it. */
const Terminal = (props: Partial<ComponentProps<typeof TerminalPane>>) => (
  <TerminalPane sessionId="sess-1" active onLeave={() => {}} {...props} />
);
const mockedWriteClipboard = vi.mocked(writeClipboard);

// Stub offsetWidth/offsetHeight so safeFit allows fit() to proceed.
function stubDimensions(width = 200, height = 400) {
  const w = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
  const h = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
  return () => {
    w.mockRestore();
    h.mockRestore();
  };
}

/** The frames of one type that the terminal sent. */
const sentFrames = (ws: { send: Mock }, type: string) =>
  ws.send.mock.calls.map(([frame]) => JSON.parse(frame)).filter((frame) => frame.type === type);

/** Show the page of the browser, or put it in the background. */
function showPage(shown: boolean) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(shown ? "visible" : "hidden");
  fireEvent(document, new Event("visibilitychange"));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  xtermOptions.length = 0;
  webLinksHandlers.length = 0;
  mockTerminalInstance.element = undefined;
  mockTerminalInstance.textarea = undefined;
  mockTerminalInstance.options = {};
  mockTerminalInstance.parser.registerOscHandler.mockReturnValue(mockOscHandlerDisposable);
  mockedWriteClipboard.mockResolvedValue(true);
  mockTerminalInstance.onData.mockReturnValue({ dispose: vi.fn() });
  mockTerminalInstance.onResize.mockReturnValue({ dispose: vi.fn() });
  mockFitAddonInstance.proposeDimensions.mockReturnValue({ cols: 80, rows: 24 });
  mockUseTerminalConnection.mockReturnValue({
    wsRef: { current: null },
    state: "connected",
    attempt: 0,
    retry: vi.fn(),
  } as never);
});

describe("Terminal", () => {
  it("renders the terminal container div", () => {
    const { container } = render(<Terminal sessionId="sess-1" active />);
    expect(container.firstChild).toBeTruthy();
  });

  it("does not show reconnect banner when connected", () => {
    render(<Terminal sessionId="sess-1" active />);
    expect(screen.queryByTestId("reconnect-banner")).not.toBeInTheDocument();
  });

  it("shows reconnect banner when reconnecting", () => {
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: null },
      state: "reconnecting",
      attempt: 1,
      retry: vi.fn(),
    } as never);
    render(<Terminal sessionId="sess-1" active />);
    expect(screen.getByTestId("reconnect-banner")).toBeInTheDocument();
  });

  it("shows banner when ended", () => {
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: null },
      state: "ended",
      attempt: 0,
      retry: vi.fn(),
    } as never);
    render(<Terminal sessionId="sess-1" active />);
    expect(screen.getByTestId("reconnect-banner")).toBeInTheDocument();
  });

  it("renders with inactive state", () => {
    const { container } = render(<Terminal sessionId="sess-1" active={false} />);
    expect(container.firstChild).toBeTruthy();
  });

  it("calls fit when tab becomes active and container has dimensions", () => {
    const restore = stubDimensions();
    const { rerender } = render(<Terminal sessionId="sess-1" active={false} />);
    rerender(<Terminal sessionId="sess-1" active />);
    expect(mockFitAddonInstance.fit).toHaveBeenCalled();
    restore();
  });

  it("does not call fit when container has zero dimensions", () => {
    // jsdom returns 0 for offsetWidth/offsetHeight by default
    render(<Terminal sessionId="sess-1" active />);
    expect(mockFitAddonInstance.fit).not.toHaveBeenCalled();
  });

  it("does not send resize via WebSocket when container has zero dimensions on connect", () => {
    const mockWs = { readyState: WebSocket.OPEN, send: vi.fn() };
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: mockWs },
      state: "connected",
      attempt: 0,
      retry: vi.fn(),
    } as never);
    render(<Terminal sessionId="sess-1" active />);
    expect(sentFrames(mockWs, "resize")).toEqual([]);
  });

  it("writes replay lines to terminal via onReplay", () => {
    let capturedOnReplay: (lines: string[], exitCode?: number) => void = () => {};
    mockUseTerminalConnection.mockImplementation(
      ({ onReplay }: { onReplay: (lines: string[], exitCode?: number) => void }) => {
        capturedOnReplay = onReplay;
        return { wsRef: { current: null }, state: "connected", attempt: 0, retry: vi.fn() };
      },
    );
    render(<Terminal sessionId="sess-1" active />);
    capturedOnReplay(["line1\r\n", "line2\r\n"]);
    expect(mockTerminalInstance.write).toHaveBeenCalledWith("line1\r\n");
    expect(mockTerminalInstance.write).toHaveBeenCalledWith("line2\r\n");
  });

  it("writes exit code message via onReplay when exitCode provided", () => {
    let capturedOnReplay: (lines: string[], exitCode?: number) => void = () => {};
    mockUseTerminalConnection.mockImplementation(
      ({ onReplay }: { onReplay: (lines: string[], exitCode?: number) => void }) => {
        capturedOnReplay = onReplay;
        return { wsRef: { current: null }, state: "connected", attempt: 0, retry: vi.fn() };
      },
    );
    render(<Terminal sessionId="sess-1" active />);
    capturedOnReplay([], 0);
    expect(mockTerminalInstance.write).toHaveBeenCalledWith(
      expect.stringContaining("[Process exited with code 0]"),
    );
  });

  it("writes output data via onMessage", () => {
    let capturedOnMessage: (msg: { type: string; data?: string; code?: number }) => void = () => {};
    mockUseTerminalConnection.mockImplementation(
      ({ onMessage }: { onMessage: (msg: TerminalSocketMessage) => void }) => {
        capturedOnMessage = onMessage;
        return { wsRef: { current: null }, state: "connected", attempt: 0, retry: vi.fn() };
      },
    );
    render(<Terminal sessionId="sess-1" active />);
    capturedOnMessage({ type: "output", data: "hello\r\n" });
    expect(mockTerminalInstance.write).toHaveBeenCalledWith("hello\r\n");
  });

  it("writes exit message via onMessage when type is exit", () => {
    let capturedOnMessage: (msg: { type: string; data?: string; code?: number }) => void = () => {};
    mockUseTerminalConnection.mockImplementation(
      ({
        onMessage,
      }: {
        onMessage: (msg: { type: string; data?: string; code?: number }) => void;
      }) => {
        capturedOnMessage = onMessage;
        return { wsRef: { current: null }, state: "connected", attempt: 0, retry: vi.fn() };
      },
    );
    render(<Terminal sessionId="sess-1" active />);
    capturedOnMessage({ type: "exit", code: 1 });
    expect(mockTerminalInstance.write).toHaveBeenCalledWith(
      expect.stringContaining("[Process exited with code 1]"),
    );
  });

  describe("an agent that died unexpectedly", () => {
    const KILLED = {
      exitCode: 137,
      signal: "SIGKILL",
      timeToExitMs: 45 * 60 * 1000,
      endedAt: "2026-10-07T09:00:00.000Z",
    };

    type Handlers = {
      onReplay: (
        lines: string[],
        exitCode?: number,
        failure?: unknown,
        unexpected?: typeof KILLED,
      ) => void;
      onMessage: (msg: { type: string; code?: number; unexpectedExit?: typeof KILLED }) => void;
    };

    function renderCapturingHandlers(): Handlers {
      const handlers: Handlers = { onReplay: () => {}, onMessage: () => {} };
      mockUseTerminalConnection.mockImplementation(((opts: Handlers) => {
        handlers.onReplay = opts.onReplay;
        handlers.onMessage = opts.onMessage;
        return { wsRef: { current: null }, state: "connected", attempt: 0, retry: vi.fn() };
      }) as never);
      render(<Terminal sessionId="sess-1" active />);
      return handlers;
    }

    it("writes the cause into the scrollback and shows the panel on the live exit frame", () => {
      const handlers = renderCapturingHandlers();

      act(() => handlers.onMessage({ type: "exit", code: 137, unexpectedExit: KILLED }));

      expect(mockTerminalInstance.write).toHaveBeenCalledWith(
        expect.stringContaining("[Process ended unexpectedly: SIGKILL (exit 137)]"),
      );
      expect(mockTerminalInstance.write).not.toHaveBeenCalledWith(
        expect.stringContaining("[Process exited with code"),
      );
      expect(screen.getByTestId("agent-unexpected-exit")).toHaveTextContent("SIGKILL (exit 137)");
    });

    it("shows the same on a replay, so a tab opened after the fact still says why", () => {
      const handlers = renderCapturingHandlers();

      act(() => handlers.onReplay(["scrollback\r\n"], 137, undefined, KILLED));

      expect(mockTerminalInstance.write).toHaveBeenCalledWith(
        expect.stringContaining("[Process ended unexpectedly: SIGKILL (exit 137)]"),
      );
      expect(screen.getByTestId("agent-unexpected-exit")).toBeInTheDocument();
    });

    it("lets the panel be dismissed, leaving the scrollback line", async () => {
      const handlers = renderCapturingHandlers();
      act(() => handlers.onMessage({ type: "exit", code: 137, unexpectedExit: KILLED }));

      await userEvent.click(screen.getByTestId("agent-unexpected-exit-dismiss"));

      expect(screen.queryByTestId("agent-unexpected-exit")).toBeNull();
      expect(mockTerminalInstance.write).toHaveBeenCalledWith(
        expect.stringContaining("Process ended unexpectedly"),
      );
    });

    it("shows nothing extra for an ordinary exit", () => {
      const handlers = renderCapturingHandlers();

      act(() => handlers.onMessage({ type: "exit", code: 0 }));

      expect(screen.queryByTestId("agent-unexpected-exit")).toBeNull();
      expect(mockTerminalInstance.write).toHaveBeenCalledWith(
        expect.stringContaining("[Process exited with code 0]"),
      );
    });
  });

  it("sends input via WebSocket when onData fires", () => {
    let capturedDataCallback: (data: string) => void = () => {};
    mockTerminalInstance.onData.mockImplementation(((cb: (data: string) => void) => {
      capturedDataCallback = cb;
      return { dispose: vi.fn() };
    }) as never);
    const mockWs = { readyState: WebSocket.OPEN, send: vi.fn() };
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: mockWs },
      state: "connected",
      attempt: 0,
      retry: vi.fn(),
    } as never);
    render(<Terminal sessionId="sess-1" active />);
    capturedDataCallback("a");
    expect(mockWs.send).toHaveBeenCalledWith(JSON.stringify({ type: "input", data: "a" }));
  });

  it("takes the focus on a press in the free space around it, which looks like a part of it", async () => {
    const { container } = render(<Terminal sessionId="sess-1" active />);
    const pane = container.firstChild as HTMLElement;
    const input = pane.firstChild?.appendChild(document.createElement("textarea"));
    input?.focus();
    mockTerminalInstance.focus.mockClear();

    await userEvent.click(pane);

    expect(input).toHaveFocus();
    expect(mockTerminalInstance.focus).toHaveBeenCalledOnce();
  });

  it("sends resize via WebSocket when connected and container has dimensions", () => {
    const restore = stubDimensions();
    const mockWs = { readyState: WebSocket.OPEN, send: vi.fn() };
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: mockWs },
      state: "connected",
      attempt: 0,
      retry: vi.fn(),
    } as never);
    render(<Terminal sessionId="sess-1" active />);
    expect(mockWs.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "resize", cols: 80, rows: 24 }),
    );
    restore();
  });
});

describe("Terminal: re-sending its size to a session shared by several viewers", () => {
  // The server applies the last size any viewer sent, so a viewer that comes
  // back into view must re-send its own, even when its xterm did not resize.
  const resize = useResizes();

  function connectWs() {
    const ws = { readyState: WebSocket.OPEN, send: vi.fn() };
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: ws },
      state: "connected",
      attempt: 0,
      retry: vi.fn(),
    } as never);
    return ws;
  }

  const RESIZE = JSON.stringify({ type: "resize", cols: 80, rows: 24 });

  it("re-sends its current size when its hidden panel is shown again", () => {
    const ws = connectWs();
    // Hidden at mount (jsdom reports zero dimensions), as the force-mounted
    // Terminal tab is while another tab of the bench shows.
    render(<Terminal sessionId="sess-1" active />);
    expect(sentFrames(ws, "resize")).toEqual([]);

    const restore = stubDimensions();
    resize();
    expect(ws.send).toHaveBeenCalledWith(RESIZE);

    // A plain resize while already shown is left to term.onResize.
    ws.send.mockClear();
    resize();
    expect(ws.send).not.toHaveBeenCalled();
    restore();
  });

  it("re-sends its current size when focus moves into the terminal", () => {
    const restore = stubDimensions();
    const ws = connectWs();
    // Inactive, so the becoming-active re-send cannot stand in for this one.
    const { container } = render(<Terminal sessionId="sess-1" active={false} />);
    ws.send.mockClear();

    const host = container.firstChild?.firstChild as HTMLElement;
    fireEvent.focusIn(host);
    expect(ws.send).toHaveBeenCalledWith(RESIZE);
    restore();
  });

  it("re-sends its current size when it becomes the active tab", async () => {
    const restore = stubDimensions();
    const ws = connectWs();
    const { rerender } = render(<Terminal sessionId="sess-1" active={false} />);
    ws.send.mockClear();

    rerender(<Terminal sessionId="sess-1" active />);
    await vi.waitFor(() => expect(ws.send).toHaveBeenCalledWith(RESIZE));
    restore();
  });
});

describe("Terminal: parsing output at the PTY's size (#1661)", () => {
  const resize = useResizes();

  // A terminal mounted under display:none cannot measure its container, so
  // xterm stays at its 80x24 default. Output parsed at 80x24 that was drawn for
  // a wider PTY stays garbled once the panel is shown, because the fit then
  // matches the PTY's size and the agent gets no SIGWINCH to redraw.
  type ReplayFn = (
    lines: string[],
    exitCode?: number,
    failure?: undefined,
    unexpected?: undefined,
    size?: { cols: number; rows: number; sizedByView?: boolean },
  ) => void;
  type MessageFn = (msg: {
    type: string;
    data?: string;
    cols?: number;
    rows?: number;
    restored?: boolean;
  }) => void;
  type Captured = { onOpen: () => void; onReplay: ReplayFn; onMessage: MessageFn };

  afterEach(() => {
    mockTerminalInstance.resize.mockReset();
    mockTerminalInstance.write.mockReset();
    mockTerminalInstance.hasSelection.mockReset();
    Object.assign(mockTerminalInstance, { cols: 80, rows: 24 });
  });

  function connect() {
    const ws = { readyState: WebSocket.OPEN, send: vi.fn() };
    const captured: Captured = { onOpen: () => {}, onReplay: () => {}, onMessage: () => {} };
    let opened = false;
    mockUseTerminalConnection.mockImplementation((({ onOpen, onReplay, onMessage }: Captured) => {
      if (!opened) onOpen();
      opened = true;
      Object.assign(captured, { onOpen, onReplay, onMessage });
      return { wsRef: { current: ws }, state: "connected", attempt: 0, retry: vi.fn() };
    }) as never);
    return { ws, captured };
  }

  /** Make the mock xterm report resizes the way the real one does: synchronously. */
  function forwardResizes() {
    let listener: (size: { cols: number; rows: number }) => void = () => {};
    mockTerminalInstance.onResize.mockImplementation(((
      fn: (size: { cols: number; rows: number }) => void,
    ) => {
      listener = fn;
      return { dispose: vi.fn() };
    }) as never);
    mockTerminalInstance.resize.mockImplementation((cols: number, rows: number) => {
      listener({ cols, rows });
    });
  }

  /** Make the mock xterm parse later, as the real one does: when the test says so. */
  function queueWrites() {
    const queue: Array<() => void> = [];
    mockTerminalInstance.write.mockImplementation((_data, parsed) => {
      queue.push(() => parsed?.());
    });
    return () => queue.splice(0).forEach((step) => step());
  }

  it("sizes a hidden terminal to the PTY before it writes the replay", () => {
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);

    captured.onReplay(["frame\r\n"], undefined, undefined, undefined, { cols: 164, rows: 29 });

    expect(mockTerminalInstance.resize).toHaveBeenCalledWith(164, 29);
    const frame = mockTerminalInstance.write.mock.calls.findIndex(([data]) => data === "frame\r\n");
    expect(mockTerminalInstance.resize.mock.invocationCallOrder[0]).toBeLessThan(
      mockTerminalInstance.write.mock.invocationCallOrder[frame],
    );
  });

  it("does not send that size back to the PTY, which already has it", () => {
    forwardResizes();
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active />);

    captured.onReplay(["frame\r\n"], undefined, undefined, undefined, { cols: 164, rows: 29 });

    expect(mockTerminalInstance.resize).toHaveBeenCalledWith(164, 29);
    expect(sentFrames(ws, "resize")).toEqual([]);
  });

  it("leaves a terminal that can fit its container at its fitted size", () => {
    const restore = stubDimensions();
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);

    captured.onReplay(["frame\r\n"], undefined, undefined, undefined, { cols: 164, rows: 29 });

    expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
    expect(mockTerminalInstance.write).toHaveBeenCalledWith("frame\r\n");
    restore();
  });

  it("follows the PTY's size while hidden when another viewer resizes it, without echoing it", () => {
    forwardResizes();
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active />);

    captured.onMessage({ type: "resize-applied", cols: 52, rows: 20 });

    expect(mockTerminalInstance.resize).toHaveBeenCalledWith(52, 20);
    expect(sentFrames(ws, "resize")).toEqual([]);
  });

  it("still sends its own resize once it has taken the PTY's size", () => {
    let listener: (size: { cols: number; rows: number }) => void = () => {};
    mockTerminalInstance.onResize.mockImplementation(((
      fn: (size: { cols: number; rows: number }) => void,
    ) => {
      listener = fn;
      return { dispose: vi.fn() };
    }) as never);
    mockTerminalInstance.resize.mockImplementation((cols: number, rows: number) => {
      listener({ cols, rows });
    });
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active />);
    captured.onReplay(["frame\r\n"], undefined, undefined, undefined, { cols: 164, rows: 29 });
    expect(sentFrames(ws, "resize")).toEqual([]);

    // Shown and fitted to a size of its own: that resize must reach the PTY.
    listener({ cols: 200, rows: 50 });

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: "resize", cols: 200, rows: 50 }));
  });

  it("neither fits nor keeps 80x24 when only one dimension of its container is 0", () => {
    const restore = stubDimensions(0, 400);
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);
    expect(mockFitAddonInstance.fit).not.toHaveBeenCalled();

    captured.onReplay([], undefined, undefined, undefined, { cols: 164, rows: 29 });

    expect(mockTerminalInstance.resize).toHaveBeenCalledWith(164, 29);
    restore();
  });

  it("MBI-TC-015 takes the size that another viewer gave the PTY while visible, without echoing it", () => {
    forwardResizes();
    const restore = stubDimensions();
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active />);
    ws.send.mockClear();
    Object.assign(mockTerminalInstance, { cols: 120, rows: 40 });

    captured.onMessage({ type: "resize-applied", cols: 80, rows: 24 });

    expect(mockTerminalInstance.resize).toHaveBeenCalledWith(80, 24);
    expect(ws.send).not.toHaveBeenCalled();
    restore();
  });

  it("keeps the size of another viewer when only the space inside its container changes, and fits again when its container does", () => {
    let restore = stubDimensions(200, 400);
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    mockFitAddonInstance.fit.mockClear();

    // A scrollbar takes space inside the container, whose own size stays. A fit
    // here would take the PTY back from the viewer in use.
    resize();
    expect(mockFitAddonInstance.fit).not.toHaveBeenCalled();

    restore();
    restore = stubDimensions(300, 400);
    resize();
    expect(mockFitAddonInstance.fit).toHaveBeenCalled();
    restore();
  });

  it("fits a container whose new size it learns of only after it took another viewer's size", () => {
    let restore = stubDimensions(200, 400);
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);

    // The container has its new size, but the observer has not reported it yet.
    restore();
    restore = stubDimensions(300, 400);
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    mockFitAddonInstance.fit.mockClear();
    resize();

    expect(mockFitAddonInstance.fit).toHaveBeenCalled();
    restore();
  });

  it("scrolls its container before xterm gets the wheel, only while it has another viewer's size", () => {
    const restore = stubDimensions(200, 400);
    const { captured } = connect();
    const { container } = render(<Terminal sessionId="sess-1" active />);
    const host = container.firstChild?.firstChild as HTMLElement;
    // The terminal is larger than its container by 100 pixels each way.
    for (const [name, value] of Object.entries({
      clientWidth: 200,
      scrollWidth: 300,
      clientHeight: 400,
      scrollHeight: 500,
    })) {
      Object.defineProperty(host, name, { value });
    }
    const xterm = host.appendChild(document.createElement("div"));
    const xtermWheel = vi.fn();
    xterm.addEventListener("wheel", xtermWheel);
    const reachesXterm = (delta: WheelEventInit) => {
      xtermWheel.mockClear();
      fireEvent.wheel(xterm, delta);
      return xtermWheel.mock.calls.length > 0;
    };
    expect(reachesXterm({ deltaY: 10 })).toBe(true);

    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    expect(host).toHaveAttribute("data-adopted");
    expect(reachesXterm({ deltaY: 10 })).toBe(false);
    expect(reachesXterm({ deltaX: 10 })).toBe(false);
    // Nothing is left to show above or to the left.
    expect(reachesXterm({ deltaY: -10 })).toBe(true);
    expect(reachesXterm({ deltaX: -10 })).toBe(true);

    host.scrollTop = 100;
    expect(reachesXterm({ deltaY: 10, deltaX: 1 })).toBe(true);
    expect(reachesXterm({ deltaY: 10, shiftKey: true })).toBe(false);
    expect(reachesXterm({ deltaY: -10 })).toBe(false);

    // The terminal fits its container again, which no longer scrolls then.
    fireEvent(document, new Event("visibilitychange"));
    expect(host).not.toHaveAttribute("data-adopted");
    expect(reachesXterm({ deltaY: -10 })).toBe(true);
    restore();
  });

  it("no longer counts as smaller when the PTY gets the size of its container back", () => {
    const restore = stubDimensions();
    const { captured } = connect();
    const { container } = render(<Terminal sessionId="sess-1" active />);
    const host = container.firstChild?.firstChild;
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    expect(host).toHaveAttribute("data-adopted");

    // The other viewer closed, so the server sends the size of this one.
    Object.assign(mockTerminalInstance, { cols: 120, rows: 40 });
    captured.onMessage({ type: "resize-applied", cols: 80, rows: 24 });
    expect(mockTerminalInstance.resize).toHaveBeenLastCalledWith(80, 24);
    expect(host).not.toHaveAttribute("data-adopted");
    restore();
  });

  it("sends its size when its container grows to the size of the other viewer", () => {
    let restore = stubDimensions(200, 400);
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active={false} />);
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    Object.assign(mockTerminalInstance, { cols: 120, rows: 40 });
    ws.send.mockClear();

    // The fit gives the size that the terminal has, so xterm reports no resize.
    restore();
    restore = stubDimensions(300, 500);
    resize();
    expect(ws.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
      { type: "resize", cols: 120, rows: 40, resizesSeen: 1 },
    ]);
    restore();
  });

  it("sends with each resize how many sizes of other viewers this connection has seen", async () => {
    const restore = stubDimensions();
    let onOwnResize: (size: { cols: number; rows: number }) => void = () => {};
    mockTerminalInstance.onResize.mockImplementation(((fn: typeof onOwnResize) => {
      onOwnResize = fn;
      return { dispose: vi.fn() };
    }) as never);
    const { ws, captured } = connect();
    const { container, rerender } = render(<Terminal sessionId="sess-1" active={false} />);
    const resizes = () => ws.send.mock.calls.map(([frame]) => JSON.parse(frame));
    const size = { type: "resize", cols: 80, rows: 24 };
    // None seen: the frame that a single viewer has always sent.
    expect(resizes()).toEqual([size]);

    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    captured.onMessage({ type: "resize-applied", cols: 100, rows: 30 });
    ws.send.mockClear();
    onOwnResize({ cols: 80, rows: 24 });
    rerender(<Terminal sessionId="sess-1" active />);
    await vi.waitFor(() =>
      expect(resizes()).toEqual([
        { ...size, resizesSeen: 2 },
        { ...size, resizesSeen: 2 },
      ]),
    );

    // A new connection starts at zero, as the server does.
    captured.onOpen();
    ws.send.mockClear();
    fireEvent.focusIn(container.firstChild?.firstChild as HTMLElement);
    expect(resizes()).toEqual([size]);
    restore();
  });

  describe("in a page in the background", () => {
    const PTY = { cols: 164, rows: 29 };
    const OWN = { type: "resize", cols: 80, rows: 24 };

    function connectInBackground() {
      showPage(false);
      const { ws, captured } = connect();
      render(<Terminal sessionId="sess-1" active={false} />);
      return { ws, captured };
    }

    it("takes the size that another viewer gave the PTY, and sends its own once when the page is shown", () => {
      forwardResizes();
      const restore = stubDimensions();
      const { ws, captured } = connectInBackground();

      captured.onReplay(["frame\r\n"], undefined, undefined, undefined, {
        ...PTY,
        sizedByView: true,
      });
      expect(mockTerminalInstance.resize).toHaveBeenCalledWith(164, 29);
      expect(sentFrames(ws, "resize")).toEqual([]);
      expect(sentFrames(ws, "view")).toEqual([{ type: "view", hidden: true }]);

      // The fit gives the size that the mock terminal has, so it reports no resize.
      showPage(true);
      showPage(false);
      showPage(true);
      expect(sentFrames(ws, "resize")).toEqual([OWN]);
      restore();
    });

    it("keeps its own size when it sent it before it went to the background", () => {
      const restore = stubDimensions();
      const { ws, captured } = connect();
      render(<Terminal sessionId="sess-1" active={false} />);
      expect(sentFrames(ws, "resize")).toEqual([OWN]);

      showPage(false);
      captured.onReplay([], undefined, undefined, undefined, { ...PTY, sizedByView: true });
      expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
      restore();
    });

    it("sends its own size when no attached viewer has sent one, and does not take that of the PTY", () => {
      const restore = stubDimensions();
      const { ws, captured } = connectInBackground();
      expect(sentFrames(ws, "resize")).toEqual([]);

      captured.onReplay([], undefined, undefined, undefined, PTY);
      expect(sentFrames(ws, "resize")).toEqual([OWN]);
      expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
      restore();
    });
  });

  describe("shown by the pile itself", () => {
    const PTY = { cols: 164, rows: 29 };
    const OWN = { type: "resize", cols: 80, rows: 24 };
    let restore: () => void;
    beforeEach(() => {
      forwardResizes();
      restore = stubDimensions(200, 400);
    });
    afterEach(() => restore());

    /** The terminal of a card that came by itself, after its first frame. */
    async function showCard() {
      const { ws, captured } = connect();
      const { container } = render(<Terminal isShownByPile />);
      await nextFrame();
      const host = container.firstChild?.firstChild as HTMLElement;
      const replay = (sizedByView?: true) => {
        captured.onReplay([], undefined, undefined, undefined, { ...PTY, sizedByView });
        if (sizedByView) Object.assign(mockTerminalInstance, PTY);
      };
      return { ws, captured, host, replay };
    }

    it("sends its own size when no other viewer has sent one, also when its container changes", async () => {
      const { ws, replay } = await showCard();
      expect(sentFrames(ws, "resize")).toEqual([]);
      replay();
      expect(sentFrames(ws, "resize")).toEqual([OWN]);

      mockFitAddonInstance.fit.mockImplementationOnce(() => mockTerminalInstance.resize(90, 20));
      restore();
      restore = stubDimensions(300, 300);
      resize();
      expect(sentFrames(ws, "resize").at(-1)).toEqual({ ...OWN, cols: 90, rows: 20 });
    });

    it("keeps the size of another viewer when its container changes and its page is shown, and only tells its own", async () => {
      const { ws, host, replay } = await showCard();
      replay(true);
      expect(mockTerminalInstance.resize).toHaveBeenCalledExactlyOnceWith(164, 29);
      expect(host).toHaveAttribute("data-adopted");

      mockFitAddonInstance.fit.mockClear();
      mockFitAddonInstance.proposeDimensions.mockReturnValue({ cols: 90, rows: 20 });
      restore();
      restore = stubDimensions(300, 300);
      resize();
      showPage(false);
      showPage(true);
      expect(mockFitAddonInstance.fit).not.toHaveBeenCalled();
      expect(sentFrames(ws, "resize")).toEqual([]);
      expect(sentFrames(ws, "view").filter(({ cols }) => cols)).toEqual([
        { type: "view", hidden: false, cols: 80, rows: 24 },
        { type: "view", hidden: false, cols: 90, rows: 20 },
        // Once more when its page is shown, because the other viewer can be hidden since.
        { type: "view", hidden: false, cols: 90, rows: 20 },
      ]);
    });

    it("keeps the size of a viewer that connects later when its container changes", async () => {
      const { ws, captured, replay } = await showCard();
      replay();
      captured.onMessage({ type: "resize-applied", ...PTY });
      restore();
      restore = stubDimensions(300, 300);
      resize();
      expect(sentFrames(ws, "resize")).toEqual([OWN]);
    });

    it("fits its container again once the last other viewer has closed", async () => {
      const { captured, host, replay } = await showCard();
      replay(true);
      captured.onMessage({ type: "resize-applied", cols: 80, rows: 24, restored: true });
      expect(host).not.toHaveAttribute("data-adopted");

      mockFitAddonInstance.fit.mockClear();
      restore();
      restore = stubDimensions(300, 300);
      resize();
      expect(mockFitAddonInstance.fit).toHaveBeenCalled();
    });

    it("sends its own size when the user gave it the focus before the replay came", async () => {
      const { ws, captured } = connect();
      const { container } = render(<Terminal isShownByPile />);
      const host = container.firstChild?.firstChild as HTMLElement;
      act(() => host.appendChild(document.createElement("textarea")).focus());
      expect(sentFrames(ws, "resize")).toEqual([OWN]);
      captured.onReplay([], undefined, undefined, undefined, { ...PTY, sizedByView: true });
      expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
    });

    /** Give each new state of the connection, on which the page renders the terminal again. */
    function connectInSteps() {
      const ws = { readyState: WebSocket.OPEN, send: vi.fn() };
      const captured = {} as Captured;
      let state = "connecting";
      mockUseTerminalConnection.mockImplementation(((callbacks: Captured) => {
        Object.assign(captured, callbacks);
        return { wsRef: { current: ws }, state, attempt: 0, retry: vi.fn() };
      }) as never);
      const { container, rerender } = render(<Terminal isShownByPile active={false} />);
      const host = container.firstChild?.firstChild as HTMLElement;
      const input = host.appendChild(document.createElement("textarea"));
      const reach = (next: string) => {
        state = next;
        rerender(<Terminal isShownByPile active={false} />);
      };
      const replay = () =>
        captured.onReplay([], undefined, undefined, undefined, { ...PTY, sizedByView: true });
      return { ws, captured, input, reach, replay };
    }

    it("sends its own size when the replay of a raised card comes before the page knows of the connection", () => {
      const { ws, captured, input, reach, replay } = connectInSteps();
      act(() => input.focus());
      ws.send.mockClear();
      captured.onOpen();
      replay();
      reach("connected");
      expect(sentFrames(ws, "resize")).toEqual([OWN]);
    });

    it("keeps the size of another viewer after a new connection while the user is in another window", () => {
      const { ws, captured, input, reach, replay } = connectInSteps();
      act(() => input.focus());
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      ws.send.mockClear();
      captured.onOpen();
      reach("connected");
      replay();
      expect(sentFrames(ws, "resize")).toEqual([]);
      expect(mockTerminalInstance.resize).toHaveBeenCalledWith(164, 29);
    });

    it("sends its own size on a key with the size of another viewer", async () => {
      const { ws, replay } = await showCard();
      replay(true);
      mockFitAddonInstance.fit.mockImplementationOnce(() =>
        Object.assign(mockTerminalInstance, { cols: 80, rows: 24 }),
      );
      act(() => mockTerminalInstance.onKey.mock.lastCall?.[0]());
      expect(sentFrames(ws, "resize")).toEqual([OWN]);
    });
  });

  it("tells the server when its page or its panel is hidden or shown, once for each change", () => {
    let restore = stubDimensions();
    const { ws } = connect();
    render(<Terminal sessionId="sess-1" active={false} />);
    const views = () => sentFrames(ws, "view").map(({ hidden }) => hidden);
    expect(views()).toEqual([]);

    showPage(false);
    expect(views()).toEqual([true]);
    restore();
    resize();
    showPage(true);
    expect(views()).toEqual([true]);

    restore = stubDimensions();
    resize();
    resize();
    expect(views()).toEqual([true, false]);
    restore();
  });

  it("tells the server that it is hidden on each new connection, which counts as visible until then", () => {
    const { ws, captured } = connect();
    const { rerender } = render(<Terminal sessionId="sess-1" active={false} />);
    const reach = (state: string) => {
      mockUseTerminalConnection.mockReturnValue({
        wsRef: { current: ws },
        state,
        attempt: 0,
        retry: vi.fn(),
      } as never);
      rerender(<Terminal sessionId="sess-1" active={false} />);
    };
    ws.send.mockClear();

    reach("reconnecting");
    captured.onOpen();
    reach("connected");
    expect(sentFrames(ws, "view")).toEqual([{ type: "view", hidden: true }]);
  });

  it("tells the server a size that is its own again, when the server has an older one of it", () => {
    forwardResizes();
    const restore = stubDimensions();
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active={false} />);
    showPage(false);
    ws.send.mockClear();

    // The container grows, and no observer runs in a background page. Then another
    // viewer gives the PTY just the size that the container fits.
    mockFitAddonInstance.proposeDimensions.mockReturnValue({ cols: 120, rows: 40 });
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    // Not a resize, which could take the PTY from the viewer in use.
    expect(ws.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
      { type: "view", hidden: true, cols: 120, rows: 40 },
    ]);
    restore();
  });

  it("keeps the size that it sent when its panel is hidden before the replay arrives", () => {
    const restore = stubDimensions();
    const { ws, captured } = connect();
    render(<Terminal sessionId="sess-1" active={false} />);
    expect(sentFrames(ws, "resize")).toHaveLength(1);

    restore();
    captured.onReplay([], undefined, undefined, undefined, { cols: 164, rows: 29 });
    expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
  });

  it("takes the size only after the output before it is parsed", () => {
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);
    const parse = queueWrites();

    captured.onMessage({ type: "output", data: "drawn at 80 columns" });
    captured.onMessage({ type: "resize-applied", cols: 120, rows: 40 });
    expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
    parse();
    expect(mockTerminalInstance.resize).toHaveBeenCalledExactlyOnceWith(120, 40);
  });

  it("does not take a size that waits in the queue once it has sent its own", () => {
    const restore = stubDimensions();
    const { ws, captured } = connect();
    const { container } = render(<Terminal sessionId="sess-1" active={false} />);
    const parse = queueWrites();

    captured.onMessage({ type: "resize-applied", cols: 100, rows: 30 });
    ws.send.mockClear();
    fireEvent.focusIn(container.firstChild?.firstChild as HTMLElement);
    expect(ws.send).toHaveBeenCalled();
    parse();
    expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
    restore();
  });

  describe("when the user takes it in use with the size of another viewer", () => {
    let restore: () => void;

    beforeEach(() => {
      restore = stubDimensions();
    });
    afterEach(() => {
      restore();
      vi.useRealTimers();
    });

    /** A terminal that another viewer gave its size, with no focus yet. */
    function adopted(user: UserEvent) {
      const { ws, captured } = connect();
      const { container } = render(<Terminal sessionId="sess-1" active={false} />);
      const host = container.firstChild?.firstChild as HTMLElement;
      const selectionChanged = mockTerminalInstance.onSelectionChange.mock.calls[0][0];
      const pressKey = mockTerminalInstance.onKey.mock.calls[0][0];
      const adopt = (restored?: true) =>
        captured.onMessage({ type: "resize-applied", cols: 120, rows: 40, restored });
      const select = (selected: boolean) => {
        mockTerminalInstance.hasSelection.mockReturnValue(selected);
        selectionChanged();
      };
      const press = async () => {
        await user.pointer({ keys: "[MouseLeft>]", target: host });
        fireEvent.focusIn(host);
      };
      const release = () => user.pointer("[/MouseLeft]");
      adopt();
      ws.send.mockClear();
      return { ws, host, adopt, select, press, release, pressKey };
    }

    it("sends its own size once the click is over, also a double click", async () => {
      const { ws, press, release } = adopted(useFakeClockUser());
      await press();
      await passTime(2000);
      await release();
      await passTime(400);
      await press();
      await passTime(2000);
      expect(ws.send).not.toHaveBeenCalled();

      await release();
      await passTime(500);
      expect(ws.send).toHaveBeenCalledOnce();
    });

    it("keeps a selection, and sends its own size when nothing is selected", async () => {
      const { ws, press, release, select } = adopted(useFakeClockUser());
      await press();
      select(true);
      await release();
      await passTime(2000);
      expect(ws.send).not.toHaveBeenCalled();

      select(false);
      await passTime(500);
      expect(ws.send).toHaveBeenCalledOnce();
    });

    it("sends its own size on a key, a paste or dictated text, once for each size it took", async () => {
      const user = useFakeClockUser();
      const { ws, host, adopt, pressKey } = adopted(user);
      host.tabIndex = 0;
      host.focus();
      const inputs = [
        pressKey,
        () => user.paste("text"),
        () => fireEvent(host, new InputEvent("input", { data: "a" })),
      ];
      for (const input of inputs) {
        adopt();
        ws.send.mockClear();
        await input();
        await input();
        expect(ws.send).toHaveBeenCalledOnce();
      }
    });

    it("sends its own size on a click while it has the focus, but not on one on its scrollbar", async () => {
      const user = useFakeClockUser();
      const { ws, host } = adopted(user);
      await user.click(host);
      await passTime(500);
      expect(ws.send).not.toHaveBeenCalled();

      await user.click(host.appendChild(document.createElement("div")));
      await passTime(500);
      expect(ws.send).toHaveBeenCalledOnce();
    });

    it("sends nothing when the terminal answers a query of the program", () => {
      const { ws } = adopted(useFakeClockUser());
      const [answer] = mockTerminalInstance.onData.mock.calls[0] as unknown as [
        (data: string) => void,
      ];
      answer("\x1b[1;1R");
      expect(ws.send).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({ type: "input", data: "\x1b[1;1R" }),
      );
    });

    it("still sends its own size when it gets a size because a third viewer closed", async () => {
      const { ws, adopt, press, release } = adopted(useFakeClockUser());
      await press();
      await release();
      adopt(true);
      await passTime(500);
      expect(sentFrames(ws, "resize")).toHaveLength(1);
    });

    it("sends nothing once another viewer has resized the PTY or taken the focus", async () => {
      const { ws, host, adopt, press, release, select } = adopted(useFakeClockUser());
      await press();
      select(true);
      await release();
      // xterm drops the selection when the number of rows changes.
      mockTerminalInstance.resize.mockImplementation(() => select(false));
      adopt();
      await passTime(2000);
      expect(ws.send).not.toHaveBeenCalled();

      await press();
      await release();
      fireEvent.focusOut(host);
      await passTime(2000);
      expect(ws.send).not.toHaveBeenCalled();
    });
  });

  it("ignores a size that is not a positive whole number", () => {
    const { captured } = connect();
    render(<Terminal sessionId="sess-1" active />);

    captured.onReplay([], undefined, undefined, undefined, { cols: 0, rows: 29 });
    captured.onMessage({ type: "resize-applied", cols: 52.5, rows: 20 });
    captured.onMessage({ type: "resize-applied" });

    expect(mockTerminalInstance.resize).not.toHaveBeenCalled();
  });
});

describe("Terminal: waiting affordance (#1119)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const openSocket = () => ({ readyState: WebSocket.OPEN, send: vi.fn() }) as unknown as WebSocket;

  /** Capture the connection callbacks so live frames can be driven by hand. */
  function captureConnection(ws: WebSocket | null = null) {
    const captured: {
      onReplay: (lines: string[], exitCode?: number) => void;
      onMessage: (msg: TerminalSocketMessage) => void;
    } = { onReplay: () => {}, onMessage: () => {} };
    mockUseTerminalConnection.mockImplementation(
      ({
        onReplay,
        onMessage,
      }: {
        onReplay: (lines: string[], exitCode?: number) => void;
        onMessage: (msg: { type: string; data?: string; code?: number }) => void;
      }) => {
        captured.onReplay = onReplay;
        captured.onMessage = onMessage;
        return { wsRef: { current: ws }, state: "connected", attempt: 0, retry: vi.fn() };
      },
    );
    return captured;
  }

  it("shows no waiting strip when the session is not waiting", () => {
    render(<Terminal sessionId="sess-1" active />);
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("shows the waiting strip for the active session when it is waiting", () => {
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
  });

  it("hides the strip when the wait ends elsewhere, such as with a dismissal in the pile", () => {
    const { rerender } = render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    rerender(<Terminal sessionId="sess-1" active />);
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("does not show an ended wait again for a read from before its end", () => {
    const captured = captureConnection();
    const { rerender } = render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    act(() => captured.onMessage({ type: "output", data: "working..." }));
    rerender(<Terminal sessionId="sess-1" active />);
    act(() => captured.onMessage({ type: "output", data: "more" }));
    rerender(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("re-arms when a fresh waiting notification replaces the old one inside one poll gap", () => {
    const captured = captureConnection();
    const { rerender } = render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);

    // Live output clears the strip locally, exactly as the server dismisses n1.
    act(() => captured.onMessage({ type: "output", data: "working...\r\n" }));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();

    // The next poll never sampled the gap: n1 was dismissed and n2 raised in
    // between, so a boolean prop would have read `true` throughout and the
    // strip would have stayed hidden while the session really was waiting.
    rerender(<Terminal sessionId="sess-1" active waitingNotificationId="n2" />);
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
  });

  it("keeps the strip when the notification comes from a store right after output", () => {
    const captured = captureConnection();
    let notificationId: string | undefined;
    let changed = () => {};
    const subscribe = (onChange: () => void) => {
      changed = onChange;
      return () => {};
    };
    // The page reads its notifications from a store, and React renders a change of
    // one ahead of the update that the output left in its queue.
    function Page() {
      const id = useSyncExternalStore(subscribe, () => notificationId);
      return <Terminal sessionId="sess-1" active waitingNotificationId={id} />;
    }
    render(<Page />);

    act(() => captured.onMessage({ type: "output", data: "Continue? " }));
    act(() => {
      notificationId = "n1";
      changed();
    });
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
  });

  it("gives the terminal the focus on a press on the strip, so that the next key reaches it", async () => {
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    const host = mockTerminalInstance.open.mock.calls[0][0] as HTMLElement;
    const input = host.appendChild(document.createElement("textarea"));
    input.focus();
    mockTerminalInstance.focus.mockClear();

    await userEvent.click(screen.getByText("Waiting for your input"));

    expect(input).toHaveFocus();
    expect(mockTerminalInstance.focus).toHaveBeenCalledOnce();
  });

  it("clears the strip when the user types, but not while no connection takes the key", () => {
    const wsRef: { current: WebSocket | null } = { current: null };
    mockUseTerminalConnection.mockReturnValue({
      wsRef,
      state: "connected",
      attempt: 0,
      retry: vi.fn(),
    });
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    const [type] = mockTerminalInstance.onData.mock.calls[0] as unknown as [(data: string) => void];

    act(() => type("y"));
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();

    wsRef.current = openSocket();
    act(() => type("y"));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("keeps the strip when a click gives the terminal its focus, and clears it on the next click", () => {
    captureConnection(openSocket());
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    const [report] = mockTerminalInstance.onData.mock.calls[0] as unknown as [
      (data: string) => void,
    ];

    act(() => ["\x1b[I", "\x1b[<0;10;5M", "\x1b[<0;10;5m"].forEach((data) => report(data)));
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();

    act(() => report("\x1b[<0;10;5M"));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("clears the strip on fresh live output, mirroring the server-side dismissal", () => {
    const captured = captureConnection();
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();

    act(() => captured.onMessage({ type: "output", data: "thinking...\r\n" }));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it.each<[string, (look: { report: (data: string) => void; sized: () => void }) => void]>([
    ["reported its focus", ({ report }) => report("\x1b[I")],
    ["got the size of another view", ({ sized }) => sized()],
  ])("keeps the strip on the redraw after the terminal %s, until output goes on", (_, look) => {
    vi.useFakeTimers();
    const captured = captureConnection(openSocket());
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    const [report] = mockTerminalInstance.onData.mock.calls[0] as unknown as [
      (data: string) => void,
    ];
    const output = () => act(() => captured.onMessage({ type: "output", data: "a screen" }));

    act(() => look({ report, sized: () => captured.onMessage({ type: "resize-applied" }) }));
    vi.advanceTimersByTime(999);
    output();
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();

    vi.advanceTimersByTime(1);
    output();
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("keeps the strip on a redraw that another view asked for, until output goes on", () => {
    const captured = captureConnection();
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);

    act(() => captured.onMessage({ type: "output", data: "a screen", redraw: true }));
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();

    act(() => captured.onMessage({ type: "output", data: "the next step" }));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("keeps the strip on the redraw after the terminal sent its size", () => {
    const restore = stubDimensions();
    const captured = captureConnection(openSocket());
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);

    act(() => captured.onMessage({ type: "output", data: "a screen" }));
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
    restore();
  });

  it("clears the strip when the process exits, since a dead session waits on nobody", () => {
    const captured = captureConnection();
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();

    // The exit frame leaves the socket open, so the reconnect banner never
    // takes over and nothing else would clear the strip.
    act(() => captured.onMessage({ type: "exit", code: 0 }));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("does not clear the strip on a replay, which fires again on every reconnect", () => {
    const captured = captureConnection();
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);

    act(() => captured.onReplay(["scrollback\r\n"]));
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
  });

  it("clears the strip on a replay that carries an exit code, for an already-dead session", () => {
    const captured = captureConnection();
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);

    // Attaching to a session that died before the socket opened: no live exit
    // frame ever arrives, so the replay is the only signal there is.
    act(() => captured.onReplay(["scrollback\r\n"], 0));
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });

  it("yields the top of the pane to the reconnect banner", () => {
    mockUseTerminalConnection.mockReturnValue({
      wsRef: { current: null },
      state: "reconnecting",
      attempt: 1,
      retry: vi.fn(),
    } as never);
    render(<Terminal sessionId="sess-1" active waitingNotificationId="n1" />);
    expect(screen.getByTestId("reconnect-banner")).toBeInTheDocument();
    expect(screen.queryByText("Waiting for your input")).not.toBeInTheDocument();
  });
});

// Each xterm theme key and the DESIGN.md role it reads (#1323).
const THEME_ROLES: Record<string, string> = {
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
};

// A distinct stand-in value per role and theme, so a key wired to the wrong
// role, or a theme that did not switch, fails on the exact key.
function roleValue(index: number, dark: boolean): string {
  return `#${(dark ? 0x800000 : 0x100000) + index}`.toUpperCase();
}

function expectedTheme(dark: boolean): Record<string, string> {
  return Object.fromEntries(Object.keys(THEME_ROLES).map((key, i) => [key, roleValue(i, dark)]));
}

describe("Terminal: theme from the DESIGN.md terminal roles (#1323)", () => {
  let sheet: HTMLStyleElement;

  beforeEach(() => {
    const decls = (dark: boolean) =>
      Object.values(THEME_ROLES)
        .map((role, i) => `--color-${role}: ${roleValue(i, dark)};`)
        .join(" ");
    sheet = document.createElement("style");
    sheet.textContent = `:root { ${decls(false)} } :root.dark { ${decls(true)} }`;
    document.head.appendChild(sheet);
  });

  afterEach(() => {
    sheet.remove();
    document.documentElement.classList.remove("dark");
  });

  it("builds the xterm theme from the light roles", () => {
    render(<Terminal sessionId="sess-1" active />);
    expect(xtermOptions[0]?.theme).toEqual(expectedTheme(false));
  });

  it("builds the xterm theme from the dark roles when the app is dark", () => {
    document.documentElement.classList.add("dark");
    render(<Terminal sessionId="sess-1" active />);
    expect(xtermOptions[0]?.theme).toEqual(expectedTheme(true));
  });

  it("re-themes the open terminal when the app theme switches", async () => {
    render(<Terminal sessionId="sess-1" active />);
    await act(async () => {
      document.documentElement.classList.add("dark");
    });
    expect(mockTerminalInstance.options.theme).toEqual(expectedTheme(true));
    await act(async () => {
      document.documentElement.classList.remove("dark");
    });
    expect(mockTerminalInstance.options.theme).toEqual(expectedTheme(false));
  });

  it("stops following the theme once unmounted", async () => {
    const { unmount } = render(<Terminal sessionId="sess-1" active />);
    unmount();
    await act(async () => {
      document.documentElement.classList.add("dark");
    });
    expect(mockTerminalInstance.options.theme).toBeUndefined();
  });
});

describe("Terminal: contrast floor on program output (#1382)", () => {
  // An agent on its own dark theme paints near-white truecolor, which the ANSI
  // roles never touch; only xterm's contrast floor keeps it readable.
  it("asks xterm for the 4.5:1 floor the ANSI roles are held to", () => {
    render(<Terminal sessionId="sess-1" active />);
    expect(xtermOptions[0]?.minimumContrastRatio).toBe(4.5);
  });
});

describe("Terminal: selection under mouse reporting", () => {
  // Off macOS, Shift-drag already overrides mouse reporting. On macOS the
  // override is Option-drag, gated behind this option, which xterm defaults
  // to false: left unset, no modifier selects text in a pane an agent TUI
  // has put into mouse-reporting mode.
  it("enables macOptionClickForcesSelection so Option-drag selects under mouse reporting", () => {
    render(<Terminal sessionId="sess-1" active />);
    expect(xtermOptions[0]?.macOptionClickForcesSelection).toBe(true);
  });
});

describe("Terminal: clickable links", () => {
  it("passes an activate handler that opens the real URL via window.open", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    render(<Terminal sessionId="sess-1" active />);
    expect(webLinksHandlers).toHaveLength(1);

    webLinksHandlers[0](new MouseEvent("click"), "https://example.com");

    expect(openSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
  });

  // An OSC 8 hyperlink does not go through WebLinksAddon. Without a linkHandler
  // xterm asks with confirm(), then calls window.open() with no URL.
  describe("OSC 8 hyperlinks", () => {
    const range = { start: { x: 1, y: 1 }, end: { x: 6, y: 1 } };

    function renderLinkHandler(): ILinkHandler {
      render(<Terminal sessionId="sess-1" active />);
      const handler = xtermOptions[0]?.linkHandler;
      if (!handler) throw new Error("no linkHandler was passed to xterm");
      return handler;
    }

    it("opens the real URL via window.open, without a confirm dialog", () => {
      const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

      renderLinkHandler().activate(new MouseEvent("click"), "https://example.com", range);

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
    });

    it("leaves non-HTTP protocols ignored", () => {
      expect(renderLinkHandler().allowNonHttpProtocols).toBeFalsy();
    });

    it("shows the destination while the pointer is over the link, since the label can hide it", () => {
      const element = document.createElement("div");
      mockTerminalInstance.element = element;
      const handler = renderLinkHandler();

      handler.hover?.(new MouseEvent("mousemove"), "https://example.com/a", range);
      expect(element).toHaveAttribute("title", "https://example.com/a");

      handler.leave?.(new MouseEvent("mousemove"), "https://example.com/a", range);
      expect(element).not.toHaveAttribute("title");
    });

    it("shows a look-alike Unicode host as the punycode host the browser resolves", () => {
      const element = document.createElement("div");
      mockTerminalInstance.element = element;

      // The second letter is U+0456, a Cyrillic letter that looks like "i".
      renderLinkHandler().hover?.(new MouseEvent("mousemove"), "https://g\u0456thub.com/x", range);

      expect(element).toHaveAttribute("title", "https://xn--gthub-n2e.com/x");
    });
  });

  // Both kinds of link share one open function, so each case covers both.
  describe.each(["plain-text URL", "OSC 8 hyperlink"])("which clicks open a %s", (kind) => {
    function setup() {
      const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
      const { container } = render(<Terminal sessionId="sess-1" active />);
      // A descendant of the div that xterm opens in, as xterm's own elements are.
      const host = mockTerminalInstance.open.mock.calls[0]?.[0] as HTMLElement;
      expect(container).toContainElement(host);
      const screenEl = host.appendChild(document.createElement("div"));
      const click = async (release: MouseEventInit, press: MouseEventInit = release) => {
        const key = ["MouseLeft", "MouseMiddle", "MouseRight"][release.button ?? 0];
        await userEvent.pointer([
          { keys: `[${key}>]`, target: screenEl, coords: press },
          { keys: `[/${key}]`, target: screenEl, coords: release },
        ]);
        const event = new MouseEvent("mouseup", release);
        const range = { start: { x: 1, y: 1 }, end: { x: 6, y: 1 } };
        if (kind === "OSC 8 hyperlink") {
          xtermOptions[0]?.linkHandler?.activate(event, "https://example.com", range);
        } else {
          webLinksHandlers[0](event, "https://example.com");
        }
      };
      return { openSpy, click };
    }

    it("opens on a primary click, allowing for a slight pointer movement", async () => {
      const { openSpy, click } = setup();
      await click({ clientX: 52, clientY: 21, detail: 1 }, { clientX: 50, clientY: 20 });
      expect(openSpy).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["middle", 1],
      ["right", 2],
    ])("does not open on a %s click", async (_name, button) => {
      const { openSpy, click } = setup();
      await click({ button, detail: 1 });
      expect(openSpy).not.toHaveBeenCalled();
    });

    it("does not open when a drag selects part of the link, and still opens on the next click", async () => {
      const { openSpy, click } = setup();
      await click({ clientX: 120, clientY: 20, detail: 1 }, { clientX: 50, clientY: 20 });
      expect(openSpy).not.toHaveBeenCalled();

      await click({ clientX: 120, clientY: 20, detail: 1 });
      expect(openSpy).toHaveBeenCalledTimes(1);
    });

    it("opens once on a double-click", async () => {
      const { openSpy, click } = setup();
      await click({ detail: 1 });
      await click({ detail: 2 });
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
  });
});

describe("Terminal: inbound OSC 52 clipboard writes", () => {
  function captureOscHandler(): (payload: string) => boolean | Promise<boolean> {
    render(<Terminal sessionId="sess-1" active />);
    expect(mockTerminalInstance.parser.registerOscHandler).toHaveBeenCalledWith(
      52,
      expect.any(Function),
    );
    const [, handler] = mockTerminalInstance.parser.registerOscHandler.mock.calls[0];
    return handler;
  }

  it("writes the decoded text to the clipboard and reports the sequence handled", async () => {
    const handler = captureOscHandler();
    const result = handler(`c;${btoa("hi")}`);
    expect(result).toBe(true);
    await vi.waitFor(() => expect(mockedWriteClipboard).toHaveBeenCalledWith("hi"));
  });

  it("reports a read query handled without writing to the clipboard", () => {
    const handler = captureOscHandler();
    const result = handler("c;?");
    expect(result).toBe(true);
    expect(mockedWriteClipboard).not.toHaveBeenCalled();
  });

  it("reports invalid base64 unhandled without writing to the clipboard", () => {
    const handler = captureOscHandler();
    const result = handler("c;not*valid*base64!");
    expect(result).toBe(false);
    expect(mockedWriteClipboard).not.toHaveBeenCalled();
  });

  it("disposes the OSC handler on unmount", () => {
    const { unmount } = render(<Terminal sessionId="sess-1" active />);
    unmount();
    expect(mockOscHandlerDisposable.dispose).toHaveBeenCalled();
  });
});

describe("Terminal: the key that leaves it", () => {
  /** A text area like the one of xterm, which passes on each key that is not held back. */
  function setup() {
    const program = vi.fn();
    const heldBack: KeyboardEvent[] = [];
    const onLeave = vi.fn(() => screen.getByRole("button", { name: "Outside" }).focus());
    mockTerminalInstance.open.mockImplementationOnce((parent) => {
      const textarea = document.createElement("textarea");
      textarea.setAttribute("aria-label", "Terminal input");
      for (const type of ["keydown", "keyup"] as const) {
        textarea.addEventListener(type, (event) => {
          const [handler] = mockTerminalInstance.attachCustomKeyEventHandler.mock.calls[0];
          if (!handler(event)) {
            heldBack.push(event);
            return;
          }
          event.preventDefault();
          if (type === "keydown") program(event.key);
        });
      }
      mockTerminalInstance.textarea = textarea;
      parent.append(textarea);
    });
    render(
      <>
        <Terminal onLeave={onLeave} />
        <button>Outside</button>
      </>,
    );
    return { program, onLeave, heldBack };
  }

  it("moves the focus out on Ctrl+Shift+G, and does not send that key to the program", async () => {
    const { program, onLeave, heldBack } = setup();
    await userEvent.tab();
    expect(screen.getByRole("textbox", { name: "Terminal input" })).toHaveFocus();
    await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
    expect(screen.getByRole("button", { name: "Outside" })).toHaveFocus();
    expect(onLeave).toHaveBeenCalledOnce();
    expect(program.mock.calls).toEqual([["Control"], ["Shift"]]);
    // Nor does the browser get it, which has a command on that key.
    expect(heldBack.map((event) => event.defaultPrevented)).toEqual([true]);
  });

  it("keeps Tab, Shift+Tab and Escape for the program", async () => {
    const { program, onLeave } = setup();
    await userEvent.tab();
    await userEvent.keyboard("{Tab}{Shift>}{Tab}{/Shift}{Escape}");
    expect(screen.getByRole("textbox", { name: "Terminal input" })).toHaveFocus();
    expect(onLeave).not.toHaveBeenCalled();
    expect(program.mock.calls).toEqual([["Tab"], ["Shift"], ["Tab"], ["Escape"]]);
  });

  it("names the key on the page and in the description of the terminal", () => {
    setup();
    expect(screen.getByText("Ctrl+Shift+G to leave")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Terminal input" })).toHaveAccessibleDescription(
      "Ctrl+Shift+G to leave",
    );
  });
});
