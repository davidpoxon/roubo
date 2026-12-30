import { useSyncExternalStore } from "react";

interface PileVisibility {
  /** The user chose to see the dashboard. Only the user brings the pile back. */
  isHidden: boolean;
  /** The bench that was on top when the user hid the pile, until the pile shows again. */
  topKey: string | null;
}

// The sidebar and each page with the pile share this state. It is not saved, so after a
// reload the pile shows again.
let visibility: PileVisibility = { isHidden: false, topKey: null };
const listeners = new Set<() => void>();

function change(next: PileVisibility) {
  visibility = next;
  for (const listener of listeners) listener();
}

/** Show the dashboard in place of the pile, which has the bench of `topKey` on top. */
export const hidePile = (topKey: string) => change({ isHidden: true, topKey });

/** Bring the pile back. It keeps `topKey` until the pile has put that bench on top again. */
export const showPile = () => change({ ...visibility, isHidden: false });

/** The pile shows again, so its order is its own from here on. */
export const endReturn = () => change({ isHidden: false, topKey: null });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const usePileVisibility = () => useSyncExternalStore(subscribe, () => visibility);
