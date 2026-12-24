// The specs that a bench can focus on, as GET .../testbench/specs lists them.
import type { DiscoveredSpec, SpecLifecycleState, SpecVerification } from "../lib/api";

type SpecCounts = SpecVerification["statusCounts"];

/** A spec whose results agree with its plan. It needs attention, and each count is 0. */
export function specVerification({
  statusCounts,
  ...over
}: Partial<Omit<SpecVerification, "statusCounts">> & {
  statusCounts?: Partial<SpecCounts>;
} = {}): SpecVerification {
  const none: SpecCounts = { not_started: 0, in_progress: 0, passed: 0, failed: 0, blocked: 0 };
  return {
    classification: "needs-attention",
    resultsPresent: true,
    resultsValid: true,
    planHashMatch: true,
    recoveryReason: null,
    aggregationError: false,
    ...over,
    statusCounts: { ...none, ...statusCounts },
  };
}

/** The lifecycle of a live spec, which has no record on disk. */
export const specLifecycle = (over: Partial<SpecLifecycleState> = {}): SpecLifecycleState => ({
  archived: false,
  reason: null,
  supersededBy: null,
  recordError: null,
  ...over,
});

/** What the hook `useTestbenchSpecs` gives after it found `specs`. */
export function specsQuery(specs: DiscoveredSpec[], over: Record<string, unknown> = {}) {
  const data = { specs, invalid: [] };
  return { data, isLoading: false, isError: false, error: null, ...over };
}
