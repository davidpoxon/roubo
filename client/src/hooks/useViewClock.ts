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
  const [clientNow, setClientNow] = useState(() => Date.now());
  const [anchor, setAnchor] = useState(() => ({ serverNow, receivedAt: clientNow }));

  // A new `now` sets the clock again from the last tick of the client, so the
  // clock runs ahead of the server by less than one tick.
  if (anchor.serverNow !== serverNow) setAnchor({ serverNow, receivedAt: clientNow });

  useEffect(() => {
    if (!countOn) return;
    const interval = setInterval(() => setClientNow(Date.now()), VIEW_CLOCK_TICK_MS);
    return () => clearInterval(interval);
  }, [countOn]);

  const base = Date.parse(serverNow);
  // Until the clock is set for a new `now`, it shows that `now` as it is.
  if (!countOn || anchor.serverNow !== serverNow || Number.isNaN(base)) return serverNow;
  return new Date(base + Math.max(0, clientNow - anchor.receivedAt)).toISOString();
}
