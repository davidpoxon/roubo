// The time budget of one test at each level (docs/testing.md, #1936), and what a
// reporter needs to hold a run against it.

import { relative } from "node:path";

const BUDGETS_MS = { unit: 100, dom: 300, int: 2_000, journey: 5_000 };

/** A browser test is a journey. */
export const E2E_BUDGET_MS = BUDGETS_MS.journey;

/** A test over this many times its budget fails. */
export const LIMIT_FACTOR = 3;

/** The `*-live.test.tsx` files start a server, as a journey does. */
function levelOf(project, file) {
  return /\.journey\.test\.tsx?$|-live\.test\.tsx$/.test(file) ? "journey" : project;
}

export const timeText = (ms) =>
  ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`;

/** The project and the test time of each file of a run, and its tests over budget. */
export function timesOf(root, modules) {
  const files = modules.map((module) => {
    const file = relative(root, module.moduleId);
    const level = levelOf(module.project.name, file);
    const tests = [...module.children.allTests()].map((test) => ({
      file,
      name: test.fullName,
      level,
      budget: BUDGETS_MS[level],
      ms: test.diagnostic()?.duration ?? 0,
    }));
    const ms = tests.reduce((total, test) => total + test.ms, 0);
    return { file, project: module.project.name, ms, tests };
  });
  // A performance test repeats its work, and it has a budget of its own.
  const overBudget = files
    .filter(({ file }) => !file.includes(".perf."))
    .flatMap(({ tests }) => tests.filter(({ ms, budget }) => ms > budget))
    .sort((a, b) => b.ms / b.budget - a.ms / a.budget);
  return { files, overBudget };
}

/** The name of a test for a cell of a table: a pipe in it does not end the cell. */
export const testCell = (name) => name.replace(/[\\|]/g, "\\$&");
