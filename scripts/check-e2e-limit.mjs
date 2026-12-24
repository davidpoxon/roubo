// Fails when a browser test takes more than three times the budget of a journey
// (#1973, docs/testing.md). Each Playwright shard of CI runs it after its tests.
//
// It runs each test over the limit again, and the test fails only when it is over
// the limit both times: scripts/check-test-limit.mjs says why.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { E2E_TIMES } from "./e2e-time-reporter.mjs";
import { E2E_BUDGET_MS, LIMIT_FACTOR, timeText } from "./lib/test-times.mjs";

const LIMIT_MS = E2E_BUDGET_MS * LIMIT_FACTOR;
const AGAIN = ".playwright/times/again.json";

const overLimit = (path) =>
  JSON.parse(readFileSync(path, "utf8")).tests.filter(({ ms }) => ms > LIMIT_MS);
const keyOf = ({ file, name }) => `${file} ${name}`;

const first = new Map(overLimit(E2E_TIMES).map((test) => [keyOf(test), test]));
if (first.size === 0) {
  console.log(`No browser test took more than ${timeText(LIMIT_MS)}.`);
  process.exit(0);
}

console.log(`${first.size} over the limit of ${timeText(LIMIT_MS)}. Running each again:`);
const places = [...first.values()].map(({ file, line }) => `${file}:${line}`);
// Its own file, so that the times of the whole shard stay for the summary, and
// one worker, so that no other file runs beside a test that is judged again.
const again = spawnSync("npx", ["playwright", "test", ...places], {
  stdio: "inherit",
  env: { ...process.env, E2E_TIMES_FILE: AGAIN, E2E_WORKERS: "1" },
});
if (again.status !== 0) process.exit(again.status ?? 1);

const failed = overLimit(AGAIN).filter((test) => first.has(keyOf(test)));
for (const { file, line, name, ms } of failed) {
  const times = `${timeText(first.get(keyOf({ file, name })).ms)}, and ${timeText(ms)} when it ran again`;
  console.log(
    `::error file=${file},line=${line},title=Test over its time limit::"${name}" took ${times}. The budget of one browser test is ${timeText(E2E_BUDGET_MS)}, and more than ${timeText(LIMIT_MS)} fails (docs/testing.md).`,
  );
}
if (failed.length > 0) process.exit(1);
console.log("Each of them was under the limit this time.");
