// Writes the time of the browser tests to the summary of the `e2e` job (#1973,
// docs/testing.md): each test over its budget, and what each shard took. It reads
// the files that scripts/e2e-time-reporter.mjs wrote, one in the folder of each shard.
//
// Usage: node scripts/e2e-time-summary.mjs <folder> <number of shards>

import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { E2E_BUDGET_MS, LIMIT_FACTOR, testCell, timeText } from "./lib/test-times.mjs";

const folder = process.argv[2];
const count = Number(process.argv[3]);

// The number of a shard is in the name of its folder: playwright-times-<run>-shard-<n>.
const shards = new Map(
  readdirSync(folder, { recursive: true })
    .filter((path) => path.endsWith("times.json"))
    .map((path) => [
      Number(/-shard-(\d+)/.exec(path)[1]),
      JSON.parse(readFileSync(join(folder, path), "utf8")),
    ]),
);
if (shards.size === 0) throw new Error(`No times.json in ${folder}`);

const sum = (tests) => tests.reduce((total, { ms }) => total + ms, 0);
const all = [...shards.values()].flat();
const slow = all.filter(({ ms }) => ms > E2E_BUDGET_MS).sort((a, b) => b.ms - a.ms);
const limit = E2E_BUDGET_MS * LIMIT_FACTOR;

const text = [
  "## Browser tests over their time budget",
  "",
  `${slow.length} of ${all.length} tests took longer than ${timeText(E2E_BUDGET_MS)}. The shard ran each one over ${timeText(limit)} again, and it fails when a test is over that limit both times.`,
  "",
  ...(slow.length === 0
    ? []
    : [
        "| Time | File | Test |",
        "| --- | --- | --- |",
        ...slow.map(
          ({ ms, file, name }) =>
            `| ${timeText(ms)}${ms > limit ? " (over the limit)" : ""} | \`${file}\` | ${testCell(name)} |`,
        ),
        "",
      ]),
  "## Time of the browser tests",
  "",
  "| Shard | Tests | Time |",
  "| --- | --- | --- |",
  ...Array.from({ length: count }, (_, index) => {
    const tests = shards.get(index + 1);
    // A shard that failed before its tests has no times, and the totals miss them.
    if (tests === undefined) return `| ${index + 1} | no times | no times |`;
    return `| ${index + 1} | ${tests.length} | ${timeText(sum(tests))} |`;
  }),
  `| ${shards.size === count ? "all" : `${shards.size} of ${count}`} | ${all.length} | ${timeText(sum(all))} |`,
  "",
].join("\n");

console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
