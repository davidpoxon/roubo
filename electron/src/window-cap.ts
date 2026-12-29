import { MAIN_WINDOW_KEY, type WindowKey } from "./window-registry.js";

/** How many windows of benches and of terminal sessions can be open at the same time. */
export const WINDOW_CAP = 8;

/** The window that opens with a warning. */
const WARNED_WINDOW = 4;

/** How many of the windows count for the cap: each one but the main window. */
export function countForCap(keys: WindowKey[]): number {
  return keys.filter((key) => key !== MAIN_WINDOW_KEY).length;
}

/** The answer to a request for one more window, while the windows of `keys` are open. */
export function admitWindow(keys: WindowKey[]): RouboWindowOpened {
  const before = countForCap(keys);
  if (before >= WINDOW_CAP) return { status: "refused", open: before, cap: WINDOW_CAP };
  const open = before + 1;
  return { status: open === WARNED_WINDOW ? "warned" : "opened", open, cap: WINDOW_CAP };
}
