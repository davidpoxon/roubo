// The test plan of a workspace, as GET .../testbench/plan answers it, for a test
// of a screen that shows the cases, and its verify gates. The cases are in
// `shared/test/testbench.ts`.
import type { Case } from "@roubo/shared/testbench-contracts";
import { makePlan } from "../../../shared/test/testbench";
import type { GateState, TestbenchPlanResponse } from "../lib/api";

/** The answer for a plan of `cases`, with no result unless `patch` gives some. */
export function testbenchPlan(
  cases: Case[],
  patch: Partial<TestbenchPlanResponse> = {},
): TestbenchPlanResponse {
  return {
    plan: makePlan(cases),
    results: null,
    stale: false,
    planHash: "h",
    recovered: false,
    ...patch,
  };
}

/** What the hook `useTestbenchPlan` gives after it read `testbenchPlan(cases, patch)`. */
export function planQuery(cases: Case[], patch?: Partial<TestbenchPlanResponse>) {
  return { data: testbenchPlan(cases, patch), isLoading: false, isError: false, error: null };
}

/** The verify gate `WU-099`: pending, with no case, and nothing that blocks it. */
export function makeGate(overrides: Partial<GateState> = {}): GateState {
  return {
    gateId: "WU-099",
    status: "pending",
    unresolvedCaseIds: [],
    gatingCaseIds: [],
    coveringUnitIds: [],
    blockedBy: [],
    signedOff: false,
    openBlockers: [],
    ...overrides,
  };
}
