// The test plan of a workspace, as GET .../testbench/plan answers it, for a test
// of a screen that shows the cases.
import type { Case, CaseStatus } from "@roubo/shared/testbench-contracts";
import type { TestbenchPlanResponse } from "../lib/api";

export function planCase(id: string, title: string): Case {
  return {
    id,
    title,
    area: "delivery",
    level: 1,
    type: "functional",
    steps: [],
    tags: [],
    linked_requirement_ids: ["DCB-FR-007"],
    linked_user_story_ids: [],
  };
}

/** A recorded result with no mark: its status is `derivedStatus`. */
export function caseResult(derivedStatus: CaseStatus) {
  return { observationMarks: {}, derivedStatus, notes: [] };
}

/** The answer for a plan of `cases`, with no result unless `patch` gives some. */
export function testbenchPlan(
  cases: Case[],
  patch: Partial<TestbenchPlanResponse> = {},
): TestbenchPlanResponse {
  return {
    plan: { $schema: "x", schemaVersion: "1.2.0", specSlug: "demo", cases },
    results: null,
    stale: false,
    planHash: "h",
    recovered: false,
    ...patch,
  };
}
