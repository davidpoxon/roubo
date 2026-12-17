import { expect, test, type Page } from "@playwright/test";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  stacksOfSize,
  type ScriptedBench,
} from "./_support/scripted-kernel.js";

// DCB-TC-031: the board and the map of a generated record with 50 units in
// 10 stacks each open in at most 1 second, in each of 20 runs, in the BUILT
// app (DCB-WU-020).
//
// A run of the board opens the Delivery tab from the tab Info of the bench,
// whose panel holds no board, and measures to the full board: a column for
// each of the 10 stacks, with its layers. A run of the map presses the link
// "Dependencies" of the header and measures to the full map: a lane for each
// stack and each node or fold of the record. The clock runs in the test, so
// each time holds the round trip of the browser too.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PERF = "DCB-WU-020 open in at most 1 second";
const RUNS = 20;
const LIMIT_MS = 1_000;
const STACKS = 10;
const PER_STACK = 5;

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

async function openBench(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("stack-column")).toHaveCount(STACKS, { timeout: 20_000 });
}

test("DCB-TC-031 dcb_tc_031 open the board and the map in at most 1 second", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const bench = await createScriptedBench(request, "dcb-tc-031-perf");
  const kernel = new ScriptedKernel(bench, request);
  const record = kernel.writeStacks(stacksOfSize(STACKS, PER_STACK));
  expect(record.plan.units).toHaveLength(STACKS * PER_STACK);
  // Each layer that is not merged is on the board.
  const shown = record.stacks.flatMap((stack) =>
    stack.layers.filter((layer) => layer.state !== "merged"),
  ).length;
  await openBench(page, bench);

  await test.step("1. open the Delivery tab 20 times: each time to the full board is at most 1 second", async () => {
    const times: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      await page.getByRole("tab", { name: "Info" }).click();
      await expect(page.getByTestId("v3-delivery-tab")).toHaveCount(0);
      const start = Date.now();
      await page.getByRole("tab", { name: "Delivery" }).click();
      await expect(page.getByTestId("stack-column")).toHaveCount(STACKS);
      await expect(
        page.locator('[data-testid="stack-layer"], [data-testid="stack-fold"]').first(),
      ).toBeVisible();
      const layers = await page.getByTestId("stack-layer").count();
      const folded = await page
        .getByTestId("stack-column")
        .evaluateAll((columns) =>
          columns.reduce(
            (sum, column) =>
              sum +
              Number(
                /^(\d+) more planned$/.exec(
                  column.querySelector('[data-testid="stack-fold"]')?.textContent ?? "",
                )?.[1] ?? 0,
              ),
            0,
          ),
        );
      times.push(Date.now() - start);
      expect(layers + folded, `${PERF}: the board holds each layer`).toBe(shown);
    }
    test.info().annotations.push({ type: "board times (ms)", description: times.join(", ") });
    for (const [run, time] of times.entries()) {
      expect(time, `${PERF}: run ${run + 1} of the board`).toBeLessThanOrEqual(LIMIT_MS);
    }
  });

  await test.step("2. open the map 20 times: each time to the full map is at most 1 second", async () => {
    const times: number[] = [];
    const link = page.getByTestId("v3-header").getByRole("button", { name: "Dependencies" });
    for (let run = 0; run < RUNS; run += 1) {
      await expect(page.locator('[data-region="map"]')).toHaveCount(0);
      const start = Date.now();
      await link.click();
      await expect(page.getByTestId("map-lane")).toHaveCount(STACKS);
      const units = await page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="map-node"], [data-testid="map-fold"]',
          ),
        ].flatMap((element) =>
          (element.dataset.unit ?? element.dataset.units ?? "").split(" ").filter(Boolean),
        ),
      );
      times.push(Date.now() - start);
      expect(new Set(units).size, `${PERF}: the map holds each unit`).toBe(STACKS * PER_STACK);
      await page.getByRole("button", { name: "Back to the board" }).click();
    }
    test.info().annotations.push({ type: "map times (ms)", description: times.join(", ") });
    for (const [run, time] of times.entries()) {
      expect(time, `${PERF}: run ${run + 1} of the map`).toBeLessThanOrEqual(LIMIT_MS);
    }
  });
});
