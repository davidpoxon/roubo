// The Playwright reporter that writes the time of each browser test to a file
// (#1973, docs/testing.md). Each shard of CI runs it.
//
// scripts/check-e2e-limit.mjs reads the file in the shard, and
// scripts/e2e-time-summary.mjs reads the files of all shards for the summary of the
// `e2e` job. The time of a test holds its hooks and its fixtures, so it also counts
// the reset of the server.
//
// A shard can call Playwright two times. With E2E_TIMES_ADD=1, the second call adds
// its tests to the file of the first.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";

export const E2E_TIMES = process.env.E2E_TIMES_FILE ?? ".playwright/times/times.json";

export default class E2eTimeReporter {
  tests = new Map();

  onBegin(config) {
    this.shard = config.shard?.current ?? 1;
    this.root = config.configFile === undefined ? config.rootDir : dirname(config.configFile);
  }

  onTestEnd(test, result) {
    if (result.status === "skipped") return;
    const file = relative(this.root, test.location.file);
    // The titles start with an empty one for the root, the project and the file.
    const name = test.titlePath().slice(3).join(" > ");
    this.tests.set(test.id, { file, line: test.location.line, name, ms: result.duration });
  }

  onEnd() {
    mkdirSync(dirname(E2E_TIMES), { recursive: true });
    const before = process.env.E2E_TIMES_ADD
      ? JSON.parse(readFileSync(E2E_TIMES, "utf8"))
      : { shard: this.shard, tests: [] };
    const tests = [...before.tests, ...this.tests.values()];
    writeFileSync(E2E_TIMES, JSON.stringify({ shard: before.shard, tests }));
  }

  // Another reporter shows the result.
  printsToStdio() {
    return false;
  }
}
