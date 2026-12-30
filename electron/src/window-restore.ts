import type { Screen } from "electron";
import type { WindowBounds, WindowLayout } from "./layout-file-store.js";
import {
  benchWindowKey,
  benchWindowUrl,
  facetWindowKey,
  type WindowKey,
} from "./window-registry.js";

/** Long enough for a server that has just started. The main window does not wait for it. */
const BENCHES_TIMEOUT_MS = 5000;

const contains = (area: WindowBounds, x: number, y: number): boolean =>
  x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;

/**
 * The bounds for a window that opens again. They stay as they are when each corner is on
 * a display, also when the window is on two displays. If not, the window goes inside the
 * work area of the display that shows most of it, or of the one that Electron gives when
 * its own display is gone.
 */
export function onScreen(
  bounds: WindowBounds,
  screen: Pick<Screen, "getAllDisplays" | "getDisplayMatching">,
): WindowBounds {
  const right = bounds.x + bounds.width - 1;
  const bottom = bounds.y + bounds.height - 1;
  const corners = [bounds.x, right].flatMap((x) => [bounds.y, bottom].map((y) => ({ x, y })));
  const displays = screen.getAllDisplays();
  if (corners.every(({ x, y }) => displays.some((display) => contains(display.bounds, x, y)))) {
    return bounds;
  }
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - height),
    width,
    height,
  };
}

/** The keys of the windows of all benches, or null when the server does not say. */
async function readBenchKeys(serverUrl: string): Promise<Set<WindowKey | null> | null> {
  try {
    const answer = await fetch(new URL("/api/benches", serverUrl), {
      signal: AbortSignal.timeout(BENCHES_TIMEOUT_MS),
    });
    if (!answer.ok) throw new Error(`the server answered ${answer.status}`);
    const benches = (await answer.json()) as Array<{ projectId: string; id: number }>;
    return new Set(benches.map(({ projectId, id }) => benchWindowKey(projectId, id)));
  } catch (err) {
    console.warn("[roubo] benches not read, opening the window of each saved bench:", err);
    return null;
  }
}

export interface RestoreDeps {
  serverUrl: string;
  layout: {
    get: () => Pick<WindowLayout, "windows">;
    removeWindow: (key: string) => void;
  };
  open: (key: WindowKey, url: string) => void;
}

/**
 * Open each window of a bench, and of one of its terminals, that was open when Roubo quit.
 * The record of a bench that is gone leaves the layout, because the next bench can get the
 * same number. When the server does not say which benches there are, each window opens, and
 * the page of a bench that is gone closes its own window. The page of a terminal shows a
 * session that ended, and closes its window for one that is gone.
 */
export async function restoreBenchWindows({ serverUrl, layout, open }: RestoreDeps): Promise<void> {
  const saved = layout.get().windows.flatMap(({ key }) => {
    const [kind, projectId, id, sessionId] = key.split(":");
    const benchId = Number(id);
    const url = benchWindowUrl(serverUrl, projectId, benchId);
    const bench = benchWindowKey(projectId, benchId);
    const valid = kind === "facet" ? facetWindowKey(projectId, benchId, sessionId) : bench;
    // This leaves out the main window, which opens by itself.
    return url && valid === key ? [{ key: valid, bench, url }] : [];
  });
  if (saved.length === 0) return;
  const existing = await readBenchKeys(serverUrl);
  for (const { key, bench, url } of saved) {
    if (!existing || existing.has(bench)) open(key, url);
    else layout.removeWindow(key);
  }
}
