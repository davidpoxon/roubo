import { useQuery } from "@tanstack/react-query";
import type { RunningSession } from "@roubo/shared";
import * as api from "../lib/api";

/** The agent sessions and the terminals that a restart ends. */
export type RunningWork =
  { status: "pending" } | { status: "failed" } | { status: "known"; sessions: RunningSession[] };

/**
 * Reads the running work of all benches, again each time a dialog opens and while it is open:
 * an old list could leave out the work that a restart ends. `fixture` takes the place of the read, and null is
 * a read that failed.
 */
export function useRunningSessions(fixture?: RunningSession[] | null): RunningWork {
  const { data, isError, errorUpdateCount } = useQuery({
    queryKey: ["running-sessions"],
    queryFn: api.fetchRunningSessions,
    enabled: fixture === undefined,
    // Work can start in another window while the dialog is open.
    refetchInterval: 5000,
    // The server is on this machine, so it also answers with no network.
    networkMode: "always",
    // The user waits, and can also confirm when Roubo does not know the work.
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const sessions = fixture ?? data;
  // A new read after a refusal clears the error, and the dialog must not go back to its wait.
  const hasFailed = isError || (data === undefined && errorUpdateCount > 0);
  // First, because a list that was read before the failure can be out of date.
  if (hasFailed || fixture === null) return { status: "failed" };
  return sessions ? { status: "known", sessions } : { status: "pending" };
}
