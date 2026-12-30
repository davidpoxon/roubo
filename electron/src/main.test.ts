import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { LAYOUT_FILENAME, LAYOUT_WRITE_DELAY_MS } from "./layout-file-store.js";

let mockNotificationClickHandler: (() => void) | null = null;
const mockNotificationShow = vi.fn();

// Importing main.js triggers its top-level app.whenReady().then() chain. The
// chain calls createWindow(), which constructs `new BrowserWindow(...)`. With
// BrowserWindow mocked via vi.fn().mockImplementation(arrow), the `new` call
// throws and main.ts logs "[roubo] bootstrap failed". These tests cover the
// exported helpers, not the bootstrap chain, so make whenReady never resolve
// and the chain never runs.
vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    whenReady: vi.fn().mockReturnValue(new Promise(() => {})),
    on: vi.fn(),
    quit: vi.fn(),
    requestSingleInstanceLock: vi.fn().mockReturnValue(true),
    setAsDefaultProtocolClient: vi.fn(),
    getVersion: vi.fn().mockReturnValue("0.0.0-test"),
    dock: { setBadge: vi.fn() },
    getPath: vi.fn(),
    setPath: vi.fn(),
  },
  autoUpdater: { on: vi.fn() },
  BrowserWindow: vi.fn().mockImplementation(() => ({
    webContents: {
      setWindowOpenHandler: vi.fn(),
      send: vi.fn(),
    },
    loadURL: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn(),
    focus: vi.fn(),
    isFocused: vi.fn().mockReturnValue(false),
    on: vi.fn(),
    flashFrame: vi.fn(),
  })),
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  screen: { getAllDisplays: vi.fn(), getDisplayMatching: vi.fn() },
  Notification: vi.fn().mockImplementation(function () {
    return {
      show: mockNotificationShow,
      on: vi.fn().mockImplementation(function (event: string, cb: () => void) {
        if (event === "click") mockNotificationClickHandler = cb;
      }),
    };
  }),
  Menu: {
    buildFromTemplate: vi.fn().mockReturnValue({}),
    setApplicationMenu: vi.fn(),
  },
  shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
  clipboard: { writeText: vi.fn() },
}));

vi.mock("update-electron-app", () => ({ updateElectronApp: vi.fn() }));
vi.mock("./bootstrap.js", () => ({ resolveBootstrap: vi.fn() }));
vi.mock("./menu.js", () => ({ installApplicationMenu: vi.fn() }));
vi.mock("./shutdown.js", () => ({ shutdownWithTimeout: vi.fn() }));

import * as electron from "electron";
import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  ipcMain,
  screen,
  shell,
  Notification,
} from "electron";
import { allowConsole } from "../../shared/test/console.js";
import { resolveBootstrap } from "./bootstrap.js";
import { installApplicationMenu } from "./menu.js";
import {
  windowOpenHandler,
  handleDeepLink,
  setWin,
  dispatchDeepLink,
  setIsReady,
  handleSetBadgeCount,
  handleShowNotification,
  handleClipboardWriteText,
  trackWindow,
  CLIPBOARD_WRITE_LIMIT,
  PRELOAD_FILENAME,
} from "./main.js";

beforeEach(() => void allowConsole("info", /^\{"event":"window-(open|close)"/));

describe("PRELOAD_FILENAME", () => {
  it("ends with .cjs so Electron loads it as CommonJS with sandbox enabled", () => {
    expect(PRELOAD_FILENAME).toBe("preload.cjs");
  });
});

describe("windowOpenHandler", () => {
  beforeEach(() => {
    vi.mocked(shell.openExternal).mockClear();
  });

  it("opens http URLs in external browser and returns deny", async () => {
    const result = windowOpenHandler({ url: "http://example.com" });
    await vi.waitFor(() => expect(shell.openExternal).toHaveBeenCalledWith("http://example.com"));
    expect(result).toEqual({ action: "deny" });
  });

  it("opens https URLs in external browser and returns deny", async () => {
    const result = windowOpenHandler({
      url: "https://github.com/login/device",
    });
    await vi.waitFor(() =>
      expect(shell.openExternal).toHaveBeenCalledWith("https://github.com/login/device"),
    );
    expect(result).toEqual({ action: "deny" });
  });

  it("does not open file URLs externally and returns deny", () => {
    const result = windowOpenHandler({ url: "file:///etc/passwd" });
    expect(shell.openExternal).not.toHaveBeenCalled();
    expect(result).toEqual({ action: "deny" });
  });

  it("does not throw and returns deny for malformed URLs", () => {
    expect(() => windowOpenHandler({ url: "not a url !!!" })).not.toThrow();
    const result = windowOpenHandler({ url: "not a url !!!" });
    expect(shell.openExternal).not.toHaveBeenCalled();
    expect(result).toEqual({ action: "deny" });
  });
});

function mockWindow() {
  const mockWin = {
    isMinimized: () => true,
    restore: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() },
  };
  setWin(mockWin as unknown as import("electron").BrowserWindow);
  return mockWin;
}

describe("handleDeepLink", () => {
  afterEach(() => {
    setIsReady(false);
    setWin(null);
  });

  it("silently ignores non-roubo URLs", () => {
    const mockWin = mockWindow();
    handleDeepLink("https://example.com");
    expect(mockWin.webContents.send).not.toHaveBeenCalled();
  });

  it("silently ignores malformed URLs", () => {
    expect(() => handleDeepLink("not a url")).not.toThrow();
  });

  it("silently ignores unknown roubo:// paths", () => {
    const mockWin = mockWindow();
    handleDeepLink("roubo://unknown/path");
    expect(mockWin.webContents.send).not.toHaveBeenCalled();
  });

  it("ignores a GitHub OAuth callback: sign-in uses the device flow (#1457)", () => {
    vi.stubGlobal("fetch", vi.fn());
    const mockWin = mockWindow();
    handleDeepLink("roubo://oauth/github/callback?code=abc&state=xyz");
    expect(fetch).not.toHaveBeenCalled();
    expect(mockWin.webContents.send).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("sends deep-link IPC and focuses the window for project navigation", () => {
    const mockWin = mockWindow();
    handleDeepLink("roubo://project/proj-123/bench/bench-456");
    expect(mockWin.restore).toHaveBeenCalled();
    expect(mockWin.focus).toHaveBeenCalled();
    expect(mockWin.webContents.send).toHaveBeenCalledWith(
      "deep-link",
      "roubo://project/proj-123/bench/bench-456",
    );
  });
});

describe("dispatchDeepLink", () => {
  afterEach(() => {
    setIsReady(false);
    setWin(null);
  });

  it("buffers the URL and does not call handleDeepLink when not yet ready", () => {
    // isReady is false by default; dispatchDeepLink should store the URL, not dispatch it
    const mockWin = mockWindow();
    dispatchDeepLink("roubo://project/p1/bench/1");
    expect(mockWin.webContents.send).not.toHaveBeenCalled();
  });

  it("calls handleDeepLink immediately when ready", () => {
    const mockWin = mockWindow();
    setIsReady(true);
    dispatchDeepLink("roubo://project/p1/bench/1");
    expect(mockWin.webContents.send).toHaveBeenCalledWith(
      "deep-link",
      "roubo://project/p1/bench/1",
    );
  });
});

describe("handleSetBadgeCount", () => {
  const originalPlatform = process.platform;
  const mockDock = (app as unknown as { dock: { setBadge: ReturnType<typeof vi.fn> } }).dock;

  afterEach(() => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: originalPlatform,
    });
    handleSetBadgeCount(0);
    mockDock.setBadge.mockClear();
    setWin(null);
  });

  it("sets the dock badge to a bullet on macOS when count > 0", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    handleSetBadgeCount(3);
    expect(mockDock.setBadge).toHaveBeenCalledWith("•");
  });

  it("clears the dock badge on macOS when count is 0", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    handleSetBadgeCount(0);
    expect(mockDock.setBadge).toHaveBeenCalledWith("");
  });

  it("calls flashFrame(true) on Linux when count > 0", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "linux",
    });
    const mockWin = { flashFrame: vi.fn() };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleSetBadgeCount(2);
    expect(mockWin.flashFrame).toHaveBeenCalledWith(true);
  });

  it("calls flashFrame(false) on Linux when count is 0", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "linux",
    });
    const mockWin = { flashFrame: vi.fn() };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleSetBadgeCount(0);
    expect(mockWin.flashFrame).toHaveBeenCalledWith(false);
  });

  it("does nothing on win32", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "win32",
    });
    const mockWin = { flashFrame: vi.fn() };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleSetBadgeCount(5);
    expect(mockWin.flashFrame).not.toHaveBeenCalled();
    expect(mockDock.setBadge).not.toHaveBeenCalled();
  });

  it("ignores non-number input", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    handleSetBadgeCount("3");
    handleSetBadgeCount(null);
    handleSetBadgeCount(undefined);
    handleSetBadgeCount(NaN);
    handleSetBadgeCount(Infinity);
    expect(mockDock.setBadge).not.toHaveBeenCalled();
  });

  it("clamps negative input to 0", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    handleSetBadgeCount(-5);
    expect(mockDock.setBadge).toHaveBeenCalledWith("");
  });

  it("floors fractional input and shows bullet when result > 0", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    handleSetBadgeCount(2.9);
    expect(mockDock.setBadge).toHaveBeenCalledWith("•");
  });

  it("does not call flashFrame when win is null on Linux", () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "linux",
    });
    setWin(null);
    expect(() => handleSetBadgeCount(1)).not.toThrow();
  });
});

describe("handleClipboardWriteText", () => {
  beforeEach(() => {
    vi.mocked(clipboard.writeText).mockClear();
  });

  it("writes a non-empty string and returns true", () => {
    const result = handleClipboardWriteText("hello");
    expect(result).toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith("hello");
  });

  it("returns false without writing for a non-string", () => {
    expect(handleClipboardWriteText(42)).toBe(false);
    expect(handleClipboardWriteText(null)).toBe(false);
    expect(handleClipboardWriteText(undefined)).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("returns false without writing for an empty string", () => {
    expect(handleClipboardWriteText("")).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("returns false without writing for text over the size limit", () => {
    const tooLong = "x".repeat(CLIPBOARD_WRITE_LIMIT + 1);
    expect(handleClipboardWriteText(tooLong)).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("writes text exactly at the size limit", () => {
    const atLimit = "x".repeat(CLIPBOARD_WRITE_LIMIT);
    expect(handleClipboardWriteText(atLimit)).toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith(atLimit);
  });
});

describe("handleShowNotification", () => {
  const MockNotification = vi.mocked(Notification);

  beforeEach(() => {
    MockNotification.mockClear();
    mockNotificationShow.mockClear();
    mockNotificationClickHandler = null;
    setWin(null);
  });

  afterEach(() => {
    setWin(null);
  });

  it("does not show notification when window is focused", () => {
    const mockWin = {
      isFocused: vi.fn().mockReturnValue(true),
      isMinimized: () => true,
      restore: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() },
    };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleShowNotification({ title: "Hello", body: "World" });
    expect(MockNotification).not.toHaveBeenCalled();
  });

  it("shows notification when window is not focused", () => {
    const mockWin = {
      isFocused: vi.fn().mockReturnValue(false),
      isMinimized: () => true,
      restore: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() },
    };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleShowNotification({
      title: "Test title",
      body: "Test body",
    });
    expect(MockNotification).toHaveBeenCalledWith({
      title: "Test title",
      body: "Test body",
    });
    expect(mockNotificationShow).toHaveBeenCalled();
  });

  it("shows notification when win is null", () => {
    handleShowNotification({ title: "Test", body: "Body" });
    expect(MockNotification).toHaveBeenCalled();
    expect(mockNotificationShow).toHaveBeenCalled();
  });

  it("focuses window and navigates on click when routeTo is provided", () => {
    setIsReady(true);
    const mockWin = {
      isFocused: vi.fn().mockReturnValue(false),
      isMinimized: () => true,
      restore: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() },
    };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleShowNotification({
      title: "Test",
      body: "Body",
      routeTo: "roubo://project/p1/bench/1",
    });
    expect(mockNotificationClickHandler).not.toBeNull();
    if (!mockNotificationClickHandler) throw new Error("click handler not registered");
    mockNotificationClickHandler();
    expect(mockWin.restore).toHaveBeenCalled();
    expect(mockWin.focus).toHaveBeenCalled();
    expect(mockWin.webContents.send).toHaveBeenCalledWith(
      "deep-link",
      "roubo://project/p1/bench/1",
    );
  });

  it("focuses window without navigate on click when routeTo is absent", () => {
    const mockWin = {
      isFocused: vi.fn().mockReturnValue(false),
      isMinimized: () => true,
      restore: vi.fn(),
      focus: vi.fn(),
      webContents: { send: vi.fn() },
    };
    setWin(mockWin as unknown as import("electron").BrowserWindow);
    handleShowNotification({ title: "Test", body: "Body" });
    if (!mockNotificationClickHandler) throw new Error("click handler not registered");
    mockNotificationClickHandler();
    expect(mockWin.restore).toHaveBeenCalled();
    expect(mockWin.focus).toHaveBeenCalled();
    expect(mockWin.webContents.send).not.toHaveBeenCalled();
  });

  it("ignores invalid payload shapes", () => {
    handleShowNotification(null);
    handleShowNotification("string");
    handleShowNotification({ title: "only title" });
    handleShowNotification({ body: "only body" });
    expect(MockNotification).not.toHaveBeenCalled();
  });
});

describe("the windows of the app", () => {
  const SERVER = "http://127.0.0.1:4711";
  const SESSION = "0b0f6a3e-7a55-4c1e-9d43-1f6f1b1f0a01";
  const LINK = "roubo://project/shop/bench/7";
  const FACET_KEY = `facet:shop:7:${SESSION}` as const;
  const argv = process.argv;
  let windows: ReturnType<typeof openedWindow>[] = [];
  let folder: string;

  function openedWindow(options: Electron.BrowserWindowConstructorOptions) {
    // What the main process sends to the page, once the page listens.
    const inbox = new EventEmitter();
    const { x = 0, y = 0, width = 0, height = 0 } = options;
    const win = Object.assign(new EventEmitter(), {
      args: options.webPreferences?.additionalArguments ?? [],
      inbox,
      webContents: Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        send: (channel: string, value: unknown) => inbox.emit(channel, {}, value),
        setWindowOpenHandler: vi.fn(),
      }),
      bounds: { x, y, width, height },
      getNormalBounds: () => win.bounds,
      isFocused: (): boolean => false,
      isMinimized: () => false,
      loadURL: vi.fn((_url: string) => Promise.resolve()),
      restore: vi.fn(),
      focus: vi.fn(),
      close: () => void win.emit("closed"),
    });
    return win;
  }

  /** What the main process does on `event`, of the last time that it started. */
  const handler = (register: unknown, event: string) =>
    vi
      .mocked(register as (...args: unknown[]) => void)
      .mock.calls.filter((call) => call[0] === event)
      .at(-1)?.[1] as (...args: unknown[]) => unknown;

  /** The app is open on its main window. */
  async function startApp(url = SERVER) {
    vi.resetModules();
    vi.mocked(app.whenReady).mockResolvedValueOnce(undefined);
    vi.mocked(resolveBootstrap).mockResolvedValue({
      url,
      serverHandle: { port: 4711, shutdown: () => Promise.resolve() },
    });
    vi.mocked(BrowserWindow).mockImplementation(function (options) {
      const win = openedWindow(options ?? {});
      windows.push(win);
      return win as unknown as BrowserWindow;
    });
    await import("./main.js");
    await vi.waitFor(() => expect(windows).not.toHaveLength(0));
    return windows[0];
  }

  /** What the preload script gives the page of a window. */
  async function pageOf({ args, inbox, webContents }: ReturnType<typeof openedWindow>) {
    const event = { sender: webContents };
    const exposeInMainWorld = vi.fn((_name: string, _api: NonNullable<Window["roubo"]>) => {});
    vi.resetModules();
    vi.doMock("electron", () => ({
      ...electron,
      contextBridge: { exposeInMainWorld },
      ipcRenderer: Object.assign(inbox, {
        send: (channel: string, value: unknown) => handler(ipcMain.on, channel)(event, value),
        invoke: async (channel: string, ...values: unknown[]) =>
          handler(ipcMain.handle, channel)(event, ...values),
      }),
    }));
    process.argv = ["roubo", ...args];
    await import("./preload.cjs");
    return exposeInMainWorld.mock.calls[0][1];
  }

  /** A session waits, and the user clicks the notification that `page` sends for it. */
  function clickNotification(page: NonNullable<Window["roubo"]>, sessionId = SESSION) {
    const session = { projectId: "shop", benchId: 7, sessionId };
    page.showNotification({ title: "Ready", body: "It waits", routeTo: LINK, session });
    mockNotificationClickHandler?.();
  }

  beforeEach(() => {
    windows = [];
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-windows-"));
    vi.mocked(app.getPath).mockImplementation(() => folder);
    vi.useFakeTimers();
    allowConsole("log", "[roubo] loading http");
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(folder, { recursive: true, force: true });
    process.argv = argv;
  });

  it("MBI-TC-008 opens no window for a bad id or for a route that is not the page of the bench", async () => {
    const page = await pageOf(await startApp());
    const refused: Array<[unknown, unknown, unknown?]> = [
      ["shop", "7/../../../settings"],
      ["shop", -1],
      ["../shop", 7],
      ["shop", 7, "/settings"],
      ["shop", 7, "https://example.com/projects/shop/benches/7"],
    ];
    for (const [projectId, benchId, route] of refused) {
      const call = page.openBenchWindow(projectId as string, benchId as number, route as string);
      await expect(call).rejects.toThrow("Not a window that Roubo can open");
    }
    await expect(page.tearOffTerminal("shop", 7, "../s1")).rejects.toThrow();
    expect(windows).toHaveLength(1);

    await page.openBenchWindow("shop", 7, "/projects/shop/benches/7?tab=diff");
    await page.tearOffTerminal("shop", 7, SESSION);
    expect(windows.slice(1).map((win) => win.loadURL.mock.calls)).toEqual([
      [[`${SERVER}/projects/shop/benches/7?tab=diff`]],
      [[`${SERVER}/projects/shop/benches/7`]],
    ]);
  });

  it("MBI-TC-002 opens each window one time, and gives its page the key", async () => {
    const page = await pageOf(await startApp());
    const [opened, focused] = [
      await page.openBenchWindow("shop", 7),
      await page.openBenchWindow("shop", 7),
    ];
    expect(opened).toEqual({ status: "opened", open: 1, cap: 8 });
    expect(focused).toEqual({ status: "focused", open: 1, cap: 8 });
    expect(windows[1].focus).toHaveBeenCalledTimes(1);
    await page.tearOffTerminal("shop", 7, SESSION);
    const keys = [];
    for (const win of windows) keys.push((await pageOf(win)).windowKey);
    expect(keys).toEqual(["main", "bench:shop:7", FACET_KEY]);
    expect(await page.listWindows()).toEqual({ keys });
  });

  it("MBI-TC-004 opens the fourth window with a warning, and no ninth one", async () => {
    const page = await pageOf(await startApp());
    for (const benchId of [1, 2, 3]) await page.openBenchWindow("shop", benchId);
    expect(await page.openBenchWindow("shop", 4)).toEqual({ status: "warned", open: 4, cap: 8 });
    expect(windows).toHaveLength(5);
    for (const benchId of [5, 6, 7]) await page.openBenchWindow("shop", benchId);
    await page.tearOffTerminal("shop", 7, SESSION);
    const refused = { status: "refused", open: 8, cap: 8 };
    expect(await page.openBenchWindow("shop", 8)).toEqual(refused);
    expect(await page.tearOffTerminal("shop", 6, SESSION)).toEqual(refused);
    expect(windows).toHaveLength(9);
    // A window that is open already still comes to the front, and a closed one makes room.
    expect(await page.openBenchWindow("shop", 1)).toMatchObject({ status: "focused", open: 8 });
    await page.closeWindow(FACET_KEY);
    expect(await page.openBenchWindow("shop", 8)).toMatchObject({ status: "opened", open: 8 });
  });

  it("tells the other windows when one opens or closes", async () => {
    const page = await pageOf(await startApp());
    const changed = vi.fn();
    page.onWindowsChanged(changed);
    await page.openBenchWindow("shop", 7);
    await page.tearOffTerminal("shop", 7, SESSION);
    const bench = await pageOf(windows[1]);
    await page.closeWindow(FACET_KEY);
    await bench.closeWindow();
    expect(changed.mock.calls.map(([{ keys }]) => keys)).toEqual([
      ["main", "bench:shop:7"],
      ["main", "bench:shop:7", FACET_KEY],
      ["main", "bench:shop:7"],
      ["main"],
    ]);
  });

  it("keeps one window open when the pages of the last two close them in the same moment", async () => {
    const page = await pageOf(await startApp());
    for (const benchId of [7, 8]) await page.openBenchWindow("shop", benchId);
    await page.closeWindow();
    const benches = windows.slice(1);
    // Electron sends `closed` only after the page has unloaded.
    for (const win of benches) win.close = vi.fn();
    const [first, second] = [await pageOf(benches[0]), await pageOf(benches[1])];
    await Promise.all([first.closeWindow(), second.closeWindow()]);
    expect(benches.map(({ close }) => vi.mocked(close).mock.calls.length)).toEqual([1, 0]);

    // A page with an unsaved form keeps the first window, until the user closes it.
    benches[0].webContents.emit("will-prevent-unload");
    benches[0].emit("close");
    await second.closeWindow();
    expect(benches[1].close).not.toHaveBeenCalled();
    benches[0].webContents.emit("will-prevent-unload");
    await second.closeWindow();
    expect(benches[1].close).toHaveBeenCalledTimes(1);
  });

  it("opens no window while the windows close for a quit, until a page stops the quit", async () => {
    const page = await pageOf(await startApp());
    await page.openBenchWindow("shop", 7);
    const bench = await pageOf(windows[1]);
    bench.showNotification({ title: "Ready", body: "The bench waits" });
    const link = "roubo://project/shop";
    const askForMain = [
      () => handler(app.on, "second-instance")({}, ["roubo"]),
      () => mockNotificationClickHandler?.(),
      () => handler(app.on, "open-url")({ preventDefault: vi.fn() }, link),
    ];
    handler(app.on, "before-quit")();
    windows[0].close();
    for (const ask of askForMain) ask();
    await expect(bench.openBenchWindow("shop", 8)).rejects.toThrow("Roubo quits");
    await expect(bench.tearOffTerminal("shop", 7, SESSION)).rejects.toThrow("Roubo quits");
    expect(windows).toHaveLength(2);

    windows[1].webContents.emit("will-prevent-unload");
    const opened = vi.fn();
    for (const ask of askForMain) {
      const before = windows.length;
      ask();
      expect(windows).toHaveLength(before + 1);
      (await pageOf(windows[before])).onDeepLink(opened);
      windows[before].close();
    }
    // The link of the time of the quit is gone, and the one after it is there.
    expect(opened.mock.calls).toEqual([[link]]);
    expect(await bench.openBenchWindow("shop", 8)).toMatchObject({ status: "opened" });
  });

  it("shows the session of a clicked notification in its own window, else in the one of its bench, else in the main one", async () => {
    const page = await pageOf(await startApp());
    await page.openBenchWindow("shop", 7);
    await page.tearOffTerminal("shop", 7, SESSION);
    const shown: string[] = [];
    for (const win of windows) {
      const { onFocusSession, windowKey } = await pageOf(win);
      onFocusSession(({ sessionId }) => shown.push(`${windowKey} ${sessionId}`));
    }
    for (const key of [FACET_KEY, "bench:shop:7"] as const) {
      clickNotification(page);
      await page.closeWindow(key);
    }
    expect(windows[0].focus).not.toHaveBeenCalled();
    clickNotification(page);
    expect(shown).toEqual([FACET_KEY, "bench:shop:7", "main"].map((key) => `${key} ${SESSION}`));
    for (const win of windows) expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it("opens the link of a clicked notification whose session has no valid id", async () => {
    const page = await pageOf(await startApp());
    const [focus, opened] = [vi.fn(), vi.fn()];
    page.onFocusSession(focus);
    page.onDeepLink(opened);
    clickNotification(page, "s1");
    expect(opened.mock.calls).toEqual([[LINK]]);
    expect(focus).not.toHaveBeenCalled();
  });

  it("opens the main window again for a session, and gives it the session once it listens", async () => {
    const page = await pageOf(await startApp());
    page.onFocusSession(vi.fn());
    await page.openBenchWindow("shop", 8);
    const bench = await pageOf(windows[1]);
    await page.closeWindow();
    clickNotification(bench);
    expect(windows).toHaveLength(3);
    const focus = vi.fn();
    const reopened = await pageOf(windows[2]);
    reopened.onFocusSession(focus)();
    reopened.onFocusSession(focus);
    expect(reopened.windowKey).toBe("main");
    expect(focus.mock.calls).toEqual([[{ projectId: "shop", benchId: 7, sessionId: SESSION }]]);
  });

  it("keeps a session for the page that loads again", async () => {
    const main = await startApp();
    const page = await pageOf(main);
    page.onFocusSession(vi.fn());
    main.inbox.removeAllListeners();
    main.webContents.emit("did-navigate");
    clickNotification(page);
    const focus = vi.fn();
    (await pageOf(main)).onFocusSession(focus);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("opens a link in the main window, also when only the page of a bench listens", async () => {
    const page = await pageOf(await startApp());
    page.onDeepLink(vi.fn());
    await page.openBenchWindow("shop", 8);
    await page.closeWindow();
    const [inBench, inMain] = [vi.fn(), vi.fn()];
    (await pageOf(windows[1])).onDeepLink(inBench);
    handler(app.on, "open-url")({ preventDefault: vi.fn() }, LINK);
    expect(windows).toHaveLength(3);
    (await pageOf(windows[2])).onDeepLink(inMain);
    expect(inBench).not.toHaveBeenCalled();
    expect(inMain.mock.calls).toEqual([[LINK]]);
  });

  it("opens the main window again on a click on a notification", async () => {
    const page = await pageOf(await startApp());
    await page.openBenchWindow("shop", 8);
    await page.closeWindow();
    const bench = await pageOf(windows[1]);
    bench.showNotification({ title: "Ready", body: "The bench waits", routeTo: LINK });
    mockNotificationClickHandler?.();
    const opened = vi.fn();
    (await pageOf(windows[2])).onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  /** The user picks the page in the menu, whichever window has the focus. */
  const pickInMenu = (path: string) => vi.mocked(installApplicationMenu).mock.lastCall?.[0](path);

  it("opens the main window again for a page of the menu, and leaves the bench as it is", async () => {
    const page = await pageOf(await startApp());
    page.onNavigate(vi.fn());
    await page.openBenchWindow("shop", 8);
    const [inBench, inMain] = [vi.fn(), vi.fn()];
    await page.closeWindow();
    (await pageOf(windows[1])).onNavigate(inBench);
    pickInMenu("/settings");
    expect(windows).toHaveLength(3);
    const reopened = await pageOf(windows[2]);
    reopened.onNavigate(inMain)();
    reopened.onNavigate(inMain);
    expect(reopened.windowKey).toBe("main");
    expect(inMain.mock.calls).toEqual([["/settings"]]);
    expect(inBench).not.toHaveBeenCalled();
  });

  it("brings the main window to the front for a page of the menu, when it is not there", async () => {
    const main = await startApp();
    const navigate = vi.fn();
    (await pageOf(main)).onNavigate(navigate);
    pickInMenu("/settings");
    expect(main.focus).toHaveBeenCalledTimes(1);
    main.isFocused = () => true;
    pickInMenu("/updates");
    expect(main.focus).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls).toEqual([["/settings"], ["/updates"]]);
  });

  it("keeps a page of the menu for the page that loads again", async () => {
    const main = await startApp();
    (await pageOf(main)).onNavigate(vi.fn());
    main.inbox.removeAllListeners();
    main.webContents.emit("did-navigate");
    pickInMenu("/settings");
    const navigate = vi.fn();
    (await pageOf(main)).onNavigate(navigate);
    expect(navigate.mock.calls).toEqual([["/settings"]]);
  });

  it("forgets a page of the menu when the main window closes before it listens", async () => {
    const page = await pageOf(await startApp());
    await page.openBenchWindow("shop", 8);
    pickInMenu("/settings");
    await page.closeWindow();
    handler(app.on, "second-instance")({}, ["roubo"]);
    const navigate = vi.fn();
    (await pageOf(windows[2])).onNavigate(navigate);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens the last one of a link and a page of the menu that wait for the main window", async () => {
    const main = await startApp();
    const [link, navigate] = [vi.fn(), vi.fn()];
    const openLink = () => handler(app.on, "open-url")({ preventDefault: vi.fn() }, LINK);
    const listen = async () => {
      const page = await pageOf(main);
      const stops = [page.onDeepLink(link), page.onNavigate(navigate)];
      for (const stop of stops) stop();
    };
    openLink();
    pickInMenu("/settings");
    await listen();
    expect([link, navigate].map((opened) => opened.mock.calls)).toEqual([[], [["/settings"]]]);
    pickInMenu("/updates");
    openLink();
    await listen();
    expect(link.mock.calls).toEqual([[LINK]]);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("shows only the last one of a session, a link and a page of the menu that wait", async () => {
    const main = await startApp();
    const page = await pageOf(main);
    const ask = {
      session: () => clickNotification(page),
      link: () => handler(app.on, "open-url")({ preventDefault: vi.fn() }, LINK),
      menu: () => pickInMenu("/settings"),
    };
    const shownAfter = async (...asked: (keyof typeof ask)[]) => {
      for (const name of asked) ask[name]();
      const shown: string[] = [];
      const { onFocusSession, onDeepLink, onNavigate } = await pageOf(main);
      for (const stop of [
        onFocusSession(() => shown.push("session")),
        onDeepLink(() => shown.push("link")),
        onNavigate(() => shown.push("menu")),
      ]) {
        stop();
      }
      return shown;
    };
    expect(await shownAfter("link", "session")).toEqual(["session"]);
    expect(await shownAfter("menu", "session")).toEqual(["session"]);
    expect(await shownAfter("session", "link")).toEqual(["link"]);
    expect(await shownAfter("session", "menu")).toEqual(["menu"]);
  });

  it("keeps a split tree, and tells each window but the one that sent it", async () => {
    const page = await pageOf(await startApp());
    await page.openBenchWindow("shop", 7);
    const bench = await pageOf(windows[1]);
    const [inMain, inBench] = [vi.fn(), vi.fn()];
    page.onLayoutChanged(inMain);
    bench.onLayoutChanged(inBench);
    await bench.layout.setSplit("shop:7", { direction: "row" });
    expect(inMain.mock.calls).toEqual([[{ benchKey: "shop:7" }]]);
    expect(inBench).not.toHaveBeenCalled();
    expect(await page.layout.get()).toEqual({ "shop:7": { direction: "row" } });
    await expect(page.layout.setSplit("shop", {})).rejects.toThrow("Not the key of a bench");
  });

  it("leaves the layout as it is when an update closes the windows", async () => {
    const page = await pageOf(await startApp());
    await page.openBenchWindow("shop", 7);
    for (const win of windows) win.webContents.emit("did-finish-load");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    const saved = fs.readFileSync(path.join(folder, LAYOUT_FILENAME), "utf-8");
    handler(autoUpdater.on, "before-quit-for-update")();
    windows[1].close();
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(saved).toContain("bench:shop:7");
    expect(fs.readFileSync(path.join(folder, LAYOUT_FILENAME), "utf-8")).toBe(saved);
  });

  it("saves the layout again after a page with an unsaved form stopped the quit", async () => {
    const main = await startApp();
    const page = await pageOf(main);
    handler(app.on, "before-quit")();
    await page.layout.setSplit("shop:7", { direction: "row" });
    vi.advanceTimersByTime(10 * LAYOUT_WRITE_DELAY_MS);
    expect(fs.readdirSync(folder)).toEqual([]);
    main.webContents.emit("will-prevent-unload");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(fs.readdirSync(folder)).toEqual([LAYOUT_FILENAME]);
  });

  describe("on relaunch", () => {
    const DISPLAY = { x: 0, y: 0, width: 1920, height: 1080 };
    const MAIN = { x: 40, y: 50, width: 1000, height: 700 };
    const SHOP_7 = { x: 300, y: 200, width: 900, height: 600 };
    const SHOP_8 = { x: 700, y: 350, width: 800, height: 550 };

    /** The benches that the server has now. */
    const haveBenches = (...ids: number[]) =>
      vi.stubGlobal("fetch", async () =>
        Response.json(ids.map((id) => ({ projectId: "shop", id }))),
      );

    function moveTo(win: ReturnType<typeof openedWindow>, bounds: typeof DISPLAY) {
      win.bounds = bounds;
      win.emit("move");
      win.emit("resize");
    }

    /** Quit as Cmd+Q does: Electron sends no `window-all-closed` for it. */
    function quit() {
      handler(app.on, "before-quit")();
      for (const win of windows) win.close();
      windows = [];
    }

    /** The page and the bounds of each window. */
    const shown = () => windows.map(({ bounds, loadURL }) => [loadURL.mock.calls[0][0], bounds]);

    beforeEach(() => {
      const display = { bounds: DISPLAY, workArea: DISPLAY } as Electron.Display;
      vi.mocked(screen.getAllDisplays).mockReturnValue([display]);
      vi.mocked(screen.getDisplayMatching).mockReturnValue(display);
      haveBenches(7, 8);
    });

    afterEach(() => void vi.unstubAllGlobals());

    it("MBI-TC-007 opens each window at its bounds again, but not the one of a deleted bench", async () => {
      const page = await pageOf(await startApp());
      await page.openBenchWindow("shop", 7);
      await page.openBenchWindow("shop", 8);
      [MAIN, SHOP_7, SHOP_8].forEach((bounds, index) => moveTo(windows[index], bounds));
      quit();

      const main = await startApp();
      await vi.waitFor(() => expect(windows).toHaveLength(3));
      expect(shown()).toEqual([
        [SERVER, MAIN],
        [`${SERVER}/projects/shop/benches/7`, SHOP_7],
        [`${SERVER}/projects/shop/benches/8`, SHOP_8],
      ]);
      expect((await pageOf(windows[1])).windowKey).toBe("bench:shop:7");
      expect(main.focus).toHaveBeenCalledTimes(2);
      quit();

      haveBenches(8);
      await startApp();
      await vi.waitFor(() => expect(windows).toHaveLength(2));
      expect(shown()).toEqual([
        [SERVER, MAIN],
        [`${SERVER}/projects/shop/benches/8`, SHOP_8],
      ]);
    });

    it("moves a window onto the display that is left", async () => {
      const page = await pageOf(await startApp());
      await page.openBenchWindow("shop", 7);
      moveTo(windows[1], { ...SHOP_7, x: 2500 });
      quit();
      await startApp();
      await vi.waitFor(() => expect(windows).toHaveLength(2));
      expect(windows[1].bounds).toEqual({ ...SHOP_7, x: 1020 });
    });

    /** Relaunch with a saved window of bench 7, and hold the answer of the server. */
    async function relaunchAndHold() {
      const page = await pageOf(await startApp());
      await page.openBenchWindow("shop", 7);
      moveTo(windows[1], SHOP_7);
      quit();
      let answer: (response: Response) => void = () => undefined;
      vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
      const main = await startApp();
      const send = async () => {
        answer(Response.json([{ projectId: "shop", id: 7 }]));
        await vi.advanceTimersByTimeAsync(0);
      };
      return { main, send };
    }

    it("opens one window for a bench that the user pops out before the server answers", async () => {
      const { main, send } = await relaunchAndHold();
      await (await pageOf(main)).openBenchWindow("shop", 7);
      await send();
      expect(windows.map(({ bounds }) => bounds)).toEqual([main.bounds, SHOP_7]);
    });

    it("opens no window when the server answers while the windows close for a quit", async () => {
      const { main, send } = await relaunchAndHold();
      handler(app.on, "before-quit")();
      await send();
      expect(windows).toEqual([main]);
    });
  });

  it("loads a development run from 127.0.0.1, where the window of a bench can open", async () => {
    const main = await startApp("http://localhost:3334");
    expect(main.loadURL.mock.calls).toEqual([["http://127.0.0.1:3334"]]);
    const page = await pageOf(main);
    expect(await page.openBenchWindow("shop", 7)).toMatchObject({ status: "opened" });
  });
});

describe("handleShowNotification with an id", () => {
  const originalPlatform = process.platform;
  const setPlatform = (value: NodeJS.Platform) =>
    Object.defineProperty(process, "platform", { configurable: true, value });

  afterEach(() => {
    setPlatform(originalPlatform);
    setWin(null);
  });

  it("flashes the main window one time on Linux, however many windows send the id", () => {
    setPlatform("linux");
    vi.mocked(Notification).mockClear();
    const win = { isFocused: () => false, flashFrame: vi.fn() };
    setWin(win as unknown as import("electron").BrowserWindow);
    handleShowNotification({ id: "linux-1", title: "Ready", body: "Body" });
    handleShowNotification({ id: "linux-1", title: "Ready", body: "Body" });
    expect(Notification).toHaveBeenCalledTimes(1);
    expect(win.flashFrame.mock.calls).toEqual([[true]]);
  });

  it("flashes a window of a bench on Linux when the main window is closed, and stops it", () => {
    setPlatform("linux");
    const bench = Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() }),
      isFocused: () => false,
      flashFrame: vi.fn(),
    });
    trackWindow("bench:shop:7", bench as unknown as import("electron").BrowserWindow);
    handleShowNotification({ id: "linux-2", title: "Ready", body: "Body" });
    const webContents = { isDestroyed: () => false, send: vi.fn() };
    const main = { webContents, flashFrame: vi.fn() };
    setWin(main as unknown as import("electron").BrowserWindow);
    handleSetBadgeCount(0);
    bench.emit("closed");
    expect(bench.flashFrame.mock.calls).toEqual([[true], [false]]);
  });

  it("puts the mark on the dock icon one time on macOS", () => {
    setPlatform("darwin");
    const { setBadge } = (app as unknown as { dock: { setBadge: ReturnType<typeof vi.fn> } }).dock;
    setBadge.mockClear();
    handleShowNotification({ id: "mac-1", title: "Ready", body: "Body" });
    handleShowNotification({ id: "mac-1", title: "Ready", body: "Body" });
    expect(setBadge.mock.calls).toEqual([["•"]]);
  });
});

describe("the layout, the folder and the links of the app", () => {
  let folder: string;

  /** A fresh main process, whose `userData` folder is `folder`. */
  async function loadMain() {
    vi.resetModules();
    vi.mocked(app.getPath).mockImplementation(() => folder);
    vi.mocked(app.on).mockClear();
    return import("./main.js");
  }

  function openWindow(x: number) {
    const bounds = { x, y: 0, width: 800, height: 600 };
    const webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      send: vi.fn(),
    });
    const win = Object.assign(new EventEmitter(), { webContents, getNormalBounds: () => bounds });
    return win as typeof win & import("electron").BrowserWindow;
  }

  const savedKeys = () => {
    const layout = JSON.parse(fs.readFileSync(path.join(folder, LAYOUT_FILENAME), "utf-8"));
    return (layout as { windows: Array<{ key: string }> }).windows.map(({ key }) => key);
  };

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-user-data-"));
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it("saves the bounds of a window that moves and of one that never does, and drops a window that the user closes", async () => {
    const { trackWindow } = await loadMain();
    const [main, other] = [openWindow(1), openWindow(2)];
    trackWindow("main", main);
    trackWindow("bench:shop:7", other);
    main.emit("move");
    other.webContents.emit("did-finish-load");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main", "bench:shop:7"]);
    other.emit("closed");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main"]);
  });

  it("leaves the layout as it is when the app quits", async () => {
    const { trackWindow } = await loadMain();
    const windows = [openWindow(1), openWindow(2)];
    trackWindow("main", windows[0]);
    trackWindow("bench:shop:7", windows[1]);
    for (const win of windows) win.emit("move");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    const beforeQuit = vi.mocked(app.on).mock.calls.find(([event]) => `${event}` === "before-quit");
    (beforeQuit?.[1] as () => void)();
    for (const win of windows) win.emit("closed");
    vi.advanceTimersByTime(10 * LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main", "bench:shop:7"]);
  });

  it("leaves the layout as it is when the last window closes, which ends the app", async () => {
    const { trackWindow } = await loadMain();
    const main = openWindow(1);
    trackWindow("main", main);
    main.emit("move");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    main.emit("closed");
    vi.advanceTimersByTime(10 * LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main"]);
  });

  it("gives a development run its own folder before it asks for the lock", async () => {
    vi.stubEnv("ROUBO_DEV", "1");
    vi.mocked(app.setPath).mockClear();
    vi.mocked(app.requestSingleInstanceLock).mockClear();
    await loadMain();
    expect(vi.mocked(app.setPath).mock.calls).toEqual([["userData", `${folder}-dev`]]);
    const [moved] = vi.mocked(app.setPath).mock.invocationCallOrder;
    const [locked] = vi.mocked(app.requestSingleInstanceLock).mock.invocationCallOrder;
    expect(moved).toBeLessThan(locked);
  });

  it("leaves the folder of an installed Roubo as it is", async () => {
    vi.stubEnv("ROUBO_DEV", undefined);
    vi.mocked(app.setPath).mockClear();
    await loadMain();
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it("does not register a development run for the roubo:// links", async () => {
    vi.stubEnv("ROUBO_DEV", "1");
    vi.mocked(app.setAsDefaultProtocolClient).mockClear();
    await loadMain();
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it("registers an installed Roubo for the roubo:// links", async () => {
    vi.stubEnv("ROUBO_DEV", undefined);
    vi.mocked(app.setAsDefaultProtocolClient).mockClear();
    await loadMain();
    expect(vi.mocked(app.setAsDefaultProtocolClient).mock.calls).toEqual([["roubo"]]);
  });
});
