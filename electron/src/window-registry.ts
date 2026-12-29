import type { BrowserWindow } from "electron";

/** The key of the window that opens when Roubo starts. */
export const MAIN_WINDOW_KEY = "main";

/**
 * The open windows of the app, each under one key. It holds no rule about the form
 * of a key. A window stays until `remove`, which the `closed` event of the window
 * calls.
 */
export class WindowRegistry {
  readonly #windows = new Map<string, BrowserWindow>();
  readonly #onChange: () => void;

  constructor(onChange: () => void = () => undefined) {
    this.#onChange = onChange;
  }

  /** Hold `win` under `key`. It takes the place of a window that has the key. */
  add(key: string, win: BrowserWindow): void {
    if (this.#windows.get(key) === win) return;
    this.#windows.set(key, win);
    this.#onChange();
  }

  /**
   * Forget the window of `key`. With `win`, do so only when the key still names that
   * window: the `closed` event of a window can come after another one took its key.
   */
  remove(key: string, win?: BrowserWindow): void {
    if (win && this.#windows.get(key) !== win) return;
    if (this.#windows.delete(key)) this.#onChange();
  }

  get(key: string): BrowserWindow | null {
    return this.#windows.get(key) ?? null;
  }

  main(): BrowserWindow | null {
    return this.get(MAIN_WINDOW_KEY);
  }

  keys(): string[] {
    return [...this.#windows.keys()];
  }

  windows(): BrowserWindow[] {
    return [...this.#windows.values()];
  }

  /** The key of the window that has this page, or null for a page of no window. */
  keyOf(contents: BrowserWindow["webContents"]): string | null {
    for (const [key, win] of this.#windows) if (win.webContents === contents) return key;
    return null;
  }

  isAnyFocused(): boolean {
    return this.windows().some((win) => win.isFocused());
  }

  /** Bring the window of `key` to the front. False when no window has the key. */
  reveal(key: string): boolean {
    const win = this.get(key);
    if (!win) return false;
    win.restore();
    win.focus();
    return true;
  }

  flashFrame(key: string, on: boolean): void {
    this.get(key)?.flashFrame(on);
  }
}

// The rules of the server for these ids (`server/lib/safe-path.ts` and
// `getWorkspacePath` of `server/services/state.ts`). They are repeated here because the
// main process holds no module of the server: it loads the built server at its start.
const PROJECT_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const isBenchId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/**
 * The address that a window of a bench may load, or null when the call is not allowed.
 * `route` is a path of the page or a whole address. It must lead to the page of this
 * bench, on the server at `serverUrl`, and it can carry a query and a hash.
 */
export function benchWindowUrl(
  serverUrl: string,
  projectId: unknown,
  benchId: unknown,
  route: unknown,
): string | null {
  if (typeof projectId !== "string" || !PROJECT_ID_RE.test(projectId)) return null;
  if (!isBenchId(benchId) || typeof route !== "string") return null;
  const server = URL.parse(serverUrl);
  const url = URL.parse(route, serverUrl);
  if (!server || !url || url.origin !== server.origin || url.hostname !== "127.0.0.1") return null;
  if (url.username || url.password) return null;
  if (url.pathname !== `/projects/${projectId}/benches/${benchId}`) return null;
  return url.href;
}
