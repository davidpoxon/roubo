// The Vitest reporter that writes the tests over three times the budget of their
// level to a file, for scripts/check-test-limit.mjs.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LIMIT_FACTOR, timesOf } from "./lib/test-times.mjs";

export const OVER_LIMIT = ".vitest/times/over-limit.json";

export default class TestLimitReporter {
  onInit(vitest) {
    this.root = vitest.config.root;
  }

  onTestRunEnd(modules) {
    const { overBudget } = timesOf(this.root, modules);
    const overLimit = overBudget.filter(({ ms, budget }) => ms > budget * LIMIT_FACTOR);
    mkdirSync(dirname(OVER_LIMIT), { recursive: true });
    writeFileSync(OVER_LIMIT, JSON.stringify(overLimit));
  }
}
