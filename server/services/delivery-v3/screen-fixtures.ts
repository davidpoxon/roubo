// The screen fixtures of the Delivery tab (DCB-WU-028). With ROUBO_E2E=1 the
// server registers, at start, the project `demo` with the bench `fixture`. The
// path /projects/demo/benches/fixture?delivery-state=<screen> of the client
// then opens the Delivery tab with the fixture file
// shared/delivery-v3/fixtures/screens/<screen>.json (see
// @roubo/shared/delivery-v3/screen-fixture), so a browser test or a developer
// opens a screen with no delivery behind it.
//
// The registration is held here, in memory, and nowhere else: the project
// registry, projects.json and state.json never hold the project `demo`, so the
// fixture bench has no workspace, no session and no component, and the reset
// of the e2e harness neither drops it nor finds it. Without ROUBO_E2E=1 nothing
// registers it, and routes/screen-fixtures.ts answers for no path.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDeliveryRecord } from "@roubo/shared/delivery-bench";
import { foldDelivery, type DeliverySnapshot } from "@roubo/shared/delivery-reducer";
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";
import { deriveV3Digest, type V3Digest } from "@roubo/shared/delivery-v3/digest";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_BENCH_ID,
  SCREEN_FIXTURE_PROJECT_ID,
  SCREEN_NAME_RE,
  parseScreenFixture,
  screenFixtureView,
  type ScreenFixture,
  type ScreenFixtureCase,
  type ScreenFixtureResponse,
  type ScreenFixtureSpec,
} from "@roubo/shared/delivery-v3/screen-fixture";
import type { CaseImageSide } from "@roubo/shared/delivery-v3/selectors/decisions";
import { isAboutUnit } from "@roubo/shared/delivery-v3/selectors/unit";
import {
  TEST_CASES_SCHEMA_ID,
  TEST_CASES_SCHEMA_VERSION,
  type BenchResults,
} from "@roubo/shared/testbench-contracts";
import { decisionImageFile } from "../../lib/delivery-image.js";
import type { PlanAndResults } from "../../lib/testbench-store.js";

/** The folder of the fixture files, relative to the root of the repository. */
export const SCREEN_FIXTURES_RELATIVE_DIR = path.join(
  "shared",
  "delivery-v3",
  "fixtures",
  "screens",
);

/** The largest fixture file the server reads. */
export const SCREEN_FIXTURE_MAX_BYTES = 1_000_000;

export interface ScreenFixtureRegistration {
  projectId: string;
  bench: string;
  benchId: number;
  // The absolute folder of the fixture files.
  dir: string;
}

/** A fixture file that is there but cannot be read as a fixture. */
export class ScreenFixtureError extends Error {
  constructor(
    readonly screen: string,
    message: string,
  ) {
    super(`The fixture of the screen ${screen} is invalid: ${message}`);
    this.name = "ScreenFixtureError";
  }
}

let registration: ScreenFixtureRegistration | undefined;

/**
 * The folder of the fixture files: the first folder up from `from` that holds
 * shared/delivery-v3/fixtures/screens. The source module and the bundle of
 * the server (server/dist) both sit below the root of the repository.
 */
export function resolveScreenFixturesDir(
  from: string = path.dirname(fileURLToPath(import.meta.url)),
): string | undefined {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, SCREEN_FIXTURES_RELATIVE_DIR);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Registers the project `demo` with the bench `fixture`. */
export function registerScreenFixtures(dir?: string): ScreenFixtureRegistration {
  const resolved = dir ?? resolveScreenFixturesDir();
  if (resolved === undefined) {
    throw new Error(`No folder ${SCREEN_FIXTURES_RELATIVE_DIR} above the server`);
  }
  registration = {
    projectId: SCREEN_FIXTURE_PROJECT_ID,
    bench: SCREEN_FIXTURE_BENCH,
    benchId: SCREEN_FIXTURE_BENCH_ID,
    dir: resolved,
  };
  return registration;
}

/**
 * The registration at the start of the server: with ROUBO_E2E=1 it registers
 * the fixture project, and without it it registers nothing.
 */
export function registerScreenFixturesAtStart(
  env: NodeJS.ProcessEnv = process.env,
): ScreenFixtureRegistration | undefined {
  if (env.ROUBO_E2E !== "1") return undefined;
  return registerScreenFixtures();
}

/** The registration, or undefined when the server registered no fixture project. */
export function screenFixtureRegistration(): ScreenFixtureRegistration | undefined {
  return registration;
}

/** Drops the registration. For tests. */
export function unregisterScreenFixtures(): void {
  registration = undefined;
}

/** The names of the screens that have a fixture file, in name order. */
export function listScreenFixtures(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .filter((screen) => SCREEN_NAME_RE.test(screen))
    .sort();
}

/**
 * Reads the fixture of `screen` from `dir`. A screen with no fixture file, or
 * a name that is not the name of a screen, answers `found: false`. A fixture
 * file that cannot be read as a fixture throws ScreenFixtureError.
 */
export function readScreenFixture(dir: string, screen: string): ScreenFixtureResponse {
  // The name check keeps the read inside `dir`: a name has no separator and no dot.
  if (!SCREEN_NAME_RE.test(screen)) return { screen, found: false };
  const file = path.join(dir, `${screen}.json`);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return { screen, found: false };
  if (stat.size > SCREEN_FIXTURE_MAX_BYTES) {
    throw new ScreenFixtureError(screen, `the file is over ${SCREEN_FIXTURE_MAX_BYTES} bytes`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new ScreenFixtureError(screen, `the file is not valid JSON: ${(err as Error).message}`);
  }
  const parsed = parseScreenFixture(raw);
  if (!parsed.ok) throw new ScreenFixtureError(screen, parsed.error);
  return { screen, found: true, fixture: parsed.fixture, view: screenFixtureView(parsed.fixture) };
}

/**
 * The timeline of a unit on the fixture bench (DCB-WU-029): the events of each
 * fixture file that are about the unit, by `seq`, oldest first, as the
 * timeline route of a real bench answers them. The fixture bench serves one
 * timeline for each unit, as it has no screen in the path of the route, so
 * the files that hold events give each event a `seq` of its own. A file that
 * cannot be read as a fixture gives no event.
 */
export function screenFixtureTimeline(dir: string, unit: string): DeliveryV3Event[] {
  const bySeq = new Map<number, DeliveryV3Event>();
  for (const screen of listScreenFixtures(dir)) {
    let read: ScreenFixtureResponse;
    try {
      read = readScreenFixture(dir, screen);
    } catch (err) {
      if (err instanceof ScreenFixtureError) continue;
      throw err;
    }
    if (!read.found) continue;
    for (const event of read.fixture.events) {
      if (isAboutUnit(event, unit) && !bySeq.has(event.seq)) bySeq.set(event.seq, event);
    }
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * The image of a visual case on the fixture bench (DCP-WU-020), or null. The
 * route names no screen, so the answer is the image of the first fixture file
 * that has one for this side of the decision. The path of an image in a
 * fixture file starts at the folder of the fixture files, as the one in a real
 * record starts at the folder of the delivery.
 */
export function screenFixtureImage(
  dir: string,
  decisionId: string,
  side: CaseImageSide,
): string | null {
  for (const screen of listScreenFixtures(dir)) {
    const fixture = fixtureOf(dir, screen);
    const view = fixture === null ? null : screenFixtureView(fixture);
    if (view?.contract !== "v3") continue;
    const file = decisionImageFile(view.record, decisionId, side, dir);
    if (file !== null) return file;
  }
  return null;
}

/**
 * The screen whose fixture file feeds the digest and the test plan of the fixture
 * bench. The `time` screen shows them too: its file holds the same delivery with a
 * record of contract 3.2.0, and no events and no cases of its own.
 */
const DIGEST_SCREEN = "digest";

// The fixture of the `digest` screen, or null when the file is missing or
// cannot be read as a fixture.
function digestFixture(dir: string): ScreenFixture | null {
  return fixtureOf(dir, DIGEST_SCREEN);
}

// The fixture of a screen, or null with no such file or a file that cannot be
// read as a fixture.
function fixtureOf(dir: string, screen: string): ScreenFixture | null {
  try {
    const read = readScreenFixture(dir, screen);
    return read.found ? read.fixture : null;
  } catch (err) {
    if (err instanceof ScreenFixtureError) return null;
    throw err;
  }
}

/** The screen whose file holds the record of the old contract. */
const OLD_RECORD_SCREEN = "old-record";

/**
 * The snapshot of the fixture bench, as the delivery route of a real bench
 * answers it: the record of the `old-record` file, with no event after it. The
 * fixture bench serves one snapshot, as it has no screen in the path of the
 * route. With no such file, or a record that is not of the old contract, there
 * is none.
 */
export function screenFixtureSnapshot(dir: string): DeliverySnapshot | null {
  const checked = checkDeliveryRecord(fixtureOf(dir, OLD_RECORD_SCREEN)?.record);
  return checked.ok ? foldDelivery({ record: checked.record, events: [] }) : null;
}

/** The screen whose file holds the specification of the fixture project. */
const SETUP_SCREEN = "setup";

/**
 * The specification of the fixture project (DCB-WU-008): the `spec` of the
 * `setup` file, which the Set up Spec Bench dialog of that screen lists and
 * opens on. With no `setup` file, or a file with no `spec`, the project has no
 * specification, and the answer is null.
 */
export function screenFixtureSpec(dir: string): ScreenFixtureSpec | null {
  return fixtureOf(dir, SETUP_SCREEN)?.spec ?? null;
}

/**
 * The digest of the fixture bench (DCB-TC-017): the digest of the record of
 * the `digest` file over the events of that file, from its `seen` seq, as the
 * digest route of a real bench derives it. The fixture bench serves one
 * digest, as it has no screen in the path of the route. With no `digest`
 * file, or a record that is not of contract 3, the digest lists nothing.
 */
export function screenFixtureDigest(dir: string): V3Digest {
  const fixture = digestFixture(dir);
  const view = fixture === null ? null : screenFixtureView(fixture);
  if (fixture === null || view?.contract !== "v3") {
    return { lastViewedSeq: null, seq: 0, complete: true, entries: [] };
  }
  return deriveV3Digest({
    record: view.record,
    events: fixture.events,
    lastViewedSeq: fixture.seen,
    lastViewedDeliveryId: fixture.seen === null ? null : view.record.delivery_id,
  });
}

/**
 * The test plan of the fixture bench with its results, as the plan route of a
 * real bench answers it: one case for each of the `cases` of the `digest`
 * file, with its steps when the file gives them, and a result for each case
 * that has a status. With no `digest` file,
 * or a file that holds no case, the fixture bench has no test plan, and the
 * answer is null.
 */
export function screenFixturePlan(dir: string): PlanAndResults | null {
  const fixture = digestFixture(dir);
  const cases: readonly ScreenFixtureCase[] = fixture?.cases ?? [];
  if (fixture === null || cases.length === 0) return null;
  const view = screenFixtureView(fixture);
  const judged = cases.filter((item) => item.status !== "not_started");
  const caseResults: BenchResults["caseResults"] = {};
  for (const item of judged) {
    caseResults[item.id] = { observationMarks: {}, derivedStatus: item.status, notes: [] };
  }
  return {
    plan: {
      $schema: TEST_CASES_SCHEMA_ID,
      schemaVersion: TEST_CASES_SCHEMA_VERSION,
      specSlug: SCREEN_FIXTURE_PROJECT_ID,
      cases: cases.map((item) => ({
        id: item.id,
        title: item.title,
        area: "delivery",
        level: 1,
        type: "functional",
        steps: (item.steps ?? []).map((step, index) => ({
          id: `${item.id}-S${String(index + 1)}`,
          instruction: step.instruction,
          observations: step.expected.map((expected, at) => ({
            id: `${item.id}-S${String(index + 1)}-O${String(at + 1)}`,
            expected,
          })),
        })),
        tags: [],
        linked_requirement_ids: [item.id],
        linked_user_story_ids: [],
      })),
    },
    results: {
      caseResults,
      updatedAt: view.contract === "v3" ? view.record.updated_at : new Date(0).toISOString(),
    },
    stale: false,
    currentCaseIds: judged.map((item) => item.id),
    planHash: "fixture",
    recovered: false,
  };
}
