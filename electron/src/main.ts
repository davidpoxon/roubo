import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  ipcMain,
  Notification,
  screen,
  session,
  shell,
} from "electron";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AttentionGate, type AttentionRequest } from "./attention-gate.js";
import {
  type BootstrapResult,
  loadStateRunner,
  resolveBootstrap,
  type ServerHandleLike,
} from "./bootstrap.js";
import { deepLinkWindow } from "./deep-link-routing.js";
import { LayoutFileStore } from "./layout-file-store.js";
import { installApplicationMenu } from "./menu.js";
import { RecoveryWindow, registerRecoveryIpc } from "./recovery-window.js";
import { QuitPipeline } from "./shutdown.js";
import { StartGate } from "./start-gate.js";
import { UPDATE_LOG_FILENAME, UpdateEventLog } from "./update-event-log.js";
import { readRunningBuild, UpdateStore } from "./update-store.js";
import { UpdaterController } from "./updater-controller.js";
import { registerUpdatesIpc, UPDATES_STATE_CHANNEL } from "./updates-ipc.js";
import { admitWindow, countForCap, WINDOW_CAP } from "./window-cap.js";
import {
  benchWindowKey,
  benchWindowUrl,
  facetWindowKey,
  isBenchKey,
  MAIN_WINDOW_KEY,
  WINDOW_KEY_ARGUMENT,
  type WindowKey,
  WindowRegistry,
} from "./window-registry.js";
import { onScreen, restoreBenchWindows } from "./window-restore.js";

export function windowOpenHandler({ url }: { url: string }): {
  action: "deny";
} {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      void shell.openExternal(url);
    }
  } catch {
    // malformed URL — deny silently
  }
  return { action: "deny" };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Must be .cjs — Electron requires ESM preloads to use .mjs + sandbox:false.
// Compiling preload.cts emits preload.cjs (CommonJS), which works with default sandbox:true.
export const PRELOAD_FILENAME = "preload.cjs";

const isDevelopmentRun = process.env.ROUBO_DEV === "1";

// A development run keeps its own folder, so it shares no layout, no storage and no
// single-instance lock with an installed Roubo. Do this before the lock is asked for.
if (isDevelopmentRun) {
  app.setPath("userData", `${app.getPath("userData")}-dev`);
}

// How long a quit waits for the server. It stops the plugins and then the components, and
// each one that does not end by itself gets SIGKILL after 5 s. The container of a plugin
// adds up to 5 s. With a limit below these 15 s, a component can outlive Roubo.
const SERVER_STOP_LIMIT_MS = 20_000;

let serverHandle: ServerHandleLike | null = null;
/** The start of a server that has given no handle yet, or that failed. */
let serverStart: Promise<BootstrapResult> | null = null;
// The address of the page, from the start of the server until Roubo quits.
let currentUrl: string | null = null;
// The page of a new window asks for the windows as it loads, so only the others are told.
const registry = new WindowRegistry((changed) => {
  broadcast("windows-changed", { keys: registry.keys() }, changed);
});
const layoutStore = new LayoutFileStore(() => app.getPath("userData"));
// The windows that are about to close. Each stays in the registry until its page has unloaded.
const closingWindows = new WeakSet<BrowserWindow>();
// The windows whose page listens for deep links. Electron keeps no message for a page that
// does not listen yet, so a link that is sent before that is lost (#1981).
const linkListeners = new Set<WindowKey>();
// The last link that waits for the page of a window. It takes the place of earlier ones.
const pendingLinks = new Map<WindowKey, string>();
// The same for the page that the user picks in the menu, which opens in the main window.
let menuListens = false;
let pendingMenuPath: string | null = null;
// The same for the session that a window must show: the windows whose page listens for
// it, and the last session that waits for the page of a window.
const focusListeners = new Set<WindowKey>();
const pendingFocus = new Map<WindowKey, RouboSessionRef>();

/** Send a message to the page of each window but `except`. */
function broadcast(channel: string, value: unknown, except?: BrowserWindow | null): void {
  for (const win of registry.windows()) {
    if (win !== except && !win.webContents.isDestroyed()) win.webContents.send(channel, value);
  }
}

/** Make `w` the main window. */
export function setWin(w: BrowserWindow | null): void {
  if (w) registry.add(MAIN_WINDOW_KEY, w);
  else registry.remove(MAIN_WINDOW_KEY);
}

/** Hold an open window under `key`, and keep its bounds in the layout file. */
export function trackWindow(key: WindowKey, w: BrowserWindow): void {
  registry.add(key, w);
  // The normal bounds: a window that is maximized or minimized keeps the ones before it.
  const keepBounds = (): void => layoutStore.setBounds(key, w.getNormalBounds());
  // A window that never moves has an entry too, from its first page on.
  w.webContents.on("did-finish-load", keepBounds);
  w.on("move", keepBounds);
  w.on("resize", keepBounds);
  // The user came to the window or left it, so the next event can flash it again.
  const endFlash = (): void => {
    if (flashingWindow === w) flashingWindow = null;
  };
  w.on("focus", endFlash);
  w.on("blur", endFlash);
  w.on("close", () => closingWindows.add(w));
  w.on("closed", () => {
    registry.remove(key, w);
    // Roubo quits after its last window, and a quit leaves the layout as it is.
    if (registry.keys().length === 0) layoutStore.pause();
    else layoutStore.removeWindow(key);
  });
}

// The state folder of the app that has a server of its own.
const STATE_FOLDER = path.join(os.homedir(), ".roubo");
const updateLog = new UpdateEventLog(path.join(STATE_FOLDER, "logs"));
const updateStore = new UpdateStore(() => app.getPath("userData"));
const stateRoots = () => ({ roubo: STATE_FOLDER, userData: app.getPath("userData") });
const runningBuild = readRunningBuild(path.join(__dirname, "..", "resources"), app.getVersion());

/** The steps of the state, for the start of Roubo and for a return to an older build. */
const loadRunner = () =>
  loadStateRunner({
    env: process.env,
    importRunner: () => import(builtServerFile("state-runner.js")),
  });

/**
 * Ask the feed host through the proxy of the system, and with the certificates of its
 * keychain, which the `fetch` of Node uses neither of. The session of the windows would name
 * the version of Roubo, the system and the language of the user in each request, also to the
 * proxy. So the updater has a session of its own, which keeps nothing on disk. It has no
 * cache, because GitHub Pages lets a cache keep an old feed.
 */
function fetchFeed(url: string, init: RequestInit): Promise<Response> {
  const feedSession = session.fromPartition("updates", { cache: false });
  feedSession.setUserAgent("Roubo", "en");
  return feedSession.fetch(url, init);
}

// A build downloads in the background, and no dialog asks for a restart. Only the user ends
// Roubo, with Apply now or with a quit (HR-FR-018), and `QuitPipeline` then installs.
const updater = new UpdaterController({
  install: { isPackaged: app.isPackaged, platform: process.platform, arch: process.arch },
  running: runningBuild,
  store: updateStore,
  log: updateLog,
  fetchFeed,
  nativeUpdater: autoUpdater,
  loadReturnLosses: async () => {
    const runner = await loadRunner();
    return runner && ((format) => runner.returnStatement(runner.HEAD_FORMAT, format));
  },
  quit: () => app.quit(),
  onState: (state) => broadcast(UPDATES_STATE_CHANNEL, state),
});

const recovery = new RecoveryWindow({
  running: runningBuild,
  store: updateStore,
  updater,
  logFile: `~/.roubo/logs/${UPDATE_LOG_FILENAME}`,
  windowOpenHandler,
});

const overlayTheme = {
  light: { color: "#fafaf9", symbolColor: "#44403c" },
  dark: { color: "#0c0a09", symbolColor: "#a8a29e" },
};

/** The page of the window does not listen yet, or no more. */
function forgetListeners(key: WindowKey): void {
  linkListeners.delete(key);
  focusListeners.delete(key);
  if (key === MAIN_WINDOW_KEY) menuListens = false;
}

/** Drop what waits for the page of a window that is not there any more. */
function dropWaiting(key: WindowKey): void {
  pendingLinks.delete(key);
  pendingFocus.delete(key);
  if (key === MAIN_WINDOW_KEY) pendingMenuPath = null;
}

/**
 * Load the page of a window. False when it did not load, and for a window that the user
 * closes while it loads, which is no failure.
 */
async function loadPage(key: WindowKey, win: BrowserWindow, url: string): Promise<boolean> {
  while (registry.get(key) === win) {
    try {
      await win.loadURL(url);
      return true;
    } catch (err) {
      if (serverHandle !== null) {
        if (registry.get(key) === win) console.error("[roubo] page not loaded:", err);
        return false;
      }
      // Dev mode: Vite dev server may not be ready yet, so poll until it responds.
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  return false;
}

/** Open a window. The answer is that of `loadPage`. */
function createWindow(key: WindowKey, url: string): Promise<boolean> {
  const macOS = process.platform === "darwin";
  // Only a window that was open when Roubo quit has a record: a window that closes loses it.
  const saved = layoutStore.get().windows.find((record) => record.key === key);
  const newWin = new BrowserWindow({
    width: 1280,
    height: 820,
    // In a lower window, the terminal of a bench has no space for one full row.
    minHeight: 500,
    titleBarStyle: macOS ? "hiddenInset" : "hidden",
    trafficLightPosition: macOS ? { x: 16, y: 13 } : undefined,
    titleBarOverlay: macOS ? undefined : { ...overlayTheme.light, height: 40 },
    backgroundColor: "#fafaf9",
    ...(saved && onScreen(saved.bounds, screen)),
    webPreferences: {
      preload: path.join(__dirname, PRELOAD_FILENAME),
      additionalArguments: [WINDOW_KEY_ARGUMENT + key],
    },
  });
  trackWindow(key, newWin);
  newWin.on("closed", () => {
    forgetListeners(key);
    dropWaiting(key);
  });
  // A new page, also the same one loaded again, does not listen yet.
  newWin.webContents.on("did-navigate", () => forgetListeners(key));
  // A page with an unsaved form keeps its window open, and that ends a quit.
  newWin.webContents.on("will-prevent-unload", () => {
    closingWindows.delete(newWin);
    // The quit opened no main window for what came during it, and a later one is not for that.
    if (!registry.main()) dropWaiting(MAIN_WINDOW_KEY);
    layoutStore.resume();
    updater.stopApplying();
  });
  newWin.webContents.setWindowOpenHandler(windowOpenHandler);
  return loadPage(key, newWin, url);
}

/** Open a window of the last run, with the main window in front of it. */
function reopenWindow(key: WindowKey, url: string): void {
  // The user can quit, or open this window, before the server has answered. A window that
  // opens during a quit would keep Roubo running.
  if (layoutStore.paused || registry.get(key)) return;
  void createWindow(key, url);
  registry.main()?.focus();
}

/**
 * Bring the main window to the front, and open it again when the user closed it. During a
 * quit it stays closed: the address of the page is still there until all windows closed.
 * While Roubo has not started, the recovery window is in its place.
 */
function showMainWindow(): void {
  if (recovery.focus()) return;
  if (registry.reveal(MAIN_WINDOW_KEY) || !currentUrl || layoutStore.paused) return;
  void createWindow(MAIN_WINDOW_KEY, currentUrl);
}

/** Open the app on its server. True once the page of the main window has loaded. */
async function openApp(started: BootstrapResult): Promise<boolean> {
  serverHandle = started.serverHandle;
  serverStart = null;
  // The user can quit before the server has started. The quit then stops it.
  if (layoutStore.paused) return false;
  // Vite listens on 127.0.0.1, and a window of a bench opens on that address only.
  currentUrl = started.url.replace("//localhost:", "//127.0.0.1:");
  console.log("[roubo] loading", currentUrl);
  installApplicationMenu(openMenuPage, () => void updater.check());
  const loaded = createWindow(MAIN_WINDOW_KEY, currentUrl);
  // After the main window is open: Roubo quits after its last window.
  recovery.close();
  await restoreBenchWindows({ serverUrl: currentUrl, layout: layoutStore, open: reopenWindow });
  return loaded;
}

/** A file of the built server, which the packaged app has in its resources. */
function builtServerFile(file: string): string {
  const folder = app.isPackaged ? "../resources/server/dist/" : "../../server/dist/";
  return new URL(folder + file, import.meta.url).href;
}

const gate = new StartGate({
  store: updateStore,
  running: runningBuild,
  roots: stateRoots,
  log: (event, details) => updateLog.write(event, details),
  loadRunner,
  startServer: () =>
    (serverStart = resolveBootstrap({
      env: process.env,
      importServer: () => import(builtServerFile("index.js")),
    })),
  openApp,
  showProblem: (problem) => recovery.show(problem),
  startAgain: () => {
    // With a ready build, the end of this quit starts Roubo itself: by the install, or after
    // the cancel of a return.
    if (!updater.getState().ready) app.relaunch();
    app.quit();
  },
});

/**
 * The server that a quit stops. The steps of a return change the state, so for them a start
 * that still runs counts too: its stop waits for the start. The stop of a start that failed
 * fails, because such a server can leave a part of itself behind.
 */
function serverToStop(): ServerHandleLike | null {
  const start = serverStart;
  if (serverHandle || !start || !updater.readyReturn()) return serverHandle;
  return { port: 0, shutdown: async () => (await start).serverHandle?.shutdown() };
}

/** Roubo has a server and cannot open its windows, so it ends. */
function endWithoutWindows(err: unknown): void {
  console.error("[roubo] bootstrap failed:", err);
  app.quit();
}

/**
 * Show a page of the menu in the main window, also when the user picks it in another
 * window: the window of a bench keeps the page of its bench.
 */
function openMenuPage(path: string): void {
  // The user picked this page after the link, or after the session.
  pendingLinks.delete(MAIN_WINDOW_KEY);
  pendingFocus.delete(MAIN_WINDOW_KEY);
  if (!registry.main()?.isFocused()) showMainWindow();
  if (menuListens) registry.main()?.webContents.send("menu-navigate", path);
  else pendingMenuPath = path;
}

/** Open a window on the page of a bench, or bring it to the front when it is open. */
function openWindow(key: WindowKey | null, url: string | null): RouboWindowOpened {
  if (!key || !url) throw new Error("Not a window that Roubo can open");
  if (registry.reveal(key)) {
    return { status: "focused", open: countForCap(registry.keys()), cap: WINDOW_CAP };
  }
  if (layoutStore.paused) throw new Error("Roubo quits, so it opens no window");
  const answer = admitWindow(registry.keys());
  if (answer.status !== "refused") void createWindow(key, url);
  return answer;
}

/**
 * Show a terminal session in its own window, else in the one of its bench, else in the main
 * one. False for what does not name a session, because a page sent it.
 */
function focusSession(ref: unknown): boolean {
  const { projectId, benchId, sessionId } = (ref ?? {}) as Record<string, unknown>;
  const facet = facetWindowKey(projectId, benchId, sessionId);
  const bench = benchWindowKey(projectId, benchId);
  if (!facet || !bench) return false;
  const key = [facet, bench].find((candidate) => registry.reveal(candidate)) ?? MAIN_WINDOW_KEY;
  // The user asked for the session after the link, and after the page of the menu.
  pendingLinks.delete(key);
  if (key === MAIN_WINDOW_KEY) {
    pendingMenuPath = null;
    showMainWindow();
  }
  // `facetWindowKey` accepted the ids.
  const session = { projectId, benchId, sessionId } as RouboSessionRef;
  if (focusListeners.has(key)) registry.get(key)?.webContents.send("focus-session", session);
  else pendingFocus.set(key, session);
  return true;
}

// The window that flashes. The page of each window sends its count for the same event, so
// a window that flashes already is not asked again.
let flashingWindow: BrowserWindow | null = null;

/** Flash the main window, or another one when the user closed it, or stop each flash. */
function flashWindow(on: boolean): void {
  if (!on) {
    flashingWindow = null;
    for (const key of registry.keys()) registry.flashFrame(key, false);
    return;
  }
  const key = registry.main() ? MAIN_WINDOW_KEY : registry.keys().at(0);
  const target = key ? registry.get(key) : null;
  if (!key || !target || target === flashingWindow) return;
  flashingWindow = target;
  registry.flashFrame(key, true);
}

const attentionGate = new AttentionGate({
  isFocused: () => registry.isAnyFocused(),
  notify: ({ title, body, routeTo, session }) => {
    const notification = new Notification({ title, body });
    notification.on("click", () => {
      if (focusSession(session)) return;
      if (!routeTo || !dispatchDeepLink(routeTo)) showMainWindow();
    });
    notification.show();
  },
  badge: () => {
    if (process.platform === "darwin") app.dock?.setBadge("•");
  },
  requestAttention: () => {
    if (process.platform === "linux") flashWindow(true);
  },
});

export function setIsReady(ready: boolean): void {
  if (ready) linkListeners.add(MAIN_WINDOW_KEY);
  else linkListeners.delete(MAIN_WINDOW_KEY);
}

export function handleShowNotification(req: unknown): void {
  if (
    typeof req !== "object" ||
    req === null ||
    typeof (req as Record<string, unknown>).title !== "string" ||
    typeof (req as Record<string, unknown>).body !== "string"
  )
    return;
  const { id: sentId, title, body, routeTo, session } = req as AttentionRequest;
  const id = typeof sentId === "string" ? sentId : undefined;
  attentionGate.request({ id, title, body, routeTo, session });
}

/**
 * Characters accepted in one clipboard write. The renderer already caps the
 * OSC 52 decode (client/src/lib/osc52.ts), so this is the IPC boundary
 * refusing to trust that cap rather than the primary bound.
 */
export const CLIPBOARD_WRITE_LIMIT = 256 * 1024;

export function handleClipboardWriteText(text: unknown): boolean {
  if (typeof text !== "string" || text.length === 0 || text.length > CLIPBOARD_WRITE_LIMIT) {
    return false;
  }
  clipboard.writeText(text);
  return true;
}

// The count that a page sent last. Each window counts the same benches, so the first count
// of a new window is no news, and only a count that rises asks for attention.
let lastBadgeCount = 0;

export function handleSetBadgeCount(count: unknown): void {
  if (typeof count !== "number" || !Number.isFinite(count)) return;
  const n = Math.max(0, Math.floor(count));
  const rises = n > lastBadgeCount;
  lastBadgeCount = n;
  if (process.platform === "darwin") {
    app.dock?.setBadge(n > 0 ? "•" : "");
  } else if (process.platform === "linux") {
    if (n === 0 || rises) flashWindow(n > 0);
  }
  // TODO: Windows — use setOverlayIcon() of the main window for taskbar badge
}

const windowOfLink = (url: string): WindowKey | null =>
  deepLinkWindow(url, (key) => registry.get(key) !== null);

/** Bring the window that opens the link to the front, and send the link to its page. */
export function handleDeepLink(url: string): void {
  const key = windowOfLink(url);
  if (key && registry.reveal(key)) registry.get(key)?.webContents.send("deep-link", url);
}

/** Open a link once the page of its window listens. False for a link that Roubo ignores. */
export function dispatchDeepLink(url: string): boolean {
  const key = windowOfLink(url);
  if (!key) return false;
  // The link came after the session, and after the page that the user picked in the menu.
  pendingFocus.delete(key);
  if (key === MAIN_WINDOW_KEY) pendingMenuPath = null;
  if (linkListeners.has(key)) {
    handleDeepLink(url);
  } else {
    pendingLinks.set(key, url);
    // Only the main window can be closed here.
    if (!registry.reveal(key)) showMainWindow();
  }
  return true;
}

// macOS: protocol URL fires open-url on the already-running instance (register before ready)
app.on("open-url", (event, url) => {
  event.preventDefault();
  dispatchDeepLink(url);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const url = argv.find((arg) => arg.startsWith("roubo://"));
    if (url) {
      dispatchDeepLink(url);
    } else {
      // Plain re-launch (no deep link): bring the existing window to the front.
      showMainWindow();
    }
  });

  // A development run can be open beside an installed Roubo, whose links it must not take.
  if (!isDevelopmentRun) app.setAsDefaultProtocolClient("roubo");

  // Linux: a link that starts the app is an argument of the process. macOS sends
  // `open-url` instead.
  const startUrl = process.argv.find((arg) => arg.startsWith("roubo://"));
  if (startUrl) dispatchDeepLink(startUrl);

  // The preload script sends each `-listening` message when the page starts to listen, and
  // when it stops. One of a window that closed can come late, and its page is then the one
  // of no window: it says nothing about the window that is open now.
  ipcMain.on("deep-link-listening", (event, listening: boolean) => {
    const key = registry.keyOf(event.sender);
    if (!key) return;
    if (!listening) {
      linkListeners.delete(key);
      return;
    }
    linkListeners.add(key);
    const url = pendingLinks.get(key);
    if (url) event.sender.send("deep-link", url);
    pendingLinks.delete(key);
  });

  ipcMain.on("menu-navigate-listening", (event, listening: boolean) => {
    // A page of the menu opens in the main window, so the other windows do not count.
    if (registry.keyOf(event.sender) !== MAIN_WINDOW_KEY) return;
    menuListens = listening;
    if (menuListens && pendingMenuPath) {
      registry.main()?.webContents.send("menu-navigate", pendingMenuPath);
      pendingMenuPath = null;
    }
  });

  ipcMain.on("focus-session-listening", (event, listening: boolean) => {
    const key = registry.keyOf(event.sender);
    if (!key) return;
    if (!listening) {
      focusListeners.delete(key);
      return;
    }
    focusListeners.add(key);
    const session = pendingFocus.get(key);
    if (session) event.sender.send("focus-session", session);
    pendingFocus.delete(key);
  });

  ipcMain.handle(
    "open-bench-window",
    (_event, projectId: unknown, benchId: unknown, route: unknown) =>
      openWindow(
        benchWindowKey(projectId, benchId),
        currentUrl && benchWindowUrl(currentUrl, projectId, benchId, route),
      ),
  );

  // The page of the bench reads from its window key that it shows one session only.
  ipcMain.handle(
    "tear-off-terminal",
    (_event, projectId: unknown, benchId: unknown, sessionId: unknown) =>
      openWindow(
        facetWindowKey(projectId, benchId, sessionId),
        currentUrl && benchWindowUrl(currentUrl, projectId, benchId),
      ),
  );

  ipcMain.handle("close-window", (event, key: unknown) => {
    const target = key === undefined ? registry.keyOf(event.sender) : (key as WindowKey);
    const win = target && registry.get(target);
    if (!win) return;
    // Roubo quits without a window, so the last one stays. The pages of two windows can ask
    // in the same moment, so a window that is about to close does not count.
    const stays = (other: BrowserWindow): boolean => other !== win && !closingWindows.has(other);
    if (!registry.windows().some(stays)) return;
    // On macOS, a window that enters or leaves full screen sends its `close` event later.
    closingWindows.add(win);
    win.close();
  });

  ipcMain.handle("list-windows", () => ({ keys: registry.keys() }));

  ipcMain.handle("layout-get", () => layoutStore.get().splits);

  ipcMain.handle("layout-set-split", (event, benchKey: unknown, tree: unknown) => {
    if (!isBenchKey(benchKey)) throw new Error("Not the key of a bench");
    layoutStore.setSplit(benchKey, tree);
    const sender = registry.keyOf(event.sender);
    broadcast("layout-changed", { benchKey }, sender && registry.get(sender));
  });

  registerUpdatesIpc(ipcMain, updater);
  registerRecoveryIpc(ipcMain, {
    recovery,
    updater,
    tryAgain: () => gate.tryAgain().catch(endWithoutWindows),
  });

  ipcMain.handle("app-version", () => app.getVersion());

  ipcMain.on("set-title-bar-overlay-theme", (_event, theme: "light" | "dark") => {
    if (process.platform === "darwin") return;
    if (!(theme in overlayTheme)) return;
    for (const win of registry.windows()) {
      win.setTitleBarOverlay({ ...overlayTheme[theme], height: 40 });
    }
  });

  ipcMain.on("set-badge-count", (_event, count: unknown) => {
    handleSetBadgeCount(count);
  });

  ipcMain.on("show-notification", (_event, req: unknown) => {
    handleShowNotification(req);
  });

  ipcMain.handle("clipboard-write-text", (_event, text: unknown) => handleClipboardWriteText(text));

  app
    .whenReady()
    .then(() => {
      // Before the gate, because the recovery window offers the build that ran before.
      updater.start();
      return gate.start();
    })
    .catch(endWithoutWindows);

  // Before the windows close, so that none of them leaves the layout file. An update installs
  // at the end of a quit, so this event comes first for it too.
  app.on("before-quit", () => layoutStore.pause());

  app.on("window-all-closed", () => app.quit());

  const quitPipeline = new QuitPipeline({
    getServer: serverToStop,
    timeoutMs: SERVER_STOP_LIMIT_MS,
    updater,
    runDowns: async (targetFormat) => {
      const runner = await loadRunner();
      if (!runner) throw new Error("A development run has no steps");
      // A build that was made earlier, or at an unknown time, can still know more steps.
      if (targetFormat >= runner.HEAD_FORMAT) return { status: "ready" };
      return runner.runDowns({
        roots: stateRoots(),
        targetFormat,
        log: (event, details) => updateLog.write(event, details),
      });
    },
    quitAndInstall: () => autoUpdater.quitAndInstall(),
    relaunch: () => app.relaunch(),
    quit: () => app.quit(),
  });
  autoUpdater.on("error", () => quitPipeline.onUpdaterError());
  app.on("will-quit", (event) => {
    // The server stops, so a link that comes now opens no window.
    currentUrl = null;
    updater.stop();
    quitPipeline.onWillQuit(event);
  });
}
