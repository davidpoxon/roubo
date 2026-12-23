import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { screenFixturePath } from "./_support/scripted-kernel.js";

// The `session-asks` screen of the v3 Delivery tab, in the BUILT app
// (DCB-WU-027): the host session asks for a permission, so the line "Main
// session" shows the state "asks" and the strip has the permission request
// first. The server of the harness runs with ROUBO_E2E=1, so the path
// /projects/demo/benches/fixture?delivery-state=session-asks opens the screen
// from its fixture file. server/routes/hooks-attention.int.test.ts drives the same
// state from a `permission_prompt` notification of a live host.

const ENTRY = "DCB-WU-027 session asks";

const SCREEN_FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../shared/delivery-v3/fixtures/screens",
);

/** Whether `screen` has a fixture file yet. A later unit adds the rest. */
function hasFixture(screen: string): boolean {
  return fs.existsSync(path.join(SCREEN_FIXTURES, `${screen}.json`));
}

test.use({ viewport: { width: 1440, height: 900 } });

async function openScreen(page: Page, screen: string): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${ENTRY}: the path of ${screen} loads`).toBe(200);
  await expect(page.getByRole("tab", { name: "Delivery" })).toHaveAttribute(
    "aria-selected",
    "true",
    { timeout: 20_000 },
  );
}

async function regionOrder(page: Page): Promise<Array<string | null>> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    ),
  );
}

test("dcb_tc_101 the session-asks screen shows the line in the state asks and the permission request first in the strip", async ({
  page,
}) => {
  await openScreen(page, "session-asks");
  await expect(page.locator('[data-region="main-session"]')).toHaveAttribute("data-state", "asks");
  await expect(page.getByTestId("session-state")).toHaveText(
    "Asks for a permission in the terminal",
  );
  const first = page.getByTestId("needs-you-item").first();
  await expect(first).toHaveAttribute("data-kind", "permission");
  await expect(first).toContainText("The main session asks for a permission");
});

test("dcb_wu_027 the session-asks screen lays out column 1 and the rail in column 2", async ({
  page,
}) => {
  await openScreen(page, "session-asks");
  await expect(page.locator('[data-region="rail"]')).toBeVisible();
  expect(await regionOrder(page)).toEqual([
    "sidebar",
    "header",
    "main-session",
    "needs-you",
    "stack-board",
    "rail",
  ]);
  const box = async (region: string) => {
    const found = await page.locator(`[data-region="${region}"]`).boundingBox();
    if (found === null) throw new Error(`no box for ${region}`);
    return found;
  };
  const board = await box("stack-board");
  const rail = await box("rail");
  const strip = await box("needs-you");
  const line = await box("main-session");
  const header = await box("header");
  // Column 1 goes down: the header, the line, the strip, then the board.
  expect(header.y + header.height).toBeLessThanOrEqual(line.y + 0.5);
  expect(line.y + line.height).toBeLessThanOrEqual(strip.y + 0.5);
  expect(strip.y + strip.height).toBeLessThanOrEqual(board.y + 0.5);
  // Column 2: the rail is right of the board.
  expect(rail.x).toBeGreaterThanOrEqual(board.x + board.width);
});

test("dcb_wu_027 the session-asks screen stays apart from the other screens", async ({ page }) => {
  for (const screen of [
    "plan-changed",
    "host-stopped",
    "session-long",
    "session-outside",
    "nothing",
    "no-delivery",
    "version",
  ]) {
    // A screen with no fixture file yet shows only the missing-fixture line,
    // so a check of it would pass for any code. It joins the check once its
    // unit adds the file.
    if (!hasFixture(screen)) continue;
    await openScreen(page, screen);
    await expect(
      page.getByTestId("screen-fixture-missing"),
      `${ENTRY}: ${screen} opens from its fixture`,
    ).toHaveCount(0);
    await expect(
      page.locator('[data-region="main-session"][data-state="asks"]'),
      `${ENTRY}: ${screen} shows no state asks`,
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid="needs-you-item"][data-kind="permission"]'),
      `${ENTRY}: ${screen} has no permission request`,
    ).toHaveCount(0);
  }
  await openScreen(page, "session-asks");
  await expect(page.locator('[data-region="main-session"][data-state="asks"]')).toBeVisible();
  for (const testId of [
    "delivery-none",
    "delivery-version-message",
    "screen-fixture-missing",
    "plan-confirmation",
  ]) {
    await expect(page.getByTestId(testId), `${ENTRY}: session-asks holds no ${testId}`).toHaveCount(
      0,
    );
  }
  await expect(page.locator('[data-region="refusal"]')).toHaveCount(0);
});
