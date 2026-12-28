// The routes of the TestBench, over the specs of a real repository, the worktree
// of a real bench and the state files of the app.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import { OPERATOR } from "../test/git-identity.js";
import router from "./testbench.js";
import { removeOverrides, saveOverrides } from "../services/gate-override-store.js";
import * as state from "../services/state.js";
import { emptyGateOverrides } from "@roubo/shared/gate-overrides-contract";
import type { Case } from "@roubo/shared/testbench-contracts";
import type { Bench } from "@roubo/shared";
import { gate } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import {
  specDir,
  writeCaseResults,
  writeManifest,
  writePlan,
  writeWorkUnits,
} from "../test/spec-folder.js";
import { oneStepCase } from "../../shared/test/testbench.js";

const app = express();
app.use(express.json());
app.use("/", router);

const live = useLiveProjects();
// The repository of the project, where the spec of the bench was picked.
let repo: string;
// The worktree of the bench: the files that the TestBench reads and writes (#494).
let worktree: string;

const SLUG = "testbench";
const casesUrl = "/p1/benches/1/testbench/cases";
const planUrl = "/p1/benches/1/testbench/plan";

// #1162 (SATCA-FR-018): a spec with no record is live.
const LIVE_LIFECYCLE = {
  archived: false,
  reason: null,
  supersededBy: null,
  recordError: null,
};

const cases = (...ids: string[]) => ids.map((id) => oneStepCase(id));
const idsOf = (list: { id: string }[]) => list.map((c) => c.id);
const planFile = (slug: string, root = repo) => path.join(specDir(root, slug), "test-cases.json");

function openTestbench(overrides: Partial<Bench> = {}): void {
  live.addBench(
    {
      projectId: "p1",
      variant: "testbench",
      focusedSpecPath: planFile(SLUG),
      workspacePath: worktree,
    },
    overrides,
  );
}

/** The result that the worktree has for the case. */
async function resultOf(caseId: string) {
  const res = await request(app).get(planUrl);
  return res.body.results?.caseResults[caseId];
}

beforeEach(() => {
  repo = live.addProject("p1").repoPath;
  worktree = path.join(live.dir, "bench-1");
  // The plan of the worktree has a case that the one of the repository lacks.
  writePlan(repo, SLUG, cases("TC-001"));
  writePlan(worktree, SLUG, cases("TC-001", "TC-002"));
  openTestbench();
});

describe("GET /:projectId/testbench/specs", () => {
  it("returns discovered specs and invalid specs", async () => {
    fs.writeFileSync(planFile("broken"), "{");
    const res = await request(app).get("/p1/testbench/specs");
    expect(res.status).toBe(200);
    expect(res.body.specs).toEqual([
      expect.objectContaining({ slug: SLUG, path: planFile(SLUG), caseCount: 1 }),
    ]);
    expect(res.body.invalid).toEqual([
      { slug: "broken", path: planFile("broken"), errors: ["test-cases.json is not valid JSON"] },
    ]);
  });

  it("returns 404 for an unknown project", async () => {
    const res = await request(app).get("/p2/testbench/specs");
    expect(res.status).toBe(404);
  });
});

describe("POST /:projectId/testbench/specs/validate", () => {
  const url = "/p1/testbench/specs/validate";

  it("returns 200 with the validation result on success", async () => {
    const res = await request(app)
      .post(url)
      .send({ path: planFile(SLUG) });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, slug: SLUG, caseCount: 1 });
  });

  it("returns 400 with errors on validation failure", async () => {
    const res = await request(app).post(url).send({ path: "/etc" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, errors: ["path escapes the project repository"] });
  });

  it("returns 400 when path is missing from the body", async () => {
    const res = await request(app).post(url).send({});
    expect(res.status).toBe(400);
  });
});

// #1166, SATCA-FR-020/FR-021/FR-028.
describe("PUT /:projectId/testbench/specs/:slug/lifecycle", () => {
  const url = `/p1/testbench/specs/${SLUG}/lifecycle`;
  const recordIn = (root: string) => {
    const file = path.join(specDir(root, SLUG), "manifest.json");
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).lifecycle : undefined;
  };

  it("archives a spec against the PROJECT repoPath and returns the re-read state", async () => {
    const lifecycle = { archived: true, reason: "Shipped in #212" };

    const res = await request(app).put(url).send({ lifecycle });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      archived: true,
      reason: "Shipped in #212",
      supersededBy: null,
      recordError: null,
    });
    // The project repoPath, NOT a bench worktree: the picker is project-scoped.
    expect(recordIn(repo)).toEqual(lifecycle);
    expect(recordIn(worktree)).toBeUndefined();
  });

  it("clears the record when lifecycle is null (the reversal)", async () => {
    writeManifest(repo, SLUG, { slug: SLUG, lifecycle: { archived: true } });

    const res = await request(app).put(url).send({ lifecycle: null });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(LIVE_LIFECYCLE);
    expect(recordIn(repo)).toBeUndefined();
  });

  it.each([
    ["a record the published schema does not accept", { lifecycle: { archived: false } }],
    ["an unrecognised key inside the record", { lifecycle: { archived: true, retired: true } }],
    ["a body missing the lifecycle key entirely", {}],
    ["a spec superseding itself", { lifecycle: { archived: true, supersededBy: SLUG } }],
  ])("rejects %s", async (_what, body) => {
    const res = await request(app).put(url).send(body);
    expect(res.status).toBe(400);
    expect(recordIn(repo)).toBeUndefined();
  });

  it("accepts a supersededBy naming an existing sibling spec", async () => {
    writePlan(repo, "successor", cases("TC-009"));
    const lifecycle = { archived: true, supersededBy: "successor" };

    const res = await request(app).put(url).send({ lifecycle });

    expect(res.status).toBe(200);
    expect(res.body.supersededBy).toBe("successor");
    expect(recordIn(repo)).toEqual(lifecycle);
  });

  it("rejects a supersededBy that names no spec in the project (FR-028)", async () => {
    const res = await request(app)
      .put(url)
      .send({ lifecycle: { archived: true, supersededBy: "not-a-real-spec" } });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("not-a-real-spec");
    expect(recordIn(repo)).toBeUndefined();
  });

  it("returns 400 for an unsafe slug", async () => {
    const res = await request(app)
      .put("/p1/testbench/specs/..%2F..%2Fetc/lifecycle")
      .send({ lifecycle: { archived: true } });
    expect(res.status).toBe(400);
  });

  it("returns 404 when the spec folder does not exist", async () => {
    const res = await request(app)
      .put("/p1/testbench/specs/ghost/lifecycle")
      .send({ lifecycle: { archived: true } });
    expect(res.status).toBe(404);
  });

  it("returns 409 when an existing manifest cannot be parsed, and leaves it as it is", async () => {
    const manifest = writeManifest(repo, SLUG, "{");

    const res = await request(app)
      .put(url)
      .send({ lifecycle: { archived: true } });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("not valid JSON");
    expect(fs.readFileSync(manifest, "utf8")).toBe("{");
  });

  it("returns 404 for an unknown project", async () => {
    const res = await request(app)
      .put(`/p2/testbench/specs/${SLUG}/lifecycle`)
      .send({ lifecycle: { archived: true } });
    expect(res.status).toBe(404);
  });
});

describe("GET /:projectId/benches/:id/testbench/plan", () => {
  it("returns the plan of the bench worktree, with no results yet (fail-open)", async () => {
    const res = await request(app).get(planUrl);
    expect(res.status).toBe(200);
    expect(idsOf(res.body.plan.cases)).toEqual(["TC-001", "TC-002"]);
    expect(res.body).toMatchObject({ results: null, stale: false, recovered: true });
  });

  // #1162 (SATCA-FR-018): the response carries the focused spec's read-only
  // lifecycle state, read from the BENCH's own workspace (not the project repo
  // discovery walks), so an open panel can say the spec it shows is archived.
  describe("focused-spec lifecycle (#1162)", () => {
    it("reports a live spec, reading the bench worktree and not the project repo", async () => {
      writeManifest(repo, SLUG, { slug: SLUG, lifecycle: { archived: true } });
      const res = await request(app).get(planUrl);
      expect(res.status).toBe(200);
      expect(res.body.lifecycle).toEqual(LIVE_LIFECYCLE);
    });

    it("reports an archived spec with its recorded reason and the superseding slug", async () => {
      writeManifest(worktree, SLUG, {
        slug: SLUG,
        lifecycle: { archived: true, reason: "Shipped in #212", supersededBy: "billing-v2" },
      });
      const res = await request(app).get(planUrl);
      expect(res.status).toBe(200);
      expect(res.body.lifecycle).toEqual({
        archived: true,
        reason: "Shipped in #212",
        supersededBy: "billing-v2",
        recordError: null,
      });
    });

    it("attaches the lifecycle on the ?gateIds= filtered branch too", async () => {
      writeManifest(worktree, SLUG, { slug: SLUG, lifecycle: { archived: true } });
      const res = await request(app).get(`${planUrl}?gateIds=WU-100`);
      expect(res.status).toBe(200);
      expect(res.body.lifecycle.archived).toBe(true);
      expect(res.body.filteredToGateIds).toEqual(["WU-100"]);
    });
  });

  it("returns 400 for a non-numeric bench id", async () => {
    const res = await request(app).get("/p1/benches/abc/testbench/plan");
    expect(res.status).toBe(400);
  });

  it("returns 404 when the bench is missing", async () => {
    const res = await request(app).get("/p1/benches/2/testbench/plan");
    expect(res.status).toBe(404);
  });

  it("returns 400 when the bench is not a testbench", async () => {
    live.addBench({ projectId: "p1", id: 2, workspacePath: worktree });
    const res = await request(app).get("/p1/benches/2/testbench/plan");
    expect(res.status).toBe(400);
  });

  // #494: an error-state bench with a blank workspacePath must fail cleanly (400),
  // never write to / read from a bogus root.
  it("returns 400 when the bench has no workspace path", async () => {
    openTestbench({ workspacePath: "" });
    const res = await request(app).get(planUrl);
    expect(res.status).toBe(400);
  });

  it("returns 404 when the worktree has no plan for the spec", async () => {
    fs.rmSync(planFile(SLUG, worktree));
    const res = await request(app).get(planUrl);
    expect(res.status).toBe(404);
  });

  // #1473: the client refetches the plan after every mark, note and reconcile,
  // so one person working quickly passes 30 reads a minute. The limiter stays
  // mounted (express-rate-limit sets the draft-7 headers when it runs) but must
  // not answer that use with a 429.
  it("serves more than 30 plan reads a minute", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      statuses.push((await request(app).get(planUrl)).status);
    }
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
    const res = await request(app).get(planUrl);
    expect(res.headers["ratelimit"]).toBeDefined();
    const policyLimit = Number.parseInt(String(res.headers["ratelimit-policy"]), 10);
    expect(policyLimit).toBeGreaterThanOrEqual(600);
  });
});

describe("GET plan with ?gateIds= subset filter (FR-008, AC2)", () => {
  const casesOf = async (...gateIds: string[]) => {
    const res = await request(app).get(
      `${planUrl}?gateIds=${encodeURIComponent(gateIds.join(","))}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.filteredToGateIds).toEqual(gateIds);
    return idsOf(res.body.plan.cases);
  };

  beforeEach(() => {
    writePlan(worktree, SLUG, cases("TC-001", "TC-002", "TC-003", "TC-004"));
    writeWorkUnits(worktree, SLUG, [
      gate("WU-100", ["TC-001", "TC-002"]),
      gate("WU-200", ["TC-002", "TC-003"]),
    ]);
  });

  afterEach(() => {
    removeOverrides("p1");
  });

  it("returns the unchanged full plan with no marker when ?gateIds is absent", async () => {
    const res = await request(app).get(planUrl);
    expect(res.status).toBe(200);
    expect(res.body.plan.cases).toHaveLength(4);
    expect(res.body.filteredToGateIds).toBeUndefined();
  });

  it("narrows the plan to the union of the named gates' test_case_ids and adds the marker", async () => {
    expect(await casesOf("WU-100", "WU-200")).toEqual(["TC-001", "TC-002", "TC-003"]);
  });

  it("filters to a single gate's cases", async () => {
    expect(await casesOf("WU-100")).toEqual(["TC-001", "TC-002"]);
  });

  // #1696: the per-case currency follows the filter, so it names no case outside
  // the filtered plan.
  it("narrows currentCaseIds to the filtered cases", async () => {
    await request(app).put(`${casesUrl}/TC-001/observations/O1`).send({ result: "pass" });
    await request(app).put(`${casesUrl}/TC-004/observations/O1`).send({ result: "pass" });
    const all = await request(app).get(planUrl);
    expect(all.body.currentCaseIds).toEqual(expect.arrayContaining(["TC-001", "TC-004"]));

    const res = await request(app).get(`${planUrl}?gateIds=WU-100`);

    expect(res.status).toBe(200);
    expect(res.body.currentCaseIds).toContain("TC-001");
    expect(res.body.currentCaseIds).not.toContain("TC-004");
  });

  it("narrows staleCaseIds to the filtered cases", async () => {
    await request(app).put(`${casesUrl}/TC-001/observations/O1`).send({ result: "pass" });
    await request(app).put(`${casesUrl}/TC-004/observations/O1`).send({ result: "pass" });
    const edited = cases("TC-001", "TC-002", "TC-003", "TC-004").map((c) => ({
      ...c,
      title: `${c.title} (revised)`,
    }));
    writePlan(worktree, SLUG, edited);
    const all = await request(app).get(planUrl);
    expect(all.body.staleCaseIds).toEqual(["TC-001", "TC-004"]);

    const res = await request(app).get(`${planUrl}?gateIds=WU-100`);

    expect(res.body.staleCaseIds).toEqual(["TC-001"]);
    expect(res.body.reconcilable).toBe(false);
  });

  it("treats an unknown gate id as contributing nothing", async () => {
    expect(await casesOf("WU-999")).toEqual([]);
  });

  it("400 for a present-but-invalid work-units.json in the filter path", async () => {
    writeWorkUnits(worktree, SLUG, [gate("WU-100", [])]);
    const res = await request(app).get(`${planUrl}?gateIds=WU-100`);
    expect(res.status).toBe(400);
    expect(res.body.errors).toHaveLength(1);
  });

  // #913: a synthetic operator-merged gate id (MERGED:...) matches no raw
  // work-unit id, so the subset filter must resolve the EFFECTIVE (override-
  // applied) gates. With a recorded merge of WU-100 + WU-200, the merged batch
  // resolves to the deduped union of both source gates' cases, not zero.
  it("resolves a synthetic merged gate id to the deduped union of its source gates' cases", async () => {
    saveOverrides("p1", {
      ...emptyGateOverrides(),
      ops: [{ op: "merge", gateIds: ["WU-100", "WU-200"] }],
    });
    expect(await casesOf("MERGED:WU-100+WU-200")).toEqual(["TC-001", "TC-002", "TC-003"]);
  });

  // #913: resolving effective gates loads the project's overrides document. A
  // corrupt one is a misconfiguration (400), not a 500, mirroring gates.ts.
  it("400 for a corrupt/invalid persisted gate-overrides document in the filter path", async () => {
    saveOverrides("p1", emptyGateOverrides());
    const file = path.join(state.getRouboDir(), "gate-overrides", "p1.json");
    fs.writeFileSync(file, JSON.stringify({ ...emptyGateOverrides(), ops: [{ op: "drop" }] }));
    const res = await request(app).get(`${planUrl}?gateIds=WU-100`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("SCHEMA");
  });
});

describe("PUT mark observation", () => {
  const url = `${casesUrl}/TC-001/observations/O1`;

  it("marks an observation in the bench worktree, and clears it with null (#510)", async () => {
    const marked = await request(app).put(url).send({ result: "pass" });
    expect(marked.status).toBe(200);
    expect(marked.body).toMatchObject({
      derivedStatus: "passed",
      observationMarks: { O1: { result: "pass", author: OPERATOR } },
    });
    expect(await resultOf("TC-001")).toEqual(marked.body);
    expect(fs.existsSync(path.join(specDir(repo, SLUG), "test-results.json"))).toBe(false);

    const cleared = await request(app).put(url).send({ result: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ derivedStatus: "not_started", observationMarks: {} });
    expect(await resultOf("TC-001")).toEqual(cleared.body);
  });

  it("returns 400 for an invalid result value", async () => {
    const res = await request(app).put(url).send({ result: "maybe" });
    expect(res.status).toBe(400);
    expect(await resultOf("TC-001")).toBeUndefined();
  });
});

describe("PUT set status override", () => {
  const url = `${casesUrl}/TC-001/status`;

  it("sets an override, and clears it with null", async () => {
    const set = await request(app).put(url).send({ override: "blocked" });
    expect(set.status).toBe(200);
    expect(set.body.statusOverride).toMatchObject({ status: "blocked", author: OPERATOR });
    expect(await resultOf("TC-001")).toEqual(set.body);

    const cleared = await request(app).put(url).send({ override: null });
    expect(cleared.status).toBe(200);
    expect(await resultOf("TC-001")).not.toHaveProperty("statusOverride");
  });

  it("returns 400 for an invalid status", async () => {
    const res = await request(app).put(url).send({ override: "nonsense" });
    expect(res.status).toBe(400);
    expect(await resultOf("TC-001")).toBeUndefined();
  });
});

// #1167 (SATCA-FR-019/FR-021): the case lifecycle write path. The writer's own
// filesystem, path-safety, and conflict behaviour is covered in
// server/lib/testbench-lifecycle-write.int.test.ts.
describe("PUT set case lifecycle", () => {
  const url = `${casesUrl}/TC-001/lifecycle`;
  const retired = { state: "retired", reason: "gone" };

  /** The fingerprint of the plan that the client loaded. */
  const fingerprint = async (): Promise<string> =>
    (await request(app).get(planUrl)).body.caseFileFingerprint;

  const lifecycleOnDisk = () =>
    (JSON.parse(fs.readFileSync(planFile(SLUG, worktree), "utf8")).cases as Case[])[0].lifecycle;

  const write = (lifecycle: unknown, ifMatch: string, target = url) =>
    request(app).put(target).set("If-Match", ifMatch).send({ lifecycle });

  it("records a retirement, and restores the case with a null lifecycle", async () => {
    const res = await write(retired, await fingerprint());
    expect(res.status).toBe(200);
    expect(res.body.case).toMatchObject({ id: "TC-001", lifecycle: retired });
    expect(lifecycleOnDisk()).toEqual(retired);

    // The answer has the fingerprint for the next write.
    const restored = await write(null, res.body.caseFileFingerprint);
    expect(restored.status).toBe(200);
    expect(lifecycleOnDisk()).toBeUndefined();
  });

  it("returns 400 without an If-Match precondition", async () => {
    const res = await request(app).put(url).send({ lifecycle: retired });
    expect(res.status).toBe(400);
    expect(lifecycleOnDisk()).toBeUndefined();
  });

  it.each([
    ["a retirement with no reason", { state: "retired", reason: "" }],
    ["a supersession with no replacement", { state: "superseded" }],
    ["an unknown lifecycle state", { state: "archived" }],
  ])("returns 400 for %s", async (_what, lifecycle) => {
    const res = await write(lifecycle, await fingerprint());
    expect(res.status).toBe(400);
    expect(lifecycleOnDisk()).toBeUndefined();
  });

  it("maps an unknown case id to 404", async () => {
    const res = await write(retired, await fingerprint(), `${casesUrl}/TC-099/lifecycle`);
    expect(res.status).toBe(404);
  });

  it("maps a missing case file to 404", async () => {
    const loaded = await fingerprint();
    fs.rmSync(planFile(SLUG, worktree));
    const res = await write(null, loaded);
    expect(res.status).toBe(404);
  });

  it("maps a concurrent modification to 409 carrying the current fingerprint", async () => {
    const loaded = await fingerprint();
    writePlan(worktree, SLUG, cases("TC-001", "TC-002", "TC-003"));

    const res = await write(retired, loaded);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("case-file-conflict");
    expect(res.body.caseFileFingerprint).toBe(await fingerprint());
    expect(res.body.error).toMatch(/reload/i);
    expect(lifecycleOnDisk()).toBeUndefined();
  });
});

describe("POST append note", () => {
  const url = `${casesUrl}/TC-001/notes`;

  it("appends a note and returns 201", async () => {
    const res = await request(app).post(url).send({ text: "looks good" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ text: "looks good", author: OPERATOR });
    expect((await resultOf("TC-001")).notes).toEqual([res.body]);
  });

  it.each([
    ["on empty text", { text: "   " }],
    ["when text is missing", {}],
  ])("returns 400 %s", async (_what, body) => {
    const res = await request(app).post(url).send(body);
    expect(res.status).toBe(400);
    expect(await resultOf("TC-001")).toBeUndefined();
  });
});

describe("POST reconcile", () => {
  const url = "/p1/benches/1/testbench/reconcile";

  // Results of a plan that had TC-099 and did not have TC-002.
  beforeEach(() => {
    writeCaseResults(worktree, SLUG, "an older plan", { "TC-001": "passed", "TC-099": "passed" });
  });

  it("returns the preview without confirm, and changes nothing", async () => {
    const before = await resultOf("TC-099");
    const res = await request(app).post(url).send({});
    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(false);
    expect(res.body.classification).toMatchObject({ added: ["TC-002"], removed: ["TC-099"] });
    expect(await resultOf("TC-099")).toEqual(before);
  });

  it("applies on confirm, and keeps the result of a removed case as an orphan", async () => {
    const res = await request(app).post(url).send({ confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(true);
    expect(await resultOf("TC-099")).toMatchObject({ orphaned: true });
  });

  it("removes the orphans with purgeOrphans", async () => {
    const res = await request(app).post(url).send({ confirm: true, purgeOrphans: true });
    expect(res.status).toBe(200);
    expect(await resultOf("TC-099")).toBeUndefined();
    expect(await resultOf("TC-001")).toBeDefined();
  });

  it("returns 400 for a non-boolean confirm", async () => {
    const res = await request(app).post(url).send({ confirm: "yes" });
    expect(res.status).toBe(400);
  });
});

describe("PUT re-point focus", () => {
  const url = "/p1/benches/1/testbench/focus";
  const savedFocus = () => live.persisted("p1", 1)?.focusedSpecPath;

  it("re-points and returns the updated bench", async () => {
    writePlan(repo, "other", cases("TC-009"));
    const res = await request(app)
      .put(url)
      .send({ focusedSpecPath: planFile("other") });
    expect(res.status).toBe(200);
    expect(res.body.focusedSpecPath).toBe(planFile("other"));
    expect(savedFocus()).toBe(planFile("other"));
  });

  it.each([
    ["an empty focusedSpecPath", ""],
    ["a path outside the specs of the project", "/etc/passwd"],
  ])("returns 400 on %s", async (_what, focusedSpecPath) => {
    const res = await request(app).put(url).send({ focusedSpecPath });
    expect(res.status).toBe(400);
    expect(savedFocus()).toBe(planFile(SLUG));
  });

  it("returns 404 for a bench that is not there", async () => {
    const res = await request(app)
      .put("/p1/benches/2/testbench/focus")
      .send({ focusedSpecPath: planFile(SLUG) });
    expect(res.status).toBe(404);
  });
});

// #1169 (SATCA-FR-028/FR-029): the replacement picker's read-only candidate
// endpoint. It returns the requested spec's cases plus the TRANSITIVE CLOSURE of
// their pointer graph, so the client can preview a candidate pointer with the
// same shared resolver the gate uses. Rooted at the BENCH's own workspace, like
// the plan route.
describe("GET /:projectId/benches/:id/testbench/replacement-candidates", () => {
  const url = "/p1/benches/1/testbench/replacement-candidates";
  const pointer = { state: "superseded", replacement: "verify-gate:VG-TC-004" } as const;

  beforeEach(() => {
    writePlan(worktree, SLUG, [
      oneStepCase("TC-001"),
      oneStepCase("TC-002", { lifecycle: pointer }),
    ]);
    writePlan(worktree, "verify-gate", cases("VG-TC-004"));
  });

  it("returns the focused spec's cases plus every spec its pointers reach", async () => {
    const res = await request(app).get(url);

    expect(res.status).toBe(200);
    expect(res.body.originSlug).toBe(SLUG);
    expect(res.body.slug).toBe(SLUG);
    // The cross-spec pointer pulled verify-gate into the closure, so the client
    // can resolve the chain rather than reporting "target spec not supplied".
    expect(Object.keys(res.body.plans).sort()).toEqual([SLUG, "verify-gate"]);
    expect(res.body.plans[SLUG].specSlug).toBe(SLUG);
    // Trimmed to what a picker row needs; steps are not shipped.
    expect(res.body.plans[SLUG].cases).toEqual([
      { id: "TC-001", title: "case TC-001", area: "test-area", level: 1 },
      { id: "TC-002", title: "case TC-002", area: "test-area", level: 1, lifecycle: pointer },
    ]);
    // The specs of the bench worktree: the repository has the first one only. A
    // case with a lifecycle record is not live, so the count leaves it out.
    expect(res.body.specs).toEqual([
      { slug: SLUG, caseCount: 1, archived: false },
      { slug: "verify-gate", caseCount: 1, archived: false },
    ]);
  });

  it("lists another spec's cases on request, keeping the origin spec supplied", async () => {
    const res = await request(app).get(`${url}?slug=verify-gate`);

    expect(res.status).toBe(200);
    expect(res.body.slug).toBe("verify-gate");
    expect(res.body.originSlug).toBe(SLUG);
    // The origin spec is always in the closure: the resolution the picker
    // previews starts from a case that lives there.
    expect(Object.keys(res.body.plans).sort()).toEqual([SLUG, "verify-gate"]);
    expect(idsOf(res.body.plans["verify-gate"].cases)).toEqual(["VG-TC-004"]);
  });

  it("carries an archived spec's record, and only archived specs have one", async () => {
    const lifecycle = {
      archived: true,
      reason: "folded in",
      supersededBy: "integration-plugins",
    };
    writeManifest(worktree, "verify-gate", { slug: "verify-gate", lifecycle });

    const res = await request(app).get(url);

    expect(res.status).toBe(200);
    // Absence is the live state, so testbench has no entry at all.
    expect(res.body.specLifecycles).toEqual({ "verify-gate": lifecycle });
    // The archived spec's cases are still offered; it is the resolver that
    // refuses to land in it, not the loader that hides it.
    expect(res.body.plans["verify-gate"].cases).toHaveLength(1);
    expect(res.body.specs[1]).toMatchObject({ slug: "verify-gate", archived: true });
  });

  it("404s for a slug this workspace does not have", async () => {
    writePlan(repo, "only-in-the-project", cases("TC-009"));
    const res = await request(app).get(`${url}?slug=only-in-the-project`);
    expect(res.status).toBe(404);
  });

  it("refuses a traversal slug that points at a plan outside the specs", async () => {
    fs.copyFileSync(planFile(SLUG, worktree), path.join(live.dir, "test-cases.json"));
    const res = await request(app).get(`${url}?slug=${encodeURIComponent("../..")}`);
    expect(res.status).toBe(404);
  });

  it("fails open per spec: an unreadable spec in the closure is simply absent", async () => {
    fs.writeFileSync(planFile("verify-gate", worktree), "{");

    const res = await request(app).get(url);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body.plans)).toEqual([SLUG]);
  });

  it("404s for an unknown project", async () => {
    const res = await request(app).get("/p2/benches/1/testbench/replacement-candidates");
    expect(res.status).toBe(404);
  });
});
