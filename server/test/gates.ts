// Verify gates, the cases that they gate and the results of those cases.
import type { CaseStatus } from "@roubo/shared/testbench-contracts";
import type { Tracker, Unit } from "@roubo/shared/work-units-contract";
import type { GateResults, VerifyUnit } from "../lib/gate-evaluator.js";
import type { LoadedVerifyUnit } from "../services/work-unit-loader.js";
import { benchResults, caseResult } from "../../shared/test/testbench.js";

/** The work unit `id`, which implements these cases. */
export function workUnit(
  id: string,
  testCaseIds: readonly string[] = [],
  overrides: Partial<Unit> = {},
): Unit {
  return {
    id,
    title: `Unit ${id}`,
    type: "task",
    description: "unit",
    acceptance_criteria: [],
    depends_on: [],
    implements: { requirement_ids: [], user_story_ids: [], test_case_ids: [...testCaseIds] },
    ...overrides,
  };
}

/** The gate `id` over these cases. */
export function gate(
  id: string,
  testCaseIds: readonly string[],
  overrides: Partial<VerifyUnit> = {},
): VerifyUnit {
  return {
    ...workUnit(id, testCaseIds, { title: `Verify ${id}`, description: "gate" }),
    kind: "verify",
    covers: [],
    ...overrides,
  };
}

/** The tracker entry of the GitHub issue `ref`: `owner/repo#number`, or a number of the repository `o/r`. */
export function trackerOf(ref: string): Tracker {
  const [repo, number] = ref.includes("#") ? ref.split("#") : ["o/r", ref];
  return {
    system: "github",
    ref,
    url: `https://github.com/${repo}/issues/${number}`,
    blocked_by_refs: [],
  };
}

/** A gate as the store of the spec `slug` gives it. */
export function loaded(slug: string, unit: VerifyUnit): LoadedVerifyUnit {
  return { slug, unit };
}

/** The results of these cases, as the evaluator of a gate reads them. */
export function gateResults(planHash: string, statuses: Record<string, CaseStatus>): GateResults {
  const results = Object.entries(statuses).map(([id, status]) => [id, caseResult(status)] as const);
  return { ...benchResults(Object.fromEntries(results)), planHash };
}
