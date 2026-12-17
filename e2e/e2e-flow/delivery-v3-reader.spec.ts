import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  KERNEL_SPEC_SLUG,
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  scriptedLayer,
  waitSince,
  type ScriptedBench,
} from "./_support/scripted-kernel.js";

// The reader of the Delivery tab, in the BUILT app (DCB-WU-004).
//
// DCB-TC-001 is the authoritative `e2e_flow` journey of the reader: bench A
// holds a record of the old contract (1.4.0), bench B a record of contract
// 3.0.0 that a scripted kernel writes, and the tab of each bench shows the
// views of its own contract, with no part of the other. Each step runs in a
// labelled `test.step`, so a failure names the step that diverged and the
// owning slice.
//
// The screens `session-long` and `nothing` open from their fixture files at
// 1440 by 900 pixels, and keep the placement of their prototype screens.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
// The units the journey spans: the reader of the record and the view of the
// tab (DCB-WU-001), the board (DCB-WU-002), and the line "Main session" with
// the strip (DCB-WU-004).
const VIEW = "DCB-WU-001 delivery view";
const BOARD = "DCB-WU-002 stack board";
const SESSION = "DCB-WU-004 main session";

const here = path.dirname(fileURLToPath(import.meta.url));
// The record of the old contract, version 1.4.0.
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");

test.use({ viewport: { width: 1440, height: 900 } });

async function openBench(page: Page, bench: ScriptedBench): Promise<void> {
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
}

/**
 * A second Spec Bench of the project of `first`, which attaches to its
 * delivery. Two fixture projects would claim the same ports, so both benches
 * of the journey share one project.
 */
async function createSecondBench(
  request: APIRequestContext,
  first: ScriptedBench,
): Promise<ScriptedBench> {
  const created = await request.post(`/api/projects/${first.projectId}/benches`, {
    data: {
      variant: "specbench",
      focusedSpecPath: `.specifications/${KERNEL_SPEC_SLUG}`,
      delivery: { mode: "attach" },
    },
  });
  expect(created.status(), "create the second Spec Bench").toBe(201);
  const bench = (await created.json()) as { id: number; workspacePath: string };
  const specFolder = path.join(bench.workspacePath, ".specifications", KERNEL_SPEC_SLUG);
  await expect
    .poll(() => fs.existsSync(specFolder), {
      message: "the second bench workspace holds the spec folder",
      timeout: 20_000,
    })
    .toBe(true);
  return {
    projectId: first.projectId,
    benchId: bench.id,
    recordPath: path.join(specFolder, DELIVERY_RECORD_FILE),
  };
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "the element has a box").not.toBeNull();
  return box as NonNullable<typeof box>;
}

test.describe("DCB-TC-001", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("DCB-TC-001: open a delivery of each contract and see the right views", async ({
    page,
    request,
  }) => {
    const benchA = await createScriptedBench(request, "dcb-tc-001-reader");
    const old = JSON.parse(fs.readFileSync(OLD_RECORD, "utf8")) as Record<string, unknown>;
    expect(old.schemaVersion, VIEW).toBe("1.4.0");
    fs.writeFileSync(
      benchA.recordPath,
      `${JSON.stringify({ ...old, spec_slug: KERNEL_SPEC_SLUG }, null, 2)}\n`,
    );

    const benchB = await createSecondBench(request, benchA);
    const kernel = new ScriptedKernel(benchB, request);
    const record = kernel.writeStacks([
      {
        id: "s1",
        layers: [
          scriptedLayer("WU-001", "ready", { wait: waitSince("operator_merge", 2) }),
          scriptedLayer("WU-002", "open", { base: "WU-001", wait: waitSince("agent", 1) }),
        ],
      },
      { id: "s2", layers: [scriptedLayer("WU-003", "published", { wait: waitSince("forge", 3) })] },
    ]);
    await loadAppShell(page);

    async function expectOldViews(step: string): Promise<void> {
      await expect(page.getByTestId("delivery-tab-panel"), `${VIEW}: ${step}`).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("v3-delivery-tab"), `${VIEW}: ${step}`).toHaveCount(0);
      await expect(page.locator('[data-region="main-session"]'), VIEW).toHaveCount(0);
      await expect(page.locator('[data-region="stack-board"]'), VIEW).toHaveCount(0);
    }

    await test.step("S001: open the Delivery tab of bench A: the tab shows the views of the old contract", async () => {
      await openBench(page, benchA);
      await expectOldViews("bench A shows the old tab");
    });

    await test.step('S002: open the Delivery tab of bench B: the header, the line "Main session" and the stack board, with each stack and each layer of the record', async () => {
      await openBench(page, benchB);
      await expect(page.getByTestId("v3-delivery-tab"), VIEW).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-region="header"]'), VIEW).toBeVisible();
      const line = page.getByRole("region", { name: "Main session" });
      await expect(line, SESSION).toBeVisible();
      await expect(line.getByRole("heading"), SESSION).toHaveText("Main session");
      await expect(line.getByTestId("session-seen"), SESSION).toContainText("alive");
      await expect(page.locator('[data-region="stack-board"]'), BOARD).toBeVisible();
      for (const stack of record.stacks) {
        await expect(
          page.locator(`[data-testid="stack-column"][data-stack="${stack.id}"]`),
          `${BOARD}: the stack ${stack.id} shows`,
        ).toBeVisible();
        for (const layer of stack.layers) {
          await expect(
            page.locator(`[data-testid="stack-layer"][data-unit="${layer.unit}"]`),
            `${BOARD}: the layer ${layer.unit} shows`,
          ).toHaveAttribute("data-state", layer.state);
        }
      }
      await expect(page.getByTestId("delivery-tab-panel"), VIEW).toHaveCount(0);
    });

    await test.step("S003: open the Delivery tab of bench A again: the views of the old contract, with no part of bench B", async () => {
      await openBench(page, benchA);
      await expectOldViews("bench A shows the old tab again");
      await expect(page.locator('[data-testid="stack-layer"]'), VIEW).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Needs you" }), VIEW).toHaveCount(0);
    });
  });
});

// ── The screens of this unit, from their fixture files ──

const COLUMN_1 = ["sidebar", "header", "main-session", "needs-you", "stack-board"];
const SCREENS = "DCB-WU-004 screens";

async function openScreen(page: Page, screen: string): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${SCREENS}: the path of ${screen} loads`).toBe(200);
  await expect(page.getByRole("tab", { name: "Delivery" })).toHaveAttribute(
    "aria-selected",
    "true",
    { timeout: 20_000 },
  );
}

function region(page: Page, name: string): Locator {
  return page.locator(`[data-region="${name}"]`).first();
}

/** Column 1 runs down in order, and the rail stands beside the board in column 2. */
async function expectPlacement(page: Page, screen: string): Promise<void> {
  const boxes = [];
  for (const name of COLUMN_1) boxes.push({ name, box: await boxOf(region(page, name)) });
  for (let index = 1; index < boxes.length; index += 1) {
    const above = boxes[index - 1] as (typeof boxes)[number];
    const below = boxes[index] as (typeof boxes)[number];
    expect(
      below.box.y,
      `${SCREENS}: on ${screen}, ${below.name} comes after ${above.name}`,
    ).toBeGreaterThan(above.box.y);
  }
  const board = await boxOf(region(page, "stack-board"));
  const rail = await boxOf(region(page, "rail"));
  expect(rail.x, `${SCREENS}: on ${screen}, the rail is in column 2`).toBeGreaterThanOrEqual(
    board.x + board.width,
  );
  expect(rail.y, `${SCREENS}: on ${screen}, the rail stands beside the board`).toBeLessThan(
    board.y + board.height,
  );
}

test("the session-long screen shows the line with its one piece of work and the note of a long run", async ({
  page,
}) => {
  await openScreen(page, "session-long");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line.getByTestId("session-work"), SESSION).toHaveText(["WU-005 coder 1 h 14 min"]);
  await expect(line.getByTestId("session-long-warning"), SESSION).toContainText(
    "More than 60 min. This can be a long run or a stall.",
  );
  await expect(line.getByTestId("session-state"), SESSION).toHaveText("Same work for 1 h 14 min");
  await expect(line.getByTestId("session-permission-mode"), SESSION).toContainText("acceptEdits");
  await expectPlacement(page, "session-long");
  // It holds no part of the nothing, no-delivery or version screens.
  await expect(page.getByTestId("needs-you-nothing"), SCREENS).toHaveCount(0);
  await expect(page.getByTestId("delivery-none"), SCREENS).toHaveCount(0);
  await expect(page.getByTestId("delivery-version-message"), SCREENS).toHaveCount(0);
});

test("the nothing screen says that nothing needs the operator", async ({ page }) => {
  await openScreen(page, "nothing");
  await expect(page.getByTestId("needs-you-nothing"), SESSION).toHaveText("Nothing needs you");
  await expect(page.getByTestId("needs-you-nothing-note"), SESSION).toHaveText(
    "2 agents work, 2 layers wait for checks",
  );
  await expect(page.getByTestId("needs-you-item"), SESSION).toHaveCount(0);
  await expectPlacement(page, "nothing");
  // It holds no part of the session-long, no-delivery or version screens.
  await expect(
    page.locator('[data-region="main-session"][data-state="long"]'),
    SCREENS,
  ).toHaveCount(0);
  await expect(page.getByTestId("delivery-none"), SCREENS).toHaveCount(0);
  await expect(page.getByTestId("delivery-version-message"), SCREENS).toHaveCount(0);
});

test("the no-delivery and version screens hold no part of the session-long or nothing screens", async ({
  page,
}) => {
  for (const screen of ["no-delivery", "version"]) {
    await openScreen(page, screen);
    await expect(page.getByRole("tabpanel"), SCREENS).toBeVisible();
    await expect(page.locator('[data-region="main-session"]'), SCREENS).toHaveCount(0);
    await expect(page.locator('[data-region="needs-you"]'), SCREENS).toHaveCount(0);
    await expect(page.getByTestId("needs-you-nothing"), SCREENS).toHaveCount(0);
  }
});
