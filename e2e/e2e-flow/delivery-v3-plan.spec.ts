import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  scriptedLayer,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The plan confirmation of the v3 Delivery tab, in the BUILT app (DCB-WU-009).
//
// DCB-TC-038 is the authoritative `e2e_flow` journey of the confirmation: a
// scripted kernel writes the record of a delivery that waits for the
// confirmation of its plan, over two repositories, into a real Spec Bench.
// The operator changes the model of one unit, sets a soft budget and the mode,
// and confirms. The kernel reads one plan.confirm through the control read of
// the bench, applies it and writes the record of the run, and the tab shows
// the board. Each step runs in a labelled `test.step`, so a failure names the
// step that diverged and the owning slice.
//
// DCB-TC-045 confirms with the keyboard only, and DCB-TC-046 lays out the
// dense fixture of the `plan` screen at 1440 by 900 pixels. The last tests
// check the regions of the `plan` and `plan-changed` screen fixtures.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PLAN = "DCB-WU-009 plan confirmation";
const STORE = "DCB-WU-009 control store";
const BOARD = "DCB-WU-002 stack board";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

const STACKS: ScriptedStack[] = [
  {
    id: "s1",
    layers: [
      scriptedLayer("WU-001", "planned"),
      scriptedLayer("WU-002", "planned", { base: "WU-001" }),
      scriptedLayer("WU-003", "planned", { base: "WU-002" }),
    ],
  },
  { id: "s2", layers: [scriptedLayer("WU-004", "planned")] },
];

// The record of a delivery that waits for the confirmation of its plan: the
// stack s2 is in a second repository, and the role verifier runs model-b.
function awaitingRecord(kernel: ScriptedKernel): DeliveryV3Record {
  const record = kernel.recordOf(STACKS);
  return {
    ...record,
    phase: "awaiting_confirmation",
    mode: "attended",
    plan: {
      ...record.plan,
      hash: "plan-A",
      confirmed: false,
      parallel_limit: 2,
      est_cost_usd: 4,
      est_minutes: 40,
      est_run_minutes: 25,
      roles: {
        coder: { model: "model-a", effort: "medium" },
        verifier: { model: "model-b", effort: "high" },
      },
      units: record.plan.units.map((unit) =>
        unit.stack === "s2" ? { ...unit, repo: "demo-web" } : unit,
      ),
    },
    stacks: record.stacks.map((stack) =>
      stack.id === "s2" ? { ...stack, repo: "demo-web" } : stack,
    ),
    controls: { handled_seq: 0, refused: [] },
  };
}

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

function unitRow(page: Page, unit: string) {
  return page.locator(`[data-testid="plan-unit"][data-unit="${unit}"]`);
}

async function regionOrder(page: Page): Promise<Array<string | null>> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    ),
  );
}

test("DCB-TC-038 dcb_tc_038 confirm a plan with a changed model, a budget and a mode", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-038-plan");
  const kernel = new ScriptedKernel(bench, request);
  const awaiting = awaitingRecord(kernel);
  kernel.write(awaiting);

  await test.step("1. open the Delivery tab: the plan fills the tab", async () => {
    await openDeliveryTab(page, bench);
    await expect(page.getByTestId("plan-confirmation"), PLAN).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("stack-layer"), PLAN).toHaveCount(0);
    await expect(page.getByTestId("plan-stack"), `${PLAN}: the stacks`).toHaveCount(2);
    await expect(page.getByTestId("plan-stack").nth(1)).toHaveAttribute(
      "aria-label",
      "Stack s2 · demo-web",
    );
    await expect(page.getByTestId("plan-unit"), `${PLAN}: the units`).toHaveCount(4);
    await expect(page.getByLabel("Model of WU-003")).toHaveValue("model-a");
    await expect(page.getByLabel("Effort of WU-003")).toHaveValue("medium");
    await expect(page.getByTestId("plan-role"), `${PLAN}: the roles`).toHaveCount(2);
    await expect(page.getByTestId("plan-parallel-limit")).toHaveText("2 units");
    await expect(page.getByTestId("plan-estimate-cost")).toHaveText("USD 4");
    await expect(page.getByTestId("plan-estimate-agent-time")).toHaveText("40 min");
    await expect(page.getByTestId("plan-estimate-run-time")).toHaveText("about 25 min");
  });

  await test.step("2. set the model of WU-003 to another model: it shows as a change", async () => {
    await page.getByLabel("Model of WU-003").selectOption("model-b");
    await expect(unitRow(page, "WU-003").getByTestId("plan-unit-edited"), PLAN).toHaveText(
      "your change",
    );
  });

  await test.step("3. set the soft budget to USD 60 and the mode to auto", async () => {
    await page.getByLabel("Soft budget in USD").fill("60");
    await page.getByLabel("Mode", { exact: true }).selectOption("auto");
  });

  await test.step("4. press the confirmation: the kernel reads one plan.confirm", async () => {
    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/plan-confirm"),
    );
    await page.getByTestId("plan-confirm").click();
    expect((await sent).status(), `${STORE}: the confirmation is written`).toBe(201);
    const read = await kernel.readControls(0);
    expect(read.controls, `${STORE}: one control`).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({
      contract: "3.0.0",
      control_seq: 1,
      kind: "plan.confirm",
      target: null,
      data: {
        plan_hash: "plan-A",
        overrides: [{ unit: "WU-003", model: "model-b", effort: "medium" }],
        soft_budget_usd: 60,
        mode: "auto",
      },
    });
    await expect(page.getByTestId("plan-confirm-note"), PLAN).toContainText(
      "The confirmation is sent",
    );
  });

  await test.step("5. the kernel applies the control and writes the record: the tab shows the board", async () => {
    // The kernel opens the layers of s1, so the board shows each one.
    const runningStacks: ScriptedStack[] = [
      {
        id: "s1",
        layers: [
          scriptedLayer("WU-001", "open"),
          scriptedLayer("WU-002", "open", { base: "WU-001" }),
          scriptedLayer("WU-003", "open", { base: "WU-002" }),
        ],
      },
      { id: "s2", layers: [scriptedLayer("WU-004", "planned")] },
    ];
    const running = kernel.recordOf(runningStacks, {
      phase: "running",
      mode: "auto",
      controls: { handled_seq: 1, refused: [] },
    });
    kernel.write({
      ...running,
      plan: {
        ...awaiting.plan,
        confirmed: true,
        units: awaiting.plan.units.map((unit) =>
          unit.id === "WU-003" ? { ...unit, model: "model-b" } : unit,
        ),
      },
      stacks: running.stacks.map((stack) =>
        stack.id === "s2" ? { ...stack, repo: "demo-web" } : stack,
      ),
      cost: { ...running.cost, soft_budget_usd: 60 },
    });
    await expect(page.getByTestId("stack-layer").first(), BOARD).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("plan-confirmation")).toHaveCount(0);
    await page.locator('[data-testid="stack-layer"][data-unit="WU-003"] button').click();
    await expect(
      page.getByTestId("unit-facts"),
      `${BOARD}: WU-003 shows the new model`,
    ).toContainText("model-b");
  });
});

test("DCB-TC-045 dcb_tc_045 confirm a plan with the keyboard only", async ({ page, request }) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-045-plan-keys");
  const kernel = new ScriptedKernel(bench, request);
  kernel.write(awaitingRecord(kernel));
  await openDeliveryTab(page, bench);
  await expect(page.getByTestId("plan-confirmation")).toBeVisible({ timeout: 20_000 });

  // Tab moves the focus from control to control until it reaches `target`,
  // and the focus is visible at each control it reaches.
  async function tabTo(label: string): Promise<void> {
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (element === null || element === document.body) return null;
        const style = getComputedStyle(element);
        const labelled = (element as HTMLInputElement).labels?.[0]?.textContent;
        return {
          label: element.getAttribute("aria-label") ?? labelled ?? element.textContent ?? "",
          id: element.id,
          visible:
            element.matches(":focus-visible") &&
            (style.boxShadow !== "none" || style.outlineStyle !== "none"),
        };
      });
      if (focused === null) continue;
      expect(focused.visible, `${PLAN}: the focus on ${focused.label} is visible`).toBe(true);
      if (focused.label.trim() === label) return;
    }
    throw new Error(`Tab never reached ${label}`);
  }

  await test.step("1. change the model of WU-002 with the keyboard", async () => {
    await page.getByTestId("plan-hash").click();
    await tabTo("Model of WU-002");
    // Typing the start of an option selects it in a closed native select, on
    // each platform.
    await page.keyboard.type("model-b");
    await expect(page.getByLabel("Model of WU-002")).toHaveValue("model-b");
  });

  await test.step("2. set the budget and confirm with the keyboard", async () => {
    await tabTo("Soft budget in USD");
    await page.keyboard.type("25");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("plan-confirm-note")).toContainText("The confirmation is sent", {
      timeout: 20_000,
    });
    const read = await kernel.readControls(0);
    expect(read.controls).toHaveLength(1);
    expect(read.controls[0]).toMatchObject({
      kind: "plan.confirm",
      data: {
        overrides: [{ unit: "WU-002", model: "model-b", effort: "medium" }],
        soft_budget_usd: 25,
      },
    });
  });
});

test("DCB-TC-046 dcb_tc_046 the plan screen shows its 43 items and a label of 77 characters with no overlap", async ({
  page,
}) => {
  const res = await page.goto(screenFixturePath("plan"));
  expect(res?.status()).toBe(200);
  const rows = page.getByTestId("plan-unit");
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  await expect(rows).toHaveCount(43);
  const titles = await page.getByTestId("plan-unit-title").allTextContents();
  const longest = titles.reduce((a, b) => (b.length > a.length ? b : a), "");
  expect(longest).toHaveLength(77);
  for (let index = 0; index < 43; index += 1) {
    const row = rows.nth(index);
    await row.scrollIntoViewIfNeeded();
    await expect(row, `${PLAN}: row ${index} is reached`).toBeVisible();
    const rowBox = await row.boundingBox();
    const label = await row.getByTestId("plan-unit-title").boundingBox();
    const model = await row.getByTestId("plan-unit-model").boundingBox();
    const effort = await row.getByTestId("plan-unit-effort").boundingBox();
    if (rowBox === null || label === null || model === null || effort === null) {
      throw new Error("no box");
    }
    // The label and the controls stay inside the row, and do not overlap.
    for (const box of [label, model, effort]) {
      expect(box.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
      expect(box.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
    }
    const sameLine = model.y < label.y + label.height && label.y < model.y + model.height;
    expect(
      !sameLine || label.x + label.width <= model.x + 0.5,
      `${PLAN}: on one line, the label of row ${index} ends at ${label.x + label.width} and its model starts at ${model.x}`,
    ).toBe(true);
  }
  const long = page.getByTestId("plan-unit-title").getByText(longest, { exact: true });
  await expect(long).toHaveText(longest);
  const clipped = await long.evaluate(
    (element) =>
      element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
  );
  expect(clipped, `${PLAN}: the label of 77 characters is not cut`).toBe(false);
});

test("dcb_wu_009 the plan screen lays out the plan in column 1 and the confirmation in column 2", async ({
  page,
}) => {
  await page.goto(screenFixturePath("plan"));
  await expect(page.locator('[data-region="plan"]')).toBeVisible({ timeout: 20_000 });
  expect(await regionOrder(page)).toEqual(["sidebar", "header", "main-session", "plan", "confirm"]);
  const plan = await page.locator('[data-region="plan"]').boundingBox();
  const confirm = await page.locator('[data-region="confirm"]').boundingBox();
  if (plan === null || confirm === null) throw new Error("no box");
  expect(confirm.x, "the confirmation is right of the plan").toBeGreaterThanOrEqual(
    plan.x + plan.width,
  );
  await expect(page.locator('[data-region="refusal"]')).toHaveCount(0);
});

test("dcb_wu_009 the plan-changed screen shows the refusal over the plan, and the confirmation beside it", async ({
  page,
}) => {
  await page.goto(screenFixturePath("plan-changed"));
  await expect(page.locator('[data-region="refusal"]')).toBeVisible({ timeout: 20_000 });
  expect(await regionOrder(page)).toEqual([
    "sidebar",
    "header",
    "main-session",
    "refusal",
    "plan",
    "confirm",
  ]);
  await expect(page.getByTestId("plan-refusal-reason")).toContainText(
    "the plan changed before the confirmation",
  );
  const refusal = await page.locator('[data-region="refusal"]').boundingBox();
  const plan = await page.locator('[data-region="plan"]').boundingBox();
  const confirm = await page.locator('[data-region="confirm"]').boundingBox();
  if (refusal === null || plan === null || confirm === null) throw new Error("no box");
  expect(refusal.y + refusal.height).toBeLessThanOrEqual(plan.y + 0.5);
  expect(confirm.x).toBeGreaterThanOrEqual(plan.x + plan.width);
});

test("dcb_wu_009 the plan-changed screen stays apart from the other screens", async ({ page }) => {
  for (const screen of ["plan", "session-long", "nothing", "no-delivery", "version"]) {
    await page.goto(screenFixturePath(screen));
    await expect(page.getByRole("tab", { name: "Delivery" })).toHaveAttribute(
      "aria-selected",
      "true",
      { timeout: 20_000 },
    );
    await expect(page.locator('[data-region="refusal"]'), `${screen} holds no refusal`).toHaveCount(
      0,
    );
  }
  await page.goto(screenFixturePath("plan-changed"));
  await expect(page.locator('[data-region="refusal"]')).toBeVisible({ timeout: 20_000 });
  for (const testId of ["delivery-none", "delivery-version-message", "screen-fixture-missing"]) {
    await expect(page.getByTestId(testId)).toHaveCount(0);
  }
});
