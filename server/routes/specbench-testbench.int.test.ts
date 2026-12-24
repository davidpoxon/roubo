// The Spec Bench's TestBench host (SB-FR-026, SB-FR-027, SB-US-009): during a
// gate sitting the escalated cases are marked through the existing case status
// route, which resolves the bench through the TestbenchHostResolver and writes
// the same test-results.json in the bench workspace's spec folder, with the
// operator as author. A Not met mark stores its evidence and files a fix unit
// that blocks the gate until a unit.changed event moves it to done and the case
// passes. A mark is refused with 400 outside a sitting and with 409
// CROSSCHECK_BLOCKED under a blocking class.
import { OPERATOR } from "../test/git-identity.js";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
} from "@roubo/shared/delivery-observation-contract";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { forgetDeliveryControlMemory } from "../services/delivery-control-outbox.js";
import {
  forgetDeliveryCrossCheck,
  setDeliveryCrossCheckDeps,
} from "../services/delivery-cross-check-loader.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { unregisterTestbenchHostProvider } from "../services/testbench-host-resolver.js";
import {
  SPECBENCH_NO_SITTING_ERROR,
  registerSpecbenchTestbenchAdapter,
} from "../lib/specbench-testbench-adapter.js";
import testbenchRouter, {
  TESTBENCH_CASE_STATUS_PATH,
  testbenchCaseStatusBodyParser,
} from "./testbench.js";
import deliveryRouter from "./delivery.js";
import gatesRouter from "./gates.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import {
  CASES,
  UPDATED_AT,
  crossCheckRecord,
  crossCheckResults,
  gitAnswer,
  githubAnswer,
  writeCrossCheckSpec,
} from "../test/delivery-crosscheck-fixture.js";
import { gate, trackerOf } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { writeWorkUnits } from "../test/spec-folder.js";

const TOKEN = "delivery-token-for-the-fixture";
const SLUG = "fixture-spec";
const GATE = "gate-after-b";
const GATE_ISSUE = "example/fixture#12";
// The first issue that the tracker files after the one of the gate.
const FIX_REF = "example/fixture#501";
// A 1x1 PNG.
const SCREENSHOT =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const live = useLiveProjects();
const tracker = useLiveTracker("tracker");
// The spec of the project, which the bench was set up from.
let projectSpec: string;
let specFolder: string;
let bench: Bench;
let app: express.Express;
const marks = "/api/projects/demo/benches/1/testbench";

// The delivery of the fixture, and the fix unit E that it planned for the issue
// filed below the gate after B: its record entry carries the issue's bare ref.
function writeDelivery(gateStatus: string, failed: string[] = []): void {
  const gates = [
    { id: GATE, after: ["B"], status: gateStatus, cases: ["FX-TC-001", "FX-TC-002"] },
    { id: "gate-after-c", after: ["C"], status: "pending", cases: ["FX-TC-003"] },
  ];
  const { units } = crossCheckRecord({ gates }) as { units: { id: string }[] };
  writeCrossCheckSpec(specFolder, {
    gates,
    caseResults: crossCheckResults(["FX-TC-002"], failed),
    record: {
      stack: { stacks: { A: ["A", "B", "C"], D: ["D"], E: ["E"] }, gates },
      units: [
        ...units.map((unit) => ({
          ...unit,
          ...(["A", "B"].includes(unit.id) && { status: "done" }),
        })),
        {
          id: "E",
          title: "Unit E",
          status: "running",
          stack: "E",
          layer: 0,
          depends_on: [],
          branch: "fx/0-e",
          head: "e".repeat(40),
          tracker: { ...trackerOf(FIX_REF), ref: "501" },
        },
      ],
    },
  });
}

function resultsFile(): {
  caseResults: Record<
    string,
    {
      derivedStatus: string;
      statusOverride?: { status: string; author: { name: string; email: string } };
      notes: { text: string; author: { name: string } }[];
    }
  >;
} {
  return JSON.parse(fs.readFileSync(path.join(specFolder, "test-results.json"), "utf8"));
}

function openSitting(): void {
  bench.deliverySitting = {
    gateId: GATE,
    state: "open",
    openedAt: UPDATED_AT,
    commit: "b".repeat(40),
    resultsSpecPath: specFolder,
  };
}

/** The issues that the server asked the tracker to file. */
const filed = () => tracker.calls().filter((call) => call.method === "createIssue");

function markCase(caseId: string, body: object): request.Test {
  return request(app).put(`${marks}/cases/${caseId}/status`).send(body);
}

beforeEach(() => {
  const { repoPath } = live.addProject("demo", { integration: { plugin: tracker.id } });
  projectSpec = path.join(repoPath, ".specifications", SLUG);
  const workspace = path.join(live.dir, "workspace");
  specFolder = path.join(workspace, ".specifications", SLUG);
  fs.mkdirSync(specFolder, { recursive: true });
  writeDelivery("verifying");
  writeWorkUnits(workspace, SLUG, [
    gate(GATE, ["FX-TC-001", "FX-TC-002"], { tracker: { ...trackerOf(GATE_ISSUE), ref: "12" } }),
  ]);
  tracker.open(GATE_ISSUE);
  bench = live.addBench({
    projectId: "demo",
    variant: "specbench",
    focusedSpecPath: projectSpec,
    workspacePath: workspace,
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  setDeliveryCrossCheckDeps({
    readGit: async () => ({
      ...gitAnswer(),
      "fx/0-e": { localHead: "e".repeat(40), remoteHead: null, committedAt: UPDATED_AT },
    }),
    resolveGitHubRepository: async () => ({ owner: "example", repo: "fixture" }),
    githubToken: async () => null,
    fetch: async (input) => githubAnswer(input),
    watch: () => ({ close: () => undefined }),
  });
  forgetDeliveryCrossCheck();
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
  registerSpecbenchTestbenchAdapter();
  app = express();
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  app.use(TESTBENCH_CASE_STATUS_PATH, testbenchCaseStatusBodyParser);
  app.use(express.json());
  app.use("/api/hooks", deliveryHooksRouter);
  app.use("/api/projects", testbenchRouter);
  app.use("/api/projects", deliveryRouter);
  app.use("/api/projects", gatesRouter);
});

afterEach(() => {
  unregisterTestbenchHostProvider("specbench");
  forgetDeliveryCrossCheck();
  setDeliveryCrossCheckDeps();
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
});

describe("the Spec Bench's TestBench host", () => {
  it("SB-TC-063 escalated cases are listed, a Met mark lands in the workspace's test-results.json with the operator as author, the gates route admits the specbench variant, and the refocus route is refused", async () => {
    openSitting();
    // Step 1: the plan read lists the cases of the spec, from the workspace.
    const planRes = await request(app).get(`${marks}/plan`);
    expect(planRes.status).toBe(200);
    expect(planRes.body.plan.cases.map((c: { id: string }) => c.id)).toEqual(CASES);

    // Step 2: the case status route takes the mark through the resolver.
    const res = await markCase("FX-TC-001", { override: "passed" });
    expect(res.status).toBe(200);
    expect(res.body.statusOverride.status).toBe("passed");
    const written = resultsFile().caseResults["FX-TC-001"];
    expect(written.statusOverride?.status).toBe("passed");
    expect(written.statusOverride?.author).toEqual(OPERATOR);

    // Step 3: the gates route reads the gate of the spec from the Spec Bench's
    // workspace, where the marks are. The project checkout holds no results, so a
    // gate read from it would be stale: a passed gate shows that the Spec Bench
    // was admitted.
    writeWorkUnits(path.resolve(projectSpec, "../.."), SLUG, [
      gate(GATE, ["FX-TC-001", "FX-TC-002"]),
    ]);
    const gatesRes = await request(app).get(`/api/projects/demo/gates?slug=${SLUG}`);
    expect(gatesRes.status).toBe(200);
    expect(gatesRes.body.gates).toEqual([
      expect.objectContaining({ gateId: GATE, status: "passed", unresolvedCaseIds: [] }),
    ]);

    // Step 4: the refocus route is refused for the Spec Bench, and the bench
    // keeps its spec.
    const saved = live.persisted("demo", 1);
    const focusRes = await request(app)
      .put(`${marks}/focus`)
      .send({ focusedSpecPath: path.resolve(projectSpec, "../other-spec") });
    expect(focusRes.status).toBe(400);
    expect(focusRes.body.code).toBe("NOT_TESTBENCH");
    expect(live.persisted("demo", 1)).toEqual(saved);
  });

  it("SB-TC-064 a Not met mark stores its evidence, files a fix unit that blocks the gate, and the blocker clears on unit.changed done with a passing result", async () => {
    openSitting();
    // Step 1: the mark carries a note and a screenshot.
    const res = await markCase("FX-TC-001", {
      override: "failed",
      evidence: { note: "The banner never shows.", screenshot: SCREENSHOT },
    });
    expect(res.status).toBe(200);
    const screenshotPath: string = res.body.evidence.screenshot;
    expect(screenshotPath).toMatch(/^evidence\/FX-TC-001\/.+\.png$/);
    expect(fs.existsSync(path.join(specFolder, screenshotPath))).toBe(true);
    const written = resultsFile().caseResults["FX-TC-001"];
    expect(written.statusOverride?.status).toBe("failed");
    expect(written.notes.at(-1)?.text).toBe(
      `The banner never shows.\nScreenshot: ${screenshotPath}`,
    );
    expect(written.notes.at(-1)?.author.name).toBe(OPERATOR.name);
    // The fix issue has the note, and it blocks the issue of the gate.
    expect(tracker.issue(FIX_REF)).toMatchObject({
      body: "The banner never shows.",
      blocks: [GATE_ISSUE],
    });
    expect(res.body.fixUnit).toMatchObject({ caseId: "FX-TC-001", fixRef: FIX_REF });

    // Step 2: the sitting lists the fix unit and the gate reads blocked.
    let snapshot = await request(app).get("/api/projects/demo/benches/1/delivery");
    expect(snapshot.status).toBe(200);
    expect(snapshot.body.sitting.fixUnitBlockers).toEqual([
      { caseId: "FX-TC-001", fixRef: FIX_REF, filedAt: expect.any(String) },
    ]);
    expect(snapshot.body.sitting.blocked).toBe(true);
    expect(live.persisted("demo", 1)?.deliverySitting?.fixUnitBlockers).toHaveLength(1);

    // A second Not met mark of the same case files nothing again.
    const again = await markCase("FX-TC-001", { override: "failed" });
    expect(again.body.fixUnit.alreadyFiled).toBe(true);
    expect(filed()).toHaveLength(1);

    // Step 3: a passing result alone does not clear it; the unit.changed
    // moving the fix unit to done then does.
    expect((await markCase("FX-TC-001", { override: "passed" })).status).toBe(200);
    snapshot = await request(app).get("/api/projects/demo/benches/1/delivery");
    expect(snapshot.body.sitting.blocked).toBe(true);
    const event = await request(app)
      .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=demo&benchId=1`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({
        events: [
          {
            $schema: DELIVERY_EVENT_SCHEMA_ID,
            schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
            delivery_id: "fixture-delivery",
            type: "unit.changed",
            seq: 8,
            ts: "2026-10-16T10:30:00Z",
            unit_id: "E",
            payload: { status: "done" },
          },
        ],
      });
    expect(event.status).toBe(202);
    snapshot = await request(app).get("/api/projects/demo/benches/1/delivery");
    expect(snapshot.body.sitting.fixUnitBlockers).toBeUndefined();
    expect(snapshot.body.sitting.blocked).toBeUndefined();
    expect(bench.deliverySitting?.fixUnitBlockers).toBeUndefined();
    // Every gating case of the gate is met, so the gate reads passed.
    expect(snapshot.body.gatesById[GATE].state.status).toBe("passed");
  });

  it("a passing mark after the fix unit is done clears the blocker", async () => {
    openSitting();
    await markCase("FX-TC-001", { override: "failed", evidence: { note: "Broken." } });
    expect(bench.deliverySitting?.fixUnitBlockers).toHaveLength(1);
    const event = await request(app)
      .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=demo&benchId=1`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({
        $schema: DELIVERY_EVENT_SCHEMA_ID,
        schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
        delivery_id: "fixture-delivery",
        type: "unit.changed",
        seq: 8,
        ts: "2026-10-16T10:30:00Z",
        unit_id: "E",
        payload: { status: "done" },
      });
    expect(event.status).toBe(202);
    // The case still reads failed, so the blocker holds.
    expect(bench.deliverySitting?.fixUnitBlockers).toHaveLength(1);
    const res = await markCase("FX-TC-001", { override: "passed" });
    expect(res.status).toBe(200);
    expect(res.body.clearedFixUnits).toEqual([expect.objectContaining({ fixRef: FIX_REF })]);
    expect(bench.deliverySitting?.fixUnitBlockers).toBeUndefined();
  });

  it("a gate with no tracker issue files no fix unit and says why, and the mark still lands", async () => {
    openSitting();
    writeWorkUnits(bench.workspacePath, SLUG, [gate(GATE, ["FX-TC-001", "FX-TC-002"])]);
    const res = await markCase("FX-TC-001", { override: "failed" });
    expect(res.status).toBe(200);
    expect(res.body.fixUnitError.code).toBe("GATE_UNTRACKED");
    expect(resultsFile().caseResults["FX-TC-001"].statusOverride?.status).toBe("failed");
    expect(filed()).toEqual([]);
  });

  it("malformed evidence is a 400 before any write", async () => {
    openSitting();
    const res = await markCase("FX-TC-001", {
      override: "failed",
      evidence: { screenshot: "data:text/plain;base64,aGVsbG8=" },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_EVIDENCE");
    expect(resultsFile().caseResults["FX-TC-001"]).toBeUndefined();
    expect(fs.existsSync(path.join(specFolder, "evidence"))).toBe(false);
  });

  it("SB-TC-065 a mark is refused with 400 outside a sitting and with 409 CROSSCHECK_BLOCKED under a blocking class", async () => {
    // Step 1: no sitting open.
    const outside = await markCase("FX-TC-001", { override: "passed" });
    expect(outside.status).toBe(400);
    expect(outside.body.error).toBe(SPECBENCH_NO_SITTING_ERROR);
    expect(outside.body.error).toMatch(/Marks are not allowed/);
    // A sitting still preparing is not open either.
    bench.deliverySitting = { gateId: GATE, state: "preparing" };
    expect((await markCase("FX-TC-001", { override: "passed" })).status).toBe(400);
    // The other mark routes refuse the same way.
    expect(
      (await request(app).post(`${marks}/cases/FX-TC-001/notes`).send({ text: "A note." })).status,
    ).toBe(400);
    expect(resultsFile().caseResults["FX-TC-001"]).toBeUndefined();

    // Step 2: a sitting open, under a gate-state-differs disagreement.
    openSitting();
    writeDelivery("passed", ["FX-TC-002"]);
    forgetDeliveryCrossCheck();
    const blocked = await markCase("FX-TC-001", { override: "passed" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("CROSSCHECK_BLOCKED");
    expect(blocked.body.classes).toEqual(["gate-state-differs"]);
    expect(resultsFile().caseResults["FX-TC-001"]).toBeUndefined();
  });
});
