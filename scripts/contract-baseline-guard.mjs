#!/usr/bin/env node
// ContractBaselineGuard (issue #1775). Each published contract schema has a
// baseline under shared/__fixtures__/contract-baselines/: the render of its
// last published version. The contract tests in shared/ compare the live render
// with that baseline, and fail a change that the version in its `$id` does not
// allow. That check is only as good as the baseline: a baseline refreshed in
// place makes any change look like no change.
//
// published.json, beside the baselines, pins each one by version and sha256.
// This guard fails when a baseline is not the pinned bytes, when the version in
// its `$id` is not the pinned version, or when a pin and a baseline do not
// pair. So a refresh of a baseline is a publication: one reviewed change moves
// the baseline, the version and the digest together.
//
// The check reads committed files, so it needs no install and no network, and
// rides in the existing `lint` job.
//
// Run with: npm run lint:contract-baselines

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const BASELINE_DIR = "shared/__fixtures__/contract-baselines";
export const PINS_FILE = "published.json";

const SCHEMA_SUFFIX = ".schema.json";
const BASELINE_SUFFIX = ".baseline.schema.json";

// The version segment of a contract `$id`, as scripts/contract-compatibility.ts
// reads it.
const VERSION_IN_ID = /\/v(\d+)\.(\d+)\.(\d+)\.json$/;

/**
 * The file name of the baseline of a contract schema.
 *
 * @param {string} contract - the file name of the schema under schema/.
 * @returns {string}
 */
export function baselineFileOf(contract) {
  return contract.replace(SCHEMA_SUFFIX, BASELINE_SUFFIX);
}

/**
 * The version in the `$id` of a baseline, as `major.minor.patch`, or null when
 * the text is not JSON or its `$id` carries no version segment.
 *
 * @param {string} text - the contents of a baseline file.
 * @returns {string | null}
 */
export function versionOf(text) {
  let id;
  try {
    id = JSON.parse(text)?.$id;
  } catch {
    return null;
  }
  const match = typeof id === "string" ? VERSION_IN_ID.exec(id) : null;
  return match ? `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}` : null;
}

/**
 * What is wrong between the pins and the baselines.
 *
 * @param {Record<string, {version: string, sha256: string}>} pins - the
 *   contents of published.json, keyed by the file name of the contract schema.
 * @param {Map<string, string>} baselines - the contents of each baseline file,
 *   keyed by its file name.
 * @returns {string[]} one line for each problem.
 */
export function baselineProblems(pins, baselines) {
  const problems = [];
  const pinned = new Set();
  for (const [contract, pin] of Object.entries(pins)) {
    const file = baselineFileOf(contract);
    pinned.add(file);
    const text = baselines.get(file);
    if (text === undefined) {
      problems.push(`${file}: ${PINS_FILE} pins ${contract}, and the baseline is not there.`);
      continue;
    }
    const digest = createHash("sha256").update(text).digest("hex");
    if (digest !== pin.sha256) {
      problems.push(
        `${file}: not the pinned render of ${pin.version} (sha256 ${digest}, pinned ${pin.sha256}).`,
      );
    }
    const version = versionOf(text);
    const pinnedVersion = String(pin.version).split(".").map(Number).join(".");
    if (version !== pinnedVersion) {
      problems.push(
        `${file}: its $id carries ${version === null ? "no version" : `the version ${version}`}, ` +
          `and ${PINS_FILE} pins ${pin.version}.`,
      );
    }
  }
  for (const file of baselines.keys()) {
    if (!pinned.has(file)) problems.push(`${file}: ${PINS_FILE} pins no version for it.`);
  }
  return problems;
}

// Only run the CLI when invoked directly.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const pins = JSON.parse(readFileSync(join(BASELINE_DIR, PINS_FILE), "utf8"));
  const baselines = new Map(
    readdirSync(BASELINE_DIR)
      .filter((name) => name.endsWith(BASELINE_SUFFIX))
      .sort()
      .map((name) => [name, readFileSync(join(BASELINE_DIR, name), "utf8")]),
  );
  const problems = baselineProblems(pins, baselines);

  if (problems.length > 0) {
    console.error(
      `Found ${problems.length} contract baseline problem(s) under ${BASELINE_DIR}. ` +
        "A baseline changes only when a version is published: bump the version of the " +
        "contract, regenerate schema/, copy the render over the baseline, and pin the " +
        `new version and sha256 in ${PINS_FILE}.\n`,
    );
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }

  console.log(
    `Contract baselines match their pins (${baselines.size} baseline(s) under ${BASELINE_DIR}).`,
  );
}
