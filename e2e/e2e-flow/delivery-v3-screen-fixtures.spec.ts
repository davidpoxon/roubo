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

test("a screen with no fixture file is named in the tab", async ({ page }) => {
  await openScreen(page, "no-such-screen");
  await expect(page.getByRole("tabpanel")).toContainText("No fixture for no-such-screen");
});
