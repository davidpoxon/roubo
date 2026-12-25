// Sign-off / reopen route tests for the verify gate (#833, VG-FR-007/VG-FR-008,
// VG-US-005, VG-NFR-001, VG-NFR-005), over the specs of a real repository and a
// real tracker plugin. A gate is signed off when its tracker issue is closed, so
// each test reads the issue in the tracker. Kept in a separate file from
// gates.int.test.ts so that this router instance (and its module-level rate
// limiters) is fresh under Vitest's per-file isolation.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import express from "express";
import request from "supertest";
import "../test/git-identity.js";

// Every write request of this file counts against the one window of the write
// limiter, which the router makes when it loads. So the limiter is the real one
// with a higher limit (mirrors gates.int.test.ts). No test here asserts a 429.
vi.mock("express-rate-limit", async () => {
  const actual = await vi.importActual<typeof import("express-rate-limit")>("express-rate-limit");
  const realRateLimit = actual.default;
  return {
    ...actual,
    default: (options: Parameters<typeof realRateLimit>[0]) =>
      realRateLimit({ ...options, limit: 100_000 }),
  };
});

import router from "./gates.js";
import { removeOverrides, saveOverrides } from "../services/gate-override-store.js";
import { removeConsent } from "../services/plugin-consent-state.js";
import { mintMergeGateId, mintSplitGateId } from "../lib/gate-overrides.js";
import { emptyGateOverrides, type GateOverrideOp } from "@roubo/shared/gate-overrides-contract";
import type { CaseStatus } from "@roubo/shared/testbench-contracts";
import type { Unit } from "@roubo/shared/work-units-contract";
import { gate, trackerOf, workUnit } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { writeCaseResults, writePlan, writeWorkUnits } from "../test/spec-folder.js";
import { oneStepCase } from "../../shared/test/testbench.js";

const app = express();
app.use(express.json());
app.use("/", router);

const live = useLiveProjects();
const tracker = useLiveTracker("tracker");
let repo: string;

beforeEach(() => {
  repo = live.addProject("p1", { integration: { plugin: tracker.id } }).repoPath;
});

afterEach(() => {
  removeOverrides("p1");
});

const gatesOf = (...units: Unit[]) => writeWorkUnits(repo, "alpha", units);

const regroup = (op: GateOverrideOp) => saveOverrides("p1", { ...emptyGateOverrides(), ops: [op] });

/** The statuses of the cases of the spec, in a plan with these cases. */
function verified(statuses: Record<string, CaseStatus>): void {
  const plan = writePlan(
    repo,
    "alpha",
    Object.keys(statuses).map((id) => oneStepCase(id)),
  );
  writeCaseResults(repo, "alpha", plan, statuses);
}

const stateOf = (externalId: string) => tracker.issue(externalId).currentState;
const methodsCalled = () => tracker.calls().map((call) => call.method);

// A passed gate carrying a GitHub tracker ref: its single L1 gating case passes.
function passedTrackedGate(): void {
  gatesOf(gate("WU-040", ["TC-024"], { tracker: trackerOf("o/r#451") }));
  verified({ "TC-024": "passed" });
}

// The operator-merged gate spanning WU-040 + WU-060 (#911). Its synthetic id
// has no tracker of its own; each SOURCE gate carries a real filed tracker ref, so
// sign-off / reopen / signed-off fan out over the two sources.
const MERGED_ID = mintMergeGateId(["WU-040", "WU-060"]); // MERGED:WU-040+WU-060
const MERGED_PATH = encodeURIComponent(MERGED_ID);

// Two source gates and a recorded merge over them, all cases passing, so the
// effective merged gate is `passed`. `untracked` leaves the second one with no
// tracker.
function passedMergedGate({ untracked = false } = {}): void {
  gatesOf(
    gate("WU-040", ["TC-024"], { tracker: trackerOf("o/r#451") }),
    gate("WU-060", ["TC-025"], untracked ? {} : { tracker: trackerOf("o/r#452") }),
  );
  regroup({ op: "merge", gateIds: ["WU-040", "WU-060"] });
  verified({ "TC-024": "passed", "TC-025": "passed" });
}

// The operator-split source gate WU-040 (covers WU-101 + WU-102) split into two
// parts A/B (#919). The synthetic split parts have no tracker of their own;
// the SOURCE gate carries the real filed tracker ref, so sign-off / reopen /
// signed-off / fix-issue fan out over that single source for every part. All
// parts share the one source: signing off any part closes the source issue.
const SPLIT_A_ID = mintSplitGateId("WU-040", "A"); // SPLIT:WU-040:A
const SPLIT_A_PATH = encodeURIComponent(SPLIT_A_ID);

// The units that the source gate covers name the cases, so each part gets its own.
function passedSplitGate({ untracked = false } = {}): void {
  gatesOf(
    gate("WU-040", ["TC-024", "TC-025"], {
      covers: ["WU-101", "WU-102"],
      ...(untracked ? {} : { tracker: trackerOf("o/r#451") }),
    }),
    workUnit("WU-101", ["TC-024"]),
    workUnit("WU-102", ["TC-025"]),
  );
  regroup({
    op: "split",
    gateId: "WU-040",
    parts: [
      { label: "A", coversWorkUnitIds: ["WU-101"] },
      { label: "B", coversWorkUnitIds: ["WU-102"] },
    ],
  });
  verified({ "TC-024": "passed", "TC-025": "passed" });
}

describe("POST /:projectId/gates/:gateId/sign-off (#833)", () => {
  beforeEach(() => {
    passedTrackedGate();
    tracker.open("o/r#451");
  });

  it("closes the gate's tracker issue and returns signedOff:true on success (AC, VG-NFR-001)", async () => {
    const res = await request(app).post("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("closed");
    expect(res.body).toMatchObject({ gateId: "WU-040", status: "passed", signedOff: true });
  });

  it("is fail-closed: 409 when the gate's status is not passed, without closing", async () => {
    verified({ "TC-024": "not_started" });

    const res = await request(app).post("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/not 'passed'|cannot be signed off/i);
    expect(stateOf("o/r#451")).toBe("open");
  });

  it("is refused while the fix issue that blocks the gate is open, and works once it is closed (VG-FR-010, #2076)", async () => {
    tracker.open("o/r#503");
    tracker.open("o/r#451", { blockedBy: ["o/r#503"] });

    const held = await request(app).post("/p1/gates/WU-040/sign-off");

    expect(held.status).toBe(409);
    expect(held.body.error).toBe(
      "Gate 'WU-040' cannot be signed off: o/r#503 blocks it and is still open. Close it first.",
    );
    expect(stateOf("o/r#451")).toBe("open");

    tracker.closed("o/r#503");
    const res = await request(app).post("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("closed");
  });

  it("is refused with the reason when the tracker cannot say what blocks the gate (#2076)", async () => {
    tracker.refuse("getIssue", "502 Bad Gateway");

    const res = await request(app).post("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(500);
    expect(res.body.error).toContain("502 Bad Gateway");
    expect(stateOf("o/r#451")).toBe("open");
    // The refused read of the blockers is the only request: no close was tried.
    expect(methodsCalled()).toEqual(["getIssue"]);
  });

  it("degrades loudly with 409 when the gate has no tracker issue", async () => {
    gatesOf(gate("WU-040", ["TC-024"]));

    const res = await request(app).post("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no tracker issue/i);
    expect(tracker.calls()).toEqual([]);
  });

  it("404 for an unknown gate id", async () => {
    const res = await request(app).post("/p1/gates/WU-999/sign-off");
    expect(res.status).toBe(404);
  });

  it("maps TrackerActionError no-active-integration to 409", async () => {
    live.saveConfig("p1", {});
    const res = await request(app).post("/p1/gates/WU-040/sign-off");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no-active-integration");
  });

  it("maps TrackerActionError not-consented to 409", async () => {
    removeConsent(tracker.id);
    const res = await request(app).post("/p1/gates/WU-040/sign-off");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("not-consented");
    expect(stateOf("o/r#451")).toBe("open");
  });
});

describe("DELETE /:projectId/gates/:gateId/sign-off reopen (#833)", () => {
  beforeEach(() => {
    passedTrackedGate();
    tracker.closed("o/r#451");
  });

  it("reopens the gate's tracker issue and returns signedOff:false", async () => {
    const res = await request(app).delete("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("open");
    expect(res.body).toMatchObject({ gateId: "WU-040", signedOff: false });
  });

  it("does NOT require status === passed (reopens a non-passed gate)", async () => {
    verified({ "TC-024": "not_started" });

    const res = await request(app).delete("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("open");
    expect(res.body.signedOff).toBe(false);
  });

  it("degrades loudly with 409 when the gate has no tracker issue, without reopening", async () => {
    gatesOf(gate("WU-040", ["TC-024"]));

    const res = await request(app).delete("/p1/gates/WU-040/sign-off");

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no tracker issue/i);
    expect(tracker.calls()).toEqual([]);
  });

  it("404 for an unknown gate id", async () => {
    const res = await request(app).delete("/p1/gates/WU-999/sign-off");
    expect(res.status).toBe(404);
  });

  it("maps a TrackerActionError from reopenGate via handleError (not-consented -> 409)", async () => {
    removeConsent(tracker.id);
    const res = await request(app).delete("/p1/gates/WU-040/sign-off");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("not-consented");
    expect(stateOf("o/r#451")).toBe("closed");
  });
});

describe("GET /:projectId/gates/:gateId derives signedOff from the tracker issue (#833)", () => {
  beforeEach(passedTrackedGate);

  it("signedOff:true for a passed gate whose tracker issue is closed", async () => {
    tracker.closed("o/r#451");
    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "passed", signedOff: true });
  });

  it("signedOff:false for a passed gate whose tracker issue is still open", async () => {
    tracker.open("o/r#451");
    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "passed", signedOff: false });
  });

  it("names the open issues that block a passed gate, and none once it is signed off (#2076)", async () => {
    passedTrackedGate();
    tracker.open("o/r#503");
    tracker.open("o/r#504");
    tracker.open("o/r#451", { blockedBy: ["o/r#504", "o/r#503"] });
    const openBlockers = async () => (await request(app).get("/p1/gates/WU-040")).body.openBlockers;

    expect(await openBlockers()).toEqual(["o/r#503", "o/r#504"]);

    tracker.closed("o/r#504");
    expect(await openBlockers()).toEqual(["o/r#503"]);

    tracker.closed("o/r#451", { blockedBy: ["o/r#503"] });
    expect(await openBlockers()).toEqual([]);
  });

  // The page of a batch reads this after a reload (VG-TC-046).
  it("names the open fix issue of a failed gate too, which is never signed off (#2076)", async () => {
    verified({ "TC-024": "failed" });
    tracker.open("o/r#503");
    tracker.open("o/r#451", { blockedBy: ["o/r#503"] });

    const held = await request(app).get("/p1/gates/WU-040");
    expect(held.body).toMatchObject({
      status: "failed",
      signedOff: false,
      openBlockers: ["o/r#503"],
    });

    tracker.closed("o/r#451");
    const closed = await request(app).get("/p1/gates/WU-040");
    expect(closed.body).toMatchObject({ status: "failed", signedOff: false, openBlockers: [] });
  });

  it("answers for a failed gate after 3 seconds when the tracker does not (#2076)", async () => {
    verified({ "TC-024": "failed" });
    tracker.hang("getIssue");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());

    const answer = request(app)
      .get("/p1/gates/WU-040")
      .then((res) => res);
    await vi.waitFor(() => expect(tracker.callsOf("getIssue")).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(3_000);

    const res = await answer;
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "failed", openBlockers: [] });
  });

  it("asks the tracker only for gates of the spec of the gate, on each route of one gate (#2077)", async () => {
    gatesOf(
      gate("WU-040", ["TC-024"], { tracker: trackerOf("o/r#451") }),
      gate("WU-060", ["TC-024"], { tracker: trackerOf("o/r#452"), depends_on: ["WU-040"] }),
    );
    writeWorkUnits(repo, "beta", [gate("WU-900", ["TC-900"], { tracker: trackerOf("o/r#900") })]);
    const plan = writePlan(repo, "beta", [oneStepCase("TC-900")]);
    writeCaseResults(repo, "beta", plan, { "TC-900": "passed" });
    for (const id of ["o/r#451", "o/r#452", "o/r#900"]) tracker.open(id);
    const asked = () => [
      ...new Set(tracker.calls().map((call) => (call.params as { externalId: string }).externalId)),
    ];

    const read = await request(app).get("/p1/gates/WU-060");
    expect(read.body).toMatchObject({ gateId: "WU-060", blockedBy: ["WU-040"] });
    await request(app).post("/p1/gates/WU-040/sign-off").expect(200);
    expect((await request(app).get("/p1/gates/WU-060")).body.blockedBy).toEqual([]);
    await request(app).delete("/p1/gates/WU-040/sign-off").expect(200);

    expect(asked().sort()).toEqual(["o/r#451", "o/r#452"]);
  });

  it("lists a non-passed gate WITHOUT any plugin RPC (bounds RPCs)", async () => {
    tracker.closed("o/r#451");
    verified({ "TC-024": "not_started" });
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    expect(res.body.gates[0]).toMatchObject({ status: "pending", signedOff: false });
    expect(tracker.calls()).toEqual([]);
  });

  it("signedOff:false and fail-closed (no 500) when the getIssue RPC throws", async () => {
    tracker.closed("o/r#451");
    tracker.refuse("getIssue", "network down");
    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body.signedOff).toBe(false);
    expect(methodsCalled()).toEqual(["getIssue"]);
  });

  it("signedOff:false (no RPC) for a passed gate when no integration is active", async () => {
    tracker.closed("o/r#451");
    live.saveConfig("p1", {});
    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "passed", signedOff: false });
    expect(tracker.calls()).toEqual([]);
  });

  it("the list endpoint also projects signedOff for each gate", async () => {
    tracker.closed("o/r#451");
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    expect(res.body.gates).toHaveLength(1);
    expect(res.body.gates[0]).toMatchObject({ gateId: "WU-040", signedOff: true });
  });

  // A contract-conformant tracker has a BARE `ref` (issue number), with the full
  // owner/repo carried in `url`. The GitHub plugin knows an issue only by its
  // qualified id.
  it("reads the issue of a bare tracker.ref by its qualified owner/repo#<n> id (issue #1006)", async () => {
    gatesOf(gate("WU-040", ["TC-024"], { tracker: trackerOf("1033") }));
    tracker.closed("o/r#1033");

    const res = await request(app).get("/p1/gates/WU-040");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "passed", signedOff: true });
  });
});

describe("merged gate sign-off / reopen / signedOff (#911)", () => {
  it("signs off a passed merged gate by closing EVERY source gate's tracker issue", async () => {
    passedMergedGate();
    tracker.open("o/r#451");
    tracker.open("o/r#452");

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("closed");
    expect(stateOf("o/r#452")).toBe("closed");
    expect(res.body).toMatchObject({ gateId: MERGED_ID, status: "passed", signedOff: true });
  });

  it("reopens a merged gate by reopening EVERY source gate's tracker issue", async () => {
    passedMergedGate();
    tracker.closed("o/r#451");
    tracker.closed("o/r#452");

    const res = await request(app).delete(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("open");
    expect(stateOf("o/r#452")).toBe("open");
    expect(res.body).toMatchObject({ gateId: MERGED_ID, signedOff: false });
  });

  it("GET derives signedOff:true only when ALL source issues are done", async () => {
    passedMergedGate();
    tracker.closed("o/r#451");
    tracker.open("o/r#452");
    const some = await request(app).get(`/p1/gates/${MERGED_PATH}`);
    expect(some.status).toBe(200);
    expect(some.body).toMatchObject({ status: "passed", signedOff: false });

    tracker.closed("o/r#452");
    const all = await request(app).get(`/p1/gates/${MERGED_PATH}`);
    expect(all.body).toMatchObject({ status: "passed", signedOff: true });
  });

  it("closes no source issue while an open issue blocks one of them (#2076)", async () => {
    passedMergedGate();
    tracker.open("o/r#503");
    tracker.open("o/r#451");
    tracker.open("o/r#452", { blockedBy: ["o/r#503"] });

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("o/r#503 blocks it and is still open");
    expect([stateOf("o/r#451"), stateOf("o/r#452")]).toEqual(["open", "open"]);
  });

  it("degrades loudly with 409 when a source gate has no tracker issue, without closing any", async () => {
    passedMergedGate({ untracked: true });
    tracker.open("o/r#451");

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no tracker issue/i);
    expect(stateOf("o/r#451")).toBe("open");
  });

  it("is fail-closed: 409 when the merged gate is not passed, without closing any source", async () => {
    passedMergedGate();
    verified({ "TC-024": "passed", "TC-025": "not_started" });
    tracker.open("o/r#451");

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/not 'passed'|cannot be signed off/i);
    expect(stateOf("o/r#451")).toBe("open");
  });

  it("is not held by a source issue that blocks another one, because it closes both (#2076)", async () => {
    passedMergedGate();
    tracker.open("o/r#451");
    tracker.open("o/r#452", { blockedBy: ["o/r#451"] });

    const gate = await request(app).get(`/p1/gates/${MERGED_PATH}`);
    expect(gate.body.openBlockers).toEqual([]);

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);
    expect(res.status).toBe(200);
    expect([stateOf("o/r#451"), stateOf("o/r#452")]).toEqual(["closed", "closed"]);
  });

  it("closes no source issue when the tracker does not have one of them (#2076)", async () => {
    passedMergedGate();
    tracker.open("o/r#451");

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(500);
    expect(res.body.error).toContain("No issue o/r#452");
    expect(stateOf("o/r#451")).toBe("open");
  });

  it("surfaces an error from a source close (partial progress accepted)", async () => {
    passedMergedGate();
    tracker.open("o/r#451");
    tracker.open("o/r#452", { allowedTransitions: [] });

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/sign-off`);

    expect(res.status).toBe(500);
    expect(res.body.error).toContain("tracker issue o/r#452 exposes no done-bound transition");
    expect(stateOf("o/r#451")).toBe("closed");
  });
});

describe("split gate sign-off / reopen / signedOff (#919)", () => {
  it("signs off a passed split gate by closing the SOURCE gate's tracker issue", async () => {
    passedSplitGate();
    tracker.open("o/r#451");

    const res = await request(app).post(`/p1/gates/${SPLIT_A_PATH}/sign-off`);

    expect(res.status).toBe(200);
    // The synthetic split part has no tracker of its own: sign-off fans out over the
    // one real source gate (WU-040), closing its filed issue exactly once.
    expect(stateOf("o/r#451")).toBe("closed");
    expect(methodsCalled().filter((method) => method === "applyTransition")).toHaveLength(1);
    expect(res.body).toMatchObject({ gateId: SPLIT_A_ID, status: "passed", signedOff: true });
  });

  it("reopens a split gate by reopening the SOURCE gate's tracker issue", async () => {
    passedSplitGate();
    tracker.closed("o/r#451");

    const res = await request(app).delete(`/p1/gates/${SPLIT_A_PATH}/sign-off`);

    expect(res.status).toBe(200);
    expect(stateOf("o/r#451")).toBe("open");
    expect(res.body).toMatchObject({ gateId: SPLIT_A_ID, signedOff: false });
  });

  it("GET derives signedOff from the source issue", async () => {
    passedSplitGate();
    tracker.closed("o/r#451");

    const res = await request(app).get(`/p1/gates/${SPLIT_A_PATH}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "passed", signedOff: true });
  });

  it("degrades loudly with 409 when the source gate has no tracker issue, without closing", async () => {
    passedSplitGate({ untracked: true });

    const res = await request(app).post(`/p1/gates/${SPLIT_A_PATH}/sign-off`);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no tracker issue/i);
    expect(tracker.calls()).toEqual([]);
  });

  it("is fail-closed: 409 when the split part is not passed, without closing", async () => {
    passedSplitGate();
    // Part A gates only TC-024.
    verified({ "TC-024": "not_started", "TC-025": "passed" });
    tracker.open("o/r#451");

    const res = await request(app).post(`/p1/gates/${SPLIT_A_PATH}/sign-off`);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/not 'passed'|cannot be signed off/i);
    expect(stateOf("o/r#451")).toBe("open");
  });

  it("404 for an unknown split part id", async () => {
    passedSplitGate();
    const res = await request(app).post(
      `/p1/gates/${encodeURIComponent("SPLIT:WU-040:Z")}/sign-off`,
    );
    expect(res.status).toBe(404);
  });
});

describe("fix-issue filing fans out over source gates (#911/#919)", () => {
  const failure = { failedCaseId: "TC-024", notes: "Login button is inert." };

  it("files a fix issue against the split gate's SOURCE tracker ref rather than 409ing", async () => {
    passedSplitGate();
    verified({ "TC-024": "failed", "TC-025": "passed" });
    tracker.open("o/r#451");

    const res = await request(app).post(`/p1/gates/${SPLIT_A_PATH}/fix-issues`).send(failure);

    expect(res.status).toBe(201);
    // The split part is blockable via the tracker ref of its single source gate.
    expect(tracker.issue(res.body.fixIssueRef).blocks).toEqual(["o/r#451"]);
  });

  it("files ONE fix issue blocking EVERY source ref for a merged gate (additionalGateRefs)", async () => {
    passedMergedGate();
    verified({ "TC-024": "failed", "TC-025": "passed" });
    tracker.open("o/r#451");
    tracker.open("o/r#452");

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/fix-issues`).send(failure);

    expect(res.status).toBe(201);
    // One fix issue blocks BOTH source gates (mirrors "sign-off closes every source").
    expect(tracker.issue(res.body.fixIssueRef).blocks).toEqual(["o/r#451", "o/r#452"]);
    expect(methodsCalled().filter((method) => method === "createIssue")).toHaveLength(1);
  });

  it("409 when a merged gate's source has no tracker, without filing", async () => {
    passedMergedGate({ untracked: true });
    verified({ "TC-024": "failed", "TC-025": "passed" });

    const res = await request(app).post(`/p1/gates/${MERGED_PATH}/fix-issues`).send(failure);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no tracker issue/i);
    expect(tracker.calls()).toEqual([]);
  });
});
