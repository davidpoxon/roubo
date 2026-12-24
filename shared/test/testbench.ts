import type { BenchResults, CaseResult } from "../testbench-contracts.js";

/** The results of a bench for these cases. */
export function benchResults(caseResults: Record<string, CaseResult>): BenchResults {
  return { caseResults, updatedAt: "2026-01-01T00:00:00.000Z" };
}
