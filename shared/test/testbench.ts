import type { BenchResults, CaseResult, CaseStatus } from "../testbench-contracts.js";

/** The results of a bench for these cases. */
export function benchResults(caseResults: Record<string, CaseResult>): BenchResults {
  return { caseResults, updatedAt: "2026-01-01T00:00:00.000Z" };
}

/** The result of a case with no marks and no notes. */
export function caseResult(derivedStatus: CaseStatus): CaseResult {
  return { observationMarks: {}, derivedStatus, notes: [] };
}
