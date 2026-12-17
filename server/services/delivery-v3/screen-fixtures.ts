// The screen fixtures of the Delivery tab (DCB-WU-028). With ROUBO_E2E=1 the
// server registers, at start, the project `demo` with the bench `fixture`. The
// path /projects/demo/benches/fixture?delivery-state=<screen> of the client
// then opens the Delivery tab with the fixture file
// shared/delivery-v3/fixtures/screens/<screen>.json (see
// @roubo/shared/delivery-v3/screen-fixture), and the visual check of each
// prototype screen reaches the built screen through it.
//
// The registration is held here, in memory, and nowhere else: the project
// registry, projects.json and state.json never hold the project `demo`, so the
// fixture bench has no workspace, no session and no component, and the reset
// of the e2e harness neither drops it nor finds it. Without ROUBO_E2E=1 nothing
// registers it, and routes/screen-fixtures.ts answers for no path.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_BENCH_ID,
  SCREEN_FIXTURE_PROJECT_ID,
  SCREEN_NAME_RE,
  parseScreenFixture,
  screenFixtureView,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import { isAboutUnit } from "@roubo/shared/delivery-v3/selectors/unit";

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
