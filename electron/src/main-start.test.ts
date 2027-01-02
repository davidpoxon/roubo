import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { within } from "@testing-library/dom";
import { userEvent } from "@testing-library/user-event";
// @ts-expect-error jsdom has no types in this repository.
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { oneTurn } from "../../server/test/waits.js";
import * as runner from "../../shared/state-runner.js";
import type { Step } from "../../shared/state-steps/registry.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";
import type { RecoveryBridge } from "./recovery-window.js";

// The start of the desktop app, and what its page gets from it. `main.ts` and
// `preload.cts` run together on one fake Electron, whose two sides are joined as
// the real ones are: a message to a page that does not listen yet is lost, and a
// message from a page names that page.

const URL_OF_SERVER = "http://127.0.0.1:4711";
const LINK = "roubo://project/shop/bench/7";

type FakeWindow = ReturnType<typeof fakeElectron>["windows"][number];
type PageApi = NonNullable<Window["roubo"]>;
type Handler = (event: unknown, ...args: unknown[]) => unknown;
type StateFormat = { format: number };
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
    loadFile = vi.fn((_file: string) => Promise.resolve());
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
    session: { fromPartition },
    shell: { openExternal: vi.fn() },
  };
  /** What the preload script of a page of `window` imports. */
  const preloadModule = (
    { toPage, webContents: sender }: Pick<AppWindow, "toPage" | "webContents">,
    exposeInMainWorld: (name: string, api: never) => void,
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
const loadStateRunner = vi.fn();
const shutdown = vi.fn();
const emptyFeed = async (url: string) => {
  const channel = path.basename(url, ".json");
  return Response.json({ feedFormat: 1, channel, head: null, builds: [] });
};
/** The host of the update feed, whose channel has no build unless the test gives it one. */
const fetchFeed = vi.fn(emptyFeed);
const setUserAgent = vi.fn();
const fromPartition = vi.fn((_name: string) => ({ setUserAgent, fetch: fetchFeed }));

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
  vi.doMock("./bootstrap.js", () => ({ loadStateRunner, resolveBootstrap }));
  loadStateRunner.mockResolvedValue(runner);
  resolveBootstrap.mockClear();
  resolveBootstrap.mockResolvedValue({ url: URL_OF_SERVER, serverHandle: { shutdown } });
  shutdown.mockResolvedValue(undefined);
  fetchFeed.mockClear();
  allowConsole("log", /^\[roubo\] (loading http|shutting down server)/);
  allowConsole("info", /^\{"event":"window-(open|close)"/);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The build that the feed offers to a running 0.6.1. */
const offered = {
  version: "0.6.2",
  kind: "stable",
  buildDate: "2026-12-29T09:00:00Z",
  url: "https://example.com/0.6.2.zip",
  size: 1024,
  sha256: "a".repeat(64),
  stateFormat: runner.HEAD_FORMAT,
};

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

  describe("with an earlier release as the target", () => {
    const state = path.join(os.homedir(), ".roubo");
    const format = path.join(state, "state-format.json");
    const readFormat = () => (JSON.parse(fs.readFileSync(format, "utf-8")) as StateFormat).format;
    const returnLines = () =>
      fs
        .readFileSync(log, "utf-8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { event: string })
        .filter(({ event }) => event === "step" || event === "return");

    beforeEach(() => {
      fs.mkdirSync(state, { recursive: true });
      fs.writeFileSync(path.join(state, "settings.json"), "{}");
      const writtenBy = { version: "0.6.1" };
      const record = { recordFormat: 1, format: runner.HEAD_FORMAT, writtenBy };
      fs.writeFileSync(format, JSON.stringify(record));
      stubProcess({ platform: "darwin", arch: "arm64" });
    });

    afterEach(() => fs.rmSync(state, { recursive: true, force: true }));

    /** 0.6.0, with this format of its state, is ready as a return. */
    async function openWithReadyReturn(stateFormat: number) {
      const earlier = {
        ...offered,
        version: "0.6.0",
        buildDate: "2026-12-07T09:00:00Z",
        stateFormat,
      };
      fetchFeed.mockImplementation(async () =>
        Response.json({ feedFormat: 1, channel: "stable", head: "0.6.0", builds: [earlier] }),
      );
      await launch({ packaged: true });
      electron.feed.release = "0.6.0";
      await openWindow();
      const { updates } = await loadPage();
      await vi.waitFor(async () => expect((await updates.getState()).targets).toHaveLength(1));
      await updates.chooseTarget("0.6.0");
      return updates;
    }

    it("runs the down steps on the state before the install", async () => {
      const target = runner.HEAD_FORMAT - 1;
      const updates = await openWithReadyReturn(target);
      const { autoUpdater } = electron;
      autoUpdater.quitAndInstall.mockImplementation(() => expect(readFormat()).toBe(target));
      await updates.applyNow();
      await vi.waitFor(() => expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1));
      expect(returnLines()).toMatchObject([
        { event: "step", kind: "down", step: String(runner.HEAD_FORMAT), result: "done" },
        { event: "return", version: "0.6.0", result: "install" },
      ]);
    });

    it("installs a release that knows more steps than this build, and runs none", async () => {
      const updates = await openWithReadyReturn(runner.HEAD_FORMAT + 1);
      await updates.applyNow();
      await vi.waitFor(() => expect(electron.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1));
      expect(readFormat()).toBe(runner.HEAD_FORMAT);
      expect(returnLines()).toMatchObject([{ event: "return", result: "install" }]);
    });
  });
});

describe("a start on state that Roubo cannot use", () => {
  const PAGE = path.join(import.meta.dirname, "recovery", "recovery.html");
  const STATE = path.join(os.homedir(), ".roubo");
  const USER_DATA = path.join(os.homedir(), "user-data");
  const RECORD = path.join(USER_DATA, "updates.json");
  const COVERED = ["projects.json", "settings.json", "state.json"];
  let running = { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" };
  let opened: runner.OpenStateResult[] = [];

  const readJson = (file: string) =>
    JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
  const digests = () =>
    COVERED.map((file) =>
      createHash("sha256")
        .update(fs.readFileSync(path.join(STATE, file)))
        .digest("hex"),
    );

  /** Steps up to `head`. The one that fails changes the state before the last one is due. */
  function useSteps(head: number, failing?: number) {
    const steps = Array.from({ length: head }, (_, index): Step => {
      const to = index + 1;
      return {
        to,
        title: "layout of the bench windows",
        root: "roubo",
        touches: ["settings.json"],
        up: () => {
          if (to === failing) throw new Error("The layout has no windows");
          return new Map([["settings.json", { step: to }]]);
        },
        oneWay: "A step of the test.",
      };
    });
    loadStateRunner.mockResolvedValue({
      ...runner,
      openState: (input: Parameters<typeof runner.openState>[0]) => {
        const result = runner.openState({ ...input, steps });
        opened.push(result);
        return result;
      },
    });
  }

  function putState(format: number, version: string) {
    for (const file of COVERED) fs.writeFileSync(path.join(STATE, file), `{ "file": "${file}" }`);
    const record = { recordFormat: 1, format, writtenBy: { version } };
    fs.writeFileSync(path.join(STATE, "state-format.json"), JSON.stringify(record));
  }

  beforeEach(() => {
    for (const folder of [STATE, USER_DATA]) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder);
    }
    running = { ...running, version: "0.6.1" };
    opened = [];
    // The build before this one was 0.6.0.
    fs.writeFileSync(
      RECORD,
      JSON.stringify({
        recordFormat: 1,
        runningBuild: running,
        previousBuild: { version: "0.6.0" },
      }),
    );
    vi.doMock("./update-store.js", async (importOriginal) => ({
      ...(await importOriginal<object>()),
      readRunningBuild: () => running,
    }));
    stubProcess({ platform: "darwin", arch: "arm64" });
  });

  afterEach(() => {
    vi.doUnmock("./update-store.js");
    for (const folder of [STATE, USER_DATA]) fs.rmSync(folder, { recursive: true, force: true });
  });

  async function openRecovery() {
    await launch({ packaged: true });
    return showRecovery();
  }

  /** One window opens: the recovery window with its real page. */
  async function showRecovery() {
    const window = await openWindow();
    expect(window.loadURL).not.toHaveBeenCalled();
    expect(window.loadFile.mock.calls[0][0]).toMatch(/recovery\/recovery\.html$/);
    const expose = vi.fn((_name: string, _api: RecoveryBridge) => undefined);
    vi.resetModules();
    vi.doMock("electron", () => electron.preloadModule(window, expose));
    await import("./recovery-preload.cjs");
    const [name, bridge] = expose.mock.calls[0];
    expect(name).toBe("rouboRecovery");
    const { openRecoveryPage } = await import("./recovery/recovery-page.js");
    const document = new JSDOM(fs.readFileSync(PAGE, "utf-8")).window.document as Document;
    const tryAgain = vi.spyOn(bridge, "tryAgain");
    await vi.waitFor(async () =>
      expect((await bridge.getState())?.update?.phase).not.toBe("checking"),
    );
    await openRecoveryPage(document, bridge);
    return {
      window,
      bridge,
      tryAgain,
      page: within(document.body),
      user: userEvent.setup({ document }),
    };
  }

  type RecoveryPage = Awaited<ReturnType<typeof openRecovery>>["page"];

  function expectButtons(page: RecoveryPage, ...names: string[]) {
    expect(page.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(names);
    expect(page.getByText("~/.roubo/logs/updates.log")).toBeTruthy();
  }

  it("PU-TC-054 puts the copy back after a failed step, and offers the build before", async () => {
    useSteps(5, 5);
    putState(3, "0.6.0");
    const before = digests();
    const { page } = await openRecovery();

    expect(opened).toEqual([
      {
        status: "failed",
        step: 5,
        title: "layout of the bench windows",
        reason: "The layout has no windows",
      },
    ]);
    expect(digests()).toEqual(before);
    expect(readJson(path.join(STATE, "state-format.json"))).toMatchObject({ format: 3 });
    expect(resolveBootstrap).not.toHaveBeenCalled();
    expect(page.getByRole("heading", { name: "Roubo could not update your state" })).toBeTruthy();
    expect(within(page.getByRole("alert")).getByText("The layout has no windows")).toBeTruthy();
    expect(page.getByText("Step 5 failed: layout of the bench windows")).toBeTruthy();
    expect(page.getByText("Roubo put your state back as it was.")).toBeTruthy();
    expectButtons(page, "Quit", "Try again", "Return to 0.6.0");
  });

  it("PU-TC-055 does not start on state of a newer format, and does not change it", async () => {
    running = { ...running, version: "0.5.2" };
    useSteps(5);
    putState(7, "0.6.1");
    const builds = [{ ...offered, version: "0.6.1", stateFormat: 7 }];
    fetchFeed.mockImplementationOnce(async () =>
      Response.json({ feedFormat: 1, channel: "stable", head: "0.6.1", builds }),
    );
    const before = digests();
    const { page } = await openRecovery();

    expect(opened).toEqual([{ status: "newer", found: 7, writtenBy: { version: "0.6.1" } }]);
    expect(digests()).toEqual(before);
    expect(fs.existsSync(path.join(STATE, "state-copy"))).toBe(false);
    expect(resolveBootstrap).not.toHaveBeenCalled();
    expect(page.getByRole("heading", { name: "This build cannot read your state" })).toBeTruthy();
    const text = "Your state is from Roubo 0.6.1. This is Roubo 0.5.2. Roubo changed nothing.";
    expect(page.getByText((_text, element) => element?.textContent === text)).toBeTruthy();
    expectButtons(page, "Quit", "Install 0.6.1");
  });

  it("PU-TC-063 shows why the server did not start in a new process, until a try succeeds", async () => {
    expectConsole("error", "[roubo] the server did not start: Error: listen EADDRINUSE");
    resolveBootstrap.mockRejectedValue(new Error("listen EADDRINUSE 127.0.0.1:3334"));
    await launch({ packaged: true });
    electron.setReady();
    await vi.waitFor(() => expect(electron.ended).toHaveBeenCalled());
    expect(electron.app.relaunch).toHaveBeenCalledTimes(1);
    expect(electron.windows).toEqual([]);
    expect(readJson(RECORD).startFailure).toMatchObject({ version: "0.6.1" });
    const log = fs.readFileSync(path.join(STATE, "logs", "updates.log"), "utf-8");
    expect(log).toContain("Error: listen EADDRINUSE 127.0.0.1:3334");

    // The process that Electron starts next.
    vi.resetModules();
    resolveBootstrap.mockClear();
    const { window, page, user, tryAgain } = await openRecovery();
    expect(resolveBootstrap).not.toHaveBeenCalled();
    expect(page.getByRole("heading", { name: "Roubo could not start" })).toBeTruthy();
    const callout = within(page.getByRole("alert"));
    expect(callout.getByText("The server of Roubo did not start")).toBeTruthy();
    expect(callout.getByText("Error: listen EADDRINUSE 127.0.0.1:3334")).toBeTruthy();
    expectButtons(page, "Quit", "Return to 0.6.0", "Try again");
    expect(electron.windows).toEqual([window]);

    const closed = vi.fn();
    window.on("closed", closed);
    resolveBootstrap.mockResolvedValue({ url: URL_OF_SERVER, serverHandle: { shutdown } });
    await user.click(page.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(tryAgain).toHaveBeenCalledTimes(1);
    expect(electron.windows).toHaveLength(2);
    expect(electron.windows[1].loadURL.mock.calls).toEqual([[URL_OF_SERVER]]);
    expect(readJson(RECORD)).not.toHaveProperty("startFailure");
  });

  it("lets the install of a ready build start Roubo again after a try that fails", async () => {
    const record = { ...readJson(RECORD), startFailure: { version: "0.6.1", message: "Error" } };
    fs.writeFileSync(RECORD, JSON.stringify(record));
    fetchFeed.mockImplementationOnce(async () =>
      Response.json({ feedFormat: 1, channel: "stable", head: "0.6.2", builds: [offered] }),
    );
    await launch({ packaged: true });
    electron.feed.release = "0.6.2";
    const { bridge } = await showRecovery();
    await vi.waitFor(() => expect(readJson(RECORD).ready).toBeDefined());

    expectConsole("error", "[roubo] the server did not start: Error: no port");
    resolveBootstrap.mockRejectedValue(new Error("no port"));
    await bridge.tryAgain();
    await vi.waitFor(() => expect(electron.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1));
    expect(electron.app.relaunch).not.toHaveBeenCalled();
  });

  describe("with a return that the recovery window made ready", () => {
    const cancel = vi.fn(async () => true);
    const readLog = () => fs.readFileSync(path.join(STATE, "logs", "updates.log"), "utf-8");

    beforeEach(() => {
      cancel.mockClear();
      shutdown.mockClear();
      // The real one opens a socket, and `cancel-responder.int.test.ts` has its tests.
      vi.doMock("./cancel-responder.js", () => ({
        CancelResponder: class {
          cancel = cancel;
        },
      }));
    });

    afterEach(() => {
      vi.doUnmock("./cancel-responder.js");
      fetchFeed.mockImplementation(emptyFeed);
    });

    async function openWithReadyReturn() {
      putState(runner.HEAD_FORMAT, "0.6.1");
      const record = { ...readJson(RECORD), startFailure: { version: "0.6.1", message: "Error" } };
      fs.writeFileSync(RECORD, JSON.stringify(record));
      const buildDate = "2026-12-07T09:00:00Z";
      const stateFormat = runner.HEAD_FORMAT - 1;
      const builds = [{ ...offered, version: "0.6.0", buildDate, stateFormat }];
      fetchFeed.mockImplementation(async () =>
        Response.json({ feedFormat: 1, channel: "stable", head: "0.6.0", builds }),
      );
      await launch({ packaged: true });
      electron.feed.release = "0.6.0";
      const { bridge } = await showRecovery();
      await bridge.chooseTarget("0.6.0");
      await vi.waitFor(() => expect(readJson(RECORD).ready).toBeDefined());
      return bridge;
    }

    it("waits at a quit for the server that starts, and stops it before the down steps", async () => {
      const bridge = await openWithReadyReturn();
      let setStarted: (started: object) => void = () => undefined;
      resolveBootstrap.mockReturnValue(new Promise((resolve) => (setStarted = resolve)));
      shutdown.mockImplementation(async () => expect(readLog()).not.toContain('"event":"step"'));
      const tried = bridge.tryAgain();
      await vi.waitFor(() => expect(resolveBootstrap).toHaveBeenCalled());
      electron.app.quit();
      await oneTurn();
      expect(readLog()).not.toContain('"event":"step"');

      setStarted({ url: URL_OF_SERVER, serverHandle: { shutdown } });
      await tried;
      const { quitAndInstall } = electron.autoUpdater;
      await vi.waitFor(() => expect(quitAndInstall).toHaveBeenCalledTimes(1));
      expect(shutdown).toHaveBeenCalledTimes(1);
      expect(readLog()).toContain('"event":"step"');
      expect(electron.windows).toHaveLength(1);
    });

    it("cancels the return when the server does not start, because a part of it can still run", async () => {
      expectConsole("error", "[roubo] the server did not start: Error: no port");
      expectConsole("error", /^\[roubo\] shutdown failed/);
      const bridge = await openWithReadyReturn();
      resolveBootstrap.mockRejectedValue(new Error("no port"));
      await bridge.tryAgain();
      await vi.waitFor(() => expect(electron.ended).toHaveBeenCalledTimes(1));
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(electron.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(electron.app.relaunch).toHaveBeenCalledTimes(1);
      expect(readLog()).not.toContain('"event":"step"');
      expect(readJson(path.join(STATE, "state-format.json")).format).toBe(runner.HEAD_FORMAT);
    });
  });

  it("deletes the safety copy only after the main window loaded", async () => {
    const copy = path.join(STATE, "state-copy");
    useSteps(5);
    putState(3, "0.6.0");
    expectConsole("error", "[roubo] page not loaded: Error: refused");
    await launch({ packaged: true });
    electron.answers.push(new Error("refused"));
    await openWindow();
    await oneTurn();
    expect(fs.existsSync(copy)).toBe(true);

    vi.resetModules();
    await launch({ packaged: true });
    await openWindow();
    await vi.waitFor(() => expect(fs.existsSync(copy)).toBe(false));
  });

  it("brings the recovery window to the front at a second start of Roubo", async () => {
    useSteps(5);
    putState(7, "0.7.0");
    const { window } = await openRecovery();
    electron.app.emit("second-instance", {}, ["/usr/bin/roubo", LINK]);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(electron.windows).toHaveLength(1);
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
    // A user agent of Electron names the version and the system, and a saved session the user.
    expect(setUserAgent).toHaveBeenCalledWith("Roubo", "en");
    expect(fromPartition.mock.lastCall?.[0]).not.toMatch(/^persist:/);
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
