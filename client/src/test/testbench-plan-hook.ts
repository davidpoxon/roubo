// The plan that a TestBench screen reads, for a test that replaces the module
// `hooks/useTestbenchPlan` with a mock.
import { vi } from "vitest";
import { useTestbenchPlan } from "../hooks/useTestbenchPlan";
import { planQuery } from "./testbench-plan";

/** The screen reads `planQuery(...args)`. */
export function setPlan(...args: Parameters<typeof planQuery>): void {
  vi.mocked(useTestbenchPlan).mockReturnValue(
    planQuery(...args) as ReturnType<typeof useTestbenchPlan>,
  );
}
