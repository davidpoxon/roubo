// The test plan of a spec and the results of a bench.
import {
  TEST_CASES_SCHEMA_ID,
  TEST_CASES_SCHEMA_VERSION,
  type BenchResults,
  type Case,
  type CaseResult,
  type CaseStatus,
  type TestCasesPlan,
} from "../testbench-contracts.js";

/** The case `id`, of level 1 and priority P0, with no step. */
export function testCase(id: string, overrides: Partial<Case> = {}): Case {
  return {
    id,
    title: `case ${id}`,
    area: "test-area",
    level: 1,
    type: "functional",
    priority: "P0",
    steps: [],
    tags: [],
    linked_requirement_ids: ["FR-001"],
    linked_user_story_ids: [],
    ...overrides,
  };
}

/** `testCase` with one step, which has one observation. */
export function oneStepCase(id: string, overrides: Partial<Case> = {}): Case {
  const observations = [{ id: "O1", expected: "The only observation holds" }];
  const steps = [{ id: "S1", instruction: "Do the only thing", observations }];
  return testCase(id, { steps, ...overrides });
}

/** `entry` after it was retired. */
export const retired = (entry: Case, reason: string): Case => ({
  ...entry,
  lifecycle: { state: "retired", reason },
});

/** The plan of the spec `demo` with these cases. */
export function testPlan(cases: Case[]): TestCasesPlan {
  const schema = { $schema: TEST_CASES_SCHEMA_ID, schemaVersion: TEST_CASES_SCHEMA_VERSION };
  return { ...schema, specSlug: "demo", cases };
}

/** The results of a bench for these cases. */
export function benchResults(caseResults: Record<string, CaseResult>): BenchResults {
  return { caseResults, updatedAt: "2026-01-01T00:00:00.000Z" };
}

/** The result of a case with no marks and no notes. */
export function caseResult(derivedStatus: CaseStatus): CaseResult {
  return { observationMarks: {}, derivedStatus, notes: [] };
}
