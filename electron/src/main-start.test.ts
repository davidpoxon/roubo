import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { oneTurn } from "../../server/test/waits.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

// The start of the desktop app, and what its page gets from it. `main.ts` and
// `preload.cts` run together on one fake Electron, whose two sides are joined as
// the real ones are: a message to a page that does not listen yet is lost, and a
// message from a page names that page.

const URL_OF_SERVER = "http://127.0.0.1:4711";
const LINK = "roubo://project/shop/bench/7";

type FakeWindow = ReturnType<typeof fakeElectron>["windows"][number];
type PageApi = NonNullable<Window["roubo"]>;
type Handler = (event: unknown, ...args: unknown[]) => unknown;
type MenuItem = { label?: string; submenu?: MenuItem[]; click?: () => void };

function fakeElectron({ lock = true, packaged = false } = {}) {
  const toMain = new EventEmitter();
  const handlers = new Map<string, Handler>();
  const windows: AppWindow[] = [];
  const answers: Error[] = [];

  class AppWindow extends EventEmitter {
    toPage = new EventEmitter();
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      setWindowOpenHandler: vi.fn(),
      send: (channel: string, ...args: unknown[]) => this.toPage.emit(channel, {}, ...args),
    });
    restore = vi.fn();
    focus = vi.fn();
    isFocused = () => false;
    isMinimized = () => true;
    flashFrame = vi.fn();
    close = () => void this.emit("closed");
    setTitleBarOverlay = vi.fn();
    loadURL = vi.fn((_url: string) => {
      const error = answers.shift();
      return error ? Promise.reject(error) : Promise.resolve();
    });
    constructor(readonly options: { minHeight?: number }) {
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
  const ended = vi.fn();
  const app = Object.assign(new EventEmitter(), {
    isPackaged: packaged,
    isReady: () => false,
    whenReady: () => ready,
    // As in Electron, `will-quit` comes last, and a handler of it can hold the quit.
    quit: vi.fn(() => {
      let held = false;
      app.emit("before-quit", {});
      app.emit("will-quit", { preventDefault: () => (held = true) });
      if (!held) ended();
    }),
    exit: vi.fn(),
    relaunch: vi.fn(),
    requestSingleInstanceLock: () => lock,
    setAsDefaultProtocolClient: vi.fn(),
    getVersion: () => "1.2.3",
    // Only the packaged app writes here, the record of the updater.
    getPath: () => path.join(os.homedir(), "user-data"),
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
  const dialog = { showMessageBox: vi.fn(), showMessageBoxSync: vi.fn(), showErrorBox: vi.fn() };
  const clipboard = { writeText: vi.fn() };
  const setApplicationMenu = vi.fn((_menu: MenuItem[]) => undefined);
  const module = {
    app,
    autoUpdater,
    dialog,
    BrowserWindow: AppWindow,
    clipboard,
    ipcMain: Object.assign(toMain, {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    }),
    Menu: { buildFromTemplate: (template: MenuItem[]) => template, setApplicationMenu },
    Notification: FakeNotification,
    shell: { openExternal: vi.fn() },
  };
  /** What the preload script of a page of `window` imports. */
  const preloadModule = (
    { toPage, webContents: sender }: Pick<AppWindow, "toPage" | "webContents">,
    exposeInMainWorld: (name: string, api: PageApi) => void,
  ) => ({
    contextBridge: { exposeInMainWorld },
    ipcRenderer: Object.assign(toPage, {
      send: (channel: string, ...args: unknown[]) => toMain.emit(channel, { sender }, ...args),
      invoke: async (channel: string, ...args: unknown[]) =>
        handlers.get(channel)?.({ sender }, ...args),
    }),
  });
  return {
    module,
    preloadModule,
    app,
    answers,
    autoUpdater,
    clipboard,
    dialog,
    ended,
    feed,
    notifications,
    setApplicationMenu,
    setReady,
    windows,
  };
}

let electron: ReturnType<typeof fakeElectron>;
const resolveBootstrap = vi.fn();
const shutdown = vi.fn();
const emptyFeed = async (url: string) => {
  const channel = path.basename(url, ".json");
  return Response.json({ feedFormat: 1, channel, head: null, builds: [] });
};
/** The host of the update feed, whose channel has no build unless the test gives it one. */
const fetchFeed = vi.fn(emptyFeed);

/** What the code reads from `process`, with the rest as it is. */
function stubProcess(values: { platform?: NodeJS.Platform; arch?: string; argv?: string[] }) {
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
async function loadPage(window: FakeWindow = electron.windows[0]) {
  window.toPage.removeAllListeners();
  window.webContents.emit("did-navigate");
  const expose = vi.fn((_name: string, _api: PageApi) => undefined);
  vi.resetModules();
  vi.doMock("electron", () => electron.preloadModule(window, expose));
  await import("./preload.cjs");
  return expose.mock.calls[0][1];
}

function pickInMenu(label: string) {
  const items = electron.setApplicationMenu.mock.calls[0][0].flatMap((menu) => menu.submenu);
  items.find((item) => item?.label === label)?.click?.();
}

const openSettings = () => pickInMenu("Settings…");

/** The app is open on its main window, and on a window for each of the benches. */
async function openBenchWindows(...benchIds: number[]) {
  await launch();
  const main = await openWindow();
  const page = await loadPage();
  for (const benchId of benchIds) await page.openBenchWindow("shop", benchId);
  return { main, page, benches: electron.windows.slice(1) };
}

const openLink = (url: string) => electron.app.emit("open-url", { preventDefault: vi.fn() }, url);

beforeEach(() => {
  vi.resetModules();
  vi.doMock("./bootstrap.js", () => ({ resolveBootstrap }));
  resolveBootstrap.mockResolvedValue({ url: URL_OF_SERVER, serverHandle: { shutdown } });
  shutdown.mockResolvedValue(undefined);
  fetchFeed.mockClear();
  vi.stubGlobal("fetch", fetchFeed);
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

  it("keeps the main window and the one of a bench high enough for a terminal", async () => {
    await openBenchWindows(7);
    expect(electron.windows.map(({ options }) => options.minHeight)).toEqual([500, 500]);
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

  it.each([
    ["the last window is closed", () => electron.app.emit("window-all-closed")],
    ["the user picks Quit in the menu", () => electron.app.quit()],
  ])("stops the server one time before it ends, when %s", async (_how, quit) => {
    let serverStopped: () => void = () => undefined;
    shutdown.mockReturnValue(new Promise<void>((resolve) => (serverStopped = resolve)));
    await launch();
    await openWindow();
    quit();
    // The user asks again while the server stops.
    electron.app.quit();
    await oneTurn();
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(electron.ended).not.toHaveBeenCalled();
    serverStopped();
    await vi.waitFor(() => expect(electron.ended).toHaveBeenCalledTimes(1));
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it("gives the server the 15 s that its slowest stop takes, and then ends without it", async () => {
    expectConsole("warn", /^\[roubo\] shutdown timed out/);
    shutdown.mockReturnValue(new Promise(() => undefined));
    await launch();
    await openWindow();
    vi.useFakeTimers();
    electron.app.quit();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(electron.ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(electron.ended).toHaveBeenCalledTimes(1);
  });

  it("ends at once when a development run quits, which has no server of its own", async () => {
    resolveBootstrap.mockResolvedValue({ url: URL_OF_SERVER, serverHandle: null });
    await launch();
    await openWindow();
    electron.app.quit();
    expect(electron.ended).toHaveBeenCalledTimes(1);
  });
});

describe("a new release (HR-FR-018)", () => {
  const MINUTE = 60_000;
  const log = path.join(os.homedir(), ".roubo", "logs", "updates.log");
  const running = { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" };
  const offered = {
    version: "0.6.2",
    kind: "stable",
    buildDate: "2026-12-29T09:00:00Z",
    url: "https://example.com/0.6.2.zip",
    size: 1024,
    sha256: "a".repeat(64),
    stateFormat: 1,
  };
  const refuse = () => Promise.reject(new TypeError("connect failed"));

  beforeEach(() => {
    fs.rmSync(log, { force: true });
    // A release puts the build record into the app, so this checkout has none.
    vi.doMock("./update-store.js", async (importOriginal) => ({
      ...(await importOriginal<object>()),
      readRunningBuild: () => running,
    }));
    fetchFeed.mockImplementation(async () =>
      Response.json({ feedFormat: 1, channel: "stable", head: "0.6.2", builds: [offered] }),
    );
  });

  afterEach(() => {
    vi.doUnmock("./update-store.js");
    fetchFeed.mockImplementation(emptyFeed);
  });

  /** The packaged app is open on a clock that the test moves, and 0.6.2 has downloaded. */
  async function openWithReadyBuild() {
    vi.useFakeTimers();
    stubProcess({ platform: "darwin", arch: "arm64" });
    await launch({ packaged: true });
    electron.feed.release = "0.6.2";
    await openWindow();
    const { updates } = await loadPage();
    const phase = async () => (await updates.getState()).phase;
    await vi.waitFor(async () => expect(await phase()).toBe("ready"));
    return { updates, phase };
  }

  function expectNoDialog() {
    for (const show of Object.values(electron.dialog)) expect(show).not.toHaveBeenCalled();
  }

  it("PU-TC-012 opens no dialog for a check, a download or a check that fails", async () => {
    const { updates, phase } = await openWithReadyBuild();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(fetchFeed).toHaveBeenCalledTimes(2);
    expect(await phase()).toBe("ready");
    expectNoDialog();
    fetchFeed.mockImplementation(refuse);
    await updates.check();
    expect(await phase()).toBe("failed");
    expectNoDialog();
  });

  it("HR-TC-043 does not relaunch in the hour after the download, while the user does nothing", async () => {
    await openWithReadyBuild();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    const { app, autoUpdater } = electron;
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(app.relaunch).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();
    expect(app.exit).not.toHaveBeenCalled();
    expect(shutdown).not.toHaveBeenCalled();
  });

  it("installs at Apply now, after the server stopped, and logs each step", async () => {
    const { updates } = await openWithReadyBuild();
    await updates.applyNow();
    // A check could replace the ready build, so none starts while the server stops.
    await updates.check();
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    const { app, autoUpdater } = electron;
    await vi.waitFor(() => expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1));
    expect(shutdown).toHaveBeenCalledTimes(1);
    const lines = fs.readFileSync(log, "utf-8").trim().split("\n");
    const steps = lines.map((line) => JSON.parse(line) as { event: string; version?: string });
    expect(steps.slice(2)).toMatchObject([
      { event: "download", version: "0.6.2" },
      { event: "ready", version: "0.6.2" },
      { event: "apply", version: "0.6.2" },
    ]);

    // The install fails, so Roubo ends without it.
    expectConsole("error", /the update did not install/);
    expect(electron.ended).not.toHaveBeenCalled();
    autoUpdater.emit("error", new Error("no space"));
    expect(app.quit).toHaveBeenCalledTimes(2);
    expect(electron.ended).toHaveBeenCalledTimes(1);
  });
});

describe("Check for Updates in the menu", () => {
  const STABLE_URL = "https://updates.roubo.dev/v1/stable.json";

  it("PU-TC-011 opens the update page in the main window, which has the focus, and starts one check", async () => {
    stubProcess({ platform: "darwin", arch: "arm64" });
    await launch({ packaged: true });
    const window = await openWindow();
    window.isFocused = () => true;
    const page = await loadPage();
    const navigate = vi.fn();
    page.onNavigate(navigate);
    // The check of the start has ended, so the next one makes a request of its own.
    await vi.waitFor(async () => expect((await page.updates.getState()).phase).toBe("current"));
    expect(fetchFeed.mock.calls.map(([url]) => url)).toEqual([STABLE_URL]);

    const phases: string[] = [];
    page.updates.onState(({ phase }) => phases.push(phase));
    pickInMenu("Check for Updates…");
    await vi.waitFor(() => expect(phases).toEqual(["checking", "current"]));
    expect(navigate.mock.calls).toEqual([["/updates"]]);
    expect(fetchFeed.mock.calls.map(([url]) => url)).toEqual([STABLE_URL, STABLE_URL]);
  });
});

describe("the files of the updater", () => {
  it("are updates.log in the state folder and updates.json in the data folder of the app", async () => {
    stubProcess({ platform: "darwin", arch: "arm64" });
    const log = path.join(os.homedir(), ".roubo", "logs", "updates.log");
    const record = path.join(os.homedir(), "user-data", "updates.json");
    for (const file of [log, record]) fs.rmSync(file, { force: true });
    await launch({ packaged: true });
    await openWindow();
    const events = () => fs.readFileSync(log, "utf-8").match(/"event":"[a-z-]+"/g);
    await vi.waitFor(() => expect(events()).toEqual(['"event":"check"', '"event":"check-result"']));
    expect(fs.existsSync(record)).toBe(true);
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
    openLink(LINK);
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
    openLink(LINK);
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
    openLink(LINK);
    const opened = vi.fn();
    roubo.onDeepLink(opened);
    expect(opened.mock.calls).toEqual([[LINK]]);
  });

  it("opens once, also when the page listens again", async () => {
    await launch();
    openLink(LINK);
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

describe("a link with more than one window open", () => {
  const link = (benchId: number) => `roubo://project/shop/bench/${benchId}`;

  it("MBI-TC-003 opens a link or a notification in the window that shows the bench, else in the main one", async () => {
    const { main, page, benches } = await openBenchWindows(7);
    const [popped] = benches;
    const [inMain, inPopped] = [vi.fn(), vi.fn()];
    page.onDeepLink(inMain);
    const poppedPage = await loadPage(popped);
    poppedPage.onDeepLink(inPopped);

    openLink(link(7));
    expect(inPopped.mock.calls).toEqual([[link(7)]]);
    expect(popped.focus).toHaveBeenCalledTimes(1);
    expect(inMain).not.toHaveBeenCalled();
    expect(main.focus).not.toHaveBeenCalled();

    for (const benchId of [7, 8]) {
      poppedPage.showNotification({ title: "Ready", body: "It waits", routeTo: link(benchId) });
    }
    const [ofPopped, ofOther] = electron.notifications;
    ofPopped.click?.();
    expect(inPopped).toHaveBeenCalledTimes(2);
    expect(main.focus).not.toHaveBeenCalled();
    ofOther.click?.();
    expect(inMain.mock.calls).toEqual([[link(8)]]);
    expect(main.focus).toHaveBeenCalledTimes(1);

    main.close();
    ofOther.click?.();
    expect(electron.windows).toHaveLength(3);
    const inReopened = vi.fn();
    (await loadPage(electron.windows[2])).onDeepLink(inReopened);
    expect(inReopened.mock.calls).toEqual([[link(8)]]);
    expect(inPopped).toHaveBeenCalledTimes(2);
  });

  it("keeps a link for the window of the bench until its page listens, and the page that the menu opens in the main one", async () => {
    const { main, page, benches } = await openBenchWindows(7);
    openSettings();
    main.focus.mockClear();
    openLink(link(7));
    expect(benches[0].focus).toHaveBeenCalledTimes(1);
    const [navigate, inMain, inPopped] = [vi.fn(), vi.fn(), vi.fn()];
    page.onDeepLink(inMain);
    page.onNavigate(navigate);
    (await loadPage(benches[0])).onDeepLink(inPopped);
    expect(inPopped.mock.calls).toEqual([[link(7)]]);
    expect(navigate.mock.calls).toEqual([["/settings"]]);
    expect(inMain).not.toHaveBeenCalled();
    expect(main.focus).not.toHaveBeenCalled();
  });

  it("drops a link that waits for the main window when the user closes that window", async () => {
    const { main, benches } = await openBenchWindows(7);
    openLink(link(8));
    main.close();
    electron.app.emit("second-instance", {}, ["/usr/bin/roubo"]);
    const inReopened = vi.fn();
    (await loadPage(electron.windows[2])).onDeepLink(inReopened);
    expect(inReopened).not.toHaveBeenCalled();
    expect(benches[0].focus).not.toHaveBeenCalled();
  });

  it("keeps a link and a page of the menu when a page of a closed window says late that it listens", async () => {
    const { benches } = await openBenchWindows(7);
    const late = await loadPage(benches[0]);
    benches[0].close();
    const page = await loadPage();
    late.onDeepLink(vi.fn());
    openLink(link(8));
    const inMain = vi.fn();
    page.onDeepLink(inMain);
    expect(inMain.mock.calls).toEqual([[link(8)]]);

    const reloaded = await loadPage();
    late.onNavigate(vi.fn());
    openSettings();
    const navigate = vi.fn();
    reloaded.onNavigate(navigate);
    expect(navigate.mock.calls).toEqual([["/settings"]]);
  });

  it("brings the main window to the front for a notification whose link it does not know", async () => {
    const { main, page } = await openBenchWindows();
    page.showNotification({ title: "Ready", body: "It waits", routeTo: "roubo://oauth/github" });
    electron.notifications[0].click?.();
    expect(main.focus).toHaveBeenCalledTimes(1);
  });
});

describe("MBI-TC-006 a notification with more than one window open", () => {
  /** Each window gets the notification from the server, and then counts the benches. */
  async function raiseInEachWindow() {
    const { main, benches } = await openBenchWindows(7, 8);
    const pages: PageApi[] = [];
    for (const window of electron.windows) pages.push(await loadPage(window));
    const raise = (id: string, count: number) => {
      for (const page of pages) page.showNotification({ id, title: "Ready", body: "It waits" });
      for (const page of pages) page.setBadgeCount(count);
    };
    raise("n1", 1);
    return { main, benches, raise };
  }

  it("shows one notification and asks for attention one time on Linux", async () => {
    stubProcess({ platform: "linux" });
    const { main, benches } = await raiseInEachWindow();
    expect(electron.notifications).toHaveLength(1);
    expect(main.flashFrame.mock.calls).toEqual([[true]]);
    for (const bench of benches) expect(bench.flashFrame).not.toHaveBeenCalled();
  });

  it("asks for attention again on Linux after the user came to the window or left it", async () => {
    stubProcess({ platform: "linux" });
    const { main, raise } = await raiseInEachWindow();
    main.emit("focus");
    raise("n2", 2);
    expect(main.flashFrame).toHaveBeenCalledTimes(2);
    main.emit("blur");
    raise("n3", 3);
    expect(main.flashFrame).toHaveBeenCalledTimes(3);
  });

  it("does not ask for attention again on Linux when a new window counts what waits already", async () => {
    stubProcess({ platform: "linux" });
    const { main, raise } = await raiseInEachWindow();
    // The user comes to the main window, and pops out a bench.
    main.emit("focus");
    await (await loadPage()).openBenchWindow("shop", 9);
    main.emit("blur");
    const popped = await loadPage(electron.windows.at(-1));
    popped.setBadgeCount(1);
    expect(main.flashFrame.mock.calls).toEqual([[true]]);
    raise("n2", 2);
    expect(main.flashFrame.mock.calls).toEqual([[true], [true]]);
  });

  it("shows one notification and one mark on the dock icon on macOS", async () => {
    stubProcess({ platform: "darwin" });
    const { main } = await raiseInEachWindow();
    expect(electron.notifications).toHaveLength(1);
    // The mark has no number, so the count of each window sets the same one again.
    expect(new Set(electron.app.dock.setBadge.mock.calls.flat())).toEqual(new Set(["•"]));
    expect(main.flashFrame).not.toHaveBeenCalled();
  });
});

describe("what the page gets from the desktop app", () => {
  it("knows the version of the app", async () => {
    await launch();
    await openWindow();
    expect(await (await loadPage()).getAppVersion()).toBe("1.2.3");
  });

  it("opens the page that the user picks in the menu, until it stops listening", async () => {
    await launch();
    await openWindow();
    const roubo = await loadPage();
    const navigate = vi.fn();
    const stop = roubo.onNavigate(navigate);
    openSettings();
    expect(navigate.mock.calls).toEqual([["/settings"]]);
    stop();
    openSettings();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("writes a text to the clipboard, and says when it did not", async () => {
    await launch();
    await openWindow();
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
    await openWindow();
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
