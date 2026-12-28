// The Spec Bench's TestBench host (SB-FR-026, SB-US-009): the Test bench tab
// reads the cases of the spec from the bench workspace, the gates route reads
// their results there, and every write is refused, because the operator answers
// the cases of a gate on the Delivery tab.
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerSpecbenchTestbenchAdapter } from "../lib/specbench-testbench-adapter.js";
import { unregisterTestbenchHostProvider } from "../services/testbench-host-resolver.js";
import { gate } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import { specDir, writeCaseResults, writePlan, writeWorkUnits } from "../test/spec-folder.js";
import { makeCase } from "../../shared/test/testbench.js";
import gatesRouter from "./gates.js";
import testbenchRouter from "./testbench.js";

const SLUG = "fixture-spec";
const GATE = "gate-after-b";
const CASES = ["FX-TC-001", "FX-TC-002"];
const bench = "/api/projects/demo/benches/1/testbench";

const live = useLiveProjects();
// The spec of the project, which the bench was set up from.
let repo: string;
let workspace: string;

const app = express();
app.use(express.json());
app.use("/api/projects", testbenchRouter);
app.use("/api/projects", gatesRouter);

beforeEach(() => {
  repo = live.addProject("demo").repoPath;
  workspace = path.join(live.dir, "workspace");
  writeWorkUnits(repo, SLUG, [gate(GATE, CASES)]);
  const plan = writePlan(
    workspace,
    SLUG,
    CASES.map((id) => makeCase(id)),
  );
  writeCaseResults(workspace, SLUG, plan, { [CASES[0]]: "passed", [CASES[1]]: "passed" });
  live.addBench({
    projectId: "demo",
    variant: "specbench",
    focusedSpecPath: specDir(repo, SLUG),
    workspacePath: workspace,
    deliveryBindMode: "launch",
  });
  registerSpecbenchTestbenchAdapter();
});

afterEach(() => {
  unregisterTestbenchHostProvider("specbench");
});

describe("the Spec Bench's TestBench host", () => {
  it("SB-TC-063 lists the cases of the spec, admits the specbench variant to the gates route, and refuses the refocus route", async () => {
    // Step 1: the plan read lists the cases of the spec, from the workspace.
    const planRes = await request(app).get(`${bench}/plan`);
    expect(planRes.status).toBe(200);
    expect(planRes.body.plan.cases.map((c: { id: string }) => c.id)).toEqual(CASES);

    // Step 2: the gates route reads the results from the Spec Bench's
    // workspace. The project checkout holds none, so a gate read from it would
    // be stale: a passed gate shows that the Spec Bench was admitted.
    const gatesRes = await request(app).get(`/api/projects/demo/gates?slug=${SLUG}`);
    expect(gatesRes.status).toBe(200);
    expect(gatesRes.body.gates).toEqual([
      expect.objectContaining({ gateId: GATE, status: "passed", unresolvedCaseIds: [] }),
    ]);

    // Step 3: the refocus route is refused, and the bench keeps its spec.
    const saved = live.persisted("demo", 1);
    const focusRes = await request(app)
      .put(`${bench}/focus`)
      .send({ focusedSpecPath: path.join(repo, ".specifications", "other-spec") });
    expect(focusRes.status).toBe(400);
    expect(focusRes.body.code).toBe("NOT_TESTBENCH");
    expect(live.persisted("demo", 1)).toEqual(saved);
  });

  it("SB-TC-065 refuses each write with 400 and leaves the results as they are", async () => {
    const results = path.join(specDir(workspace, SLUG), "test-results.json");
    const before = fs.readFileSync(results, "utf8");
    const one = `${bench}/cases/${CASES[0]}`;
    const writes = [
      request(app).put(`${one}/status`).send({ override: "failed" }),
      request(app).post(`${one}/notes`).send({ text: "A note." }),
      request(app).post(`${bench}/reconcile`).send({ confirm: true }),
    ];
    for (const write of writes) {
      const res = await write;
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Bench does not accept marks");
    }
    expect(fs.readFileSync(results, "utf8")).toBe(before);
  });
});
