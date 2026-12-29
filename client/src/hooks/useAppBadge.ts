import { useEffect } from "react";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import type { Bench } from "@roubo/shared";
import { ALL_BENCHES_KEY, useAllBenches } from "./useBenches";
import { collectActionNeeded } from "../lib/notifications";

const countActionNeeded = (benches: Bench[]) => collectActionNeeded(benches).length;

export function useAppBadge(): void {
  const queryClient = useQueryClient();
  const { data } = useAllBenches();
  // Undefined until the benches are read. The mark belongs to all windows, so a new one
  // sends nothing before it knows the count: a 0 would clear the mark of the others.
  const count = data && countActionNeeded(data);
  useEffect(() => {
    if (count !== undefined) window.roubo?.setBadgeCount(count);
  }, [count]);
  // The main process sets the mark itself for a new notification. When that one is
  // dismissed before the benches are read, the count here stays 0, so each read that
  // finds nothing clears the mark. This listens to the cache, because a hook that
  // follows each read renders the whole app each time. A count above 0 is not sent
  // again: on Linux that flashes the window again. A patch of the cache (`manual`)
  // brings no new notifications, so it clears nothing.
  useEffect(() => {
    const allBenches = hashKey(ALL_BENCHES_KEY);
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== allBenches) return;
      if (event.action.type !== "success" || event.action.manual) return;
      if (countActionNeeded(event.action.data as Bench[]) === 0) window.roubo?.setBadgeCount(0);
    });
  }, [queryClient]);
  // Reset badge only on unmount: separate effect avoids a 0-frame flicker
  // that occurs when React runs the cleanup of the count effect before the
  // next effect fires on every count update. A page that never read the benches
  // set no mark, so it clears none.
  const isRead = data !== undefined;
  useEffect(() => {
    if (!isRead) return;
    return () => {
      window.roubo?.setBadgeCount(0);
    };
  }, [isRead]);
}
