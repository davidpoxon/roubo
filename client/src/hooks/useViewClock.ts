import { useEffect, useState } from "react";

// The clock of the v3 Delivery tab (DCB-WU-004): the server sends `now` with
// each view, and the client counts on from it each second, so an age, and a
// host that stops beating, show between two reads of the view. A new `now`
// from the server sets the clock again, so the clock of the client never
// drifts from the clock of the server by more than the time of one read.
//
// With `countOn` false the clock stays at the `now` of the view: a screen
// fixture keeps the time of its record, so its ages do not change.

export const VIEW_CLOCK_TICK_MS = 1_000;

/** The time of the server, counted on from `serverNow` with the clock of the client. */
export function useViewClock(serverNow: string, countOn = true): string {
  const [counted, setCounted] = useState({ serverNow, now: serverNow });

  useEffect(() => {
    if (!countOn) return;
    const base = Date.parse(serverNow);
    if (Number.isNaN(base)) return;
    // The clock counts from the time this `now` arrived, or from the time
    // `countOn` came back, not from the last tick: a tab in the background may
    // tick far less often than each second.
    const receivedAt = Date.now();
    const interval = setInterval(() => {
      const elapsed = Math.max(0, Date.now() - receivedAt);
      setCounted({ serverNow, now: new Date(base + elapsed).toISOString() });
    }, VIEW_CLOCK_TICK_MS);
    return () => clearInterval(interval);
  }, [serverNow, countOn]);

  // Until the first tick of a new `now`, the clock shows that `now` as it is.
  return countOn && counted.serverNow === serverNow ? counted.now : serverNow;
}
