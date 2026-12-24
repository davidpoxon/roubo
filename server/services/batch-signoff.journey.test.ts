// VG-TC-024 (e2e_flow, level 1): the batch sign-off journey end to end. A verifier
// opens the batches overview, picks Phase 2, verifies its subset, and signs off;
// Phase 2 then reads passed/closed and Phase 3 unblocks.
//
// Sibling to gate.journey.test.ts (which does this for VG-TC-040). The routes run
// over the spec of a real repository and a TestBench on it, and each step is a
// request that the client sends:
//   - S001 and S004 read the overview cards (server/routes/gates.ts). A card reads
//     "verifying" for the route status "pending", and "passed" for "passed".
//   - S002 opens the TestBench of the Phase 2 gate, which is the plan of the bench
//     filtered to the gate (server/routes/testbench.ts).
//   - S003 marks the observation of each of the three cases.
//   - S004 signs the gate off, which closes its issue in the tracker.
//
// The tracker is a real plugin over issues in a file, and the author of a mark is a
// stand-in, because git runs a process for it.
//
// A gate has no blocked status (its states are passed/failed/pending/stale). The
// overview shows Phase 3 as blocked from the `blockedBy` that the route derives: each
// gate that Phase 3 depends on and that is not signed off.
//
// Drift guard (AC-2): each step names its VG-TC-024 step id, and its expected
// observation is kept explicit, so a change to the authoritative VG-TC-024 in
// .specifications/verify-gate/test-cases.json forces this test to be updated.
import express from "express";
import request from "supertest";
import { expect, it } from "vitest";
import "../test/git-identity.js";
import gatesRouter from "../routes/gates.js";
import testbenchRouter from "../routes/testbench.js";
import { gate, trackerOf } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { writeCaseResults, writePlan, writeWorkUnits } from "../test/spec-folder.js";
import { oneStepCase } from "../../shared/test/testbench.js";

const SLUG = "verify-gate";
const PHASE1_GATE = "WU-020";
const PHASE2_GATE = "WU-040";
const PHASE2_CASES = ["TC-019", "TC-020", "TC-024"];
const PHASE3_GATE = "WU-060";

const live = useLiveProjects();
const tracker = useLiveTracker("tracker");

const app = express();
app.use(express.json());
app.use("/", gatesRouter);
app.use("/", testbenchRouter);

/** The cards of the overview, by the id of the gate. */
async function readOverview() {
  const res = await request(app).get("/demo/gates");
  expect(res.status).toBe(200);
  return Object.fromEntries(res.body.gates.map((card: { gateId: string }) => [card.gateId, card]));
}

it("VG-TC-024: verifier opens the overview, picks Phase 2, verifies the subset, and signs off", async () => {
  // Three phases: Phase 1 is signed off, and Phase 3 depends on the Phase 2 gate.
  const { repoPath } = live.addProject("demo", { integration: { plugin: tracker.id } });
  writeWorkUnits(repoPath, SLUG, [
    gate(PHASE1_GATE, ["TC-018"], { tracker: trackerOf("420") }),
    gate(PHASE2_GATE, PHASE2_CASES, { tracker: trackerOf("440") }),
    gate(PHASE3_GATE, ["TC-032"], { depends_on: [PHASE2_GATE], tracker: trackerOf("460") }),
  ]);
  const plan = writePlan(
    repoPath,
    SLUG,
    ["TC-018", ...PHASE2_CASES, "TC-032"].map((id) => oneStepCase(id)),
  );
  writeCaseResults(repoPath, SLUG, plan, { "TC-018": "passed" });
  live.addBench({
    projectId: "demo",
    variant: "testbench",
    workspacePath: repoPath,
    focusedSpecPath: `${repoPath}/.specifications/${SLUG}/test-cases.json`,
  });
  tracker.closed("o/r#420");
  tracker.open("o/r#440");
  tracker.open("o/r#460");

  // S001-O01: Phase 1 passed, Phase 2 verifying, Phase 3 blocked by Phase 2.
  const before = await readOverview();
  expect(before[PHASE1_GATE]).toMatchObject({ status: "passed", signedOff: true });
  expect(before[PHASE2_GATE]).toMatchObject({ status: "pending", signedOff: false, blockedBy: [] });
  expect(before[PHASE3_GATE]).toMatchObject({ status: "pending", blockedBy: [PHASE2_GATE] });

  // S002-O01: the TestBench of the Phase 2 card has exactly TC-019, TC-020, TC-024.
  const opened = await request(app).get(`/demo/benches/1/testbench/plan?gateIds=${PHASE2_GATE}`);
  expect(opened.body.plan.cases.map((c: { id: string }) => c.id)).toEqual(PHASE2_CASES);
  // The sign-off is refused while the three cases are open.
  const early = await request(app).post(`/demo/gates/${PHASE2_GATE}/sign-off`);
  expect(early.status).toBe(409);

  // S003-O01: each of the three cases shows passed, and then the gate does.
  for (const id of PHASE2_CASES) {
    const marked = await request(app)
      .put(`/demo/benches/1/testbench/cases/${id}/observations/O1`)
      .send({ result: "pass" });
    expect(marked.body.derivedStatus).toBe("passed");
  }
  const verified = await readOverview();
  expect(verified[PHASE2_GATE]).toMatchObject({ status: "passed", signedOff: false });
  expect(verified[PHASE3_GATE].blockedBy).toEqual([PHASE2_GATE]);

  // S004-O01, S004-O02: the sign-off closes the Phase 2 issue, and Phase 3 unblocks.
  const signedOff = await request(app).post(`/demo/gates/${PHASE2_GATE}/sign-off`);
  expect(signedOff.status).toBe(200);
  expect(tracker.issue("o/r#440").currentState).toBe("closed");
  const after = await readOverview();
  expect(after[PHASE2_GATE]).toMatchObject({ status: "passed", signedOff: true });
  expect(after[PHASE3_GATE].blockedBy).toEqual([]);
});
