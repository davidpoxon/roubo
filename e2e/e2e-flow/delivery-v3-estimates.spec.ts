import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { v3Layer } from "../../shared/test/delivery-v3.js";
import { boxOf, openDeliveryTab, openScreen, stackLayer } from "./_support/delivery-page.js";
import { resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixtureRecord,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The estimates of a delivery of contract 3.2.0, in the BUILT app.
//
// DCP-TC-021 is the authoritative `e2e_flow` journey of the estimates: a
// scripted kernel writes the record of a plan with ranges into a real Spec
// Bench, then the record of the run with a forecast, then the record of the
// complete delivery. Each step runs in a labelled `test.step`, so a failure
// names the step that differs, the expected and the actual value, and the unit
// that owns the step.
//
// DCP-TC-107 lays out the dense fixture of the `run-time` screen at 1440 by 900
// pixels, which only a real browser does.

const PLAN = "DCP-WU-002 plan with ranges";
const HOME = "DCP-WU-003 cost and time";
const COMPLETE = "DCP-WU-003 actual values";

test.use({ viewport: { width: 1440, height: 900 } });

const range = (low: number, mid: number, high: number) => ({ low, mid, high });

const planned: ScriptedStack[] = [
  {
    id: "s1",
    layers: [
      v3Layer("WU-001", "planned"),
      v3Layer("WU-002", "planned", { base: "WU-001" }),
      v3Layer("WU-003", "planned", { base: "WU-002" }),
    ],
  },
];

const minutesBefore = (iso: string, minutes: number) =>
  new Date(Date.parse(iso) - minutes * 60_000).toISOString();

/** The plan of the record with the ranges of contract 3.2.0, from 5 past deliveries. */
function withRanges(record: DeliveryV3Record): DeliveryV3Record["plan"] {
  return {
    ...record.plan,
    hash: "plan-A",
    est_cost_usd: 46,
    est_cost_usd_low: 31,
    est_cost_usd_high: 68,
    est_minutes: 380,
    est_minutes_low: 210,
    est_minutes_high: 590,
    est_run_minutes: 220,
    est_run_minutes_low: 130,
    est_run_minutes_high: 360,
    fix_cost: range(4, 11, 22),
    operator_wait: range(30, 900, 3120),
    forecast: null,
    ledgers_used: 5,
    unpriced_models: [],
    roles: {
      coder: { model: "model-a", effort: "medium" },
      verifier: { model: "model-b", effort: "high" },
    },
    units: record.plan.units.map((unit) => ({
      ...unit,
      size: "medium",
      staffed_by: "table",
      est_cost_usd_low: unit.est_cost_usd / 2,
      est_cost_usd_high: unit.est_cost_usd * 2,
      est_minutes_low: unit.est_minutes / 2,
      est_minutes_high: unit.est_minutes * 2,
    })),
  };
}

const fromCell = (page: Page, unit: string) =>
  page.locator(`[data-testid="plan-unit"][data-unit="${unit}"]`).getByTestId("plan-unit-source");

test("DCP-TC-021 follow the estimates from the plan to the complete delivery", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await resetWithScenario(request, "default", "2026-12-15T09:00:00.000Z");
  const bench = await createScriptedBench(request, "dcp-tc-021-estimates");
  const kernel = new ScriptedKernel(bench, request);
  const awaiting = kernel.recordOf(planned, {
    contract: "3.2.0",
    adjustments: [],
    phase: "awaiting_confirmation",
    controls: { handled_seq: 0, refused: [] },
  });
  const plan = withRanges(awaiting);
  kernel.write({ ...awaiting, plan: { ...plan, confirmed: false } });

  await test.step("1. open the Delivery tab: the plan shows rough ranges", async () => {
    await openDeliveryTab(page, bench);
    const estimates = page.getByRole("region", { name: "Estimates" });
    await expect(estimates.getByText("rough", { exact: true }), PLAN).toBeVisible();
    await expect(estimates.getByText("5 past deliveries"), PLAN).toBeVisible();
    await expect(page.getByTestId("plan-estimate-cost"), PLAN).toHaveText("USD 31 to 68");
    await expect(page.getByTestId("plan-estimate-agent-time"), PLAN).toHaveText(
      "3 h 30 min to 9 h 50 min",
    );
    await expect(page.getByTestId("plan-estimate-run-time"), PLAN).toHaveText("2 h 10 min to 6 h");
    const apart = page.getByRole("group", { name: "Not in the estimates" });
    await expect(apart.getByText("Fix units"), PLAN).toBeVisible();
    await expect(apart.getByText("Wait for you"), PLAN).toBeVisible();
  });

  await test.step("2. set the model of one unit: its source is the operator", async () => {
    await page.getByLabel("Model of WU-002").selectOption("model-b");
    await expect(fromCell(page, "WU-002"), PLAN).toHaveText("you");
    await expect(fromCell(page, "WU-001"), PLAN).toHaveText("table");
    await expect(fromCell(page, "WU-003"), PLAN).toHaveText("table");
  });

  await test.step("3. confirm, and one unit ends: the panel shows the forecast and the range", async () => {
    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/plan-confirm"),
    );
    await page.getByTestId("plan-confirm").click();
    expect((await sent).status(), `${PLAN}: the confirmation is written`).toBe(201);
    const running = kernel.recordOf(
      [
        {
          id: "s1",
          layers: [
            v3Layer("WU-001", "merged"),
            v3Layer("WU-002", "open"),
            v3Layer("WU-003", "planned", { base: "WU-002" }),
          ],
        },
      ],
      { contract: "3.2.0", adjustments: [], controls: { handled_seq: 1, refused: [] } },
    );
    kernel.write({
      ...running,
      plan: {
        ...plan,
        confirmed: true,
        forecast: {
          cost_left: range(12, 19, 31),
          active_minutes_left: range(55, 100, 170),
          units_ended: 1,
          at: running.updated_at,
        },
      },
      cost: { ...running.cost, spent_usd: 21.4, soft_budget_usd: 60 },
      timings: {
        ...running.timings,
        idle_share: 0.45,
        run_started_at: minutesBefore(running.updated_at, 200),
        run_ended_at: null,
      },
    });
    const cost = page.getByTestId("v3-cost");
    await expect(cost, HOME).toContainText("USD 21.40", { timeout: 20_000 });
    await expect(page.getByTestId("v3-cost-forecast"), HOME).toHaveText(
      "Forecast, in totalUSD 33 to 52",
    );
    await expect(page.getByTestId("v3-cost-confirmation"), HOME).toHaveText(
      "At the confirmationUSD 31 to 68",
    );
    await expect(page.getByTestId("v3-active-run-time-value"), HOME).toHaveText("1 h 50 min");
    await expect(page.getByTestId("v3-run-forecast"), HOME).toHaveText(
      "Forecast, in total2 h 45 min to 4 h 40 min",
    );
    await expect(page.getByTestId("v3-run-confirmation"), HOME).toHaveText(
      "At the confirmation2 h 10 min to 6 h",
    );
    await expect(page.getByTestId("v3-run-time-meter"), HOME).toHaveCount(0);
  });

  await test.step("4. the delivery completes: each actual value stands beside what was expected", async () => {
    const complete = kernel.recordOf(
      [{ id: "s1", layers: ["WU-001", "WU-002", "WU-003"].map((id) => v3Layer(id, "merged")) }],
      {
        contract: "3.2.0",
        adjustments: [],
        phase: "complete",
        controls: { handled_seq: 1, refused: [] },
      },
    );
    kernel.write({
      ...complete,
      plan: {
        ...plan,
        confirmed: true,
        forecast_two_thirds: {
          cost: range(41, 48, 57),
          active_minutes: range(270, 320, 390),
          units_ended: 2,
          at: minutesBefore(complete.updated_at, 120),
        },
      },
      cost: { ...complete.cost, spent_usd: 47.2, soft_budget_usd: 60 },
      timings: {
        ...complete.timings,
        idle_share: 0.2,
        operator_wait_minutes: 60,
        run_started_at: minutesBefore(complete.updated_at, 460),
        run_ended_at: complete.updated_at,
      },
    });
    const row = (name: string) =>
      page
        .getByRole("table", { name: "Actual values" })
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name }) })
        .getByRole("cell");
    await expect(row("Cost"), COMPLETE).toHaveText(
      ["USD 47.20", "USD 41 to 57", "USD 31 to 68", "inside"],
      { timeout: 20_000 },
    );
    await expect(row("Active run time"), COMPLETE).toHaveText([
      "6 h 8 min",
      "4 h 30 min to 6 h 30 min",
      "2 h 10 min to 6 h",
      "8 min over the range",
    ]);
    await expect(row("Wait for you"), COMPLETE).toHaveText([
      "1 h",
      "no forecast",
      /^30 min to 2 d 4 h/,
      "inside",
    ]);
  });
});

test("DCP-TC-107 the run-time screen shows its 41 items and a label of 57 characters with no overlap", async ({
  page,
}) => {
  const record = screenFixtureRecord("run-time") as unknown as DeliveryV3Record;
  const layers = record.stacks.flatMap((stack) => stack.layers);
  expect(layers).toHaveLength(41);
  const merged = layers.filter((layer) => layer.state === "merged").map((layer) => layer.unit);
  const onBoard = layers.filter((layer) => layer.state !== "merged").map((layer) => layer.unit);
  await openScreen(page, "run-time");
  for (const fold of await page.getByTestId("stack-fold").all()) await fold.click();
  await expect(page.getByTestId("stack-layer"), HOME).toHaveCount(onBoard.length);

  // A merged layer stands on the trunk by its name, and each other one on its
  // stack.
  for (const unit of merged) {
    await expect(page.getByTestId("board-trunk").getByText(unit), HOME).toBeInViewport();
  }
  for (const unit of onBoard) {
    const item = stackLayer(page, unit);
    await item.scrollIntoViewIfNeeded();
    await expect(item, `${HOME}: ${unit} is reached`).toBeInViewport();
    const card = await boxOf(item);
    for (const part of [item.getByTestId("layer-title"), item.getByTestId("layer-state")]) {
      const box = await boxOf(part);
      expect(box.x, `${HOME}: ${unit}`).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width, `${HOME}: ${unit}`).toBeLessThanOrEqual(card.x + card.width);
      expect(box.y, `${HOME}: ${unit}`).toBeGreaterThanOrEqual(card.y);
      expect(box.y + box.height, `${HOME}: ${unit}`).toBeLessThanOrEqual(card.y + card.height);
    }
  }

  const titles = record.plan.units.map((unit) => unit.title);
  const longest = titles.reduce((a, b) => (b.length > a.length ? b : a), "");
  expect(longest).toHaveLength(57);
  await expect(stackLayer(page, "WU-002").getByTestId("layer-title"), HOME).toHaveAttribute(
    "title",
    longest,
  );
  // The rail scrolls to its last row, with each value inside the panel.
  const last = page.getByTestId("v3-since-start");
  await last.scrollIntoViewIfNeeded();
  await expect(last, HOME).toBeInViewport();
  const panel = await boxOf(page.getByRole("region", { name: "Cost and time" }));
  for (const id of ["v3-cost-forecast", "v3-run-forecast", "v3-run-confirmation"]) {
    const value = await boxOf(page.getByTestId(id).getByRole("definition"));
    expect(value.x, `${HOME}: ${id}`).toBeGreaterThanOrEqual(panel.x);
    expect(value.x + value.width, `${HOME}: ${id}`).toBeLessThanOrEqual(panel.x + panel.width);
  }
});
