/**
 * PU-TC-059: what the state guard adds to a start (PU-NFR-008). At most 50 ms when no
 * step runs, and at most 2 seconds for all steps on 1 MB of state.
 *
 * The figures go to stdout as a perf-evidence record. Gated behind RUN_PERF_HARNESS=1:
 * `npm run test:perf -- state-runner.perf`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openState } from "./state-runner.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const READY_BUDGET_MS = 50;
const STEPS_BUDGET_MS = 2_000;
const STATE_BYTES = 1024 * 1024;
const SAMPLES = 20;

let folder: string;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-state-perf-"));
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

const bench = (id: number) => ({
  id,
  projectId: "demo",
  branch: `feature/${id}`,
  workspacePath: `/workspaces/demo/bench-${id}`,
  ports: { web: 3000 + id },
  createdAt: "2026-01-01T00:00:00.000Z",
});

/** 1 MB in state.json and in the files of 100 projects, with no format number. */
function putState(): number {
  let bytes = 0;
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), text);
    bytes += text.length;
  };
  for (let project = 0; project < 100; project += 1) {
    put(`permissions/demo-${project}.json`, JSON.stringify({ allow: ["Bash(npm test)"] }));
    put(`integrations/demo-${project}.yaml`, "schemaVersion: 1\nintegration:\n  plugin: demo\n");
  }
  const size = JSON.stringify(bench(1000), null, 2).length;
  const count = Math.ceil((STATE_BYTES - bytes) / size);
  const benches = Array.from({ length: count }, (_, index) => bench(index + 1));
  put("state.json", JSON.stringify({ benches }, null, 2));
  return bytes;
}

function measure(): number {
  const build = { version: "0.6.0", buildDate: "2026-01-02T03:04:05Z" };
  const start = performance.now();
  const result = openState({ roots: { roubo: folder }, build, log: () => {} });
  const ms = performance.now() - start;
  expect(result).toEqual({ status: "ready" });
  return ms;
}

describe.runIf(RUN)("PU-TC-059: the state guard and the steps are fast", () => {
  it("runs all steps on 1 MB of state, and then opens state that has no step to run", () => {
    const bytes = putState();
    const allStepsMs = measure();
    const readyMs = Math.max(...Array.from({ length: SAMPLES }, measure));

    process.stdout.write(
      `perf-evidence ${JSON.stringify({ case: "PU-TC-059", bytes, allStepsMs, readyMs })}\n`,
    );
    expect(bytes).toBeGreaterThanOrEqual(STATE_BYTES);
    expect(allStepsMs).toBeLessThanOrEqual(STEPS_BUDGET_MS);
    expect(readyMs).toBeLessThanOrEqual(READY_BUDGET_MS);
  });
});
