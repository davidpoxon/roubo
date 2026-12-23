// Fails when a test takes more than three times the budget of its level (#1936,
// docs/testing.md). Each Vitest shard of CI runs it after its tests.
//
// One time is not enough to judge a test: on a runner of CI, the same test took up
// to twice its usual time. So this runs the files of the tests that were over the
// limit again, one file at a time and with no coverage, and a test fails only when
// it is over the limit both times.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { LIMIT_FACTOR, timeText } from "./lib/test-times.mjs";
import { OVER_LIMIT } from "./test-limit-reporter.mjs";

const readOverLimit = () => JSON.parse(readFileSync(OVER_LIMIT, "utf8"));
const keyOf = ({ file, name }) => `${file} ${name}`;

const first = new Map(readOverLimit().map((test) => [keyOf(test), test]));
if (first.size === 0) {
  console.log(`No test took more than ${LIMIT_FACTOR} times its budget.`);
  process.exit(0);
}

const files = [...new Set([...first.values()].map(({ file }) => file))];
console.log(`${first.size} over the limit. Running ${files.length} files again:`);
const args = ["vitest", "run", "--no-file-parallelism", "--reporter=default"];
const again = spawnSync(
  "npx",
  [...args, "--reporter=./scripts/test-limit-reporter.mjs", ...files],
  {
    stdio: "inherit",
  },
);
if (again.status !== 0) process.exit(again.status ?? 1);

const failed = readOverLimit().filter((test) => first.has(keyOf(test)));
for (const { file, name, level, ms, budget } of failed) {
  const times = `${timeText(first.get(keyOf({ file, name })).ms)}, and ${timeText(ms)} when it ran again`;
  console.log(
    `::error file=${file},title=Test over its time limit::"${name}" took ${times}. The budget of one ${level} test is ${timeText(budget)}, and more than ${timeText(budget * LIMIT_FACTOR)} fails (docs/testing.md).`,
  );
}
if (failed.length > 0) process.exit(1);
console.log("Each of them was under the limit this time.");
