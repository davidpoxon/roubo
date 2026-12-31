#!/usr/bin/env node
// StateFormatGuard (PU-FR-041, PU-FR-042). A user can return to an earlier build
// only when each change to the shape of a covered state file ships a numbered step
// (shared/state-steps/). TypeScript does not see a file on disk, so a change of a
// zod schema with no step compiles and passes the tests.
//
// `npm run generate:state-format` writes the ledger of the steps and one render
// for each covered state file under schema/. This guard fails when:
//
//   - a step has no fixture, or has no `down` and no `oneWay` reason.
//   - a committed render, or the committed ledger, is not what the code gives.
//   - the shape of a file is not the shape on `main`, and no new step touches the
//     file. Without this check, a new run of the generator would hide the change.
//   - a step that is on `main` is gone, or its entry in the ledger changed. The
//     ledger does not show the code of an `up` or a `down`, nor `touches`, so a
//     change of those does not fail here.
//
// The last two compare with the merge base of `HEAD` and `origin/main`, so a step
// can still change until it is on `main`. CI needs the full history for that, and
// the guard fails there without it.
//
// Run with: npm run lint:state-format  (executes via tsx, because it imports TypeScript)

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { STEPS } from "../shared/state-steps/registry.ts";
import {
  LEDGER_FILE,
  liveLedger,
  liveRenders,
  RENDER_DIR,
  repoRoot,
} from "./generate-state-format.ts";

const FIXTURE_DIR = "shared/state-steps/__fixtures__";

/** @typedef {{ ledger: import("./generate-state-format.ts").Ledger, renders: Map<string, import("./generate-state-format.ts").Render> }} StateFormat */

const git = (...args) =>
  execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

/**
 * The ledger and the renders of one tree.
 *
 * @param {string[]} files - the path of each file of the tree under schema/.
 * @param {(file: string) => string} read
 * @returns {StateFormat | null} null when the tree has no ledger.
 */
function stateFormatOf(files, read) {
  if (!files.includes(LEDGER_FILE)) return null;
  const renders = files
    .filter((file) => file.startsWith(`${RENDER_DIR}/`))
    .map((file) => [file.slice(RENDER_DIR.length + 1, -".json".length), JSON.parse(read(file))]);
  return { ledger: JSON.parse(read(LEDGER_FILE)), renders: new Map(renders) };
}

function committedFormat() {
  const files = readdirSync(join(repoRoot, "schema"), { recursive: true })
    .map((file) => `schema/${file}`)
    .filter((file) => file.endsWith(".json"));
  return stateFormatOf(files, (file) => readFileSync(join(repoRoot, file), "utf8"));
}

function formatAt(commit) {
  const files = git("ls-tree", "-r", "--name-only", commit, "--", LEDGER_FILE, `${RENDER_DIR}/`);
  return stateFormatOf(files.split("\n"), (file) => git("show", `${commit}:${file}`));
}

function mergeBase() {
  try {
    return git("merge-base", "HEAD", "origin/main");
  } catch {
    return null;
  }
}

/** True when the step reads or changes the file, or a file of the folder. */
function touches(step, { root, path }) {
  return (
    step.root === root &&
    step.touches.some(
      (touched) =>
        touched === path || path.startsWith(`${touched}/`) || touched.startsWith(`${path}/`),
    )
  );
}

const live = { ledger: liveLedger(), renders: liveRenders() };

function stepProblems() {
  const fixtures = readdirSync(join(repoRoot, FIXTURE_DIR));
  return STEPS.flatMap((step) => {
    const problems = [];
    if (!fixtures.some((name) => name.startsWith(`step-${step.to}-`))) {
      problems.push(`step ${step.to}: no fixture ${FIXTURE_DIR}/step-${step.to}-<name>.json.`);
    }
    if (!step.down && !step.oneWay?.trim()) {
      problems.push(`step ${step.to}: no \`down\` and no \`oneWay\` reason.`);
    }
    return problems;
  });
}

/** @param {StateFormat | null} committed */
function committedProblems(committed) {
  if (committed === null) return [`${LEDGER_FILE}: not there.`];
  const problems = [];
  if (!isDeepStrictEqual(committed.ledger, live.ledger)) {
    problems.push(`${LEDGER_FILE}: not the steps of shared/state-steps/registry.ts.`);
  }
  for (const id of new Set([...live.renders.keys(), ...committed.renders.keys()])) {
    const render = live.renders.get(id);
    const pinned = committed.renders.get(id);
    if (!isDeepStrictEqual(pinned, render)) {
      problems.push(
        `${(render ?? pinned).path}: its shape in the code is not the one in ${RENDER_DIR}/${id}.json.`,
      );
    }
  }
  return problems;
}

/** @param {StateFormat} main */
function mainProblems(main) {
  const problems = [];
  for (const pinned of main.ledger.steps) {
    const step = live.ledger.steps.find(({ to }) => to === pinned.to);
    if (!isDeepStrictEqual(step, pinned)) {
      problems.push(
        `step ${pinned.to}: not the step on main. A step on main does not change: add a new one.`,
      );
    }
  }
  const newSteps = STEPS.filter((step) => step.to > main.ledger.head);
  for (const [id, pinned] of main.renders) {
    const render = live.renders.get(id);
    if (isDeepStrictEqual(render, pinned)) continue;
    const places = render ? [pinned, render] : [pinned];
    if (!newSteps.some((step) => places.some((place) => touches(step, place)))) {
      problems.push(
        `${pinned.path}: its shape is not the one on main, and no new step touches it.`,
      );
    }
  }
  return problems;
}

const problems = [...stepProblems(), ...committedProblems(committedFormat())];
const base = mergeBase();
if (base !== null) {
  const main = formatAt(base);
  if (main !== null) problems.push(...mainProblems(main));
} else if (process.env.CI) {
  problems.push("git: no merge base with origin/main. Check out the full history.");
} else {
  console.warn("No merge base with origin/main: the state format is not compared with main.");
}

if (problems.length > 0) {
  console.error(
    `Found ${problems.length} state format problem(s). A change to the shape of a covered ` +
      "state file needs a new step in shared/state-steps/, with a fixture, and with a `down` " +
      "or a `oneWay` reason. Its `touches` names the file. Then run " +
      "`npm run generate:state-format` and commit schema/.\n",
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  `The state format ${live.ledger.head} matches its ledger ` +
    `(${STEPS.length} step(s), ${live.renders.size} covered state file(s)).`,
);
