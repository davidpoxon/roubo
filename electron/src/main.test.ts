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

import { app, clipboard, shell, Notification } from "electron";
import {
  windowOpenHandler,
  handleDeepLink,
  setWin,
  dispatchDeepLink,
  setIsReady,
  handleSetBadgeCount,
  handleShowNotification,
  handleClipboardWriteText,
  CLIPBOARD_WRITE_LIMIT,
  PRELOAD_FILENAME,
} from "./main.js";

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

  it("puts the mark on the dock icon one time on macOS", () => {
    setPlatform("darwin");
    const { setBadge } = (app as unknown as { dock: { setBadge: ReturnType<typeof vi.fn> } }).dock;
    setBadge.mockClear();
    handleShowNotification({ id: "mac-1", title: "Ready", body: "Body" });
    handleShowNotification({ id: "mac-1", title: "Ready", body: "Body" });
    expect(setBadge.mock.calls).toEqual([["•"]]);
  });
});

describe("the layout and the folder of the app", () => {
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
    const win = Object.assign(new EventEmitter(), { getNormalBounds: () => bounds });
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

  it("saves the bounds of a window that moves, and drops a window that the user closes", async () => {
    const { trackWindow } = await loadMain();
    const [main, other] = [openWindow(1), openWindow(2)];
    trackWindow("main", main);
    trackWindow("other", other);
    main.emit("move");
    other.emit("resize");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main", "other"]);
    other.emit("closed");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main"]);
  });

  it("leaves the layout as it is when the app quits", async () => {
    const { trackWindow } = await loadMain();
    const windows = [openWindow(1), openWindow(2)];
    trackWindow("main", windows[0]);
    trackWindow("other", windows[1]);
    for (const win of windows) win.emit("move");
    vi.advanceTimersByTime(LAYOUT_WRITE_DELAY_MS);
    const beforeQuit = vi.mocked(app.on).mock.calls.find(([event]) => `${event}` === "before-quit");
    (beforeQuit?.[1] as () => void)();
    for (const win of windows) win.emit("closed");
    vi.advanceTimersByTime(10 * LAYOUT_WRITE_DELAY_MS);
    expect(savedKeys()).toEqual(["main", "other"]);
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
});
