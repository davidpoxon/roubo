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

const api: NonNullable<Window["roubo"]> = {
  onDeepLink: (callback: (url: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on("deep-link", listener);
    // The link that started the app waits in the main process until now.
    ipcRenderer.send("deep-link-listening", true);
    return () => {
      ipcRenderer.removeListener("deep-link", listener);
      ipcRenderer.send("deep-link-listening", false);
    };
  },
  onNavigate: (callback: (path: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string) => callback(path);
    ipcRenderer.on("menu-navigate", listener);
    return () => ipcRenderer.removeListener("menu-navigate", listener);
  },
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
  focusSession: (projectId, benchId, sessionId) =>
    ipcRenderer.invoke("focus-session", projectId, benchId, sessionId) as Promise<void>,
  onFocusSession: (callback) => {
    const stop = subscribe("focus-session", callback);
    // A session that waits for this page comes now.
    ipcRenderer.send("focus-session-listening", true);
    return () => {
      stop();
      ipcRenderer.send("focus-session-listening", false);
    };
  },
  listWindows: () => ipcRenderer.invoke("list-windows") as Promise<{ keys: RouboWindowKey[] }>,
  onWindowsChanged: (callback) => subscribe("windows-changed", callback),
  layout: {
    get: () => ipcRenderer.invoke("layout-get") as Promise<Record<string, unknown>>,
    setSplit: (benchKey, tree) =>
      ipcRenderer.invoke("layout-set-split", benchKey, tree) as Promise<void>,
  },
  onLayoutChanged: (callback) => subscribe("layout-changed", callback),
};

contextBridge.exposeInMainWorld("roubo", api);
