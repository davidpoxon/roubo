// The fixture delivery of the cross-check tests: four units A, B and C on one
// stack and D on its own, the three cases of its plan, and the files a bench
// workspace's spec folder holds for it, and what git and GitHub say of it. Each
// test gives the gates of its record.
import fs from "node:fs";
import path from "node:path";
import {
  DELIVERY_RECORD_SCHEMA_ID,
  DELIVERY_RECORD_SCHEMA_VERSION,
} from "@roubo/shared/delivery-observation-contract";
import {
  TEST_CASES_SCHEMA_ID,
  TEST_RESULTS_SCHEMA_ID,
  TEST_RESULTS_SCHEMA_VERSION,
  type TestCasesPlan,
} from "@roubo/shared/testbench-contracts";
import type { DeliveryGitObservation } from "../lib/delivery-cross-check.js";
import { computePlanHash } from "../lib/testbench-store.js";
import { writeDeliveryRecord } from "./delivery-workspace.js";

export const UPDATED_AT = "2026-10-16T09:30:00Z";
export const BEFORE_UPDATE = "2026-10-16T09:00:00Z";
export const AFTER_UPDATE = "2026-10-16T10:00:00Z";
export const BRANCH = { A: "fx/0-a", B: "fx/1-b", C: "fx/2-c", D: "fx/0-d" } as const;
export const HEAD = {
  A: "a".repeat(40),
  B: "b".repeat(40),
  C: "c".repeat(40),
  D: "d".repeat(40),
};
export type UnitId = keyof typeof BRANCH;
export const UNITS: UnitId[] = ["A", "B", "C", "D"];
export const CASES = ["FX-TC-001", "FX-TC-002", "FX-TC-003"];

const CROSS_CHECK_PLAN: TestCasesPlan = {
  $schema: TEST_CASES_SCHEMA_ID,
  schemaVersion: "1.2.0",
  specSlug: "fixture-spec",
  cases: CASES.map((id) => ({
    id,
    title: id,
    area: "fixture",
    level: 1,
    type: "functional",
    steps: [],
    tags: [],
    linked_requirement_ids: ["FX-FR-001"],
    linked_user_story_ids: [],
  })),
};

/** The plan hash of CROSS_CHECK_PLAN, which its results carry. */
export const CROSS_CHECK_PLAN_HASH = computePlanHash(CROSS_CHECK_PLAN);

/** The record, the results and the heads of one test. All but the gates have a value that agrees. */
export interface CrossCheckSpec {
  gates: unknown[];
  /** The plan hash of the record. */
  recordPlanHash?: string;
  /** The plan hash of the results. */
  resultsPlanHash?: string;
  caseResults?: Record<string, unknown>;
  heads?: Record<UnitId, string>;
  /** Fields of the record to replace, such as `decisions`. */
  record?: Record<string, unknown>;
}

/** The delivery record of the fixture. */
export function crossCheckRecord(spec: CrossCheckSpec): Record<string, unknown> {
  const stackOf: Record<UnitId, string> = { A: "A", B: "A", C: "A", D: "D" };
  const layerOf: Record<UnitId, number> = { A: 0, B: 1, C: 2, D: 0 };
  return {
    $schema: DELIVERY_RECORD_SCHEMA_ID,
    schemaVersion: DELIVERY_RECORD_SCHEMA_VERSION,
    delivery_id: "fixture-delivery",
    spec_slug: "fixture-spec",
    plan_hash: spec.recordPlanHash ?? CROSS_CHECK_PLAN_HASH,
    mode: { value: "auto", pending: null },
    review: { status: "none", unreviewed: [] },
    stack: { stacks: { A: ["A", "B", "C"], D: ["D"] }, gates: spec.gates },
    units: UNITS.map((id) => ({
      id,
      title: `Unit ${id}`,
      status: "running",
      stack: stackOf[id],
      layer: layerOf[id],
      depends_on: [],
      branch: BRANCH[id],
      head: (spec.heads ?? HEAD)[id],
      pr_url: `https://github.com/example/fixture/pull/${id}`,
    })),
    decisions: [],
    steering: [],
    budget: { estimate_usd: 1, soft_budget_usd: 2, spent_usd: 0 },
    roles: {},
    health: { status: "ok", checked_at: UPDATED_AT },
    drift: [],
    seams: {},
    lifecycle: { state: "running", armed: true, started_at: BEFORE_UPDATE, ended_at: null },
    last_event_seq: 7,
    updated_at: UPDATED_AT,
    ...spec.record,
  };
}

/** A passed result for each case of `ids`, and a failed one for those in `failed`. */
export function crossCheckResults(ids = CASES, failed: string[] = []): Record<string, unknown> {
  return Object.fromEntries(
    ids.map((id) => [
      id,
      {
        observationMarks: {},
        derivedStatus: failed.includes(id) ? "failed" : "passed",
        notes: [],
      },
    ]),
  );
}

/** Writes the plan, its results and the record into a spec folder. */
export function writeCrossCheckSpec(specFolder: string, spec: CrossCheckSpec): void {
  fs.writeFileSync(path.join(specFolder, "test-cases.json"), JSON.stringify(CROSS_CHECK_PLAN));
  fs.writeFileSync(
    path.join(specFolder, "test-results.json"),
    JSON.stringify({
      $schema: TEST_RESULTS_SCHEMA_ID,
      schemaVersion: TEST_RESULTS_SCHEMA_VERSION,
      planHash: spec.resultsPlanHash ?? CROSS_CHECK_PLAN_HASH,
      caseResults: spec.caseResults ?? crossCheckResults(),
      updatedAt: UPDATED_AT,
    }),
  );
  writeDeliveryRecord(specFolder, crossCheckRecord(spec));
}

type GitBranch = DeliveryGitObservation[string];

/** What git says of each branch. `over` changes a branch, and null takes it away. */
export function gitAnswer(
  over: Partial<Record<UnitId, Partial<GitBranch> | null>> = {},
  heads: Record<UnitId, string> = HEAD,
): DeliveryGitObservation {
  return Object.fromEntries(
    UNITS.filter((id) => over[id] !== null).map((id): [string, GitBranch] => [
      BRANCH[id],
      { localHead: heads[id], remoteHead: null, committedAt: BEFORE_UPDATE, ...over[id] },
    ]),
  );
}

/** What GitHub answers for the stacks and for the pull requests. `over` makes it disagree. */
export function githubAnswer(
  input: RequestInfo | URL,
  over: {
    /** The order of the layers of stack A. */
    order?: UnitId[];
    base?: Partial<Record<UnitId, string>>;
    state?: Partial<Record<UnitId, string>>;
  } = {},
): Response {
  if (new URL(String(input)).pathname.endsWith("/stacks")) {
    return Response.json([
      { name: "A", branches: (over.order ?? ["A", "B", "C"]).map((id) => BRANCH[id]) },
      { name: "D", branches: [BRANCH.D] },
    ]);
  }
  const base = { A: "main", B: BRANCH.A, C: BRANCH.B, D: "main", ...over.base };
  return Response.json(
    UNITS.map((id) => ({
      state: over.state?.[id] ?? "open",
      merged_at: null,
      head: { ref: BRANCH[id] },
      base: { ref: base[id] },
      html_url: `https://github.com/example/fixture/pull/${id}`,
    })),
  );
}
