// The keyboard of an operator in a browser journey.
import type { Locator, Page } from "@playwright/test";

/** Presses Tab until `target` has the focus, at most 200 times. */
export async function tabTo(page: Page, target: Locator, label: string): Promise<void> {
  for (let press = 0; press < 200; press += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`${label}: the focus never reached the target`);
}
