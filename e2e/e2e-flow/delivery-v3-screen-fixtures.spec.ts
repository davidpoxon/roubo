import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  screenFixtureCases,
  screenFixturePath,
  screenFixtureRecord,
} from "./_support/scripted-kernel.js";

// Screens of the v3 Delivery tab from their fixture files, in the BUILT app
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

test("DCB-TC-015 dcb_tc_015 the ready-cap screen names each ready layer with its button and shows 5 of 5 open", async ({
  page,
}) => {
  await openScreen(page, "ready-cap");
  await expect(page.getByTestId("v3-header-open")).toHaveText("5 of 5 open · 2 ready");
  const prompt = page.locator('[data-region="needs-you"] [data-testid="open-cap-prompt"]');
  await expect(prompt).toBeVisible();
  // The layers of the prompt, from the lowest up: one button for each.
  await expect(prompt, ENTRY).toHaveAttribute("data-units", "WU-002 WU-004");
  await expect(
    prompt.getByRole("link", { name: "Merge WU-002 on GitHub, opens in the browser" }),
  ).toContainText("Merge WU-002 on GitHub");
  await expect(
    prompt.getByRole("link", { name: "WU-004: merge on GitHub, opens in the browser" }),
  ).toContainText("WU-004");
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
    "session-long": page.locator('[data-region="main-session"][data-state="long"]'),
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

// DCB-TC-024: the dense fixture of the digest screen holds 28 cases, and the
// longest title has 67 characters. Each item shows or is reached by scrolling,
// the long label shows whole inside its row with no text cut, and the result
// of each row stays inside the row.
test("DCB-TC-024 dcb_tc_024 the digest screen shows its 28 items and a label of 67 characters with no overlap", async ({
  page,
}) => {
  await openScreen(page, "digest");
  const region = page.locator('[data-region="digest"]');
  await expect(region).toBeVisible();
  const rows = page.getByTestId("v3-cases").getByRole("listitem");
  await expect(rows).toHaveCount(28);
  const titles = screenFixtureCases("digest").map((item) => item.title);
  const longest = titles.reduce((a, b) => (b.length > a.length ? b : a), "");
  for (let index = 0; index < 28; index += 1) {
    const row = rows.nth(index);
    await row.scrollIntoViewIfNeeded();
    await expect(row, `${ENTRY}: row ${index} is reached`).toBeVisible();
    const rowBox = await row.boundingBox();
    const labelBox = await row.getByTestId("v3-case-title").boundingBox();
    const statusBox = await row.getByTestId("v3-case-status").boundingBox();
    if (rowBox === null || labelBox === null || statusBox === null) throw new Error("no box");
    // The label and the result stay inside the row, and do not overlap.
    expect(labelBox.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(statusBox.x + 0.5);
    expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    expect(statusBox.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
    expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
  }
  // The label of 67 characters shows whole: no text is cut, so its box holds
  // all of its text and nothing overflows it.
  const long = page.getByTestId("v3-cases").getByText(longest, { exact: true });
  await expect(long).toHaveText(longest);
  const clipped = await long.evaluate(
    (element) =>
      element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
  );
  expect(clipped, `${ENTRY}: the label of 67 characters is not cut`).toBe(false);
});
