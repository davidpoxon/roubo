// The two ends of a terminal session: the process and the browser.
import { EventEmitter } from "node:events";
import { vi, type Mock } from "vitest";

type Subscribe<T> = Mock<(listener: (value: T) => void) => { dispose: () => void }>;

/** A `node-pty` process. `_emit("data", ...)` is its output, and `_emit("exit", ...)` its end. */
export interface MockPty {
  cols: number;
  rows: number;
  write: Mock<(data: string) => void>;
  resize: Mock<(cols: number, rows: number) => void>;
  kill: Mock<() => void>;
  onData: Subscribe<string>;
  onExit: Subscribe<{ exitCode: number; signal?: number }>;
  _emit: (event: string, data: unknown) => void;
}

export function createMockPty(): MockPty {
  const emitter = new EventEmitter();
  const on = <T>(event: string): Subscribe<T> =>
    vi.fn((listener: (value: T) => void) => {
      emitter.on(event, listener);
      return { dispose: () => emitter.removeListener(event, listener) };
    });
  const pty: MockPty = {
    // node-pty spawns at 80x24, and tells its size on cols and rows.
    cols: 80,
    rows: 24,
    write: vi.fn(),
    resize: vi.fn((cols: number, rows: number) => {
      pty.cols = cols;
      pty.rows = rows;
    }),
    kill: vi.fn(),
    onData: on("data"),
    onExit: on("exit"),
    _emit: (event: string, data: unknown) => emitter.emit(event, data),
  };
  return pty;
}

/**
 * The output of an agent that works, long enough to end a wait that it reported: one part
 * a second for three seconds. It needs the fake timers.
 */
export function emitWork(pty: MockPty): void {
  pty._emit("data", "working");
  for (let second = 1; second <= 3; second += 1) {
    vi.advanceTimersByTime(1_000);
    pty._emit("data", `working for ${second}s`);
  }
}

/** An open socket of a browser. `_trigger("message", ...)` is what the browser sends. */
export interface MockWs {
  readyState: number;
  OPEN: number;
  send: Mock<(data: string) => void>;
  close: Mock<() => void>;
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  _trigger: (event: string, ...args: unknown[]) => void;
}

export function createMockWs(): MockWs {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    readyState: 1,
    OPEN: 1,
    send: vi.fn(),
    close: vi.fn(),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
    },
    _trigger: (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
  };
}
