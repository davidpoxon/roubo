import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { allowConsole, expectConsole } from "../../shared/test/console.js";
import { benchWindowUrl, isBenchKey, MAIN_WINDOW_KEY, WindowRegistry } from "./window-registry.js";

const OTHER = "bench:shop:7";

function fakeWindow({ focused = false, minimized = false } = {}) {
  const win = {
    webContents: {},
    restore: vi.fn(),
    focus: vi.fn(),
    flashFrame: vi.fn(),
    isFocused: () => focused,
    isMinimized: () => minimized,
  };
  return win as typeof win & BrowserWindow;
}

describe("WindowRegistry", () => {
  beforeEach(() => void allowConsole("info", /^\{"event":"window-(open|close)"/));

  it("gives each window under its own key, and the main one", () => {
    const registry = new WindowRegistry();
    const main = fakeWindow();
    const other = fakeWindow();
    registry.add(MAIN_WINDOW_KEY, main);
    registry.add(OTHER, other);
    expect(registry.keys()).toEqual([MAIN_WINDOW_KEY, OTHER]);
    expect(registry.main()).toBe(main);
    expect(registry.keyOf(other.webContents)).toBe(OTHER);
    expect(registry.keyOf(fakeWindow().webContents)).toBeNull();
  });

  it("keeps the window that took a key when the one before it closes late", () => {
    const registry = new WindowRegistry();
    const before = fakeWindow();
    const after = fakeWindow();
    registry.add(MAIN_WINDOW_KEY, before);
    registry.add(MAIN_WINDOW_KEY, after);
    registry.remove(MAIN_WINDOW_KEY, before);
    expect(registry.main()).toBe(after);
    registry.remove(MAIN_WINDOW_KEY, after);
    expect(registry.main()).toBeNull();
  });

  it("reports a change only when the windows changed", () => {
    const changed = vi.fn();
    const registry = new WindowRegistry(changed);
    const main = fakeWindow();
    registry.add(MAIN_WINDOW_KEY, main);
    registry.add(MAIN_WINDOW_KEY, main);
    registry.remove(OTHER);
    expect(changed.mock.calls).toEqual([[main]]);
    registry.remove(MAIN_WINDOW_KEY);
    expect(changed.mock.calls).toEqual([[main], [main]]);
  });

  it("brings only the window of the key to the front", () => {
    const registry = new WindowRegistry();
    const main = fakeWindow();
    const other = fakeWindow();
    registry.add(MAIN_WINDOW_KEY, main);
    registry.add(OTHER, other);
    expect(registry.reveal(OTHER)).toBe(true);
    expect(other.focus).toHaveBeenCalled();
    expect(main.focus).not.toHaveBeenCalled();
    expect(registry.reveal("bench:shop:8")).toBe(false);
  });

  it.each([
    { minimized: true, restored: 1 },
    { minimized: false, restored: 0 },
  ])("restores a window only when it is minimized: $minimized", ({ minimized, restored }) => {
    const registry = new WindowRegistry();
    const win = fakeWindow({ minimized });
    registry.add(OTHER, win);
    registry.reveal(OTHER);
    expect(win.restore).toHaveBeenCalledTimes(restored);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it("MBI-TC-011 writes one log line when a window opens and one when it closes", () => {
    const lines = expectConsole("info", "window-");
    const registry = new WindowRegistry();
    const main = fakeWindow();
    const bench = fakeWindow();
    registry.add(MAIN_WINDOW_KEY, main);
    registry.add(OTHER, bench);
    registry.add(OTHER, bench);
    registry.reveal(OTHER);
    registry.remove(OTHER, bench);
    registry.remove(OTHER, bench);
    const at = expect.any(String);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { event: "window-open", key: MAIN_WINDOW_KEY, open: 1, at },
      { event: "window-open", key: OTHER, open: 2, at },
      { event: "window-close", key: OTHER, open: 1, at },
    ]);
  });

  it("knows that a window has the focus, whichever one it is", () => {
    const registry = new WindowRegistry();
    registry.add(MAIN_WINDOW_KEY, fakeWindow());
    expect(registry.isAnyFocused()).toBe(false);
    registry.add(OTHER, fakeWindow({ focused: true }));
    expect(registry.isAnyFocused()).toBe(true);
  });
});

describe("isBenchKey", () => {
  it.each(["shop:7", "my.shop:0"])("accepts %s", (key) => expect(isBenchKey(key)).toBe(true));

  it.each([
    "shop",
    "shop:",
    "shop:07",
    "shop:-1",
    "shop:1.5",
    "..:7",
    "a/b:7",
    "shop:7:x",
    7,
    null,
  ])("refuses %j", (key) => expect(isBenchKey(key)).toBe(false));
});

describe("benchWindowUrl", () => {
  const SERVER = "http://127.0.0.1:4711";
  const ROUTE = "/projects/my.shop/benches/7";

  it("gives the address of the bench, for no route, a path and a whole address", () => {
    expect(benchWindowUrl(SERVER, "my.shop", 7)).toBe(SERVER + ROUTE);
    expect(benchWindowUrl(SERVER, "my.shop", 7, `${ROUTE}?view=diff#top`)).toBe(
      `${SERVER}${ROUTE}?view=diff#top`,
    );
    expect(benchWindowUrl(SERVER, "my.shop", 7, SERVER + ROUTE)).toBe(SERVER + ROUTE);
  });

  it.each([
    ["..", 7],
    ["a/b", 7],
    ["", 7],
    [null, 7],
    ["my.shop", -1],
    ["my.shop", 1.5],
    ["my.shop", Number.NaN],
    ["my.shop", "7"],
    ["my.shop", "7/../../../settings"],
  ])("refuses the project id %j with the bench id %j", (projectId, benchId) => {
    const route = `/projects/${projectId}/benches/${benchId}`;
    expect(benchWindowUrl(SERVER, projectId, benchId, route)).toBeNull();
  });

  it.each([
    "/settings",
    "/projects/my.shop/benches/8",
    `${ROUTE}/../../../../settings`,
    `${ROUTE}/%2e%2e/8`,
    "/api/projects",
    `https://example.com${ROUTE}`,
    `//example.com${ROUTE}`,
    `\\\\example.com${ROUTE}`,
    `http://127.0.0.1:9999${ROUTE}`,
    `http://user@127.0.0.1:4711${ROUTE}`,
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://[",
    null,
  ])("refuses the route %s", (route) => {
    expect(benchWindowUrl(SERVER, "my.shop", 7, route)).toBeNull();
  });

  it("refuses each route of a server that is not on 127.0.0.1", () => {
    expect(benchWindowUrl("http://example.com", "my.shop", 7, ROUTE)).toBeNull();
  });
});
