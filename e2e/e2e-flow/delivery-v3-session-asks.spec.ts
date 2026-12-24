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
