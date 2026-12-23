// VG-TC-040 (e2e_flow, level 1): the gate-lifecycle journey end to end. Pass the
// final gating case, close the gate's tracker issue (#451), Phase 3 unblocks, and
// a Phase 3 bench can start.
//
// The "running system" here is the REAL, already-merged gate stack composed as one
// continuous journey, not a mock of the gate logic (AC-1):
//   - S001 exercises the real `evaluateGate` (#720, server/lib/gate-evaluator.ts):
//     the gate reads pending before the final case flips, then `passed` after.
//   - S002 exercises the real `onGatePassed` (#721,
//     server/services/gate-lifecycle-coordinator.ts): it closes tracker #451 via
//     the plugin transition and audit-logs the close.
//   - S003 and S004 exercise the real `assertGateOpen` (#722,
//     server/services/start-gate.ts): the Phase 3 start is refused with
//     GATE_BLOCKED while the issue lists the gate as a blocker, and accepted when
//     it does not. The integration plugin works out the blockers of an issue, so
//     the list itself is an input here. What the Phase 3 card of the overview shows
//     (S003-O01) comes from the gates route: batch-signoff.journey.test.ts S004.
//
// The only faked seam is the external integration plugin, supplied through each
// module's existing injectable hooks (GateLifecycleDeps.invoke/recordAudit/now and
// assertGateOpen's enforce + prefetchedIssue options). The gate functions
// themselves are the real production functions.
//
// Drift guard (AC-2): each it() is named after its VG-TC-040 step id and the step's
// expected observation is kept explicit, so a change to the authoritative VG-TC-040
// in .specifications/verify-gate/test-cases.json forces this test to be updated.
//
// Failure-output contract (AC-3): every assertion attaches an expected-vs-actual
// message naming the owning slice from this unit's blocked-by set, so a red
// run localizes the integration drift to one attributable slice:
//   S001 -> #720 (evaluateGate), S002 -> #721 (onGatePassed),
//   S003 and S004 -> #722 (assertGateOpen).

import { describe, it, expect } from "vitest";
import { evaluateGate, type VerifyUnit, type GateResults } from "../lib/gate-evaluator.js";
import {
  onGatePassed,
  GateAuditLog,
  type GateLifecycleDeps,
} from "./gate-lifecycle-coordinator.js";
import { assertGateOpen } from "./start-gate.js";
import type { GateAuditEntry, NormalizedIssue } from "@roubo/shared";
import type { Tracker } from "@roubo/shared/work-units-contract";
import type { BenchResults, CaseResult, CaseStatus } from "@roubo/shared/testbench-contracts";

// ── Owning slices (this e2e unit's blocked-by set, per the gate journey) ──
const SLICE_S001 = "deterministic gate evaluator";
const SLICE_S002 = "gate lifecycle: close on pass";
const SLICE_S004 = "hard start-gate, fail-closed";

// ── Fixture identifiers (VG-TC-040 preconditions) ──
const PROJECT_ID = "proj-verify-gate";
const PLUGIN_ID = "github-com";
const PLAN_HASH = "sha256-plan-v1";
const TRACKER_REF = "451"; // gate WU-040's tracker issue #451
// The Phase 3 unit that lists WU-040 in depends_on and shows Blocked until the
// gate closes. Its blockedBy carries the gate tracker ref while the gate is open.
const PHASE3_REF = "owner/repo#460";

// ── Fixture builders (reuse the exact shapes from the three modules' unit
// tests: VerifyUnit, GateResults/CaseResult, NormalizedIssue, GateAuditEntry) ──

// VerifyUnit gate WU-040 with tracker.ref -> #451, from
// gate-lifecycle-coordinator.test.ts. Its single gating case TC-001 is the "final
// remaining gating case" of VG-TC-040.
function makeGate(): VerifyUnit {
  const tracker: Tracker = {
    system: "github",
    ref: TRACKER_REF,
    url: `https://github.com/o/r/issues/${TRACKER_REF}`,
    blocked_by_refs: [],
  };
  return {
    id: "WU-040",
    title: "Verify batch Phase 2",
    type: "task",
    kind: "verify",
    description: "Gate over Phase 2",
    acceptance_criteria: [],
    depends_on: [],
    covers: [],
    implements: { requirement_ids: [], user_story_ids: [], test_case_ids: ["TC-001"] },
    tracker,
  };
}

// A recorded-results body for the single gating case, from gate-evaluator.test.ts.
function results(finalCaseStatus: CaseStatus): GateResults {
  const result: CaseResult = {
    observationMarks: {},
    derivedStatus: finalCaseStatus,
    notes: [],
  };
  const body: BenchResults & { planHash: string } = {
    caseResults: { "TC-001": result },
    updatedAt: "2026-01-01T00:00:00.000Z",
    planHash: PLAN_HASH,
  };
  return body;
}

// A NormalizedIssue, from gate-lifecycle-coordinator.test.ts / start-gate.test.ts.
function makeIssue(overrides: Partial<NormalizedIssue> = {}): NormalizedIssue {
  return {
    integrationId: PLUGIN_ID,
    externalId: TRACKER_REF,
    externalUrl: `https://github.com/o/r/issues/${TRACKER_REF}`,
    title: "Phase 2 verify gate",
    body: null,
    currentState: "open",
    allowedTransitions: ["close"],
    assignees: [],
    labels: [],
    issueType: null,
    blocks: [],
    blockedBy: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
    raw: {},
    ...overrides,
  };
}

// ── Shared in-test fixture world, threaded across the ordered it() blocks so the
// journey is continuous. ──

const gate = makeGate();
const audit = new GateAuditLog();

// The gate tracker issue #451, open.
const trackerIssue: NormalizedIssue = makeIssue();
// The downstream Phase 3 unit, with the blockers that the plugin gives for it.
const phase3Issue = (blockedBy: string[]): NormalizedIssue =>
  makeIssue({
    externalId: PHASE3_REF,
    externalUrl: "https://github.com/o/r/issues/460",
    title: "Phase 3 unit",
    blockedBy,
  });

// The faked external integration plugin. getIssue returns the open tracker, and
// each transition that production asks for is recorded.
const transitions: unknown[] = [];
const invoke = (async (_pluginId: string, method: string, params: unknown) => {
  if (method === "getIssue") {
    return trackerIssue as never;
  }
  if (method === "applyTransition") {
    transitions.push(params);
    return trackerIssue as never;
  }
  throw new Error(`unexpected method ${method}`);
}) as unknown as GateLifecycleDeps["invoke"];

const deps: GateLifecycleDeps = {
  invoke,
  recordAudit: (entry) => audit.record(entry),
  now: () => "2026-06-22T00:00:00.000Z",
};

describe("VG-TC-040: last gating case passes, gate closes #451, Phase 3 unblocks, a Phase 3 bench can start", () => {
  it("S001: mark the final remaining gating case passed -> gate state changes to passed (S001-O01)", () => {
    // Precondition: before the final case flips, the gate is not passed. Drive the
    // REAL evaluateGate (#720) with the final case still unresolved.
    const before = evaluateGate(gate, results("in_progress"), PLAN_HASH);
    expect(
      before.status,
      `TC-040 step S001 diverged: expected the gate to read NOT passed before the final case is marked passed, got "${before.status}". Owning slice: ${SLICE_S001}.`,
    ).not.toBe("passed");
    expect(
      before.unresolvedCaseIds,
      `TC-040 step S001 diverged: expected the final gating case TC-001 to be unresolved before it is marked passed, got ${JSON.stringify(
        before.unresolvedCaseIds,
      )}. Owning slice: ${SLICE_S001}.`,
    ).toEqual(["TC-001"]);

    // S001: mark the final remaining gating case passed.
    const after = evaluateGate(gate, results("passed"), PLAN_HASH);

    // S001-O01: the gate state changes to passed (the close action becomes
    // enabled, modelled here by passed + an empty unresolved set).
    expect(
      after.status,
      `TC-040 step S001 (S001-O01) diverged: expected the gate state to change to "passed" once the final case is marked passed, got "${after.status}". Owning slice: ${SLICE_S001}.`,
    ).toBe("passed");
    expect(
      after.unresolvedCaseIds,
      `TC-040 step S001 (S001-O01) diverged: expected no unresolved gating cases once the gate passes, got ${JSON.stringify(
        after.unresolvedCaseIds,
      )}. Owning slice: ${SLICE_S001}.`,
    ).toEqual([]);
  });

  it("S002: close gate & unblock Phase 3 -> audit logs a close referencing #451 and the plugin, gate reads closed (S002-O01, S002-O02)", async () => {
    // S002: click 'Close gate & unblock Phase 3' and wait for completion. Drive the
    // REAL onGatePassed (#721) against the shared fake plugin.
    await onGatePassed(PROJECT_ID, gate, PLUGIN_ID, deps);

    // S002-O01: the audit log records exactly one close/transition entry
    // referencing #451 and the plugin.
    const entries = audit.query();
    expect(
      entries,
      `TC-040 step S002 (S002-O01) diverged: expected exactly one audit entry for the gate close, got ${entries.length}: ${JSON.stringify(
        entries,
      )}. Owning slice: ${SLICE_S002}.`,
    ).toHaveLength(1);
    expect(
      entries[0],
      `TC-040 step S002 (S002-O01) diverged: expected the audit entry to record outcome "closed" for tracker #${TRACKER_REF} via plugin "${PLUGIN_ID}", got ${JSON.stringify(
        entries[0],
      )}. Owning slice: ${SLICE_S002}.`,
    ).toEqual<GateAuditEntry>({
      ts: "2026-06-22T00:00:00.000Z",
      projectId: PROJECT_ID,
      pluginId: PLUGIN_ID,
      gateId: "WU-040",
      trackerRef: TRACKER_REF,
      transitionName: "close",
      outcome: "closed",
    });

    // S002-O02: the plugin is asked, once, to close the tracker of the gate.
    expect(
      transitions,
      `TC-040 step S002 (S002-O02) diverged: expected one "close" transition of the gate tracker #${TRACKER_REF}, got ${JSON.stringify(
        transitions,
      )}. Owning slice: ${SLICE_S002}.`,
    ).toEqual([{ externalId: `o/r#${TRACKER_REF}`, transition: "close" }]);
  });

  it("S003/S004: a Phase 3 bench is refused while the gate blocks it, and starts when the gate no longer does (S004-O01)", async () => {
    const start = (blockedBy: string[]) =>
      assertGateOpen(PROJECT_ID, PHASE3_REF, PLUGIN_ID, {
        enforce: true,
        prefetchedIssue: phase3Issue(blockedBy),
      });

    await expect(
      start([TRACKER_REF]),
      `TC-040 step S003 diverged: expected a start of the Phase 3 unit to be refused while the gate tracker #${TRACKER_REF} blocks it. Owning slice: ${SLICE_S004}.`,
    ).rejects.toMatchObject({ data: { code: "GATE_BLOCKED", blockedBy: [TRACKER_REF] } });

    // S004-O01: with no blocker, the start is accepted.
    await expect(
      start([]),
      `TC-040 step S004 (S004-O01) diverged: expected the Phase 3 start to be allowed once the gate no longer blocks the unit. Owning slice: ${SLICE_S004}.`,
    ).resolves.toBeUndefined();
  });
});
