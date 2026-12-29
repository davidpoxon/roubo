import type { BrowserWindow } from "electron";

export type WindowKey = RouboWindowKey;

/** The key of the window that opens when Roubo starts. */
export const MAIN_WINDOW_KEY = "main";

/** The argument that gives a page the key of its window. `preload.cts` reads it. */
export const WINDOW_KEY_ARGUMENT = "--roubo-window-key=";

/** Write one line of JSON for a window that opened or closed, as the server does for a socket. */
function logWindow(event: "window-open" | "window-close", key: WindowKey, open: number): void {
  console.info(JSON.stringify({ event, key, open, at: new Date().toISOString() }));
}

/**
 * The open windows of the app, each under one key. A window stays until `remove`, which
 * the `closed` event of the window calls.
 */
export class WindowRegistry {
  readonly #windows = new Map<WindowKey, BrowserWindow>();
  readonly #onChange: (changed: BrowserWindow) => void;

  /** `onChange` gets the window that came or went. */
  constructor(onChange: (changed: BrowserWindow) => void = () => undefined) {
    this.#onChange = onChange;
  }

  /** Hold `win` under `key`. It takes the place of a window that has the key. */
  add(key: WindowKey, win: BrowserWindow): void {
    if (this.#windows.get(key) === win) return;
    this.#windows.set(key, win);
    logWindow("window-open", key, this.#windows.size);
    this.#onChange(win);
  }

  /**
   * Forget the window of `key`. With `win`, do so only when the key still names that
   * window: the `closed` event of a window can come after another one took its key.
   */
  remove(key: WindowKey, win?: BrowserWindow): void {
    const held = this.#windows.get(key);
    if (!held || (win && held !== win)) return;
    this.#windows.delete(key);
    logWindow("window-close", key, this.#windows.size);
    this.#onChange(held);
  }

  get(key: WindowKey): BrowserWindow | null {
    return this.#windows.get(key) ?? null;
  }

  main(): BrowserWindow | null {
    return this.get(MAIN_WINDOW_KEY);
  }

  keys(): WindowKey[] {
    return [...this.#windows.keys()];
  }

  windows(): BrowserWindow[] {
    return [...this.#windows.values()];
  }

  /** The key of the window that has this page, or null for a page of no window. */
  keyOf(contents: BrowserWindow["webContents"]): WindowKey | null {
    for (const [key, win] of this.#windows) if (win.webContents === contents) return key;
    return null;
  }

  isAnyFocused(): boolean {
    return this.windows().some((win) => win.isFocused());
  }

  /** Bring the window of `key` to the front. False when no window has the key. */
  reveal(key: WindowKey): boolean {
    const win = this.get(key);
    if (!win) return false;
    // On Linux, `restore` could also end the maximized state of a window.
    if (win.isMinimized()) win.restore();
    win.focus();
    return true;
  }

  flashFrame(key: WindowKey, on: boolean): void {
    this.get(key)?.flashFrame(on);
  }
}

// The rules of the server for these ids (`server/lib/safe-path.ts` and
// `getWorkspacePath` of `server/services/state.ts`). They are repeated here because the
// main process holds no module of the server: it loads the built server at its start.
const PROJECT_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isProjectId = (value: unknown): value is string =>
  typeof value === "string" && PROJECT_ID_RE.test(value);
const isBenchId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** The key of the window of a bench, or null when an id is not valid. */
export function benchWindowKey(projectId: unknown, benchId: unknown): WindowKey | null {
  return isProjectId(projectId) && isBenchId(benchId) ? `bench:${projectId}:${benchId}` : null;
}

/** The key of the window of one terminal session, or null when an id is not valid. */
export function facetWindowKey(
  projectId: unknown,
  benchId: unknown,
  sessionId: unknown,
): WindowKey | null {
  if (!isProjectId(projectId) || !isBenchId(benchId)) return null;
  if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return null;
  return `facet:${projectId}:${benchId}:${sessionId}`;
}

/** True for `<projectId>:<benchId>`, the key of the split tree of a bench. */
export function isBenchKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [projectId, benchId, ...rest] = value.split(":");
  return rest.length === 0 && isProjectId(projectId) && /^(0|[1-9]\d*)$/.test(benchId ?? "");
}

/**
 * The address that a window of a bench may load, or null when the call is not allowed.
 * `route` is a path of the page or a whole address, and is the page of the bench when it
 * is left out. It must lead to the page of this bench, on the server at `serverUrl`, and
 * it can carry a query and a hash.
 */
export function benchWindowUrl(
  serverUrl: string,
  projectId: unknown,
  benchId: unknown,
  route?: unknown,
): string | null {
  if (!isProjectId(projectId) || !isBenchId(benchId)) return null;
  const page = `/projects/${projectId}/benches/${benchId}`;
  const target = route === undefined ? page : route;
  if (typeof target !== "string") return null;
  const server = URL.parse(serverUrl);
  const url = URL.parse(target, serverUrl);
  if (!server || !url || url.origin !== server.origin || url.hostname !== "127.0.0.1") return null;
  if (url.username || url.password || url.pathname !== page) return null;
  return url.href;
}
