// GET /:projectId/specbench/specs/:slug/summary: the units-and-gates summary
// that the Set up Spec Bench dialog shows (SB-FR-001, SB-TC-006 step 2), and
// the delivery record committed where a new bench's worktree would start
// (SB-FR-003, SB-TC-007 step 2).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import type { DeliveryRecord } from "@roubo/shared/delivery-observation-contract";

import * as projectRegistry from "../services/project-registry.js";
import {
  DELIVERY_RECORD_MAX_BYTES,
  loadCommittedDeliveryRecord,
} from "../lib/delivery-record-loader.js";
import router from "./specbench-specs.js";
import { gate, workUnit } from "../test/gates.js";
import { useLiveProjects } from "../test/live-projects.js";
import { initRepository, useRepository } from "../test/repository.js";
import { specDir, writeWorkUnits } from "../test/spec-folder.js";
import { git } from "../../shared/test/git.js";

const FIXTURE_RECORD = fileURLToPath(
  new URL("../../shared/__fixtures__/delivery-record.json", import.meta.url),
);

function writeRecord(slug: string, body: unknown, root = repo): string {
  const folder = path.join(root, ".specifications", slug);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, DELIVERY_RECORD_FILE), JSON.stringify(body));
  return path.join(".specifications", slug, DELIVERY_RECORD_FILE);
}

function commitRecord(slug: string, body: unknown, root = repo): void {
  git(root, "add", "--", writeRecord(slug, body, root));
  git(root, "commit", "-q", "-m", "record");
}

function twoUnitsIn(): DeliveryRecord {
  const record = JSON.parse(fs.readFileSync(FIXTURE_RECORD, "utf8")) as DeliveryRecord;
  record.units = record.units.map((item) => ({
    ...item,
    status: item.id === "A" || item.id === "B" ? "done" : "pending",
  }));
  return record;
}

function deliveryOf(record: DeliveryRecord, unitsDone: number) {
  return {
    deliveryId: record.delivery_id,
    lifecycleState: record.lifecycle.state,
    unitsDone,
    units: record.units.length,
  };
}

function useWorktreeSource(branchFromDefault: boolean, pullLatest: boolean): void {
  projectRegistry.updateProjectSettings("demo", {
    worktreeSource: { branchFromDefault, pullLatest },
  });
}

// An origin for the checkout, with `main` as its default branch, and a second
// clone of it that pushes there.
function withOrigin(): string {
  const origin = path.join(scratch, "origin.git");
  git(scratch, "clone", "-q", "--bare", repo, origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "fetch", "-q", "origin");
  git(repo, "remote", "set-head", "origin", "main");
  const other = path.join(scratch, "other");
  git(scratch, "clone", "-q", origin, other);
  return other;
}

const SUMMARY = "/api/projects/demo/specbench/specs/fixture-spec/summary";

const live = useLiveProjects();
const copyRepository = useRepository(initRepository);
let scratch: string;
let repo: string;

const app = express();
app.use("/api/projects", router);

beforeEach(() => {
  scratch = live.dir;
  repo = path.join(scratch, "repo");
  copyRepository(repo);
  live.addProject("demo", {}, repo);
  useWorktreeSource(false, false);
});

describe("GET /:projectId/specbench/specs/:slug/summary", () => {
  it("SB-TC-006: counts the spec's delivery units and its verify gates", async () => {
    writeWorkUnits(repo, "fixture-spec", [
      workUnit("A"),
      workUnit("B"),
      gate("G1", ["TC-001"]),
      workUnit("C"),
      gate("G2", ["TC-001"]),
      workUnit("D", ["TC-001"], { kind: "e2e" }),
    ]);
    const res = await request(app).get("/api/projects/demo/specbench/specs/fixture-spec/summary");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 4, gates: 2 });
  });

  it("SB-TC-007: names the progress and lifecycle state of a committed delivery record", async () => {
    const record = twoUnitsIn();
    commitRecord("fixture-spec", record);
    const res = await request(app).get(SUMMARY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      slug: "fixture-spec",
      units: 0,
      gates: 0,
      delivery: deliveryOf(record, 2),
    });
  });

  it("SB-TC-007: names no delivery for a record copied into the checkout but not committed", async () => {
    writeRecord("fixture-spec", twoUnitsIn());
    const res = await request(app).get(SUMMARY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 0, gates: 0 });
  });

  it("SB-TC-007: names the committed record, not a newer edit of it in the working tree", async () => {
    const record = twoUnitsIn();
    commitRecord("fixture-spec", record);
    writeRecord("fixture-spec", {
      ...record,
      units: record.units.map((item) => ({ ...item, status: "done" })),
      lifecycle: { ...record.lifecycle, state: "paused" },
    });
    const res = await request(app).get(SUMMARY);
    expect(res.body.delivery).toEqual(deliveryOf(record, 2));
  });

  it("SB-TC-007: names no delivery for a committed record that does not conform", async () => {
    commitRecord("fixture-spec", { units: [] });
    const res = await request(app).get(SUMMARY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 0, gates: 0 });
  });

  it("SB-TC-007: with Branch from default branch, reads the default branch, not the checked-out one", async () => {
    withOrigin();
    useWorktreeSource(true, false);
    git(repo, "checkout", "-q", "-b", "feature");
    commitRecord("fixture-spec", twoUnitsIn());
    const res = await request(app).get(SUMMARY);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 0, gates: 0 });

    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--ff-only", "feature");
    const merged = await request(app).get(SUMMARY);
    expect(merged.body.delivery).toEqual(deliveryOf(twoUnitsIn(), 2));
  });

  it("SB-TC-007: with Pull latest, reads origin's branch as last fetched when it is ahead of the local one", async () => {
    const other = withOrigin();
    useWorktreeSource(true, true);
    commitRecord("fixture-spec", twoUnitsIn(), other);
    git(other, "push", "-q", "origin", "main");
    const unfetched = await request(app).get(SUMMARY);
    expect(unfetched.body.delivery).toBeUndefined();

    git(repo, "fetch", "-q", "origin");
    const fetched = await request(app).get(SUMMARY);
    expect(fetched.body.delivery).toEqual(deliveryOf(twoUnitsIn(), 2));
  });

  it("SB-TC-007: with Pull latest, reads a local commit that origin does not have yet", async () => {
    withOrigin();
    useWorktreeSource(true, true);
    commitRecord("fixture-spec", twoUnitsIn());
    const res = await request(app).get(SUMMARY);
    expect(res.body.delivery).toEqual(deliveryOf(twoUnitsIn(), 2));
  });

  it("SB-TC-007: with Pull latest, names no delivery when the local branch and origin's have diverged", async () => {
    const other = withOrigin();
    useWorktreeSource(true, true);
    // Each side commits a conformant record of its own, so either start would
    // name a delivery. The records differ, so the two commits do too.
    const record = twoUnitsIn();
    commitRecord(
      "fixture-spec",
      { ...record, units: record.units.map((item) => ({ ...item, status: "done" })) },
      other,
    );
    git(other, "push", "-q", "origin", "main");
    commitRecord("fixture-spec", record);
    git(repo, "fetch", "-q", "origin");
    const local = git(repo, "rev-parse", "main").trim();
    const remote = git(repo, "rev-parse", "origin/main").trim();
    expect(local).not.toBe(remote);
    expect(git(repo, "merge-base", local, remote).trim()).not.toMatch(
      new RegExp(`^(${local}|${remote})$`),
    );
    const res = await request(app).get(SUMMARY);
    expect(res.status).toBe(200);
    expect(res.body.delivery).toBeUndefined();
  });

  it("SB-TC-007: with Pull latest but not Branch from default branch, reads origin's copy of the checked-out branch", async () => {
    const other = withOrigin();
    useWorktreeSource(false, true);
    git(repo, "checkout", "-q", "-b", "feature");
    git(repo, "push", "-q", "-u", "origin", "feature");
    git(other, "fetch", "-q", "origin");
    git(other, "checkout", "-q", "-b", "feature", "origin/feature");
    commitRecord("fixture-spec", twoUnitsIn(), other);
    git(other, "push", "-q", "origin", "feature");
    const unfetched = await request(app).get(SUMMARY);
    expect(unfetched.body.delivery).toBeUndefined();

    git(repo, "fetch", "-q", "origin");
    // Only origin/feature holds the record: neither the local branch nor
    // origin's default branch does.
    expect(git(repo, "ls-tree", "-r", "--name-only", "origin/main")).not.toContain(
      DELIVERY_RECORD_FILE,
    );
    expect(git(repo, "ls-tree", "-r", "--name-only", "feature")).not.toContain(
      DELIVERY_RECORD_FILE,
    );
    const fetched = await request(app).get(SUMMARY);
    expect(fetched.body.delivery).toEqual(deliveryOf(twoUnitsIn(), 2));
  });

  it("SB-TC-007: with Pull latest but not Branch from default branch, names no delivery on a detached HEAD", async () => {
    withOrigin();
    commitRecord("fixture-spec", twoUnitsIn());
    git(repo, "checkout", "-q", "--detach", "HEAD");
    // Without Pull latest the detached HEAD is the start, and it holds the record.
    useWorktreeSource(false, false);
    const atHead = await request(app).get(SUMMARY);
    expect(atHead.body.delivery).toEqual(deliveryOf(twoUnitsIn(), 2));

    useWorktreeSource(false, true);
    const res = await request(app).get(SUMMARY);
    expect(res.status).toBe(200);
    expect(res.body.delivery).toBeUndefined();
  });

  it("SB-TC-007: names no delivery for a committed record over the size limit", async () => {
    // Valid JSON once parsed, so only the size check leaves the delivery out.
    const folder = path.join(repo, ".specifications", "fixture-spec");
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, DELIVERY_RECORD_FILE);
    fs.writeFileSync(
      file,
      `${JSON.stringify(twoUnitsIn())}${" ".repeat(DELIVERY_RECORD_MAX_BYTES)}`,
    );
    expect(fs.statSync(file).size).toBeGreaterThan(DELIVERY_RECORD_MAX_BYTES);
    git(repo, "add", "--", path.join(".specifications", "fixture-spec", DELIVERY_RECORD_FILE));
    git(repo, "commit", "-q", "-m", "record");
    const res = await request(app).get(SUMMARY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "fixture-spec", units: 0, gates: 0 });
    const loaded = await loadCommittedDeliveryRecord(repo, "HEAD", "fixture-spec");
    expect(loaded.ok ? undefined : loaded.error).toMatchObject({
      code: "DELIVERY_INVALID",
      errors: ["the record is too large"],
    });
  });

  it("answers 0 units and 0 gates for a spec with no work-units.json", async () => {
    specDir(repo, "bare");
    const res = await request(app).get("/api/projects/demo/specbench/specs/bare/summary");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: "bare", units: 0, gates: 0 });
  });

  it("answers 400 for a work-units.json that does not validate", async () => {
    fs.writeFileSync(path.join(specDir(repo, "broken"), "work-units.json"), '{"units":"nope"}');
    const res = await request(app).get("/api/projects/demo/specbench/specs/broken/summary");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("WORK_UNITS_INVALID");
  });

  it("answers 400 for a slug outside the allowlist", async () => {
    const res = await request(app).get("/api/projects/demo/specbench/specs/..%2Fetc/summary");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_SLUG");
  });

  it("answers 404 for a project that is not registered", async () => {
    const res = await request(app).get("/api/projects/nope/specbench/specs/fixture-spec/summary");
    expect(res.status).toBe(404);
  });
});
