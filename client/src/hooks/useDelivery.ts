import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Bench, TerminalSession } from "@roubo/shared";
import * as api from "../lib/api";
import { useTerminalSessions } from "./useTerminal";

// The hooks of a Spec Bench's delivery session, and the key of its reads.

/** The key that each read of a bench's delivery sits under (see useDeliveryView). */
export function deliveryQueryKey(projectId: string, benchId: number) {
  return ["delivery", projectId, benchId] as const;
}

/** Launches a launch-mode bench's session again while it has no record yet. */
export function useLaunchDelivery(projectId: string, benchId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.launchDelivery(projectId, benchId),
    // A launch records a new session on the bench and starts a terminal, so the
    // bench list and the bench's terminal sessions are read again too.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: deliveryQueryKey(projectId, benchId) }),
        queryClient.invalidateQueries({ queryKey: ["benches"] }),
        queryClient.invalidateQueries({ queryKey: ["terminals", projectId, benchId] }),
      ]),
  });
}

/**
 * The main delivery session that the bench launched, from the bench's terminal
 * sessions. `session` is undefined while the bench has recorded none or the
 * list does not name it. `listed` is true once a list fetched after the hook
 * first saw the recorded id was read, so a recorded session that list does not
 * name is gone (closed from the Terminal). The list is shared with the Terminal
 * tab, so a cached list from before the launch recorded the id does not count:
 * it would read a session that has just started as gone. The list is read only
 * when the bench has recorded a session.
 */
export function useDeliverySession(bench: Bench): {
  session: TerminalSession | undefined;
  listed: boolean;
} {
  const sessionId = bench.deliverySessionId;
  const sessions = useTerminalSessions(bench.projectId, bench.id, {
    enabled: sessionId !== undefined,
  });
  // When the hook first saw the recorded id, as the list's update time then:
  // only a list read after it counts.
  const [seen, setSeen] = useState(() => ({
    id: sessionId,
    baseline: sessions.dataUpdatedAt,
  }));
  if (seen.id !== sessionId) setSeen({ id: sessionId, baseline: sessions.dataUpdatedAt });
  if (sessionId === undefined) return { session: undefined, listed: false };
  return {
    session: (sessions.data ?? []).find((s) => s.id === sessionId),
    listed: sessions.isSuccess && seen.id === sessionId && sessions.dataUpdatedAt > seen.baseline,
  };
}

/** Whether the main delivery session that the bench launched still runs. */
export function useDeliverySessionLive(bench: Bench): boolean {
  return useDeliverySession(bench).session?.status === "live";
}

/**
 * Whether the server would refuse a new delivery session now (409): while the
 * bench's session runs, or while the bench is being cleared or is in error. A
 * button that starts one says the same before it is pressed.
 */
export function useDeliverySessionStartBlocked(bench: Bench): boolean {
  const sessionLive = useDeliverySessionLive(bench);
  return bench.status === "clearing" || bench.status === "error" || sessionLive;
}

/**
 * The units and gates of the spec the bench delivers, read from the bench
 * workspace. The Delivery tab reads it while the session starts, before the
 * delivery record exists. A read error is shown as no figures, not retried.
 */
export function useDeliverySpecSummary(projectId: string, benchId: number) {
  return useQuery({
    queryKey: ["deliverySpecSummary", projectId, benchId],
    queryFn: () => api.fetchDeliverySpecSummary(projectId, benchId),
    retry: false,
  });
}
