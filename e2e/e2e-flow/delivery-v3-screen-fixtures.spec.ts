import { expect, test, type Locator, type Page } from "@playwright/test";
import { screenFixturePath, screenFixtureRecord } from "./_support/scripted-kernel.js";

// The entry of the visual check of each prototype screen, in the BUILT app
// (DCB-WU-028). The server of the harness runs with ROUBO_E2E=1, so it has
// registered the project `demo` with the bench `fixture`, and the path
// /projects/demo/benches/fixture?delivery-state=<screen> shows the Delivery
// tab with the fixture file of that screen. No reset is needed: the fixture
// bench is not in the state that a reset wipes.

const ENTRY = "DCB-WU-028 screen fixtures";

test.use({ viewport: { width: 1440, height: 900 } });

async function openScreen(page: Page, screen: string): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${ENTRY}: the path of ${screen} loads`).toBe(200);
  await expect(
    page.getByRole("tab", { name: "Delivery" }),
    `${ENTRY}: the Delivery tab is selected for ${screen}`,
  ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
}

test("the delivery screen shows the Delivery tab with the record of the delivery fixture (the demonstration)", async ({
  page,
}) => {
  await openScreen(page, "delivery");
  const record = screenFixtureRecord("delivery");
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible();
  await expect(page.getByTestId("v3-header-phase")).toContainText(String(record?.phase));
  await expect(page.getByTestId("stack-layer").first()).toBeVisible();
});

test("the no-delivery screen shows the set-up of a bench with no record", async ({ page }) => {
  await openScreen(page, "no-delivery");
  await expect(page.getByTestId("delivery-none")).toContainText("No delivery on this bench");
});

test("the version screen names the record of major 4", async ({ page }) => {
  await openScreen(page, "version");
  await expect(page.getByTestId("delivery-version-message")).toContainText(
    "This record has contract version 4.0.0",
  );
});

test("the unit screen opens the unit view of one layer", async ({ page }) => {
  await openScreen(page, "unit");
  await expect(page.getByRole("heading", { name: "Timeline of WU-005" })).toBeVisible();
  await expect(page.getByTestId("unit-facts")).toBeVisible();
});

/** The regions of the page, in the order of the document. */
async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

/**
 * The column of each region: 2 for a region that starts to the right of the
 * stack board (the rail), 1 for each other region.
 */
async function columnsOf(page: Page, regions: string[]): Promise<Record<string, number>> {
  const boards = page.locator('[data-region="stack-board"]');
  const board = (await boards.count()) === 0 ? null : await boards.first().boundingBox();
  const columns: Record<string, number> = {};
  for (const region of regions) {
    const box = await page.locator(`[data-region="${region}"]`).first().boundingBox();
    if (box === null) throw new Error(`no box for ${region}`);
    columns[region] = board !== null && box.x >= board.x + board.width ? 2 : 1;
  }
  return columns;
}

const HOME = ["sidebar", "header", "main-session", "needs-you", "stack-board", "rail"];
const MERGE = ["sidebar", "header", "main-session", "merge"];

// DCB-WU-029: the screens of the merge on the forge and the screens of the
// home whose fixture files it changed, each with its regions in order: the
// rail in column 2, each other region in column 1.
const LAYOUTS: Record<string, string[]> = {
  "merge-ready": MERGE,
  "merge-no-url": MERGE,
  delivery: HOME,
  "session-asks": HOME,
  "session-long": HOME,
  "session-outside": HOME,
  "host-stopped": HOME,
  paused: HOME,
  "wound-down": HOME,
};

for (const [screen, layout] of Object.entries(LAYOUTS)) {
  test(`DCB-WU-029 the ${screen} screen shows its regions in order in their columns`, async ({
    page,
  }) => {
    await openScreen(page, screen);
    await expect(page.locator(`[data-region="${layout.at(-1) ?? ""}"]`)).toBeVisible();
    const regions = await regionsOf(page);
    expect(regions, `${ENTRY}: the regions of ${screen}`).toEqual(layout);
    const columns = await columnsOf(page, regions);
    expect(columns).toEqual(
      Object.fromEntries(layout.map((region) => [region, region === "rail" ? 2 : 1])),
    );
  });
}

// DCB-WU-016: the ready-cap screen, the prompt at the open cap in the strip.
// Its regions are the regions of the home: column 1 holds the sidebar, the
// header, the main session, the strip and the board; column 2 holds the rail.
test("DCB-WU-016 the ready-cap screen shows its regions in order in their columns", async ({
  page,
}) => {
  await openScreen(page, "ready-cap");
  await expect(page.locator('[data-region="rail"]')).toBeVisible();
  const regions = await regionsOf(page);
  expect(regions, `${ENTRY}: the regions of ready-cap`).toEqual(HOME);
  const columns = await columnsOf(page, regions);
  expect(columns).toEqual(
    Object.fromEntries(HOME.map((region) => [region, region === "rail" ? 2 : 1])),
  );
});

test("DCB-TC-015 dcb_tc_015 the ready-cap screen names each ready layer with its button and shows 5 of 5 open", async ({
  page,
}) => {
  await openScreen(page, "ready-cap");
  await expect(page.getByTestId("v3-header-open")).toHaveText("5 of 5 open · 2 ready");
  const prompt = page.locator('[data-region="needs-you"] [data-testid="open-cap-prompt"]');
  await expect(prompt).toBeVisible();
  await expect(prompt.getByTestId("open-cap-layer")).toHaveCount(2);
  const units = await prompt
    .getByTestId("open-cap-layer")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-unit")));
  expect(units, `${ENTRY}: the layers of the prompt, from the lowest up`).toEqual([
    "WU-002",
    "WU-004",
  ]);
  for (const unit of ["WU-002", "WU-004"]) {
    await expect(
      prompt.getByRole("link", { name: `Merge on GitHub: ${unit}, opens in the browser` }),
    ).toContainText("Merge on GitHub");
  }
});

test("DCB-TC-148 dcb_tc_148 the merge-ready screen shows the forge facts, the note and the button of WU-002", async ({
  page,
}) => {
  await openScreen(page, "merge-ready");
  const merge = page.locator('[data-region="merge"]');
  await expect(merge.getByTestId("forge-merge-state")).toHaveText("clean");
  await expect(merge.getByTestId("forge-draft")).toHaveText("no");
  await expect(merge.getByTestId("forge-context")).toHaveCount(3);
  await expect(merge.getByTestId("merge-note")).toHaveText(
    "Merge one layer at a time. The kernel moves each layer above.",
  );
  const button = merge.getByRole("link", { name: "Merge on GitHub: WU-002, opens in the browser" });
  await expect(button).toHaveAttribute("href", "https://github.com/demo/demo/pull/412");
  await expect(button).toHaveAttribute("rel", "noopener noreferrer");
  await expect(merge.getByTestId("merge-queue")).toContainText("A merge queue");
});

test("DCB-TC-149 dcb_tc_149 the merge-no-url screen shows no button and says that the record gives no valid URL", async ({
  page,
}) => {
  await openScreen(page, "merge-no-url");
  const merge = page.locator('[data-region="merge"]');
  await expect(merge.getByTestId("merge-no-url")).toHaveText(
    "The record gives no valid pull request URL",
  );
  await expect(merge.getByRole("link")).toHaveCount(0);
  await expect(page.getByTestId("merge-button")).toHaveCount(0);
});

// What marks each screen, for the screens that stay apart from the others.
// The `delivery` screen is the base of the home screens, so nothing marks it
// apart: each other screen holds the board of the delivery.
function markerOf(page: Page, screen: string): Locator | null {
  const markers: Record<string, Locator> = {
    "plan-changed": page.locator('[data-region="plan"]'),
    "merge-ready": page.locator('[data-region="merge"] [data-testid="merge-button"]'),
    "merge-no-url": page.locator('[data-region="merge"] [data-testid="merge-no-url"]'),
    "ready-cap": page.locator('[data-testid="needs-you-item"][data-kind="cap"]'),
    "session-asks": page.locator('[data-testid="needs-you-item"][data-kind="permission"]'),
    "session-long": page.getByTestId("session-yield-warning"),
    "session-outside": page.getByTestId("session-outside"),
    "host-stopped": page.locator('[data-region="main-session"][data-host="stopped"]'),
    nothing: page.getByTestId("needs-you-nothing"),
    paused: page.locator('[data-testid="v3-header-phase"]', { hasText: /^paused$/ }),
    "wound-down": page.locator('[data-testid="v3-header-phase"]', { hasText: /^wound down$/ }),
    approval: page.locator('[data-testid="needs-you-item"][data-kind="approval"]'),
    "no-delivery": page.getByTestId("delivery-none"),
    version: page.getByTestId("delivery-version-message"),
  };
  return markers[screen] ?? null;
}

// What shows once each screen is drawn.
async function drawn(page: Page, screen: string): Promise<void> {
  const ready =
    markerOf(page, screen) ??
    (screen === "delivery" ? page.locator('[data-region="stack-board"]') : null);
  if (ready === null) throw new Error(`no marker for ${screen}`);
  await expect(ready.first(), `${ENTRY}: the ${screen} screen shows`).toBeVisible({
    timeout: 20_000,
  });
}

const SEPARATE: Record<string, string[]> = {
  "host-stopped": [
    "delivery",
    "plan-changed",
    "merge-ready",
    "merge-no-url",
    "session-asks",
    "session-long",
    "session-outside",
    "nothing",
    "paused",
    "wound-down",
    "approval",
    "no-delivery",
    "version",
  ],
  "session-asks": [
    "delivery",
    "plan-changed",
    "merge-ready",
    "merge-no-url",
    "session-long",
    "session-outside",
    "nothing",
    "paused",
    "wound-down",
    "approval",
    "no-delivery",
    "version",
  ],
  "session-long": [
    "delivery",
    "plan-changed",
    "merge-ready",
    "merge-no-url",
    "session-outside",
    "nothing",
    "paused",
    "wound-down",
    "approval",
    "no-delivery",
    "version",
  ],
  "session-outside": [
    "delivery",
    "plan-changed",
    "merge-ready",
    "merge-no-url",
    "nothing",
    "paused",
    "wound-down",
    "approval",
    "no-delivery",
    "version",
  ],
};

for (const [screen, others] of Object.entries(SEPARATE)) {
  test(`DCB-WU-029 the ${screen} screen stays apart from the other screens`, async ({ page }) => {
    test.setTimeout(120_000);
    const own = markerOf(page, screen);
    if (own === null) throw new Error(`no marker for ${screen}`);
    await openScreen(page, screen);
    await drawn(page, screen);
    for (const other of others) {
      const marker = markerOf(page, other);
      if (marker === null) continue;
      await expect(marker, `${ENTRY}: the ${screen} screen holds no ${other} screen`).toHaveCount(
        0,
      );
    }
    for (const other of others) {
      await openScreen(page, other);
      await drawn(page, other);
      await expect(own, `${ENTRY}: the ${other} screen holds no ${screen} screen`).toHaveCount(0);
    }
  });
}

// DCB-WU-029: the unit view as the `unit` screen of the prototype shows it,
// at 1440 by 900 pixels.
test("DCB-WU-029 the unit screen shows the title above two columns, the panels UNIT and ROUNDS, and the timeline and rounds of the fixture", async ({
  page,
}) => {
  await openScreen(page, "unit");
  const timeline = page.locator('[data-region="timeline"]');
  const column = page.locator('[data-region="unit-facts"]');
  await expect(timeline).toBeVisible();

  // The back control and the title (the id and the title of the unit) stand
  // above the two columns.
  const back = page.getByRole("button", { name: "Back to the stacks" });
  const title = page.getByTestId("unit-title");
  await expect(title).toHaveText(/^WU-005\s*Show the rail$/);
  const [backBox, titleBox, timelineBox, columnBox] = await Promise.all([
    back.boundingBox(),
    title.boundingBox(),
    timeline.boundingBox(),
    column.boundingBox(),
  ]);
  if (backBox === null || titleBox === null || timelineBox === null || columnBox === null) {
    throw new Error("no box");
  }
  expect(backBox.y + backBox.height).toBeLessThanOrEqual(titleBox.y + 0.5);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(timelineBox.y + 0.5);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(columnBox.y + 0.5);
  expect(columnBox.x).toBeGreaterThanOrEqual(timelineBox.x + timelineBox.width);

  // The right column has the panel UNIT and the panel ROUNDS, each with its
  // header and as high as its content.
  const panels = column.locator(":scope > section");
  await expect(panels).toHaveCount(2);
  await expect(panels.nth(0).getByRole("heading", { level: 3 })).toHaveText("Unit");
  await expect(panels.nth(1).getByRole("heading", { level: 3 })).toHaveText(/^Rounds/);
  for (const index of [0, 1]) {
    const fits = await panels.nth(index).evaluate((element) => {
      const content = [...element.children].reduce(
        (sum, child) => sum + child.getBoundingClientRect().height,
        0,
      );
      const box = element.getBoundingClientRect();
      // The border of the panel is all that is not content.
      return Math.abs(box.height - content) <= 4;
    });
    expect(fits, `${ENTRY}: panel ${index} is as high as its content`).toBe(true);
  }

  // The facts of the panel UNIT, in order.
  const labels = await page.getByTestId("unit-facts").locator("dt").allTextContents();
  expect(labels.slice(0, 8)).toEqual([
    "State",
    "Waits for",
    "Owes",
    "Stack",
    "Agent",
    "Cost",
    "Needs",
    "Needed by",
  ]);

  // The fixture bench serves the events of the unit, and the rounds show.
  const rows = page.getByTestId("unit-timeline").getByRole("listitem");
  await expect(rows).toHaveCount(6);
  await expect(rows.first()).toContainText("09:05");
  const rounds = page.getByTestId("unit-rounds");
  await expect(rounds.locator("[data-round]")).toHaveCount(2);
  await expect(rounds.locator('[data-round="1"]')).toContainText("checks failed");
  await expect(rounds.locator('[data-round="2"]')).toContainText("in progress");
});

// DCB-TC-024: the dense fixture of the digest screen holds 28 units, and the
// longest title has 67 characters. Each item shows or is reached by scrolling,
// the long label shows whole inside its row with no text cut, and the control
// of each row stays inside the row.
test("DCB-TC-024 dcb_tc_024 the digest screen shows its 28 items and a label of 67 characters with no overlap", async ({
  page,
}) => {
  await openScreen(page, "digest");
  const region = page.locator('[data-region="digest"]');
  await expect(region).toBeVisible();
  const rows = page.getByTestId("v3-unit-times").getByRole("listitem");
  await expect(rows).toHaveCount(28);
  const record = screenFixtureRecord("digest") as {
    plan: { units: Array<{ title: string }> };
  } | null;
  const titles = record?.plan.units.map((unit) => unit.title) ?? [];
  const longest = titles.reduce((a, b) => (b.length > a.length ? b : a), "");
  expect(longest).toHaveLength(67);
  for (let index = 0; index < 28; index += 1) {
    const row = rows.nth(index);
    await row.scrollIntoViewIfNeeded();
    await expect(row, `${ENTRY}: row ${index} is reached`).toBeVisible();
    const rowBox = await row.boundingBox();
    const label = row.getByTestId("v3-unit-time-title");
    const button = row.getByRole("button");
    const labelBox = await label.boundingBox();
    const buttonBox = await button.boundingBox();
    if (rowBox === null || labelBox === null || buttonBox === null) throw new Error("no box");
    // The label and the control stay inside the row, and do not overlap.
    expect(labelBox.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(buttonBox.x + 0.5);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    expect(buttonBox.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
  }
  // The label of 67 characters shows whole: no text is cut, so its box holds
  // all of its text and nothing overflows it.
  const long = page.getByTestId("v3-unit-times").getByText(longest, { exact: true });
  await expect(long).toHaveText(longest);
  const clipped = await long.evaluate(
    (element) =>
      element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
  );
  expect(clipped, `${ENTRY}: the label of 67 characters is not cut`).toBe(false);
});

test("the digest screen lays out the header, the main session and the digest in one column", async ({
  page,
}) => {
  await openScreen(page, "digest");
  await expect(page.locator('[data-region="digest"]')).toBeVisible();
  const order = await page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    ),
  );
  expect(order).toEqual(["sidebar", "header", "main-session", "digest"]);
  await expect(page.getByTestId("v3-cost-time")).toHaveCount(0);
});

// DCB-WU-008: the `setup` screen opens the Set up Spec Bench dialog of a bench
// with no delivery, with the kernel field at the current kernel, and shows in
// column 1 the sidebar, then the dialog.
test("the setup screen shows the set-up dialog with the kernel field, after the sidebar", async ({
  page,
}) => {
  // The path opens the set-up dialog over the Delivery tab, so the test waits
  // for the dialog rather than the tab.
  const res = await page.goto(screenFixturePath("setup"));
  expect(res?.status(), `${ENTRY}: the path of setup loads`).toBe(200);
  // Scoped by its name, as a select popover also carries role="dialog".
  const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole("button", { name: /delivery kernel/i })).toContainText(
    "Current kernel · /product-dev:deliver-spec",
  );
  const order = await page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    ),
  );
  expect(order).toEqual(["sidebar", "dialog"]);
});

test("a screen with no fixture file is named in the tab", async ({ page }) => {
  await openScreen(page, "no-such-screen");
  await expect(page.getByRole("tabpanel")).toContainText("No fixture for no-such-screen");
});
