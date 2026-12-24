import { expect, test } from "@playwright/test";
import type { ConnectionStatus } from "@roubo/shared";
import { injectAxe, scanBothThemes } from "../e2e-flow/_support/axe-contrast.js";
import {
  expectConnectionStatePillState,
  loadAppShell,
  resetWithScenario,
} from "../e2e-flow/_support/scenario.js";

// IP-TC-142 (IP-NFR-016, IP-FR-051): Settings > Plugins has no contrast
// violation with each variant of the status chip on screen. One scenario gives
// each stub plugin the same connection, so the answer of the status route is set
// here for each plugin. The page, the chips and the disabled plugin are the app's
// own.

const SCENARIO = "plugin-grid-responsive";
const NOW = "2026-05-21T12:00:00.000Z";

const STATUS: Record<string, ConnectionStatus> = {
  "e2e-stub": { state: "connected", checkedAt: NOW },
  "e2e-stub-2": { state: "disconnected", checkedAt: NOW },
  "e2e-stub-3": { state: "auth-problem", detail: "The token has expired", checkedAt: NOW },
  "e2e-stub-4": { state: "errored", detail: "The host did not answer", checkedAt: NOW },
};
const DISABLED = "e2e-stub-5";

test("IP-TC-142: the plugin grid has no contrast violation with each variant of the status chip", async ({
  page,
  request,
}) => {
  await resetWithScenario(request, SCENARIO, NOW, { plugins: Object.keys(STATUS) });
  for (const [id, status] of Object.entries(STATUS)) {
    await page.route(`**/api/plugins/${id}/connection-status`, (route) =>
      route.fulfill({ json: status }),
    );
  }

  await loadAppShell(page);
  await page.goto("/settings#plugins");
  const card = (id: string) => page.locator(`[data-testid="plugin-card"][data-plugin-id="${id}"]`);
  for (const [id, { state }] of Object.entries(STATUS)) {
    await expectConnectionStatePillState(card(id), state);
    await expect(card(id).getByText(/^as of \d\d:\d\d$/)).toBeVisible();
  }
  await expectConnectionStatePillState(card(DISABLED), "disabled");

  await injectAxe(page);
  await scanBothThemes(page, page.getByRole("tabpanel"), "Settings > Plugins");
});
