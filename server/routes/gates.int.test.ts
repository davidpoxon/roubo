// The routes of the verify gates, over the specs of a real repository, a real
// tracker plugin and the state files of the app.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import "../test/git-identity.js";

// Every write request of this file counts against the one window of the write
// limiter, which the router makes when it loads. So the limiter is the real one
// with a higher limit: it still sends its headers, and no test gets a 429 from the
// requests of the tests before it.
// The limits the router asked for, before the override, for the #1473 test.
const requestedLimits = vi.hoisted(() => [] as unknown[]);

vi.mock("express-rate-limit", async () => {
  const actual = await vi.importActual<typeof import("express-rate-limit")>("express-rate-limit");
  const realRateLimit = actual.default;
  return {
    ...actual,
    default: (options: Parameters<typeof realRateLimit>[0]) => {
      requestedLimits.push(options?.limit);
      return realRateLimit({ ...options, limit: 100_000 });
    },
  };
});

import router from "./gates.js";
import { loadOverrides, removeOverrides } from "../services/gate-override-store.js";
import { canonicalizeCase } from "@roubo/shared/testbench-canonicalize";
import type { Case, CaseStatus, TestResultsFile } from "@roubo/shared/testbench-contracts";
import type { Unit } from "@roubo/shared/work-units-contract";
import { gate, trackerOf, workUnit } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { consoleLines } from "../test/output.js";
import {
  makeCase,
  specDir,
  writeCaseResults,
  writePlan,
  writeWorkUnits,
} from "../test/spec-folder.js";
import { caseResult } from "../../shared/test/testbench.js";

const app = express();
app.use(express.json());
app.use("/", router);

const live = useLiveProjects();
const tracker = useLiveTracker("tracker");
// It does not declare that it can file an issue or link two issues.
useLiveTracker("limited-tracker", { capabilities: {} });
let repo: string;

beforeEach(() => {
  repo = live.addProject("p1").repoPath;
});

afterEach(() => {
  removeOverrides("p1");
});

const cases = (...ids: string[]) => ids.map((id) => makeCase(id));

/** Write the plan of a spec with these cases, and a current result for each of these statuses. */
function verified(
  planCases: Case[],
  statuses: Record<string, CaseStatus>,
  { slug = "alpha", root = repo } = {},
): void {
  writeCaseResults(root, slug, writePlan(root, slug, planCases), statuses);
}

const gatesOf = (slug: string, ...units: Unit[]) => writeWorkUnits(repo, slug, units);

const gateIds = (gates: { gateId: string }[]) => gates.map((g) => g.gateId);

function noteTexts(caseId: string, root = repo): string[] {
  const file = path.join(specDir(root, "alpha"), "test-results.json");
  const results = JSON.parse(fs.readFileSync(file, "utf8")) as TestResultsFile;
  return (results.caseResults[caseId]?.notes ?? []).map((note) => note.text);
}

describe("GET /:projectId/gates", () => {
  it("returns a GateState per verify unit", async () => {
    gatesOf(
      "alpha",
      gate("WU-100", ["TC-001"], { covers: ["WU-001"] }),
      gate("WU-200", ["TC-002"], { covers: ["WU-002"] }),
    );
    verified(cases("TC-001", "TC-002"), { "TC-001": "passed", "TC-002": "passed" });

    const res = await request(app).get("/p1/gates");

    expect(res.status).toBe(200);
    expect(res.body.gates).toHaveLength(2);
    expect(res.body.gates[0]).toMatchObject({ gateId: "WU-100", status: "passed" });
    expect(res.body.gates[1]).toMatchObject({ gateId: "WU-200", status: "passed" });
    // All specs valid: no skipped-spec diagnostics (#874).
    expect(res.body.invalidSpecs).toEqual([]);
  });

  it("returns empty gates + empty invalidSpecs when there are no gates", async () => {
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ gates: [], invalidSpecs: [] });
  });

  it("404 when the project is not registered", async () => {
    const res = await request(app).get("/p2/gates");
    expect(res.status).toBe(404);
  });

  // #874: a present-but-invalid work-units.json on the all-specs path is no longer
  // a 400. The load surfaces it as an `invalidSpecs` diagnostic (200) so the client
  // can warn the operator, while the valid specs' gates still load (the #803
  // resilience is preserved).
  it("surfaces invalidSpecs (200, not 400) for a broken spec while valid gates still load", async () => {
    gatesOf("alpha", gate("WU-100", ["TC-001"], { covers: ["WU-001"] }));
    verified(cases("TC-001"), { "TC-001": "passed" });
    gatesOf("broken", gate("WU-200", []));
    const logged = consoleLines();

    const res = await request(app).get("/p1/gates");

    expect(res.status).toBe(200);
    expect(res.body.gates).toHaveLength(1);
    expect(res.body.gates[0]).toMatchObject({ gateId: "WU-100", status: "passed" });
    expect(res.body.invalidSpecs).toEqual([
      { slug: "broken", errors: [expect.stringContaining("must list at least one test case id")] },
    ]);
    expect(logged).toEqual([expect.stringContaining('Skipping spec "broken"')]);
  });

  // #952: the Batches overview must show only the bench's focused spec, the way the
  // Cases tab already does, instead of aggregating every spec's gates project-wide.
  // A `?slug=` query param scopes the load to that single spec.
  describe("with two specs", () => {
    beforeEach(() => {
      gatesOf("brigade", gate("WU-001", ["TC-001"], { covers: ["WU-001"] }));
      gatesOf("fire-warden", gate("FWM-WU-001", ["TC-050"], { covers: ["FWM-WU-001"] }));
    });

    it("scopes the list to the focused spec when ?slug is given (#952)", async () => {
      const res = await request(app).get("/p1/gates?slug=brigade");
      expect(res.status).toBe(200);
      expect(gateIds(res.body.gates)).toEqual(["WU-001"]);
    });

    it("returns every spec's gates when no ?slug is given (backward compatible, #952)", async () => {
      const res = await request(app).get("/p1/gates");
      expect(res.status).toBe(200);
      expect(gateIds(res.body.gates).sort()).toEqual(["FWM-WU-001", "WU-001"]);
    });
  });

  // #952 / VG-NFR-001: the single-slug loader path skips the per-entry
  // assertSafeIdentifier guard the all-specs enumeration applies, so an unsafe slug
  // must be rejected at the HTTP boundary before it reaches the loader.
  it("400 for a path-traversal ?slug (#952, VG-NFR-001)", async () => {
    const res = await request(app).get("/p1/gates?slug=..%2F..%2Fetc");
    expect(res.status).toBe(400);
  });

  it("400 for a repeated ?slug=a&slug=b (non-string) query (#952)", async () => {
    const res = await request(app).get("/p1/gates?slug=alpha&slug=beta");
    expect(res.status).toBe(400);
  });
});

describe("GET /:projectId/gates/:gateId", () => {
  beforeEach(() => {
    gatesOf("alpha", gate("WU-100", ["TC-001", "TC-002"], { covers: ["WU-001", "WU-002"] }));
  });

  it("404 for an unknown gate id", async () => {
    const res = await request(app).get("/p1/gates/WU-999");
    expect(res.status).toBe(404);
  });

  it("a non-passed (pending) gate carries unresolvedCaseIds and coveringUnitIds", async () => {
    verified(cases("TC-001", "TC-002"), { "TC-001": "passed", "TC-002": "not_started" });
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.gateId).toBe("WU-100");
    expect(res.body.status).toBe("pending");
    expect(res.body.unresolvedCaseIds).toEqual(["TC-002"]);
    expect(res.body.coveringUnitIds).toEqual(["WU-001", "WU-002"]);
  });

  it("VG-TC-017: a failed gate names its unresolved case and the units that it covers", async () => {
    vi.mocked(workUnitLoader.loadVerifyUnits).mockReturnValue([
      loaded(
        "alpha",
        gate("WU-040", ["TC-019", "TC-020", "TC-024"], ["WU-031", "WU-032", "WU-033"]),
      ),
    ]);
    vi.mocked(testbenchStore.readPlanAndResults).mockReturnValue(
      planAndResults([planCase("TC-019", 1), planCase("TC-020", 1), planCase("TC-024", 1)], {
        "TC-019": caseResult("failed"),
        "TC-020": caseResult("passed"),
        "TC-024": caseResult("passed"),
      }) as never,
    );
    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.body).toMatchObject({
      status: "failed",
      unresolvedCaseIds: ["TC-019"],
      coveringUnitIds: ["WU-031", "WU-032", "WU-033"],
    });
  });

  it("excludes L3/L4 cases from the gating set (AC3)", async () => {
    // TC-002 is L4: it is tracked but excluded from the gate, so even though it is
    // not_started the gate passes on the L1 case alone.
    verified([makeCase("TC-001"), makeCase("TC-002", { level: 4 })], {
      "TC-001": "passed",
      "TC-002": "not_started",
    });
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("passed");
    expect(res.body.unresolvedCaseIds).toEqual([]);
  });

  it("fails closed to stale (never passed) when the spec has no plan", async () => {
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("stale");
    expect(res.body.unresolvedCaseIds).toEqual(["TC-001", "TC-002"]);
    expect(res.body.coveringUnitIds).toEqual(["WU-001", "WU-002"]);
  });

  it("reads as stale when no results are recorded yet (never passed)", async () => {
    writePlan(repo, "alpha", cases("TC-001", "TC-002"));
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("stale");
  });

  it("reads as stale (never passed) when recorded results are stale (plan changed since verification)", async () => {
    // Every gating case is passed in the recorded results, but the stored plan
    // hash no longer matches the live plan. The gate must read stale, not passed: a
    // batch verified against an out-of-date plan is unverified against the current
    // one (VG-NFR-007 fail-closed, never a false-pass).
    writePlan(repo, "alpha", cases("TC-001", "TC-002"));
    writeCaseResults(repo, "alpha", "an older plan", { "TC-001": "passed", "TC-002": "passed" });
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("stale");
    expect(res.body.unresolvedCaseIds).toEqual(["TC-001", "TC-002"]);
  });

  // #1407: under a stale file a result is still current when it was judged against
  // the body that its case has now, and the gate is stale only while one of its own
  // gating cases has no current result.
  const current = (id: string) => ({
    ...caseResult("passed"),
    caseCanon: canonicalizeCase(makeCase(id)),
  });

  it("reads stale while one gating case has no current result under stale results", async () => {
    writePlan(repo, "alpha", cases("TC-001", "TC-002"));
    writeCaseResults(repo, "alpha", "an older plan", {
      "TC-001": current("TC-001"),
      "TC-002": "passed",
    });
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("stale");
    expect(res.body.unresolvedCaseIds).toEqual(["TC-002"]);
  });

  it("passes once every gating case holds a current result under stale results", async () => {
    writePlan(repo, "alpha", cases("TC-001", "TC-002"));
    writeCaseResults(repo, "alpha", "an older plan", {
      "TC-001": current("TC-001"),
      "TC-002": current("TC-002"),
    });
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("passed");
    expect(res.body.unresolvedCaseIds).toEqual([]);
  });
});

describe("rate limiting", () => {
  // #1473: gate reads are refetched after every mark, so one person working
  // quickly passes 30 a minute. Reads allow 600; writes keep their tighter cap.
  it("asks for a read limit of 600 a minute and keeps the write limit at 20", () => {
    // gates.ts creates the read limiter first, then the write limiter.
    expect(requestedLimits).toEqual([600, 20]);
  });

  it("attaches RateLimit response headers on the list route (limiter is mounted)", async () => {
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    // express-rate-limit (draft-7) sets these headers when the limiter runs.
    expect(res.headers["ratelimit"]).toBeDefined();
    expect(res.headers["ratelimit-policy"]).toBeDefined();
  });

  it("attaches RateLimit response headers on the detail route (limiter is mounted)", async () => {
    gatesOf("alpha", gate("WU-100", ["TC-001"]));
    const res = await request(app).get("/p1/gates/WU-100");
    expect(res.status).toBe(200);
    expect(res.headers["ratelimit"]).toBeDefined();
    expect(res.headers["ratelimit-policy"]).toBeDefined();
  });
});

describe("POST /:projectId/gates/merge", () => {
  // Two pending gates ready to merge (VG-TC-022 shape).
  beforeEach(() => {
    gatesOf(
      "alpha",
      gate("PHASE-2", ["TC-019", "TC-020"], { covers: ["WU-031", "WU-032"] }),
      gate("PHASE-3", ["TC-030"], { covers: ["WU-050"] }),
    );
    verified(cases("TC-019", "TC-020", "TC-030"), { "TC-019": "not_started" });
  });

  it("merges two pending gates and persists the op (AC1, VG-TC-022)", async () => {
    const res = await request(app)
      .post("/p1/gates/merge")
      .send({ gateIds: ["PHASE-2", "PHASE-3"] });
    expect(res.status).toBe(200);
    // The recomputed list has one combined gate, sources gone.
    expect(gateIds(res.body)).toEqual(["MERGED:PHASE-2+PHASE-3"]);
    expect(loadOverrides("p1").ops).toEqual([{ op: "merge", gateIds: ["PHASE-2", "PHASE-3"] }]);
    // The next read has the same gate.
    const after = await request(app).get("/p1/gates");
    expect(gateIds(after.body.gates)).toEqual(["MERGED:PHASE-2+PHASE-3"]);
  });

  it("400 when fewer than two gate ids are given", async () => {
    const res = await request(app)
      .post("/p1/gates/merge")
      .send({ gateIds: ["PHASE-2"] });
    expect(res.status).toBe(400);
    expect(loadOverrides("p1").ops).toEqual([]);
  });

  it("400 for an unknown gate id", async () => {
    const res = await request(app)
      .post("/p1/gates/merge")
      .send({ gateIds: ["PHASE-2", "GHOST"] });
    expect(res.status).toBe(400);
    expect(loadOverrides("p1").ops).toEqual([]);
  });

  it("409 when an involved gate is signed off (passed) (AC3)", async () => {
    verified(cases("TC-019", "TC-020", "TC-030"), {
      "TC-019": "passed",
      "TC-020": "passed",
      "TC-030": "passed",
    });
    const res = await request(app)
      .post("/p1/gates/merge")
      .send({ gateIds: ["PHASE-2", "PHASE-3"] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/signed off|passed/i);
    expect(loadOverrides("p1").ops).toEqual([]);
  });
});

describe("POST /:projectId/gates/split", () => {
  // One pending gate covering WU-031..034 (VG-TC-023 shape).
  const covered = {
    "WU-031": "TC-019",
    "WU-032": "TC-020",
    "WU-033": "TC-024",
    "WU-034": "TC-025",
  };
  const parts = [
    { label: "A", coversWorkUnitIds: ["WU-031", "WU-032"] },
    { label: "B", coversWorkUnitIds: ["WU-033", "WU-034"] },
  ];

  beforeEach(() => {
    gatesOf(
      "alpha",
      gate("PHASE-2", Object.values(covered), { covers: Object.keys(covered) }),
      ...Object.entries(covered).map(([id, caseId]) => workUnit(id, [caseId])),
    );
    verified(cases(...Object.values(covered)), { "TC-019": "not_started" });
  });

  it("splits a pending gate into two and persists the op (AC2, VG-TC-023)", async () => {
    const res = await request(app).post("/p1/gates/split").send({ gateId: "PHASE-2", parts });
    expect(res.status).toBe(200);
    expect(gateIds(res.body)).toEqual(["SPLIT:PHASE-2:A", "SPLIT:PHASE-2:B"]);
    expect(loadOverrides("p1").ops).toEqual([{ op: "split", gateId: "PHASE-2", parts }]);
  });

  it("400 when the parts do not partition the source covers (loss)", async () => {
    const res = await request(app)
      .post("/p1/gates/split")
      .send({
        gateId: "PHASE-2",
        parts: [
          { label: "A", coversWorkUnitIds: ["WU-031"] },
          { label: "B", coversWorkUnitIds: ["WU-032"] },
        ],
      });
    expect(res.status).toBe(400);
    expect(loadOverrides("p1").ops).toEqual([]);
  });

  it("400 for fewer than two parts", async () => {
    const res = await request(app)
      .post("/p1/gates/split")
      .send({ gateId: "PHASE-2", parts: [{ label: "A", coversWorkUnitIds: ["WU-031"] }] });
    expect(res.status).toBe(400);
  });

  it("409 when the gate is signed off (passed) (AC3)", async () => {
    verified(cases(...Object.values(covered)), {
      "TC-019": "passed",
      "TC-020": "passed",
      "TC-024": "passed",
      "TC-025": "passed",
    });
    const res = await request(app).post("/p1/gates/split").send({ gateId: "PHASE-2", parts });
    expect(res.status).toBe(409);
    expect(loadOverrides("p1").ops).toEqual([]);
  });
});

describe("DELETE /:projectId/gates/overrides", () => {
  it("resets the operator regroupings (204)", async () => {
    gatesOf("alpha", gate("PHASE-2", ["TC-019"]), gate("PHASE-3", ["TC-030"]));
    await request(app)
      .post("/p1/gates/merge")
      .send({ gateIds: ["PHASE-2", "PHASE-3"] });

    const res = await request(app).delete("/p1/gates/overrides");

    expect(res.status).toBe(204);
    const after = await request(app).get("/p1/gates");
    expect(gateIds(after.body.gates)).toEqual(["PHASE-2", "PHASE-3"]);
  });

  it("404 when the project is not registered", async () => {
    const res = await request(app).delete("/p2/gates/overrides");
    expect(res.status).toBe(404);
  });
});

describe("POST /:projectId/gates/:gateId/fix-issues", () => {
  const url = "/p1/gates/WU-040/fix-issues";
  const failure = { failedCaseId: "TC-024", notes: "Login button is inert." };

  function useGate(root: string): void {
    writeWorkUnits(root, "alpha", [gate("WU-040", ["TC-024"], { tracker: trackerOf("o/r#451") })]);
    verified(cases("TC-024"), { "TC-024": "failed" }, { root });
  }

  beforeEach(() => {
    live.saveConfig("p1", { integration: { plugin: tracker.id } });
    useGate(repo);
    tracker.open("o/r#451");
  });

  it("201 with a complete record on full success, recording the note (VG-TC-045, VG-TC-046)", async () => {
    const res = await request(app).post(url).send(failure);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      gateRef: "o/r#451",
      failedCaseId: "TC-024",
      linkStatus: "complete",
    });
    // The issue holds the notes of the verifier, and it blocks the gate.
    expect(tracker.issue(res.body.fixIssueRef)).toMatchObject({
      externalId: expect.stringMatching(/^o\/r#\d+$/),
      body: "Login button is inert.",
      blocks: ["o/r#451"],
    });
    expect(tracker.issue("o/r#451").blockedBy).toEqual([res.body.fixIssueRef]);
    // The notes are in the results of the gate's spec as well.
    expect(noteTexts("TC-024")).toEqual(["Login button is inert."]);
  });

  it("qualifies a contract-conformant bare tracker.ref into owner/repo#<n> before filing (issue #1006)", async () => {
    // A BARE `ref` (issue number), with owner/repo carried in `url`.
    gatesOf("alpha", gate("WU-040", ["TC-024"], { tracker: trackerOf("1033") }));
    tracker.open("o/r#1033");

    const res = await request(app).post(url).send(failure);

    expect(res.status).toBe(201);
    expect(res.body.gateRef).toBe("o/r#1033");
    expect(tracker.issue("o/r#1033").blockedBy).toEqual([res.body.fixIssueRef]);
  });

  it("207 with link_pending when the link step failed after create (VG-TC-052)", async () => {
    tracker.refuse("addBlockedBy", "the tracker is down");

    const res = await request(app).post(url).send(failure);

    expect(res.status).toBe(207);
    expect(res.body.linkStatus).toBe("link_pending");
    expect(tracker.issue(res.body.fixIssueRef).blocks).toEqual([]);
  });

  it("a link-only retry (existingFixRef) skips the note append and returns 201 (VG-TC-052)", async () => {
    tracker.open("o/r#452");

    const res = await request(app)
      .post(url)
      .send({ ...failure, existingFixRef: "o/r#452" });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ fixIssueRef: "o/r#452", linkStatus: "complete" });
    expect(tracker.issue("o/r#451").blockedBy).toEqual(["o/r#452"]);
    expect(tracker.calls().map((call) => call.method)).toEqual(["addBlockedBy"]);
    expect(noteTexts("TC-024")).toEqual([]);
  });

  it("422 and no tracker call when notes are empty (VG-TC-053)", async () => {
    const res = await request(app)
      .post(url)
      .send({ ...failure, notes: "   " });

    expect(res.status).toBe(422);
    expect(tracker.calls()).toEqual([]);
    expect(noteTexts("TC-024")).toEqual([]);
  });

  it("rejects a path-escaping evidence write before any tracker call (VG-TC-049)", async () => {
    const res = await request(app)
      .post(url)
      .send({ ...failure, evidence: "../../outside-workspace/secrets.txt" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/escapes/i);
    // No issue is filed for a rejected write.
    expect(tracker.calls()).toEqual([]);
  });

  // #903 (mirrors VG-TC-052): a link inside the spec that points outside the repo
  // passes the lexical resolveWithin check but is caught by the realpath barrier at
  // the evidence sink. The folder of the evidence is not there yet, on purpose: the
  // barrier must run BEFORE mkdirSync, which would follow the link and make it.
  it("rejects evidence below a link in the spec folder that leaves the repo, and creates nothing outside (#903)", async () => {
    const outside = path.join(live.dir, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(specDir(repo, "alpha"), "logs"), "dir");

    const res = await request(app)
      .post(url)
      .send({ ...failure, evidence: "logs/today/secrets.txt" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/escapes/i);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(tracker.calls()).toEqual([]);
  });

  // #903 no-false-reject guard: when the repo root legitimately sits under a
  // symlinked prefix (e.g. macOS /var/folders -> /private/var), the realpath-to-
  // realpath comparison keeps the evidence write inside the root, so it must still
  // succeed rather than being wrongly rejected.
  it("writes evidence when the repo root sits under a symlinked prefix (no false reject, #903)", async () => {
    const realParent = path.join(live.dir, "real-parent");
    fs.mkdirSync(realParent);
    const linkParent = path.join(live.dir, "link-parent");
    fs.symlinkSync(realParent, linkParent, "dir");
    const linked = path.join(linkParent, "repo");
    live.addProject(
      "p2",
      { integration: { plugin: tracker.id }, components: {}, ports: {} },
      linked,
    );
    useGate(linked);

    const res = await request(app)
      .post("/p2/gates/WU-040/fix-issues")
      .send({ ...failure, evidence: "evidence.txt" });

    expect(res.status).toBe(201);
    const written = path.join(linked, ".specifications", "alpha", "evidence.txt");
    expect(fs.readFileSync(written, "utf8")).toBe("Login button is inert.");
  });

  it("422 when the active integration plugin lacks the capability (VG-TC-051)", async () => {
    live.saveConfig("p1", { integration: { plugin: "limited-tracker" } });

    const res = await request(app).post(url).send(failure);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe("capability-absent");
  });

  it("409 when no active integration is configured", async () => {
    live.saveConfig("p1", {});

    const res = await request(app).post(url).send(failure);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no-active-integration");
  });

  it("404 for an unknown gate id", async () => {
    const res = await request(app)
      .post("/p1/gates/WU-999/fix-issues")
      .send({ failedCaseId: "TC-024", notes: "x" });
    expect(res.status).toBe(404);
  });

  it("409 when the gate has no tracker issue to block, and 400 for a missing failedCaseId", async () => {
    const missingId = await request(app).post(url).send({ notes: "x" });
    expect(missingId.status).toBe(400);

    // No-tracker gate: a fix issue cannot be wired to a gate with no block target.
    gatesOf("alpha", gate("WU-040", ["TC-024"]));
    const noTracker = await request(app).post(url).send({ failedCaseId: "TC-024", notes: "x" });
    expect(noTracker.status).toBe(409);
    expect(tracker.calls()).toEqual([]);
  });
});

// #910: a TestBench writes observation marks under its OWN worktree
// (bench.workspacePath/.specifications/<slug>/test-results.json, #494), but a gate
// is project-level. So the results come from a live TestBench that is focused on
// the slug of the gate, and only without one from the repository of the project.
describe("gate evaluation reads results from a focused TestBench worktree (#910)", () => {
  let worktree: string;

  beforeEach(() => {
    worktree = path.join(live.dir, "testbench-1");
    gatesOf("alpha", gate("WU-040", ["TC-019", "TC-024"], { covers: ["WU-031", "WU-032"] }));
  });

  function openTestbench(focusedSpecPath: string): void {
    live.addBench({
      projectId: "p1",
      variant: "testbench",
      workspacePath: worktree,
      focusedSpecPath,
    });
  }

  const planOf = (slug: string) => path.join(repo, ".specifications", slug, "test-cases.json");

  function verifiedIn(root: string, status: CaseStatus): void {
    verified(cases("TC-019", "TC-024"), { "TC-019": status, "TC-024": status }, { root });
  }

  it("flips the gate Pending->Passed when the focused worktree has the marks the project repo lacks", async () => {
    verifiedIn(repo, "not_started");
    verifiedIn(worktree, "passed");
    const before = await request(app).get("/p1/gates/WU-040");
    expect(before.body.status).toBe("pending");

    openTestbench(planOf("alpha"));

    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("passed");
    expect(res.body.unresolvedCaseIds).toEqual([]);
  });

  it("falls back to the project repoPath when no focused TestBench matches the slug (no regression)", async () => {
    verifiedIn(repo, "passed");
    verifiedIn(worktree, "not_started");
    writePlan(repo, "beta", cases("TC-001"));
    openTestbench(planOf("beta"));

    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("passed");
  });

  it("skips a TestBench whose focusedSpecPath is malformed and falls back (fail-closed)", async () => {
    verifiedIn(repo, "passed");
    verifiedIn(worktree, "not_started");
    openTestbench(path.join(live.dir, "elsewhere", "alpha", "test-cases.json"));

    const res = await request(app).get("/p1/gates/WU-040");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("passed");
  });
});

describe("GET /:projectId/gates milestone + gatingCaseIds projection (#914)", () => {
  it("projects the gate's milestone and its full narrowed gatingCaseIds", async () => {
    gatesOf("alpha", gate("WU-100", ["TC-001", "TC-002"], { milestone: "Phase 1: Evaluator" }));
    verified(cases("TC-001", "TC-002"), { "TC-001": "passed", "TC-002": "passed" });
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    expect(res.body.gates[0]).toMatchObject({
      gateId: "WU-100",
      milestone: "Phase 1: Evaluator",
      status: "passed",
      // The full gating set is projected even on a passed gate, so the overview's
      // count traces to the same set the evaluator gates on.
      gatingCaseIds: ["TC-001", "TC-002"],
      blockedBy: [],
    });
  });

  it("projects milestone: null when the gate unit carries none (e.g. synthetic gate)", async () => {
    gatesOf("alpha", gate("WU-100", ["TC-001"]));
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    expect(res.body.gates[0].milestone).toBeNull();
  });

  it("narrows gatingCaseIds by the default policy (excludes L3/L4)", async () => {
    gatesOf("alpha", gate("WU-100", ["TC-001", "TC-002"]));
    // TC-002 is L4: tracked but excluded from the gating set.
    verified([makeCase("TC-001"), makeCase("TC-002", { level: 4 })], {
      "TC-001": "passed",
      "TC-002": "not_started",
    });
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    expect(res.body.gates[0].gatingCaseIds).toEqual(["TC-001"]);
  });
});

describe("GET /:projectId/gates blockedBy derivation (#914, VG-FR-001)", () => {
  // Two verify gates in one spec: the downstream gate's own depends_on names the
  // upstream gate, so the derivation resolves WU-GATE-1 as its upstream blocker.
  const upstream = gate("WU-GATE-1", ["TC-UP"], { tracker: trackerOf("o/r#10") });
  const downstream = gate("WU-GATE-2", ["TC-DOWN"], {
    covers: ["WU-D"],
    depends_on: ["WU-GATE-1"],
  });

  function verifiedUpstream(status: CaseStatus): void {
    verified(cases("TC-UP", "TC-DOWN"), { "TC-UP": status, "TC-DOWN": "not_started" });
  }

  it("lists an upstream gate in blockedBy while it is not signed off", async () => {
    gatesOf("alpha", upstream, downstream);
    verifiedUpstream("not_started");

    const res = await request(app).get("/p1/gates");

    expect(res.status).toBe(200);
    const [up, down] = res.body.gates;
    expect(down).toMatchObject({ gateId: "WU-GATE-2", blockedBy: ["WU-GATE-1"] });
    // The upstream gate has no upstream of its own.
    expect(up).toMatchObject({ gateId: "WU-GATE-1", blockedBy: [] });
    // The route of one gate reads the sign-off of the others as well.
    const one = await request(app).get("/p1/gates/WU-GATE-2");
    expect(one.body).toEqual(down);
  });

  it("clears the upstream from blockedBy once it is signed off (AC2)", async () => {
    gatesOf("alpha", upstream, downstream);
    verifiedUpstream("passed");
    live.saveConfig("p1", { integration: { plugin: tracker.id } });
    tracker.closed("o/r#10");

    const res = await request(app).get("/p1/gates");

    expect(res.status).toBe(200);
    const [up, down] = res.body.gates;
    expect(up.signedOff).toBe(true);
    // The upstream is signed off, so it no longer blocks the downstream phase.
    expect(down.blockedBy).toEqual([]);
  });

  it("derives an upstream blocker from a covered unit's depends_on (graph path)", async () => {
    // The downstream gate's own depends_on is empty; the blocker is reached through
    // a unit it covers (WU-D depends_on WU-GATE-1) via the local unit graph.
    gatesOf(
      "alpha",
      upstream,
      gate("WU-GATE-2", ["TC-DOWN"], { covers: ["WU-D"] }),
      workUnit("WU-D", [], { depends_on: ["WU-GATE-1"] }),
    );
    verifiedUpstream("not_started");

    const res = await request(app).get("/p1/gates");

    expect(res.status).toBe(200);
    expect(res.body.gates[1]).toMatchObject({ gateId: "WU-GATE-2", blockedBy: ["WU-GATE-1"] });
  });
});

// #1164: the route is the caller that threads the lifecycle resolution into the
// pure evaluator (SATCA-FR-012). These cover the wiring, not the rules; the rules
// themselves are locked in server/lib/gate-evaluator.test.ts.
describe("GET /:projectId/gates lifecycle-aware evaluation (#1164, SATCA-FR-008, SATCA-FR-011)", () => {
  const retired = (id: string) =>
    makeCase(id, { lifecycle: { state: "retired", reason: "folded in" } });
  const superseded = (id: string, replacement: string) =>
    makeCase(id, { lifecycle: { state: "superseded", replacement } });

  async function onlyGate() {
    const res = await request(app).get("/p1/gates");
    expect(res.status).toBe(200);
    return res.body.gates[0];
  }

  beforeEach(() => {
    gatesOf("alpha", gate("WU-100", ["TC-001"]));
  });

  it("drops a retired case from the projected gating set and lets the gate pass", async () => {
    gatesOf("alpha", gate("WU-100", ["TC-001", "TC-002"]));
    verified([makeCase("TC-001"), retired("TC-002")], {
      "TC-001": "passed",
      "TC-002": "not_started",
    });
    expect(await onlyGate()).toMatchObject({ gatingCaseIds: ["TC-001"], status: "passed" });
  });

  it("reads a same-spec supersession through to the replacement's recorded status", async () => {
    verified([superseded("TC-001", "TC-009"), makeCase("TC-009")], { "TC-009": "failed" });
    expect(await onlyGate()).toMatchObject({ status: "failed", unresolvedCaseIds: ["TC-001"] });
  });

  it("projects emptyReason so a lifecycle-emptied set is distinguishable from a policy-emptied one", async () => {
    verified([retired("TC-001")], { "TC-001": "passed" });
    expect(await onlyGate()).toMatchObject({ status: "no_gating_cases", emptyReason: "lifecycle" });

    verified([makeCase("TC-001", { level: 4 })], { "TC-001": "passed" });
    expect(await onlyGate()).toMatchObject({ status: "no_gating_cases", emptyReason: "policy" });
  });

  it("leaves a gate with a lifecycle-free plan untouched (emptyReason null)", async () => {
    verified(cases("TC-001"), { "TC-001": "passed" });
    expect(await onlyGate()).toMatchObject({ status: "passed", emptyReason: null });
  });

  // A bare same-spec pointer never reaches the load of another spec, so these use a
  // pointer with the slug of one. Every failure mode below must degrade to
  // unresolved, never to a pass (SATCA-FR-010, VG-NFR-007).
  describe("cross-spec pointers (#1164, SATCA-FR-009, SATCA-FR-012)", () => {
    // The origin spec "alpha" declares one L1 case superseded into "beta".
    beforeEach(() => {
      verified([superseded("TC-001", "beta:TC-009")], {});
    });

    it("resolves the pointer and reads the replacement's status when the target spec is supplied", async () => {
      verified(cases("TC-009"), { "TC-009": "passed" }, { slug: "beta" });
      // The DECLARED id stays the gating id; only its status comes from "beta".
      expect(await onlyGate()).toMatchObject({ gatingCaseIds: ["TC-001"], status: "passed" });
    });

    it("does not report passed when the target spec's own results are stale", async () => {
      writePlan(repo, "beta", cases("TC-009"));
      writeCaseResults(repo, "beta", "an older plan", { "TC-009": "passed" });
      // The plan is still supplied, so the pointer resolves; the stale results are
      // withheld, so the replacement's status is unknown rather than an old pass.
      const state = await onlyGate();
      expect(state.status).not.toBe("passed");
      expect(state.unresolvedCaseIds).toEqual(["TC-001"]);
    });

    // #1407: a stale target spec still contributes the results that are current
    // against its own plan, so a pointer landing on one of them reads its status.
    it("reads the replacement's status when its result is current under the target's stale file", async () => {
      writePlan(repo, "beta", cases("TC-009", "TC-010"));
      writeCaseResults(repo, "beta", "an older plan", {
        "TC-009": { ...caseResult("passed"), caseCanon: canonicalizeCase(makeCase("TC-009")) },
        "TC-010": "passed",
      });
      expect(await onlyGate()).toMatchObject({ status: "passed" });
    });

    it("does not report passed when the target spec cannot be read at all", async () => {
      const state = await onlyGate();
      expect(state.status).not.toBe("passed");
      expect(state.unresolvedCaseIds).toEqual(["TC-001"]);
    });
  });
});
