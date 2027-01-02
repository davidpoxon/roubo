import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { UPDATE_STATE_PARAM } from "@roubo/shared/update-screen-fixture";
import {
  expectNoWcagAaViolations,
  expectNoWcagAaViolationsBothThemes,
  injectAxe,
} from "../e2e-flow/_support/axe-contrast.js";

// PU-TC-033: axe and the keyboard on each screen of the updates, in the built app. The state
// comes from the fixture files, so no reset is needed. `npm run lint:design-tokens` is the
// last step of the case.

const REPOSITORY = path.resolve(import.meta.dirname, "../..");
/** The screens of the ready notice, which shows on each page but the update page. */
const NOTICE_SCREENS = new Set(["ready-notice", "notice-closed"]);
const SCREENS = fs
  .readdirSync(path.join(REPOSITORY, "client/src/updates-fixtures"))
  .map((file) => path.basename(file, ".ts"));
const RECOVERY_SCREENS = [
  "recovery-newer",
  "recovery-downloading",
  "recovery-ready",
  "recovery-offline",
  "recovery-failed-step",
  "recovery-server",
  "recovery-losses",
  "recovery-return-failed",
];

const addressOf = (screen: string) =>
  `${NOTICE_SCREENS.has(screen) ? "/" : "/updates"}?${UPDATE_STATE_PARAM}=${screen}`;

/** A part of the screen that the page shows only with the state of its fixture. */
function partOf(page: Page, screen: string): Locator {
  if (screen === "notice-closed") {
    return page.getByRole("button", { name: "Updates, an update is ready" });
  }
  if (screen === "ready-notice") return page.getByRole("region", { name: "Update notice" });
  if (screen === "whats-new") return page.getByRole("region", { name: "What is new" });
  if (screen.includes("-confirm")) return page.getByRole("dialog");
  return page.getByRole("region", { name: "Running build" });
}

test.describe("PU-TC-033 has no WCAG 2.1 AA violation", () => {
  for (const screen of SCREENS) {
    test(`on the screen ${screen}`, async ({ page }) => {
      await page.goto(addressOf(screen));
      await expect(partOf(page, screen)).toBeVisible();
      await injectAxe(page);
      await expectNoWcagAaViolationsBothThemes(page, screen);
    });
  }
});

test.describe("PU-TC-033 has no WCAG 2.1 AA violation in the recovery window", () => {
  // The page permits no inline style, and the scan adds one.
  test.use({ bypassCSP: true });

  for (const screen of RECOVERY_SCREENS) {
    test(`on the screen ${screen}`, async ({ page }) => {
      // The desktop app opens this page from its own files, so the server does not have it.
      await page.route(/\/recovery-window\//, async (route) => {
        const file = new URL(route.request().url()).pathname.replace("/recovery-window/", "");
        const source = path.join(REPOSITORY, "electron/dist/recovery", file);
        if (file !== "recovery.html") return route.fulfill({ path: source });
        const script = '<script type="module" src="./recovery-page.js"></script>';
        const html = await fs.promises.readFile(source, "utf8");
        const body = html.replace(
          script,
          `${script.replace("recovery-page", "recovery-fixtures")}${script}`,
        );
        return route.fulfill({ contentType: "text/html", body });
      });
      await page.goto(`/recovery-window/recovery.html?state=${screen}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/./);
      await injectAxe(page);
      // The window has the dark theme only.
      await expectNoWcagAaViolations(page, screen);
    });
  }
});

/** Press Tab until the focus is on `control`. Each control on the way must have a name. */
async function tabTo(page: Page, control: Locator): Promise<void> {
  const MOST_CONTROLS = 30;
  for (let presses = 0; presses < MOST_CONTROLS; presses++) {
    await page.keyboard.press("Tab");
    await expect(page.locator(":focus")).toHaveAccessibleName(/./);
    if (await control.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`${MOST_CONTROLS} presses of Tab do not reach ${String(control)}`);
}

test("PU-TC-033 the Tab key reaches each control of the update page", async ({ page }) => {
  await page.goto(addressOf("release-selected"));
  const releases = page.getByRole("list", { name: "Releases" }).getByRole("button");
  await expect(releases).toHaveCount(5);
  for (const control of [
    page.getByRole("radio", { name: "Stable" }),
    page.getByRole("button", { name: "Check now" }),
    ...(await releases.all()),
    page.getByRole("button", { name: "Return to 0.5.2" }),
  ]) {
    await tabTo(page, control);
  }
});

for (const { dialog, screen, opener } of [
  { dialog: "Return to 0.5.2?", screen: "release-selected", opener: "Return to 0.5.2" },
  { dialog: "Restart Roubo to apply 0.6.2?", screen: "updates-ready", opener: "Apply now" },
]) {
  test(`PU-TC-033 the keyboard opens and closes the dialog ${dialog}`, async ({ page }) => {
    await page.goto(addressOf(screen));
    const button = page.getByRole("button", { name: opener });
    await expect(button).toBeVisible();
    await tabTo(page, button);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: dialog })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(button).toBeFocused();
  });
}

test("PU-TC-033 the keyboard opens and closes the dialog of the edge release channel", async ({
  page,
}) => {
  await page.goto(addressOf("updates"));
  const stable = page.getByRole("radio", { name: "Stable" });
  const edge = page.getByRole("radio", { name: "Edge" });
  await expect(stable).toBeChecked();
  await tabTo(page, stable);
  await page.keyboard.press("ArrowRight");
  await expect(edge).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Switch to the edge release channel?" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(edge).toBeFocused();
  await expect(stable).toBeChecked();
});
