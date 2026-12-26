import { expect, test } from "@playwright/test";
import type { DeliveryV3Adjustment } from "@roubo/shared/delivery-v3/contract";
import { resetWithScenario } from "./_support/scenario.js";
import { ScriptedKernel, createScriptedBench, stacksOfSize } from "./_support/scripted-kernel.js";
import { openDeliveryTab } from "./_support/delivery-page.js";

// DCB-TC-031: the board and the map of a generated record with 50 units in
// 10 stacks each open in at most 1 second, in each of 20 runs, in the BUILT
// app (DCB-WU-020).
//
// A run of the board goes from the page of the projects, which holds no board,
// back to the bench on its Delivery tab, and measures to the full board: a
// column for each of the 10 stacks, with its layers. The tab stays mounted
// behind another tab of the bench (#2110), so a change of tab opens no board. A run of the map presses the link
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

test("DCB-TC-031 dcb_tc_031 open the board and the map in at most 1 second", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const bench = await createScriptedBench(request, "dcb-tc-031-perf");
  const kernel = new ScriptedKernel(bench, request);
  const record = kernel.writeStacks(stacksOfSize(STACKS, PER_STACK));
  // Each layer that is not merged is on the board.
  const shown = record.stacks.flatMap((stack) =>
    stack.layers.filter((layer) => layer.state !== "merged"),
  ).length;
  await openDeliveryTab(page, bench);
  await expect(page.getByTestId("stack-column")).toHaveCount(STACKS, { timeout: 20_000 });

  await test.step("1. open the Delivery tab 20 times: each time to the full board is at most 1 second", async () => {
    const times: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      await page.getByRole("button", { name: "Projects", exact: true }).click();
      await expect(page.getByTestId("v3-delivery-tab")).toHaveCount(0);
      const start = Date.now();
      await page.goBack();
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
                /^\+(\d+) planned$/.exec(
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

// DCB-TC-173: the screen "Adjustments" of 500 adjustments, each with a text of
// 1,000 characters, opens with the filter "All" in at most 1 second, in each of
// 20 runs (DCB-WU-036). The screen starts on "Open", so a run measures the
// press on the link of the header, the choice of "All" and the full list.
const ADJUSTMENTS = 500;
const ADJUSTMENTS_PERF = "DCB-WU-036 open in at most 1 second";

function adjustmentsOf(count: number): DeliveryV3Adjustment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `adj-${index + 1}`,
    kind: "finding",
    source: "agent",
    author: "agent" as const,
    unit: "WU-001",
    gate: null,
    case: null,
    ref: null,
    title: null,
    text: `Finding ${index + 1}. `.padEnd(1_000, "The parser keeps a stale name. "),
    severity: "low",
    anchor: `src/parser.ts:${index + 1}`,
    effect: index % 5 === 0 ? "issue" : "notice",
    decision: null,
    reason: null,
    at: new Date(Date.parse(NOW) - index * 60_000).toISOString(),
  }));
}

test("DCB-TC-173 dcb_tc_173 open 500 adjustments in at most 1 second", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const bench = await createScriptedBench(request, "dcb-tc-173-perf");
  new ScriptedKernel(bench, request).writeStacks(stacksOfSize(1, PER_STACK), {
    contract: "3.1.0",
    adjustments: adjustmentsOf(ADJUSTMENTS),
  });
  await openDeliveryTab(page, bench);

  await test.step("1. open Adjustments with the filter All 20 times: each time to the full list is at most 1 second", async () => {
    const times: number[] = [];
    const link = page.getByTestId("v3-header").getByRole("button", { name: /^Adjustments/ });
    const all = page.getByRole("radiogroup", { name: "State" }).getByText(/^All/);
    for (let run = 0; run < RUNS; run += 1) {
      await expect(page.locator('[data-region="adjustments"]')).toHaveCount(0);
      const start = Date.now();
      await link.click();
      await all.click();
      await expect(page.getByTestId("v3-adjustment")).toHaveCount(ADJUSTMENTS);
      await expect(page.getByTestId("v3-adjustment").first()).toBeVisible();
      times.push(Date.now() - start);
      await page.getByRole("button", { name: "Back to the board" }).click();
    }
    test.info().annotations.push({ type: "adjustments times (ms)", description: times.join(", ") });
    for (const [run, time] of times.entries()) {
      expect(time, `${ADJUSTMENTS_PERF}: run ${run + 1}`).toBeLessThanOrEqual(LIMIT_MS);
    }
  });

  await test.step("2. the list scrolls in its own panel: the filters stay in view at its end", async () => {
    await page
      .getByTestId("v3-header")
      .getByRole("button", { name: /^Adjustments/ })
      .click();
    await page.getByRole("radiogroup", { name: "State" }).getByText(/^All/).click();
    await page.getByTestId("v3-adjustment").last().scrollIntoViewIfNeeded();
    await expect(page.getByTestId("v3-adjustment").last()).toBeInViewport();
    await expect(page.getByRole("radiogroup", { name: "State" })).toBeInViewport();
  });
});
