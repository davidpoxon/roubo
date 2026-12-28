// The SpecbenchTestbenchAdapter (SB-FR-026, SB-US-009): the
// TestbenchHostResolver's provider for the `specbench` variant, so the Test
// bench tab of a Spec Bench reads the cases of its spec through the existing
// routes.
//
//   - The plan and the results live in the bench workspace's own
//     `.specifications/<slug>/`, beside the delivery record. The slug is the
//     focused spec folder's, resolved against the project repoPath.
//   - Reads, and the gates route, are always admitted. A Spec Bench cannot be
//     re-pointed at another spec, and it accepts no mark: the operator answers
//     the cases of a gate on the Delivery tab, and the kernel of the delivery
//     writes test-results.json.
import path from "node:path";
import {
  registerTestbenchHostProvider,
  type TestbenchHostProvider,
} from "../services/testbench-host-resolver.js";

export const specbenchTestbenchHostProvider: TestbenchHostProvider = {
  refocusable: false,
  markable: false,
  rootPath: (bench) => bench.workspacePath,
  // The bench keeps the spec folder; the resolver reads the slug from its plan's path.
  focusedSpecPath: (bench) =>
    bench.focusedSpecPath === undefined
      ? undefined
      : path.join(bench.focusedSpecPath, "test-cases.json"),
};

/** Registers the Spec Bench's TestBench host provider. Called once at server startup. */
export function registerSpecbenchTestbenchAdapter(): void {
  registerTestbenchHostProvider("specbench", specbenchTestbenchHostProvider);
}
