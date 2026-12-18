import { expect, test, type Locator, type Page } from "@playwright/test";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  scriptedLayer,
  waitSince,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The stack board of the v3 Delivery tab, in the BUILT app (DCB-WU-002).
//
// DCB-TC-025 is the authoritative `e2e_flow` journey of the board: a scripted
// kernel writes the record of a delivery of contract 3.0.0 into a real Spec
// Bench, and the board follows a layer from planned to merged. Each step runs
// in a labelled `test.step`, so a failure names the step that diverged, the
// expected and the actual value at it, and the owning slice.
//
// DCB-TC-028 and DCB-TC-032 check the layout of the board at 1440 by 900
// pixels, which only a real browser lays out.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
// The units the journeys span: the reader of the record and the view of the
// tab (DCB-WU-001), and the board with its unit view (DCB-WU-002).
const VIEW = "DCB-WU-001 delivery view";
const BOARD = "DCB-WU-002 stack board";
const UNIT_VIEW = "DCB-WU-002 unit view";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab"), `${VIEW}: the v3 tab shows`).toBeVisible({
    timeout: 20_000,
  });
}

function layer(page: Page, unit: string): Locator {
  return page.locator(`[data-testid="stack-layer"][data-unit="${unit}"]`);
}

function column(page: Page, stack: string): Locator {
  return page.locator(`[data-testid="stack-column"][data-stack="${stack}"]`);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "the element has a box").not.toBeNull();
  return box as NonNullable<typeof box>;
}

test("DCB-TC-025: follow a layer on the board from planned to merged", async ({
  page,
  request,
}) => {
  const bench = await createScriptedBench(request, "dcb-tc-025-board");
  const kernel = new ScriptedKernel(bench, request);
  const stacksWith = (
    wu001: ScriptedStack["layers"][number],
    wu002 = scriptedLayer("WU-002", "planned", { base: "WU-001" }),
  ): ScriptedStack[] => [
    { id: "s1", layers: [wu001, wu002] },
    {
      id: "s2",
      layers: [
        scriptedLayer("WU-003", "published", { wait: waitSince("forge", 2) }),
        scriptedLayer("WU-004", "open", { base: "WU-003" }),
      ],
    },
  ];
  kernel.writeStacks(stacksWith(scriptedLayer("WU-001", "planned")));

  await test.step("S001: open the Delivery tab: each stack is a column on the trunk, its layers up from the trunk in record order", async () => {
    await openDeliveryTab(page, bench);
    await expect(column(page, "s1"), BOARD).toBeVisible();
    await expect(column(page, "s2"), BOARD).toBeVisible();
    // The second layer of the record stands above the first one.
    const lower = await boxOf(layer(page, "WU-003"));
    const upper = await boxOf(layer(page, "WU-004"));
    expect(upper.y, `${BOARD}: WU-004 stands above WU-003`).toBeLessThan(lower.y);
    const trunk = await boxOf(page.getByTestId("board-trunk"));
    expect(trunk.y, `${BOARD}: the trunk is under the layers`).toBeGreaterThan(lower.y);
    await expect(layer(page, "WU-001"), BOARD).toHaveAttribute("data-state", "planned");
  });

  await test.step("S002: the kernel moves WU-001 to coding, published and ready: the layer shows each state, its wait and the age of the wait", async () => {
    const steps = [
      {
        layer: scriptedLayer("WU-001", "open", {
          wait: waitSince("agent", 1),
          owed: { kind: "code", by: "coder", round: 1, limit: 3 },
        }),
        state: "open",
        wait: "waits for its agent · 1 min ago",
      },
      {
        layer: scriptedLayer("WU-001", "published", {
          checks: "pending",
          wait: waitSince("forge", 3, ["test"]),
          owed: { kind: "forge", by: "forge", round: 0, limit: 3 },
        }),
        state: "published",
        wait: "waits for the forge · 3 min ago · on test",
      },
      {
        layer: scriptedLayer("WU-001", "ready", {
          checks: "passed",
          wait: waitSince("operator_merge", 4),
          owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
        }),
        state: "ready",
        // A layer that can merge shows the wait for the merge (DCB-WU-029).
        wait: "Waits for the merge · 4 min",
        waitTestId: "layer-merge-wait",
      },
    ];
    for (const step of steps) {
      kernel.writeStacks(stacksWith(step.layer));
      await expect(layer(page, "WU-001"), `${BOARD}: WU-001 is ${step.state}`).toHaveAttribute(
        "data-state",
        step.state,
        { timeout: 15_000 },
      );
      await expect(
        layer(page, "WU-001").getByTestId("waitTestId" in step ? step.waitTestId : "layer-wait"),
        BOARD,
      ).toHaveText(step.wait);
    }
    await expect(layer(page, "WU-001").getByTestId("layer-owed"), BOARD).toHaveText(
      "owes merge · you",
    );
    await expect(layer(page, "WU-001"), BOARD).toHaveAttribute("data-can-merge", "true");
  });

  await test.step("S003: the kernel records the merge of WU-001: the trunk shows it, and the next layer is the lowest open layer", async () => {
    kernel.writeStacks(
      stacksWith(
        scriptedLayer("WU-001", "merged"),
        scriptedLayer("WU-002", "open", {
          wait: waitSince("agent", 0),
          owed: { kind: "code", by: "coder", round: 1, limit: 3 },
        }),
      ),
    );
    const trunk = page.getByTestId("board-trunk");
    await expect(trunk, `${BOARD}: the trunk counts WU-001`).toHaveAttribute(
      "data-merged",
      "WU-001",
      {
        timeout: 15_000,
      },
    );
    await expect(trunk, BOARD).toContainText("1 merged");
    await expect(layer(page, "WU-001"), BOARD).toHaveCount(0);
    await expect(column(page, "s1").getByTestId("stack-layer").first(), BOARD).toHaveAttribute(
      "data-unit",
      "WU-002",
    );
    await expect(layer(page, "WU-002"), BOARD).toHaveAttribute("data-state", "open");
  });

  await test.step("Beyond the e2e_flow of DCB-TC-025: a selected layer opens the unit view with its timeline and its obligation", async () => {
    await layer(page, "WU-002").getByRole("button").click();
    await expect(
      page.getByRole("heading", { name: "Timeline of WU-002" }),
      UNIT_VIEW,
    ).toBeVisible();
    await expect(page.getByTestId("unit-owes"), UNIT_VIEW).toHaveText(
      "owes code · coder, round 1 of 3",
    );
    // The bench got no event, so the timeline of the unit is empty.
    await expect(
      page.getByText("No event of this unit reached the bench"),
      UNIT_VIEW,
    ).toBeVisible();
    // The unit screen: header, main session and timeline in column 1, the
    // facts of the unit in column 2.
    const header = await boxOf(page.locator('[data-region="header"]'));
    const session = await boxOf(page.locator('[data-region="main-session"]'));
    const timeline = await boxOf(page.locator('[data-region="timeline"]'));
    const facts = await boxOf(page.locator('[data-region="unit-facts"]'));
    expect(session.y, UNIT_VIEW).toBeGreaterThan(header.y);
    expect(timeline.y, UNIT_VIEW).toBeGreaterThan(session.y);
    expect(facts.x, UNIT_VIEW).toBeGreaterThanOrEqual(timeline.x + timeline.width);
    await page.getByRole("button", { name: "Back to the stacks" }).click();
    await expect(layer(page, "WU-002"), UNIT_VIEW).toBeVisible();
  });
});

test("DCB-TC-028: the board fills the window, keeps its scroll position and keeps the stack names in sight", async ({
  page,
  request,
}) => {
  const bench = await createScriptedBench(request, "dcb-tc-028-board");
  const kernel = new ScriptedKernel(bench, request);
  const stacks = (tallState: "open" | "published"): ScriptedStack[] =>
    Array.from({ length: 10 }, (_, index) => {
      const id = `s${index + 1}`;
      const count = index === 0 ? 30 : 2;
      return {
        id,
        layers: Array.from({ length: count }, (_, at) =>
          scriptedLayer(
            `WU-${index + 1}-${at + 1}`,
            at === count - 1 && index === 0 ? tallState : "open",
            {
              base: at === 0 ? null : `WU-${index + 1}-${at}`,
            },
          ),
        ),
      };
    });
  kernel.writeStacks(stacks("open"));
  await openDeliveryTab(page, bench);
  const scroller = page.getByTestId("stack-board-scroll");
  const board = page.locator('[data-region="stack-board"]');

  await test.step("S001: open at 1440 by 900: the panel fills the window, shows the trunk, and the page has no scrollbar of its own", async () => {
    const box = await boxOf(board);
    expect(
      box.y + box.height,
      `${BOARD}: the panel reaches the foot of the window`,
    ).toBeGreaterThan(900 - 48);
    expect(box.y + box.height, BOARD).toBeLessThanOrEqual(900);
    await expect(page.getByTestId("board-trunk"), BOARD).toBeInViewport();
    const scrolls = await scroller.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    );
    expect(scrolls, `${BOARD}: the panel scrolls inside`).toBe(true);
    const pageScrolls = await page.evaluate(() => {
      const panel = document.querySelector('[role="tabpanel"]');
      return {
        document: document.documentElement.scrollHeight > window.innerHeight,
        panel: panel === null ? false : panel.scrollHeight > panel.clientHeight,
      };
    });
    expect(pageScrolls, `${BOARD}: no scrollbar outside the panel`).toEqual({
      document: false,
      panel: false,
    });
  });

  await test.step("S002: scroll up in the panel and let the kernel write a new record: the scroll position does not change", async () => {
    const top = await scroller.evaluate((element) => {
      element.scrollTop = Math.max(0, element.scrollTop - 400);
      return element.scrollTop;
    });
    kernel.writeStacks(stacks("published"));
    await expect(layer(page, "WU-1-30"), BOARD).toHaveAttribute("data-state", "published", {
      timeout: 15_000,
    });
    expect(await scroller.evaluate((element) => element.scrollTop), BOARD).toBe(top);
  });

  await test.step("S003: scroll up and to the right: the name of each visible stack stays visible", async () => {
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
      element.scrollLeft = 600;
    });
    const view = await boxOf(scroller);
    for (const name of await page.getByTestId("stack-name").all()) {
      const box = await name.boundingBox();
      if (box === null || box.x + box.width <= view.x || box.x >= view.x + view.width) continue;
      expect(box.y, `${BOARD}: the stack name sits at the top of the panel`).toBeGreaterThanOrEqual(
        view.y - 1,
      );
      expect(box.y + box.height, BOARD).toBeLessThanOrEqual(view.y + view.height);
    }
    // At the top of the tall stack, its name is still in sight.
    await scroller.evaluate((element) => {
      element.scrollLeft = 0;
      element.scrollTop = element.scrollHeight / 2;
    });
    await expect(column(page, "s1").getByTestId("stack-name"), BOARD).toBeInViewport();
  });
});

test("DCB-TC-032: the Delivery home screen shows a fixture of 41 items and a label of 57 characters", async ({
  page,
  request,
}) => {
  const bench = await createScriptedBench(request, "dcb-tc-032-board");
  const kernel = new ScriptedKernel(bench, request);
  const LONG = "Show the stack board with each layer, wait and obligation";
  expect(LONG).toHaveLength(57);
  // 41 items in 6 stacks, with planned layers under folds.
  const sizes = [12, 9, 7, 6, 4, 3];
  const units: string[] = [];
  const stacks: ScriptedStack[] = sizes.map((size, index) => ({
    id: `s${index + 1}`,
    layers: Array.from({ length: size }, (_, at) => {
      const unit = `WU-${String(units.length + 1).padStart(3, "0")}`;
      units.push(unit);
      const state = at < 2 ? "published" : at < 4 ? "open" : "planned";
      return scriptedLayer(unit, at === 0 && index === 1 ? "ready" : state, {
        base: at === 0 ? null : (units.at(-2) ?? null),
        wait: at === 1 ? waitSince("dependency", 5, [units.at(-2) ?? ""]) : null,
        owed: at < 4 ? { kind: "code", by: "coder", round: 1, limit: 3 } : null,
      });
    }),
  }));
  expect(units).toHaveLength(41);
  kernel.writeStacks(stacks, {}, { "WU-002": LONG });
  await openDeliveryTab(page, bench);

  await test.step("S001-O01: each of the 41 items shows, or is reached by scrolling or by opening a fold", async () => {
    for (const fold of await page.getByTestId("stack-fold").all()) await fold.click();
    await expect(page.getByTestId("stack-layer"), BOARD).toHaveCount(41);
    for (const unit of units) {
      const item = layer(page, unit);
      await item.scrollIntoViewIfNeeded();
      await expect(item, `${BOARD}: ${unit} is reached`).toBeInViewport();
    }
  });

  await test.step("S001-O02, S001-O03: the label of 57 characters stays inside its item, overlaps nothing, and keeps its full text", async () => {
    const item = layer(page, "WU-002");
    await item.scrollIntoViewIfNeeded();
    const title = item.getByTestId("layer-title");
    await expect(title, BOARD).toHaveAttribute("title", LONG);
    // The card of the layer: its title is the one button of the item.
    const button = await boxOf(item);
    await expect(item.getByRole("button"), BOARD).toHaveAccessibleName(`Open WU-002: ${LONG}`);
    const label = await boxOf(title);
    expect(label.x, BOARD).toBeGreaterThanOrEqual(button.x);
    expect(label.x + label.width, BOARD).toBeLessThanOrEqual(button.x + button.width);
    // The controls of the item stay in its row beside the longest label.
    const state = await boxOf(item.getByTestId("layer-state"));
    expect(state.x + state.width, BOARD).toBeLessThanOrEqual(button.x + button.width);
    expect(state.y, BOARD).toBeGreaterThanOrEqual(button.y);
    // No two items of a column overlap.
    for (const stack of stacks) {
      const boxes = await Promise.all(stack.layers.map((each) => boxOf(layer(page, each.unit))));
      const sorted = boxes.sort((a, b) => a.y - b.y);
      for (let index = 1; index < sorted.length; index += 1) {
        const above = sorted[index - 1] as (typeof sorted)[number];
        const below = sorted[index] as (typeof sorted)[number];
        expect(below.y, `${BOARD}: the items of ${stack.id} do not overlap`).toBeGreaterThanOrEqual(
          above.y + above.height - 0.5,
        );
      }
    }
  });
});

test("DCB-TC-009: the board shows the last record when no event reached the bench", async ({
  page,
  request,
}) => {
  const bench = await createScriptedBench(request, "dcb-tc-009-board");
  const kernel = new ScriptedKernel(bench, request);
  const stacks = (wu002: "open" | "published" | "ready"): ScriptedStack[] => [
    { id: "s1", layers: [scriptedLayer("WU-001", "merged"), scriptedLayer("WU-002", wu002)] },
  ];
  const deliveryId = kernel.writeStacks(stacks("open")).delivery_id;
  await openDeliveryTab(page, bench);

  await test.step("S001: write three records with a higher seq each time: the board shows the facts of the last one, with no gap and no error", async () => {
    kernel.writeStacks(stacks("published"));
    const last = kernel.writeStacks(stacks("ready"));
    expect(last.seq, BOARD).toBe(3);
    await expect(layer(page, "WU-002"), BOARD).toHaveAttribute("data-state", "ready", {
      timeout: 15_000,
    });
    await expect(layer(page, "WU-002"), BOARD).toHaveAttribute("data-can-merge", "true");
    await expect(page.getByTestId("board-trunk"), BOARD).toHaveAttribute("data-merged", "WU-001");
    await expect(page.getByRole("alert"), BOARD).toHaveCount(0);
    // The kernel reads the controls of the bench: there is none.
    expect(await kernel.readControls(), BOARD).toEqual({ controls: [], latestSeq: 0 });
  });

  await test.step("S002: send an event with a gap of five in seq: the endpoint accepts it", async () => {
    const event = (seq: number) => ({
      contract: "3.0.0",
      delivery_id: deliveryId,
      seq,
      at: new Date().toISOString(),
      kind: "phase.changed",
      subject: null,
      data: { phase: "running" },
    });
    expect(await kernel.sendEvents([event(1)]), BOARD).toEqual({
      status: 202,
      body: { acceptedSeq: 1 },
    });
    expect(await kernel.sendEvents([event(7)]), BOARD).toEqual({
      status: 202,
      body: { acceptedSeq: 7 },
    });
    await expect(layer(page, "WU-002"), BOARD).toHaveAttribute("data-state", "ready");
    await expect(page.getByRole("alert"), BOARD).toHaveCount(0);
  });
});
