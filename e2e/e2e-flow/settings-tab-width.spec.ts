import { expect, test, type Locator } from "@playwright/test";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";

// IP-TC-116 (IP-FR-058): on each tab of the Settings page the content spans
// the width of its container. The spec measures boxes in the browser, and
// reads no class name:
//
//   1. the page spans the main area of the app;
//   2. the panel of the tab spans the page, less the padding of the page;
//   3. the content of the tab spans its panel.
//
// It measures at the default viewport and at a wide one. A width limit on the
// page, on a panel or on the content of one tab fails the matching step for
// that tab when the limit is narrower than the container at one of the two
// viewports. A limit that is wider than the container at the wide viewport
// does not show.

const TABS = [
  "Benches",
  "TestBench",
  "Appearance",
  "Jigs",
  "Plugins",
  "AI Agents",
  "Marketplace",
  "Marketplaces",
] as const;

const VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 2560, height: 1440 },
] as const;

interface Box {
  /** Width of the border box. */
  width: number;
  /** Width that the children of the element can fill. */
  contentWidth: number;
}

async function measure(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    const inset =
      parseFloat(style.paddingLeft) +
      parseFloat(style.paddingRight) +
      parseFloat(style.borderLeftWidth) +
      parseFloat(style.borderRightWidth);
    const width = el.getBoundingClientRect().width;
    return { width, contentWidth: width - inset };
  });
}

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, "default", "2026-05-21T12:00:00.000Z");
});

test("IP-TC-116: the content of each Settings tab spans the width of its container", async ({
  page,
}) => {
  await loadAppShell(page);
  // The built server gives 404 for a direct load of /settings, so the spec
  // goes there from the loaded shell.
  await page.evaluate(() => {
    window.history.pushState({}, "", "/settings");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

  const main = page.locator("main").first();
  const settingsPage = page
    .getByRole("heading", { level: 2, name: "Settings" })
    .locator("xpath=..");
  await expect(settingsPage).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);

    for (const name of TABS) {
      await test.step(`${name} at ${viewport.width} px`, async () => {
        await page.getByRole("tab", { name, exact: true }).click();
        const panel = page.getByRole("tabpanel", { name, exact: true });
        await expect(panel).toBeVisible();
        const content = panel.locator("xpath=./*[1]");
        await expect(content).toBeVisible();

        const mainBox = await measure(main);
        const pageBox = await measure(settingsPage);
        const panelBox = await measure(panel);
        const contentBox = await measure(content);

        expect(pageBox.width, "the page spans the main area").toBeCloseTo(mainBox.contentWidth, 0);
        expect(panelBox.width, "the panel spans the page").toBeCloseTo(pageBox.contentWidth, 0);
        expect(contentBox.width, "the content spans the panel").toBeCloseTo(
          panelBox.contentWidth,
          0,
        );
      });
    }
  }
});
