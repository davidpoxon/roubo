// The Vitest reporter that writes the time of the tests for the summary of the CI
// job (#1936, docs/testing.md). The `test` job runs it on the merged reports of the
// shards, and then copies the file that it writes to the summary.
//
// It lists each test over the budget of its level, and it shows how the time of the
// suite changed against `main`. One run of the same code can take 20% longer than
// another, because the runners differ in speed. So the base is the median of the
// last runs of `main` for each file, and the change does not count the speed of the
// runner: the geometric mean of how much longer each file took. A change in a few
// files hardly moves that mean. A change that slows every file does, and no
// measurement in one run tells it from a slow runner, so the summary says so.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LIMIT_FACTOR, timesOf, timeText } from "./lib/test-times.mjs";

const GROWTH_WARNING = 0.1;
const LISTED_FILES = 5;
// The time of a shorter file says more about the clock than about the runner.
const MEASURABLE_MS = 50;

// The times of the last runs of `main`. The workflow keeps this file in a cache, and
// it stores a new one on `main` only.
const MAIN_TIMES = ".vitest/times/main.json";
const MAIN_RUNS = 10;
const SUMMARY = ".vitest/times/summary.md";

const sum = (values) => values.reduce((total, value) => total + value, 0);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function readMainRuns() {
  try {
    return JSON.parse(readFileSync(MAIN_TIMES, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/** The usual time of each file on `main`. A file that `main` no longer has is left out. */
function usualTimes(runs) {
  const files = Object.keys(runs.at(-1) ?? {});
  return new Map(files.map((file) => [file, median(runs.flatMap((run) => run[file]?.ms ?? []))]));
}

/** How many times as long this runner took for the same files. */
function runnerFactor(files, usual) {
  const ratios = files
    .filter(({ file, ms }) => ms > 0 && (usual.get(file) ?? 0) >= MEASURABLE_MS)
    .map(({ file, ms }) => Math.log(ms / usual.get(file)));
  return ratios.length === 0 ? 1 : Math.exp(sum(ratios) / ratios.length);
}

const percent = (part) => `${part >= 0 ? "+" : ""}${(part * 100).toFixed(1)}%`;

function budgetLines(overBudget) {
  const rows = overBudget.map(
    ({ file, name, level, ms, budget }) =>
      `| ${timeText(ms)}${ms > budget * LIMIT_FACTOR ? " (over the limit)" : ""} | ${level}, ${timeText(budget)} | \`${file}\` | ${name.replace(/[\\|]/g, "\\$&")} |`,
  );
  return [
    "## Tests over their time budget",
    "",
    `${overBudget.length} tests took longer than the budget of their level. The shard ran each one over ${LIMIT_FACTOR} times its budget again, and it fails when a test is over that limit both times.`,
    "",
    "<details><summary>Each test, the slowest for its level first</summary>",
    "",
    "| Time | Level and budget | File | Test |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "</details>",
  ];
}

export default class TestTimeReporter {
  onInit(vitest) {
    this.root = vitest.config.root;
  }

  onTestRunEnd(modules) {
    const { files, overBudget } = timesOf(this.root, modules);
    const runs = readMainRuns();

    const text = [...budgetLines(overBudget), "", ...this.growthLines(files, runs), ""].join("\n");
    mkdirSync(dirname(SUMMARY), { recursive: true });
    writeFileSync(SUMMARY, text);
    if (!process.env.GITHUB_ACTIONS) console.log(text);

    const run = Object.fromEntries(
      files.map(({ file, project, ms }) => [file, { project, ms: Math.round(ms) }]),
    );
    writeFileSync(MAIN_TIMES, JSON.stringify([...runs, run].slice(-MAIN_RUNS)));
  }

  /** The table against `main`. A rise of more than 10% is also a warning. */
  growthLines(files, runs) {
    if (runs.length === 0) {
      return ["## Test time against `main`", "", "There is no run of `main` to compare with yet."];
    }
    const usual = usualTimes(runs);
    const factor = runnerFactor(files, usual);
    // A file that moved to another project counts in the project that it has now.
    const projectOf = new Map([
      ...Object.entries(runs.at(-1)).map(([file, { project }]) => [file, project]),
      ...files.map(({ file, project }) => [file, project]),
    ]);
    const projects = [...new Set(projectOf.values())].sort();
    const growth = ["all", ...projects].map((name) => {
      const isIn = (file) => name === "all" || projectOf.get(file) === name;
      const now = sum(files.filter(({ file }) => isIn(file)).map(({ ms }) => ms));
      const before = sum([...usual].filter(([file]) => isIn(file)).map(([, ms]) => ms));
      return { name, now, before, change: before > 0 ? now / factor / before - 1 : 0 };
    });

    const grown = growth.filter(({ change }) => change > GROWTH_WARNING);
    if (grown.length > 0) {
      const most = files
        .map(({ file, ms }) => ({ file, more: ms / factor - (usual.get(file) ?? 0) }))
        .sort((a, b) => b.more - a.more)
        .slice(0, LISTED_FILES)
        .map(({ file, more }) => `${file} (+${timeText(more)})`);
      const where = grown.map(({ name, change }) => `${name} ${percent(change)}`);
      console.log(
        `::warning title=The tests take longer than on main::${where.join(", ")}. The files that grew most: ${most.join(", ")}.`,
      );
    }

    return [
      "## Test time against `main`",
      "",
      `The base is the median of the last ${runs.length} runs of \`main\`. The same files took ${factor.toFixed(2)} times as long in this run, and the column **Change** does not count that. It is the speed of the runner, or a change that slows every file, such as one in a setup file: when the number stays high on a second run, look for such a change.`,
      "",
      "| Project | This run | `main` | Change |",
      "| --- | --- | --- | --- |",
      ...growth.map(
        ({ name, now, before, change }) =>
          `| ${name} | ${timeText(now)} | ${timeText(before)} | ${percent(change)} |`,
      ),
    ];
  }
}
