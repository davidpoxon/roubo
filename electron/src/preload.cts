import { contextBridge, ipcRenderer } from "electron";

// The main process puts the key in the arguments of the page (`WINDOW_KEY_ARGUMENT` in
// window-registry.ts). A sandboxed preload script cannot load that module.
const KEY_ARGUMENT = "--roubo-window-key=";
const keyArgument = process.argv.find((arg) => arg.startsWith(KEY_ARGUMENT));

/** Call `callback` for each message of `channel`, until the function that it gives is called. */
function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/**
 * The same, for a channel whose message can wait in the main process until this page
 * listens. The main process hears when the page starts, and when it stops.
 */
function subscribeToWaiting<T>(channel: string, callback: (value: T) => void): () => void {
  const stop = subscribe(channel, callback);
  ipcRenderer.send(`${channel}-listening`, true);
  return () => {
    stop();
    ipcRenderer.send(`${channel}-listening`, false);
  };
}

const api: NonNullable<Window["roubo"]> = {
  onDeepLink: (callback) => subscribeToWaiting("deep-link", callback),
  onNavigate: (callback) => subscribeToWaiting("menu-navigate", callback),
  getAppVersion: (): Promise<string> => ipcRenderer.invoke("app-version") as Promise<string>,
  platform: process.platform,
  setTitleBarOverlayTheme: (theme: "light" | "dark"): void => {
    ipcRenderer.send("set-title-bar-overlay-theme", theme);
  },
  setBadgeCount: (count: number): void => {
    ipcRenderer.send("set-badge-count", count);
  },
  writeClipboard: (text: string): Promise<boolean> =>
    ipcRenderer.invoke("clipboard-write-text", text) as Promise<boolean>,
  showNotification: (req): void => {
    ipcRenderer.send("show-notification", req);
  },
  windowKey: (keyArgument?.slice(KEY_ARGUMENT.length) ?? "main") as RouboWindowKey,
  openBenchWindow: (projectId, benchId, route) =>
    ipcRenderer.invoke(
      "open-bench-window",
      projectId,
      benchId,
      route,
    ) as Promise<RouboWindowOpened>,
  tearOffTerminal: (projectId, benchId, sessionId) =>
    ipcRenderer.invoke(
      "tear-off-terminal",
      projectId,
      benchId,
      sessionId,
    ) as Promise<RouboWindowOpened>,
  closeWindow: (key) => ipcRenderer.invoke("close-window", key) as Promise<void>,
  onFocusSession: (callback) => subscribeToWaiting("focus-session", callback),
  listWindows: () => ipcRenderer.invoke("list-windows") as Promise<{ keys: RouboWindowKey[] }>,
  onWindowsChanged: (callback) => subscribe("windows-changed", callback),
  layout: {
    get: () => ipcRenderer.invoke("layout-get") as Promise<Record<string, unknown>>,
    setSplit: (benchKey, tree) =>
      ipcRenderer.invoke("layout-set-split", benchKey, tree) as Promise<void>,
  },
  onLayoutChanged: (callback) => subscribe("layout-changed", callback),
  updates: {
    getState: () => ipcRenderer.invoke("updates:getState") as Promise<RouboUpdatesState>,
    onState: (callback) => subscribe("updates:onState", callback),
    check: () => ipcRenderer.invoke("updates:check") as Promise<void>,
    setChannel: (channel) => ipcRenderer.invoke("updates:setChannel", channel) as Promise<void>,
    chooseTarget: (version) => ipcRenderer.invoke("updates:chooseTarget", version) as Promise<void>,
    cancelReady: () => ipcRenderer.invoke("updates:cancelReady") as Promise<void>,
    applyNow: () => ipcRenderer.invoke("updates:applyNow") as Promise<void>,
    getNotes: (version) =>
      ipcRenderer.invoke("updates:getNotes", version) as Promise<RouboUpdateNotes | "none" | null>,
    markNotesShown: (version) =>
      ipcRenderer.invoke("updates:markNotesShown", version) as Promise<void>,
  },
};

contextBridge.exposeInMainWorld("roubo", api);
