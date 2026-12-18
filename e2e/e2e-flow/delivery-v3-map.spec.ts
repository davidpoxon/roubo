import { expect, test, type Locator, type Page } from "@playwright/test";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  screenFixtureRecord,
  scriptedLayer,
  stacksOfSize,
  waitSince,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The dependency map of the v3 Delivery tab, in the BUILT app (DCB-WU-020).
//
// DCB-TC-033 is the authoritative `e2e_flow` journey of the map: a scripted
// kernel writes the record of a delivery of contract 3.0.0 into a real Spec
// Bench, where WU-005 waits for WU-002 of another stack and WU-002 can merge.
// The operator opens the map from the link of the header, finds why WU-005
// waits, and merges WU-002 on the forge from the map.
//
// The fake opener of outside links: each request of the browser to the forge
// goes to a route of the test, which records its URL and answers with a page
// of its own, so the journey reaches no real forge. The new page that the
// link opens is closed once it loads.
//
// Each step runs in a labelled `test.step`, so a failure names the step that
// diverged, the expected and the actual value at it, and the owning slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const MAP = "DCB-WU-020 dependency map";
const MERGE = "DCB-WU-029 merge on the forge";
const PROMPT = "DCB-WU-016 prompt at the open cap";
const PR_URL = (number: number) => `https://github.com/demo/roubo/pull/${number}`;
const BUTTON = (unit: string) => `Merge on GitHub: ${unit}, opens in the browser`;
// The first button of a strip item names its unit inside the text.
const STRIP_BUTTON = (unit: string) => `Merge ${unit} on GitHub, opens in the browser`;

test.use({ viewport: { width: 1440, height: 900 } });

function mapNode(page: Page, unit: string): Locator {
  return page.locator(`[data-testid="map-node"][data-unit="${unit}"]`);
}

function mapBar(page: Page): Locator {
  return page.getByTestId("map-bar");
}

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

/** Records each URL that the browser opens on the forge, and opens none. */
async function fakeOpener(page: Page): Promise<string[]> {
  const opened: string[] = [];
  await page.context().route(/^https:\/\/github\.com\//, async (route) => {
    if (route.request().isNavigationRequest()) opened.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/html", body: "<p>fake forge</p>" });
  });
  page.context().on("page", (popup) => {
    void popup
      .waitForLoadState()
      .then(() => popup.close())
      .catch(() => undefined);
  });
  return opened;
}

/** The record with the dependencies of each unit of `needs` in its plan. */
function withNeeds(record: DeliveryV3Record, needs: Record<string, string[]>): DeliveryV3Record {
  return {
    ...record,
    plan: {
      ...record.plan,
      units: record.plan.units.map((unit) =>
        needs[unit.id] === undefined ? unit : { ...unit, depends_on: needs[unit.id] ?? [] },
      ),
    },
  };
}

/** The regions of the page, in the order of the document. */
async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

// ── DCB-TC-033 ──

function tc033Stacks(): ScriptedStack[] {
  return [
    {
      id: "s1",
      layers: [
        scriptedLayer("WU-001", "merged"),
        scriptedLayer("WU-002", "ready", {
          pr: { number: 412, url: PR_URL(412) },
          head: "a1b2c3d4e5",
          checks: "passed",
          wait: waitSince("operator_merge", 12),
          owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
        }),
        scriptedLayer("WU-003", "open", { base: "WU-002" }),
      ],
    },
    {
      id: "s2",
      layers: [
        scriptedLayer("WU-004", "merged"),
        scriptedLayer("WU-005", "open", {
          wait: waitSince("dependency", 8, ["WU-002"]),
        }),
      ],
    },
  ];
}

test.describe("DCB-TC-033 the dependency map of a delivery", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("DCB-TC-033 dcb_tc_033 find on the map why a unit waits, and merge from it on the forge", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const bench = await createScriptedBench(request, "dcb-tc-033-map");
    const kernel = new ScriptedKernel(bench, request);
    kernel.write(
      withNeeds(kernel.recordOf(tc033Stacks()), {
        "WU-002": ["WU-001"],
        "WU-003": ["WU-002"],
        "WU-005": ["WU-004", "WU-002"],
      }),
    );
    const opened = await fakeOpener(page);

    await test.step("1. press the link for the dependencies in the header: one lane for each stack, with the work from left to right", async () => {
      await openDeliveryTab(page, bench);
      await page.getByTestId("v3-header").getByRole("button", { name: "Dependencies" }).click();
      const map = page.locator('[data-region="map"]');
      await expect(map, MAP).toBeVisible();
      await expect(map.getByTestId("map-lane"), `${MAP}: one lane for each stack`).toHaveCount(2);
      const lanes = await map
        .getByTestId("map-lane")
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-lane")));
      expect(lanes, MAP).toEqual(["s1", "s2"]);
      // The work goes from left to right: each unit stands right of each unit
      // it needs, and each unit stands in the lane of its stack.
      const box = async (unit: string) => {
        const found = await mapNode(page, unit).boundingBox();
        if (found === null) throw new Error(`no box for ${unit}`);
        return found;
      };
      const [wu001, wu002, wu003, wu004, wu005] = await Promise.all(
        ["WU-001", "WU-002", "WU-003", "WU-004", "WU-005"].map(box),
      );
      if (!wu001 || !wu002 || !wu003 || !wu004 || !wu005) throw new Error("no box");
      expect(wu002.x, MAP).toBeGreaterThan(wu001.x + wu001.width);
      expect(wu003.x, MAP).toBeGreaterThan(wu002.x + wu002.width);
      expect(wu005.x, MAP).toBeGreaterThan(wu002.x + wu002.width);
      expect(wu005.x, MAP).toBeGreaterThan(wu004.x + wu004.width);
      expect(wu004.y, `${MAP}: s2 is a lane under s1`).toBeGreaterThan(wu001.y + wu001.height);
      expect(Math.abs(wu005.y - wu004.y), MAP).toBeLessThan(1);
    });

    await test.step("2. select WU-005: the map marks its path and names WU-002 as a unit that WU-005 needs", async () => {
      await mapNode(page, "WU-005").click();
      await expect(mapNode(page, "WU-005"), MAP).toHaveAttribute("aria-pressed", "true");
      await expect(mapNode(page, "WU-002"), `${MAP}: WU-002 is on the path`).toHaveAttribute(
        "data-path",
        "true",
      );
      await expect(
        page.locator('[data-testid="map-edge"][data-from="WU-002"][data-to="WU-005"]'),
        `${MAP}: the edge from WU-002 to WU-005 is on the path`,
      ).toHaveAttribute("data-path", "true");
      const needs = mapBar(page).getByRole("list", { name: "Units that WU-005 needs" });
      await expect(needs.getByRole("listitem"), MAP).toHaveText(["WU-002"]);
      await expect(mapBar(page).getByRole("link"), `${MAP}: WU-005 cannot merge`).toHaveCount(0);
    });

    await test.step("3. select WU-002: the map names WU-005 as a unit that needs WU-002, and offers the button", async () => {
      await mapNode(page, "WU-002").click();
      const neededBy = mapBar(page).getByRole("list", { name: "Units that need WU-002" });
      await expect(neededBy, MAP).toContainText("WU-005");
      await expect(
        mapBar(page).getByRole("link", { name: BUTTON("WU-002") }),
        `${MERGE}: the bar has the button`,
      ).toHaveText(/^Merge on GitHub/);
    });

    await test.step("4. press the button: the fake opener has the URL of the pull request of WU-002", async () => {
      await mapBar(page)
        .getByRole("link", { name: BUTTON("WU-002") })
        .click();
      await expect
        .poll(() => opened, { message: `${MERGE}: the opener has one URL`, timeout: 15_000 })
        .toEqual([PR_URL(412)]);
      const controls = await kernel.readControls(0);
      expect(controls.latestSeq, `${MERGE}: the press writes no control`).toBe(0);
    });
  });

  // DCB-TC-036: the map of a record with 50 units in 10 stacks, with the
  // keyboard only.
  test("DCB-TC-036 dcb_tc_036 use the map with the keyboard and read its path as text", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const bench = await createScriptedBench(request, "dcb-tc-036-map-keys");
    const kernel = new ScriptedKernel(bench, request);
    kernel.writeStacks(stacksOfSize(10, 5));
    await openDeliveryTab(page, bench);
    const link = page.getByTestId("v3-header").getByRole("button", { name: "Dependencies" });

    await test.step("1. open the map and go to a unit with the keyboard only: the focus is visible on each node", async () => {
      await tabTo(page, link);
      await page.keyboard.press("Enter");
      const canvas = page.getByRole("group", { name: "Map of the dependencies" });
      await expect(canvas, MAP).toBeVisible();
      await tabTo(page, canvas.locator("button").first());
      for (const key of ["ArrowRight", "ArrowDown", "ArrowRight", "ArrowLeft", "ArrowUp"]) {
        await page.keyboard.press(key);
        const focused = page.locator(":focus");
        await expect(focused, `${MAP}: a node has the focus after ${key}`).toHaveAttribute(
          "data-testid",
          /^map-(node|fold)$/,
        );
        // The ring of the focus shows: a box shadow of 2 pixels.
        const shadow = await focused.evaluate((element) => getComputedStyle(element).boxShadow);
        expect(shadow, `${MAP}: the focus is visible after ${key}`).not.toBe("none");
      }
    });

    await test.step("2. select the unit with the keyboard: a list in text names each unit it needs and each unit that needs it", async () => {
      await page.keyboard.press("Home");
      // From WU-001 of s1, along s1 to WU-002, then down to s2.
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      const selected = page.locator('[data-testid="map-node"][aria-pressed="true"]');
      await expect(selected, MAP).toHaveCount(1);
      const unit = await selected.getAttribute("data-unit");
      await expect(mapBar(page), MAP).toHaveAttribute("data-unit", String(unit));
      await expect(mapBar(page).getByText("Needs", { exact: true }), MAP).toBeVisible();
      await expect(mapBar(page).getByText("Needed by", { exact: true }), MAP).toBeVisible();
      await expect(
        mapBar(page).getByRole("list", { name: `Units that need ${String(unit)}` }),
        `${MAP}: the units that need ${String(unit)}`,
      ).toBeVisible();
    });

    await test.step("3. close the map with the keyboard: the focus goes back to the link of the header", async () => {
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-region="map"]'), MAP).toHaveCount(0);
      await expect(link, MAP).toBeFocused();
    });
  });

  // DCB-TC-124: the setting open_cap is 5, five layers are open, the kernel
  // asks for the prompt, and WU-002 and WU-004 are ready on the trunk.
  test("DCB-TC-124 dcb_tc_124 show the button in the board, the strip, the prompt at the open cap and the map", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const bench = await createScriptedBench(request, "dcb-tc-124-buttons");
    const kernel = new ScriptedKernel(bench, request);
    const ready = (unit: string, number: number) =>
      scriptedLayer(unit, "ready", {
        pr: { number, url: PR_URL(number) },
        checks: "passed",
        wait: waitSince("operator_merge", 10),
      });
    const stacks: ScriptedStack[] = [
      {
        id: "s1",
        layers: [
          ready("WU-002", 412),
          scriptedLayer("WU-003", "open", { base: "WU-002" }),
          scriptedLayer("WU-006", "open", { base: "WU-003" }),
        ],
      },
      {
        id: "s2",
        layers: [ready("WU-004", 417), scriptedLayer("WU-005", "open", { base: "WU-004" })],
      },
    ];
    const record = kernel.recordOf(stacks);
    kernel.write({
      ...record,
      settings: { ...record.settings, open_cap: 5 },
      open: { ...record.open, cap: 5, prompt: true },
    });
    expect(record.open.count, PROMPT).toBe(5);
    expect(record.open.ready_units, PROMPT).toEqual(["WU-002", "WU-004"]);
    const opened = await fakeOpener(page);

    await test.step("1. open the Delivery tab: the board, the strip and the prompt have the buttons", async () => {
      await openDeliveryTab(page, bench);
      const board = page.locator('[data-region="stack-board"]');
      await expect(board.getByRole("link", { name: BUTTON("WU-002") }), MERGE).toHaveCount(1);
      await expect(board.getByRole("link", { name: BUTTON("WU-004") }), MERGE).toHaveCount(1);
      const strip = page.locator('[data-region="needs-you"]');
      // The first strip item for the layers that can merge: at the open cap,
      // the prompt, which names each ready layer from the lowest up.
      const first = strip
        .getByTestId("needs-you-item")
        .filter({ has: page.getByTestId("merge-button") })
        .first();
      await expect(first.getByTestId("merge-button").first(), PROMPT).toHaveAccessibleName(
        STRIP_BUTTON("WU-002"),
      );
      const prompt = strip.getByTestId("open-cap-prompt");
      await expect(prompt.getByRole("link", { name: STRIP_BUTTON("WU-002") }), PROMPT).toHaveCount(
        1,
      );
      await expect(
        prompt.getByRole("link", { name: "WU-004: merge on GitHub, opens in the browser" }),
        PROMPT,
      ).toHaveCount(1);
    });

    await test.step("2. open the map and select WU-004: the bar of the map shows its button", async () => {
      await page.getByTestId("v3-header").getByRole("button", { name: "Dependencies" }).click();
      await mapNode(page, "WU-004").click();
      await expect(mapBar(page).getByRole("link", { name: BUTTON("WU-004") }), MAP).toBeVisible();
      await page.getByRole("button", { name: "Back to the board" }).click();
    });

    await test.step("3. press the button of WU-002 in the board, the strip and the prompt, and of WU-004 in the map", async () => {
      const board = page.locator('[data-region="stack-board"]');
      await board.getByRole("link", { name: BUTTON("WU-002") }).click();
      const strip = page.locator('[data-region="needs-you"]');
      await strip
        .getByTestId("needs-you-item")
        .filter({ has: page.getByTestId("merge-button") })
        .first()
        .getByTestId("merge-button")
        .first()
        .click();
      await strip
        .getByTestId("open-cap-prompt")
        .getByRole("link", { name: STRIP_BUTTON("WU-002") })
        .click();
      await page.getByTestId("v3-header").getByRole("button", { name: "Dependencies" }).click();
      await mapNode(page, "WU-004").click();
      await mapBar(page)
        .getByRole("link", { name: BUTTON("WU-004") })
        .click();
      await expect
        .poll(() => opened.length, { message: `${MERGE}: four presses`, timeout: 15_000 })
        .toBe(4);
      expect(
        opened.filter((url) => url === PR_URL(412)),
        MERGE,
      ).toHaveLength(3);
      expect(
        opened.filter((url) => url === PR_URL(417)),
        MERGE,
      ).toHaveLength(1);
    });
  });
});

/** Presses Tab until `target` has the focus, at most 200 times. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let press = 0; press < 200; press += 1) {
    const focused = await target.evaluate((element) => {
      const active = document.activeElement;
      return active !== null && (element === active || element.contains(active));
    });
    if (focused) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("the focus never reached the target");
}

// ── The `map` screen ──

test.describe("the map screen", () => {
  async function openMapScreen(page: Page): Promise<void> {
    const res = await page.goto(screenFixturePath("map"));
    expect(res?.status(), `${MAP}: the path of the map screen loads`).toBe(200);
    await expect(page.locator('[data-region="map"]'), MAP).toBeVisible({ timeout: 20_000 });
  }

  test("the map screen opens from its fixture file and shows the sidebar, the header, the main session and the map in column 1", async ({
    page,
  }) => {
    await openMapScreen(page);
    expect(await regionsOf(page)).toEqual(["sidebar", "header", "main-session", "map"]);
    // Column 1: each region starts at the left edge of the column of the
    // main panel, the sidebar left of it.
    const boxes = await Promise.all(
      ["header", "main-session", "map"].map((region) =>
        page.locator(`[data-region="${region}"]`).first().boundingBox(),
      ),
    );
    const sidebar = await page.locator('[data-region="sidebar"]').boundingBox();
    if (sidebar === null || boxes.some((box) => box === null)) throw new Error("no box");
    const xs = boxes.map((box) => Math.round(box?.x ?? 0));
    expect(new Set(xs).size, `${MAP}: one column`).toBe(1);
    expect(xs[0] ?? 0).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
    // Each region stands under the one before it.
    for (let index = 1; index < boxes.length; index += 1) {
      const above = boxes[index - 1];
      const below = boxes[index];
      if (!above || !below) throw new Error("no box");
      expect(below.y, MAP).toBeGreaterThanOrEqual(above.y + above.height - 0.5);
    }
    // The fixture opens the map on WU-004, which can merge.
    await expect(mapBar(page)).toHaveAttribute("data-unit", "WU-004");
    await expect(mapBar(page).getByRole("link", { name: BUTTON("WU-004") })).toBeVisible();
  });

  // DCB-TC-037: the dense fixture holds 42 items, and its longest label has
  // 77 characters.
  test("DCB-TC-037 dcb_tc_037 the map screen shows its 42 items and a label of 77 characters with no overlap and no cut text", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const record = screenFixtureRecord("map") as { plan: { units: Array<{ title: string }> } };
    const titles = record.plan.units.map((unit) => unit.title);
    expect(titles).toHaveLength(42);
    const longest = titles.reduce((a, b) => (b.length > a.length ? b : a), "");
    expect(longest).toHaveLength(77);
    await openMapScreen(page);

    // Each fold opens, so each of the 42 items shows as its own node.
    const folds = page.getByTestId("map-fold");
    while ((await folds.count()) > 0) await folds.first().click();
    const nodes = page.getByTestId("map-node");
    await expect(nodes).toHaveCount(42);

    const boxes = [];
    for (let index = 0; index < 42; index += 1) {
      const node = nodes.nth(index);
      await node.scrollIntoViewIfNeeded();
      await expect(node, `${MAP}: item ${index} is reached`).toBeVisible();
      const box = await node.boundingBox();
      const title = await node.getByTestId("map-node-title").boundingBox();
      const head = await node.locator("span").first().boundingBox();
      if (box === null || title === null || head === null) throw new Error("no box");
      // The label and the controls of the item stay inside the item.
      for (const inner of [title, head]) {
        expect(inner.x, MAP).toBeGreaterThanOrEqual(box.x - 0.5);
        expect(inner.x + inner.width, MAP).toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(inner.y, MAP).toBeGreaterThanOrEqual(box.y - 0.5);
        expect(inner.y + inner.height, MAP).toBeLessThanOrEqual(box.y + box.height + 0.5);
      }
      expect(title.y, `${MAP}: the label stands under the head`).toBeGreaterThanOrEqual(
        head.y + head.height - 0.5,
      );
      const scroll = await page.getByTestId("map-scroll").evaluate((element) => ({
        left: element.scrollLeft,
        top: element.scrollTop,
      }));
      boxes.push({ x: box.x + scroll.left, y: box.y + scroll.top, w: box.width, h: box.height });
    }
    // No item overlaps another.
    for (let a = 0; a < boxes.length; a += 1) {
      for (let b = a + 1; b < boxes.length; b += 1) {
        const one = boxes[a];
        const two = boxes[b];
        if (!one || !two) continue;
        const apart =
          one.x + one.w <= two.x + 0.5 ||
          two.x + two.w <= one.x + 0.5 ||
          one.y + one.h <= two.y + 0.5 ||
          two.y + two.h <= one.y + 0.5;
        expect(apart, `${MAP}: items ${a} and ${b} do not overlap`).toBe(true);
      }
    }

    // The label of 77 characters: cut short in its item, its full text stays
    // available as the tooltip of the item and as its accessible name.
    const long = page.locator('[data-testid="map-node"]', { hasText: longest.slice(0, 20) });
    await expect(long).toHaveCount(1);
    await expect(long).toHaveAttribute("title", longest);
    await expect(long.getByTestId("map-node-title")).toHaveText(longest);
    await long.click();
    await expect(
      mapBar(page).getByTestId("map-bar-title"),
      `${MAP}: the bar shows it whole`,
    ).toHaveText(longest);
    const cut = await mapBar(page)
      .getByTestId("map-bar-title")
      .evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(cut, `${MAP}: the label is not cut in the bar`).toBe(false);
  });
});
