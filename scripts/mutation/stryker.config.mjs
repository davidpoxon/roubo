// The mutation sample of a quarter (#1937, docs/testing.md): Stryker breaks each
// module of the sample in small ways, and runs the tests that cover the broken line.
// A break that no test fails for is a hole in the tests.
//
// `npm run test:mutation` runs the sample of this quarter. MUTATION_SAMPLE names
// another one, such as `2027-Q1`, or the modules themselves, with commas.

import { quarterOf, sampleOf } from "./sample.mjs";

const sample = process.env.MUTATION_SAMPLE || quarterOf(new Date());

export default {
  mutate: /^\d{4}-Q[1-4]$/.test(sample) ? sampleOf(sample) : sample.split(","),
  testRunner: "vitest",
  plugins: [import.meta.resolve("@stryker-mutator/vitest-runner")],
  // The setup of the tests needs a process for each file (server/test/setup-home.ts).
  vitest: { pool: "forks" },
  coverageAnalysis: "perTest",
  // A break in code that runs while the module loads needs the whole file of tests
  // for each break, and it is mostly a constant.
  ignoreStatic: true,
  reporters: ["clear-text", "json"],
  jsonReporter: { fileName: ".stryker/report.json" },
  tempDirName: ".stryker/sandbox",
  // The report is an issue. A low score does not fail the run.
  thresholds: { high: 80, low: 60, break: null },
};
