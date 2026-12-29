import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

// The start of the desktop app, and what its page gets from it. `main.ts` and
// `preload.cts` run together on one fake Electron, whose two sides are joined as
// the real ones are: a message to a page that does not listen yet is lost.

const URL_OF_SERVER = "http://127.0.0.1:4711";
const LINK = "roubo://project/shop/bench/7";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type MenuItem = { label?: string; submenu?: MenuItem[]; click?: () => void };

function fakeElectron({ lock = true, packaged = false } = {}) {
  const toMain = new EventEmitter();
  const toPage = new EventEmitter();
  const handlers = new Map<string, Handler>();
  const windows: FakeWindow[] = [];
  const answers: Error[] = [];

  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      send: (channel: string, ...args: unknown[]) => toPage.emit(channel, {}, ...args),
    });
    restore = vi.fn();
    focus = vi.fn();
    isFocused = () => false;
    isMinimized = () => true;
    setTitleBarOverlay = vi.fn();
    loadURL = vi.fn((_url: string) => {
      const error = answers.shift();
      return error ? Promise.reject(error) : Promise.resolve();
    });
    constructor(readonly options: { webPreferences: { preload: string } }) {
      super();
      windows.push(this);
    }
  }

  const notifications: Array<{ title: string; body: string; click?: () => void }> = [];
  class FakeNotification {
    constructor(readonly options: { title: string; body: string }) {}
    on(_event: "click", click: () => void) {
      Object.assign(this.options, { click });
    }
    show() {
      notifications.push(this.options);
    }
  }

  let setReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => (setReady = resolve));
  const app = Object.assign(new EventEmitter(), {
    isPackaged: packaged,
    isReady: () => false,
    whenReady: () => ready,
    quit: vi.fn(),
    exit: vi.fn(),
    relaunch: vi.fn(),
    requestSingleInstanceLock: () => lock,
    setAsDefaultProtocolClient: vi.fn(),
    getVersion: () => "1.2.3",
    // No window here has bounds to save, so nothing makes this folder.
    getPath: () => path.join(os.tmpdir(), "roubo-main-start"),
    dock: { setBadge: vi.fn() },
  });
  // Each check downloads the release that the feed has, when it has one.
  const feed: { release?: string } = {};
  const autoUpdater = Object.assign(new EventEmitter(), {
    setFeedURL: vi.fn((_options: { url: string }) => undefined),
    checkForUpdates: () => {
      if (feed.release) autoUpdater.emit("update-downloaded", {}, "", feed.release);
    },
    quitAndInstall: vi.fn(),
  });
  // Nobody answers the dialog, unless the test does.
  const dialog = {
    showMessageBox: vi.fn(
      (_options: { buttons: string[] }) => new Promise<{ response: number }>(() => undefined),
    ),
  };
  const clipboard = { writeText: vi.fn() };
  const setApplicationMenu = vi.fn((_menu: MenuItem[]) => undefined);
  const page: { roubo?: NonNullable<Window["roubo"]> } = {};
  const module = {
    app,
    autoUpdater,
    dialog,
    BrowserWindow: FakeWindow,
    clipboard,
    contextBridge: {
      exposeInMainWorld: (_name: "roubo", api: typeof page.roubo) => (page.roubo = api),
    },
    ipcMain: Object.assign(toMain, {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    }),
    ipcRenderer: Object.assign(toPage, {
      send: (channel: string, ...args: unknown[]) => toMain.emit(channel, {}, ...args),
      invoke: async (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args),
    }),
    Menu: { buildFromTemplate: (template: MenuItem[]) => template, setApplicationMenu },
    Notification: FakeNotification,
    shell: { openExternal: vi.fn() },
  };
  return {
    module,
    app,
    answers,
    autoUpdater,
    clipboard,
    dialog,
    feed,
    notifications,
    page,
    setApplicationMenu,
    setReady,
    windows,
  };
}

let electron: ReturnType<typeof fakeElectron>;
const resolveBootstrap = vi.fn();
const shutdown = vi.fn();

/** What the code reads from `process`, with the rest as it is. */
function stubProcess(values: { platform?: NodeJS.Platform; argv?: string[] }) {
  vi.stubGlobal("process", Object.create(process, Object.getOwnPropertyDescriptors(values)));
}

async function launch(options?: { lock?: boolean; packaged?: boolean }) {
  electron = fakeElectron(options);
  vi.doMock("electron", () => electron.module);
  await import("./main.js");
  return electron;
}

/** Electron is ready, and the window opens. */
async function openWindow() {
  electron.setReady();
  await vi.waitFor(() => expect(electron.windows).toHaveLength(1));
  return electron.windows[0];
}

/**
 * The page of the window loads, or loads again, and gets what the preload script
 * gives it. The listeners of the page before it are gone.
 */
async function loadPage() {
  electron.module.ipcRenderer.removeAllListeners();
  electron.windows[0]?.webContents.emit("did-navigate");
  await import("./preload.cjs");
  const { roubo } = electron.page;
  if (!roubo) throw new Error("the preload script gave the page nothing");
  return roubo;
}

beforeEach(() => {
  vi.resetModules();
  vi.doMock("update-electron-app", () => ({ updateElectronApp: vi.fn() }));
  vi.doMock("./bootstrap.js", () => ({ resolveBootstrap }));
  resolveBootstrap.mockResolvedValue({ url: URL_OF_SERVER, serverHandle: { shutdown } });
  shutdown.mockResolvedValue(undefined);
  allowConsole("log", /^\[roubo\] (loading http|shutting down server)/);
  allowConsole("info", /^\{"event":"window-(open|close)"/);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the start of the desktop app", () => {
  it("opens one window on the address of the server", async () => {
    await launch();
    const window = await openWindow();
    expect(window.loadURL.mock.calls).toEqual([[URL_OF_SERVER]]);
  });

  it("tries again until the server of a development run answers", async () => {
    resolveBootstrap.mockResolvedValue({ url: URL_OF_SERVER, serverHandle: null });
    await launch();
    vi.useFakeTimers();
    electron.answers.push(new Error("refused"), new Error("refused"));
    electron.setReady();
    await vi.advanceTimersByTimeAsync(499);
    const [window] = electron.windows;
    expect(window.loadURL).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(501);
    expect(window.loadURL).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(window.loadURL).toHaveBeenCalledTimes(3);
  });

  it("quits, and opens no window, when the server cannot start", async () => {
    expectConsole("error", "[roubo] bootstrap failed: Error: no port");
    resolveBootstrap.mockRejectedValue(new Error("no port"));
    await launch();
    electron.setReady();
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalled());
    expect(electron.windows).toEqual([]);
  });

  it("stops the server before it quits, once the last window is closed", async () => {
    let serverStopped: () => void = () => undefined;
    shutdown.mockReturnValue(new Promise<void>((resolve) => (serverStopped = resolve)));
    await launch();
    await openWindow();
    electron.app.emit("window-all-closed");
    await new Promise((resolve) => setImmediate(resolve));
    expect(shutdown).toHaveBeenCalled();
    expect(electron.app.quit).not.toHaveBeenCalled();
    serverStopped();
    await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalled());
  });
});

describe("a new release (HR-FR-018)", () => {
  const MINUTE = 60_000;
  const nodeRequire = createRequire(import.meta.url);
  const electronPath = nodeRequire.resolve("electron");
  const updaterPath = nodeRequire.resolve("update-electron-app");

  // The real `update-electron-app` runs on the fake Electron. It is CommonJS and
  // requires Electron itself, which `vi.doMock` does not reach, so the fake goes
  // into the cache of `require`.
  beforeEach(() => {
    vi.doMock("update-electron-app", () => {
      nodeRequire.cache[electronPath] = {
        id: electronPath,
        loaded: true,
        exports: electron.module,
      } as NodeJS.Module;
      return nodeRequire(updaterPath);
    });
    allowConsole("log", /^(feedURL|requestHeaders|update-downloaded)/);
  });

  afterEach(() => {
    Reflect.deleteProperty(nodeRequire.cache, electronPath);
    Reflect.deleteProperty(nodeRequire.cache, updaterPath);
  });

  /** The packaged app is open, on a clock that the test moves. */
  async function openPackagedApp() {
    stubProcess({ platform: "darwin" });
    await launch({ packaged: true });
    await openWindow();
    vi.useFakeTimers();
  }

  function expectStillRunning() {
    const { app, autoUpdater } = electron;
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(app.relaunch).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();
    expect(app.exit).not.toHaveBeenCalled();
    expect(shutdown).not.toHaveBeenCalled();
  }

  it("HR-TC-042 downloads within the hour, asks in the stock dialog, and keeps running after Later", async () => {
    await openPackagedApp();
    const { app, autoUpdater, dialog, feed } = electron;
    dialog.showMessageBox.mockImplementation(async ({ buttons }) => ({
      response: buttons.indexOf("Later"),
    }));
    app.emit("ready");
    expect(autoUpdater.setFeedURL.mock.calls[0][0].url).toContain("/davidpoxon/roubo/darwin-");
    feed.release = "v1.3.0";
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(dialog.showMessageBox.mock.calls).toEqual([
      [
        {
          type: "info",
          title: "Application Update",
          message: "v1.3.0",
          detail:
            "A new version has been downloaded. Restart the application to apply the updates.",
          buttons: ["Restart", "Later"],
        },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expectStillRunning();
  });

  it("HR-TC-043 does not relaunch in the hour after the download, while nobody answers", async () => {
    await openPackagedApp();
    electron.feed.release = "v1.3.0";
    electron.app.emit("ready");
    expect(electron.dialog.showMessageBox).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expectStillRunning();
  });
});

describe("a second start", () => {
  it("quits when Roubo runs already", async () => {
    await launch({ lock: false });
    electron.setReady();
    await electron.app.whenReady();
    expect(electron.app.quit).toHaveBeenCalled();
    expect(resolveBootstrap).not.toHaveBeenCalled();
  });

  it("brings the window that is open to the front", async () => {
    await launch();
    const window = await openWindow();
    electron.app.emit("second-instance", {}, ["/usr/bin/roubo"]);
    expect(window.restore).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
  });

  it("opens the link that it was started with in the window that is open", async () => {
    await launch();
    const window = await openWindow();
    const opened = vi.fn();
    (await loadPage()).onDeepLink(opened);
    electron.app.emit("second-instance", {}, ["/usr/bin/roubo", LINK]);
    expect(opened.mock.calls).toEqual([[LINK]]);
    expect(window.focus).toHaveBeenCalled();
  });
});

describe("a link that arrives before the page listens (#1981)", () => {
  it("reaches the page once the page listens, on macOS", async () => {
    await launch();
    electron.app.emit("open-url", { preventDefault: vi.fn() }, LINK);
    await openWindow();
    const opened = vi.fn();
    (await loadPage()).onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("reaches the page once the page listens, on Linux", async () => {
    stubProcess({ argv: ["/usr/bin/roubo", LINK] });
    await launch();
    await openWindow();
    const opened = vi.fn();
    (await loadPage()).onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("reaches the page that listens next, when it arrives while the page loads again", async () => {
    await launch();
    await openWindow();
    (await loadPage()).onDeepLink(vi.fn());
    const roubo = await loadPage();
    electron.app.emit("open-url", { preventDefault: vi.fn() }, LINK);
    const opened = vi.fn();
    roubo.onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("reaches the page that listens next, when it comes from a click on a notification", async () => {
    await launch();
    await openWindow();
    const page = await loadPage();
    page.onDeepLink(vi.fn());
    page.showNotification({ title: "Ready", body: "The bench waits", routeTo: LINK });
    const roubo = await loadPage();
    electron.notifications[0].click?.();
    const opened = vi.fn();
    roubo.onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("waits while the page has stopped listening", async () => {
    await launch();
    await openWindow();
    const roubo = await loadPage();
    const stop = roubo.onDeepLink(vi.fn());
    stop();
    electron.app.emit("open-url", { preventDefault: vi.fn() }, LINK);
    const opened = vi.fn();
    roubo.onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("opens once, also when the page listens again", async () => {
    await launch();
    electron.app.emit("open-url", { preventDefault: vi.fn() }, LINK);
    await openWindow();
    const roubo = await loadPage();
    const first = vi.fn();
    const stop = roubo.onDeepLink(first);
    stop();
    const second = vi.fn();
    roubo.onDeepLink(second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });
});

describe("what the page gets from the desktop app", () => {
  it("knows the version of the app", async () => {
    await launch();
    expect(await (await loadPage()).getAppVersion()).toBe("1.2.3");
  });

  it("opens the page that the user picks in the menu, until it stops listening", async () => {
    await launch();
    await openWindow();
    const roubo = await loadPage();
    const navigate = vi.fn();
    const stop = roubo.onNavigate(navigate);
    const items = electron.setApplicationMenu.mock.calls[0][0].flatMap((menu) => menu.submenu);
    const settings = items.find((item) => item?.label?.startsWith("Settings"));
    settings?.click?.();
    expect(navigate.mock.calls).toEqual([["/settings"]]);
    stop();
    settings?.click?.();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("writes a text to the clipboard, and says when it did not", async () => {
    await launch();
    const roubo = await loadPage();
    expect(await roubo.writeClipboard("npm test")).toBe(true);
    expect(await roubo.writeClipboard("")).toBe(false);
    expect(electron.clipboard.writeText.mock.calls).toEqual([["npm test"]]);
  });

  it("shows a notification that opens its bench on a click", async () => {
    await launch();
    await openWindow();
    const roubo = await loadPage();
    const opened = vi.fn();
    roubo.onDeepLink(opened);
    roubo.showNotification({ title: "Ready", body: "The bench waits", routeTo: LINK });
    expect(electron.notifications).toMatchObject([{ title: "Ready", body: "The bench waits" }]);
    electron.notifications[0].click?.();
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("knows that it runs on macOS, and puts a mark on the dock icon and takes it off", async () => {
    stubProcess({ platform: "darwin" });
    await launch();
    const roubo = await loadPage();
    expect(roubo.platform).toBe("darwin");
    roubo.setBadgeCount(2);
    roubo.setBadgeCount(0);
    expect(electron.app.dock.setBadge.mock.calls).toEqual([["•"], [""]]);
  });

  it("gives the window buttons the colours of the theme on Linux", async () => {
    stubProcess({ platform: "linux" });
    await launch();
    const window = await openWindow();
    (await loadPage()).setTitleBarOverlayTheme("dark");
    expect(window.setTitleBarOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ color: "#0c0a09", symbolColor: "#a8a29e" }),
    );
  });
});
