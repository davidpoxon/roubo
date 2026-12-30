import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openNotificationStream } from "./notification-stream";

// Node has the web locks and the broadcast channel of a browser, so each call of
// `openNotificationStream` here is one window of the app. Only the connection is a fake.

class FakeEventSource {
  static open: FakeEventSource[] = [];
  static opened = 0;
  onmessage: ((event: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;

  constructor() {
    FakeEventSource.opened += 1;
    FakeEventSource.open.push(this);
  }

  close(): void {
    FakeEventSource.open = FakeEventSource.open.filter((source) => source !== this);
  }
}

/** The one connection to the server, once there is one that is not `before`. */
const connection = (before?: FakeEventSource) =>
  vi.waitFor(() => {
    expect(FakeEventSource.open).toHaveLength(1);
    expect(FakeEventSource.open[0]).not.toBe(before);
    return FakeEventSource.open[0];
  });

const closers: (() => void)[] = [];

function openWindow() {
  const seen: string[] = [];
  const close = openNotificationStream({
    onFrame: (frame) => seen.push(frame),
    onOpen: () => seen.push("opened"),
    onResume: () => seen.push("resumed"),
  });
  closers.push(close);
  return { seen, close };
}

beforeEach(() => {
  FakeEventSource.open = [];
  FakeEventSource.opened = 0;
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  // The next test starts with a free lock.
  await navigator.locks.request("roubo-notification-stream", () => undefined);
  vi.unstubAllGlobals();
});

describe("openNotificationStream with web locks", () => {
  it("gives each window the first open and every frame of one connection, one time", async () => {
    const windows = Array.from({ length: 8 }, openWindow);
    const source = await connection();
    source.onopen?.();
    source.onmessage?.({ data: "a" });
    source.onmessage?.({ data: "b" });

    await vi.waitFor(() => {
      for (const { seen } of windows) expect(seen).toEqual(["opened", "a", "b"]);
    });
    expect(FakeEventSource.opened).toBe(1);
  });

  it("moves the connection to the next window, and says that frames can be lost", async () => {
    const [first, second, third] = [openWindow(), openWindow(), openWindow()];
    const before = await connection();
    before.onopen?.();
    await vi.waitFor(() => {
      for (const { seen } of [second, third]) expect(seen).toEqual(["opened"]);
    });
    first.close();

    const after = await connection(before);
    after.onopen?.();
    after.onmessage?.({ data: "a" });

    await vi.waitFor(() => {
      expect(second.seen).toEqual(["opened", "resumed", "a"]);
      expect(third.seen).toEqual(["opened", "resumed", "a"]);
    });
    expect(first.seen).toEqual(["opened"]);
  });

  it("opens no connection for a window that closed while it waited", async () => {
    const [first, second, third] = [openWindow(), openWindow(), openWindow()];
    const before = await connection();
    second.close();
    first.close();

    const after = await connection(before);
    after.onmessage?.({ data: "a" });
    expect(third.seen).toEqual(["a"]);
    expect(FakeEventSource.opened).toBe(2);
  });
});
