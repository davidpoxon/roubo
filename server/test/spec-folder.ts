// The files of a spec, in `.specifications/<slug>/` of a repository.
import fs from "node:fs";
import path from "node:path";
import {
  TEST_CASES_SCHEMA_ID,
  TEST_CASES_SCHEMA_VERSION,
  TEST_RESULTS_SCHEMA_ID,
  TEST_RESULTS_SCHEMA_VERSION,
  type Case,
  type CaseResult,
  type CaseStatus,
  type TestCasesPlan,
} from "@roubo/shared/testbench-contracts";
import {
  WORK_UNITS_SCHEMA_ID,
  WORK_UNITS_SCHEMA_VERSION,
  type Unit,
} from "@roubo/shared/work-units-contract";
import { computePlanHash } from "../lib/testbench-store.js";
import { benchResults, caseResult } from "../../shared/test/testbench.js";

/** The folder of the spec `slug` in `repo`, which it makes when it is not there. */
export function specDir(repo: string, slug: string): string {
  const dir = path.join(repo, ".specifications", slug);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write the manifest of a spec, and give its path. A string goes in as it is. */
export function writeManifest(repo: string, slug: string, manifest: unknown): string {
  const target = path.join(specDir(repo, slug), "manifest.json");
  fs.writeFileSync(
    target,
    typeof manifest === "string" ? manifest : `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return target;
}

function writeFile(repo: string, slug: string, name: string, content: unknown): void {
  fs.writeFileSync(path.join(specDir(repo, slug), name), JSON.stringify(content));
}

/** A case of a plan with one step and one observation, `O1`. */
export function makeCase(id: string, overrides: Partial<Case> = {}): Case {
  return {
    id,
    title: `Case ${id}`,
    area: "demo",
    level: 1,
    type: "functional",
    steps: [
      { id: "S1", instruction: "Open it", observations: [{ id: "O1", expected: "It opens" }] },
    ],
    tags: [],
    linked_requirement_ids: ["FR-001"],
    linked_user_story_ids: [],
    ...overrides,
  };
}

/** Write the plan of a spec with these cases. */
export function writePlan(repo: string, slug: string, cases: Case[]): TestCasesPlan {
  const plan = {
    $schema: TEST_CASES_SCHEMA_ID,
    schemaVersion: TEST_CASES_SCHEMA_VERSION,
    specSlug: slug,
    cases,
  };
  writeFile(repo, slug, "test-cases.json", plan);
  return plan;
}

/** Write the results of a spec for this plan, or for a plan that is no longer there. */
export function writeCaseResults(
  repo: string,
  slug: string,
  plan: TestCasesPlan | "an older plan",
  results: Record<string, CaseStatus | CaseResult>,
): void {
  const entries = Object.entries(results).map(([id, result]) => [
    id,
    typeof result === "string" ? caseResult(result) : result,
  ]);
  writeFile(repo, slug, "test-results.json", {
    $schema: TEST_RESULTS_SCHEMA_ID,
    schemaVersion: TEST_RESULTS_SCHEMA_VERSION,
    planHash: typeof plan === "string" ? plan : computePlanHash(plan),
    ...benchResults(Object.fromEntries(entries)),
  });
}

/** Write the work units of a spec. */
export function writeWorkUnits(repo: string, slug: string, units: Unit[]): void {
  writeFile(repo, slug, "work-units.json", {
    $schema: WORK_UNITS_SCHEMA_ID,
    schemaVersion: WORK_UNITS_SCHEMA_VERSION,
    specSlug: slug,
    units,
  });
}
