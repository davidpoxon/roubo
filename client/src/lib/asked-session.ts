import { useSyncExternalStore } from "react";

/** A session that the user asked for with a click on its desktop notification. */
export interface AskedSession extends RouboSessionRef {
  /** Another number for each time that the user asks. */
  turn: number;
  /** When the user asked, epoch ms. */
  askedAt: number;
}

// The last one that no page has shown yet. The page of the bench can still have to load.
let asked: AskedSession | null = null;
let turns = 0;
const listeners = new Set<() => void>();

function change(next: AskedSession | null) {
  asked = next;
  for (const listener of listeners) listener();
}

/** Ask the page of the bench to show a session. */
export const askForSession = (session: RouboSessionRef) =>
  change({ ...session, turn: ++turns, askedAt: Date.now() });

/** The page has shown the session, or knows that it is gone. */
export const endAsk = (ended: AskedSession) => {
  if (asked === ended) change(null);
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The session of this bench that the user asked for, until `endAsk`. */
export const useAskedSession = (projectId: string, benchId: number): AskedSession | null =>
  useSyncExternalStore(subscribe, () =>
    asked?.projectId === projectId && asked.benchId === benchId ? asked : null,
  );
