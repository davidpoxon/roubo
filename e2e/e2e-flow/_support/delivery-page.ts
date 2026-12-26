// The Delivery tab of a bench, on a live delivery or on a fixture of one screen.
import { expect, type Locator, type Page } from "@playwright/test";
import type { BenchRef } from "./benches.js";
import { loadAppShell } from "./scenario.js";
import { screenFixturePath } from "./scripted-kernel.js";

/** Go to the bench and select its Delivery tab, which shows the views of its contract. */
export async function selectDeliveryTab(
  page: Page,
  { projectId, benchId }: BenchRef,
): Promise<void> {
  const res = await page.goto(`/projects/${projectId}/benches/${benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
}

/** Open the Delivery tab of a bench whose delivery runs on the new core. */
export async function openDeliveryTab(page: Page, bench: BenchRef): Promise<void> {
  await loadAppShell(page);
  await selectDeliveryTab(page, bench);
  await expect(page.getByTestId("v3-delivery-tab"), "the v3 tab shows").toBeVisible({
    timeout: 20_000,
  });
}

/** Open the fixture of the screen `screen`. */
export async function openScreen(page: Page, screen: string): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `the path of the screen fixture ${screen} loads`).toBe(200);
  await expect(
    page.getByRole("tab", { name: "Delivery" }),
    `the Delivery tab is selected for ${screen}`,
  ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
}

/** The answer to the next control that the page sends for the kernel. Ask for it before the press. */
export function postedControl(page: Page) {
  return page.waitForResponse(
    (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/controls"),
  );
}

const ofUnit = (page: Page, testId: string, unit: string): Locator =>
  page.locator(`[data-testid="${testId}"][data-unit="${unit}"]`);

/** The layer of the unit on the stack board. */
export const stackLayer = (page: Page, unit: string) => ofUnit(page, "stack-layer", unit);

/** The node of the unit on the dependency map. */
export const mapNode = (page: Page, unit: string) => ofUnit(page, "map-node", unit);

/** The box of the element on the page. It fails for an element that is not laid out. */
export async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "the element has a box").not.toBeNull();
  return box as NonNullable<typeof box>;
}
