import { expect, test } from "@playwright/test";
import { screenFixtureCases, screenFixtureRecord } from "./_support/scripted-kernel.js";
import { boxOf, openScreen } from "./_support/delivery-page.js";

// Screens of the v3 Delivery tab from their fixture files, in the BUILT app
// (DCB-WU-028). The server of the harness runs with ROUBO_E2E=1, so it has
// registered the project `demo` with the bench `fixture`, and the path
// /projects/demo/benches/fixture?delivery-state=<screen> shows the Delivery
// tab with the fixture file of that screen. No reset is needed: the fixture
// bench is not in the state that a reset wipes.

const ENTRY = "DCB-WU-028 screen fixtures";

test.use({ viewport: { width: 1440, height: 900 } });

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

// DCB-TC-024 and DCP-TC-108: the digest and the time screen show the 28 cases of
// the fixture bench, and the longest title has 67 characters. Each item shows or is reached by scrolling,
// the long label shows whole inside its row with no text cut, and the result
// of each row stays inside the row.
for (const { name, screen } of [
  { name: "DCB-TC-024 dcb_tc_024", screen: "digest" },
  { name: "DCP-TC-108", screen: "time" },
]) {
  test(`${name} the ${screen} screen shows its 28 items and a label of 67 characters with no overlap`, async ({
    page,
  }) => {
    await openScreen(page, screen);
    const region = page.locator('[data-region="digest"]');
    await expect(region).toBeVisible();
    const rows = page.getByTestId("v3-cases").getByRole("listitem");
    await expect(rows).toHaveCount(28);
    const titles = screenFixtureCases("digest").map((item) => item.title);
    const longest = titles.reduce((a, b) => (b.length > a.length ? b : a), "");
    expect(longest).toHaveLength(67);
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
}

test("DCP-TC-091 the old-record screen shows the record read-only, with the way forward (the demonstration)", async ({
  page,
}) => {
  await openScreen(page, "old-record");
  const header = page.locator('[data-region="header"]');
  await expect(header.getByText("old kernel", { exact: true })).toBeVisible();
  await expect(header.getByText("read-only", { exact: true })).toBeVisible();
  await expect(page.getByTestId("delivery-snapshot")).toBeVisible();
  // The regions of the screen, from the top down.
  const tops: number[] = [];
  for (const region of ["header", "notice", "record"]) {
    tops.push((await boxOf(page.locator(`[data-region="${region}"]`))).y);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await page.getByRole("button", { name: "Set up a new delivery" }).click();
  const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Delivery kernel/i)).toHaveCount(0);
});
