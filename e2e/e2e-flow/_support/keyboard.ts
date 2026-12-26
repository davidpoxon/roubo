import type { Locator, Page } from "@playwright/test";

// The keyboard steps of the browser journeys that use no pointer.

/** Presses Tab until `target` has the focus, at most 200 times. */
export async function tabTo(page: Page, target: Locator, label: string): Promise<void> {
  for (let press = 0; press < 200; press += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`${label}: the focus never reached the target`);
}

/** Whether `target` shows a focus ring or an outline. */
export async function focusIsVisible(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      style.boxShadow !== "none" || (style.outlineStyle !== "none" && style.outlineWidth !== "0px")
    );
  });
}
