import type { Locator } from "@playwright/test";

/** The box of the element in the window. */
export const boxOf = (locator: Locator) =>
  locator.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);
