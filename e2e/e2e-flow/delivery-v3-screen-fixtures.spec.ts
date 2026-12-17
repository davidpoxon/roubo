import { expect, test, type Page } from "@playwright/test";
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
  await expect(page.getByText("Timeline of")).toContainText("WU-002");
  await expect(page.getByTestId("unit-facts")).toBeVisible();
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
