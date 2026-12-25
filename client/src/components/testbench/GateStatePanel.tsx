import { Button } from "react-aria-components";
import type { GateEmptyReason, GateState } from "../../lib/api";
import GateStateIndicator from "./GateStateIndicator";

// Gate-state panel (#726, VG-FR-012): for any gate, the operator sees its current
// state (passed / failed / pending / stale) and, for a non-passed gate, the
// unresolved gating cases and the slice unit(s) they trace to (the gate's
// `covers`). Reuses the DESIGN.md status-dot vocabulary via GateStateIndicator;
// no staleness/classification logic lives here, it renders the server-evaluated
// GateState as-is.
//
// Live-update (AC2): the panel is a pure render of the GateState its host passes
// in. The host (BatchView) re-fetches the gate via React Query after each mark
// write, so the status and unresolved sets here flip pending/failed/passed/stale
// as cases are marked, with no local state of its own.
//
// Open blockers (#2076, VG-FR-010): the server refuses to sign off a gate while an
// open issue blocks it, such as the fix issue filed for a failed case. The panel
// names each one, whatever the status of the gate is. Roubo hears nothing when such
// an issue is closed in the tracker, so "Check again" reads the gate again.
//
// Lifecycle exclusion (#1176, SATCA-FR-008/FR-011): retiring the case that was
// holding a gate pending releases the gate, and the released gate then looks
// identical to one whose cases were all verified. The exclusion line is what tells
// those two apart, so it renders on EVERY status, including `passed`, naming the
// declared cases lifecycle removed. `emptyReason` alone could not carry this: it
// is reported only on the `no_gating_cases` rung, which is the narrower case where
// lifecycle emptied the set outright rather than merely narrowing it.

// Why a `no_gating_cases` gate has nothing left, in words. Colour and the bare
// status dot cannot say this, and the operator's next move differs per reason.
const EMPTY_REASON_COPY: Record<GateEmptyReason, string> = {
  lifecycle: "Every declared case was excluded by lifecycle.",
  policy: "Every declared case was excluded by the level and type policy.",
  mixed: "Every declared case was excluded by lifecycle or by the level and type policy.",
};

function IdGroup({ label, ids }: { label: string; ids: readonly string[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-11 uppercase tracking-label text-text-secondary">{label}</p>
      {ids.length > 0 ? (
        <ul aria-label={label} className="flex flex-wrap gap-1.5">
          {ids.map((id) => (
            <li
              key={id}
              className="font-mono text-11 text-text-body rounded-md bg-bg-hover px-1.5 py-0.5"
            >
              {id}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-12 text-text-secondary">None.</p>
      )}
    </div>
  );
}

export default function GateStatePanel({
  gate,
  onCheckAgain,
  isChecking = false,
}: {
  gate: GateState;
  onCheckAgain: () => void;
  isChecking?: boolean;
}) {
  const isPassed = gate.status === "passed";
  const hasOpenBlockers = gate.openBlockers.length > 0;
  // A gate whose (narrowed) gating set is empty is a structural "nothing to gate
  // on" state, distinct from passed: it must never read as a pass (#912).
  const isNoGatingCases = gate.status === "no_gating_cases";
  // Absent on a response from a server predating #1176; read that as none.
  const lifecycleExcluded = gate.lifecycleExcludedCaseIds ?? [];
  const emptyReason = isNoGatingCases && gate.emptyReason ? gate.emptyReason : null;

  return (
    <section
      aria-label={`Gate ${gate.gateId} state`}
      data-testid="gate-state-panel"
      className="rounded-lg ring-1 ring-inset ring-border bg-bg-base px-4 py-3 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
          <span className="font-mono text-11 text-text-secondary truncate">{gate.gateId}</span>
        </div>
        <GateStateIndicator status={gate.status} />
      </div>

      {isNoGatingCases ? (
        <p className="text-12 text-text-secondary">
          No gating cases in scope. Nothing to verify here.
          {emptyReason !== null && ` ${EMPTY_REASON_COPY[emptyReason]}`}
        </p>
      ) : isPassed ? (
        <p className="text-12 text-text-secondary">
          All gating cases passed.{" "}
          {hasOpenBlockers
            ? "The batch can be signed off when each open blocker is closed."
            : "Nothing outstanding."}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <IdGroup label="Unresolved cases" ids={gate.unresolvedCaseIds} />
          <IdGroup label="Covering units" ids={gate.coveringUnitIds} />
        </div>
      )}

      {hasOpenBlockers && (
        <div className="flex items-end justify-between gap-3">
          <IdGroup label="Open blockers" ids={gate.openBlockers} />
          <Button
            onPress={onCheckAgain}
            isDisabled={isChecking}
            className="shrink-0 rounded-control border border-border-strong bg-bg-surface px-3 py-1.5 text-13 font-medium text-text-body outline-none transition-colors not-disabled:hover:bg-bg-hover not-disabled:active:bg-bg-pressed disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-surface"
          >
            {isChecking ? "Checking..." : "Check again"}
          </Button>
        </div>
      )}

      {lifecycleExcluded.length > 0 && (
        <p data-testid="gate-lifecycle-excluded" className="text-12 text-text-secondary">
          {"Excluded by lifecycle: "}
          <span className="font-mono text-text-body">{lifecycleExcluded.join(", ")}</span>
          {lifecycleExcluded.length === 1
            ? ". This case is retired, so it no longer gates."
            : ". These cases are retired, so they no longer gate."}
        </p>
      )}
    </section>
  );
}
