import { benchWindowKey, MAIN_WINDOW_KEY, type WindowKey } from "./window-registry.js";

/**
 * The key of the window that opens a `roubo://project/<projectId>/bench/<benchId>` link:
 * the window of that bench while it is open, else the main window. The main window also
 * gets each other link of a project. A link that Roubo does not open gives null: GitHub
 * sign-in uses the device flow, so no OAuth callback arrives here.
 */
export function deepLinkWindow(url: string, isOpen: (key: WindowKey) => boolean): WindowKey | null {
  const link = URL.parse(url);
  if (link?.protocol !== "roubo:" || link.hostname !== "project") return null;
  const [projectId, kind, benchId, ...rest] = link.pathname.split("/").filter(Boolean);
  if (kind !== "bench" || !/^(0|[1-9]\d*)$/.test(benchId ?? "") || rest.length > 0) {
    return MAIN_WINDOW_KEY;
  }
  const key = benchWindowKey(projectId, Number(benchId));
  return key && isOpen(key) ? key : MAIN_WINDOW_KEY;
}
