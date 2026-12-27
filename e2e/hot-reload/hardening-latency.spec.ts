import { expect, test } from "@playwright/test";
import { p95 } from "../../shared/test/stats.js";
import {
  noticesOf,
  openPage,
  PROJECT_ID,
  setUpProject,
  SURFACES,
  tearDownProject,
} from "./hardening-surfaces.js";

// HR-TC-048: the time from a save on disk to its notice in the open
// app is 2 seconds or less, at the 95th percentile of 20 saves of each input.
//
// It takes minutes, so `@budget` keeps it out of the run of a pull request
// (.github/workflows/e2e.yml). perf.yml runs it after each merge.

const SAVES = 20;
const BUDGET_MS = 2_000;

test.beforeEach(() => test.setTimeout(10 * 60_000));
test.afterEach(({ request }) => tearDownProject(request));

test(
  "HR-TC-048: a save of each input shows in the app within 2 s at p95",
  { tag: "@budget" },
  async ({ page, request }) => {
    const configFile = await setUpProject(request);
    await openPage(page, `/projects/${PROJECT_ID}`);

    const results: { surface: string; p95Ms: number; maxMs: number }[] = [];
    for (const surface of SURFACES) {
      await test.step(`${SAVES} saves of ${surface.name}`, async () => {
        const times: number[] = [];
        for (let n = 1; n <= SAVES; n += 1) {
          const notice = noticesOf(page, surface.notice(n));
          const start = performance.now();
          surface.save(n, configFile);
          // `toBeVisible` looks again after up to 500 ms, which would count as latency.
          await expect
            .poll(() => notice.isVisible(), {
              message: `the notice of save ${n} of ${surface.name}`,
              intervals: [20],
              timeout: 15_000,
            })
            .toBe(true);
          times.push(performance.now() - start);
          // The next save has the same words, so its notice must be the only one.
          await notice.getByRole("button", { name: "Dismiss" }).click();
          await expect(notice).toHaveCount(0);
        }
        results.push({ surface: surface.name, p95Ms: p95(times), maxMs: Math.max(...times) });
      });
    }

    process.stdout.write(
      `${JSON.stringify({ kind: "perf-evidence", tc: "HR-TC-048", saves: SAVES, results })}\n`,
    );
    expect(results.filter(({ p95Ms }) => p95Ms > BUDGET_MS)).toEqual([]);
  },
);
