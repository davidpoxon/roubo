// The two ends of a terminal session: the process and the browser.
import { EventEmitter } from "node:events";
import { vi, type Mock } from "vitest";

/** A `node-pty` process. `_emit("data", ...)` is its output, and `_emit("exit", ...)` its end. */
export function createMockPty() {
  const emitter = new EventEmitter();
  const on = <T>(event: string) =>
    vi.fn((listener: (value: T) => void) => {
      emitter.on(event, listener);
      return { dispose: () => emitter.removeListener(event, listener) };
    });
  const pty = {
    // node-pty spawns at 80x24, and tells its size on cols and rows.
    cols: 80,
    rows: 24,
    write: vi.fn(),
    resize: vi.fn((cols: number, rows: number) => {
      pty.cols = cols;
      pty.rows = rows;
    }),
    kill: vi.fn(),
    onData: on<string>("data"),
    onExit: on<{ exitCode: number; signal?: number }>("exit"),
    _emit: (event: string, data: unknown) => emitter.emit(event, data),
  };
  return pty;
}

/** The process that `spawn` gave last. */
export function lastPtyOf(spawn: Mock): ReturnType<typeof createMockPty> {
  const last = spawn.mock.results.at(-1);
  if (!last) throw new Error("nothing was spawned");
  return last.value as ReturnType<typeof createMockPty>;
}

/** An open socket of a browser. `_trigger("message", ...)` is what the browser sends. */
export function createMockWs() {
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
