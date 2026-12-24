// The benches of the bench manager, for a test that runs it for real.
import { vi } from "vitest";
import type { PersistedBench } from "@roubo/shared";
import * as benchManager from "../services/bench-manager.js";
import * as state from "../services/state.js";

/** Wait until the bench is torn down, and throw when its teardown fails. */
export async function cleared(projectId: string, benchId: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const bench = benchManager.getBench(projectId, benchId);
    if (!bench) return;
    if (bench.status === "error") throw new Error(`teardown failed: ${bench.error}`);
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("teardown did not finish");
}

/** The last write of the bench to the state file, which the test mocks. */
export function lastPersisted(benchId: number): PersistedBench | undefined {
  const calls = vi.mocked(state.updateBench).mock.calls.filter(([bench]) => bench.id === benchId);
  return calls.at(-1)?.[0];
}
