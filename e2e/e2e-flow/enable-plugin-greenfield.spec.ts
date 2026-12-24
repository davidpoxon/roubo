import { expect, test } from "@playwright/test";
import { loadAppShell, registerFixtureProject, resetWithScenario } from "./_support/scenario.js";

// IP-TC-171 (IP-US-016/017, IP-FR-059/060/061/077/078/080, IP-NFR-022): the
// greenfield-then-Enable path of the project-load Enable-plugin prompt
// modal. The reset writes every bundled plugin id as "disabled" (mirroring
// what migrate.run() does on a fresh install) so the modal fires the first
// time the user opens a project whose integration references that plugin.
//
// The bundled-overlays in `e2e/fixtures/bundled-overlays/` re-export the
// canonical e2e-stub runtime under the `github-com` manifest id; the
// scenario pinned here keeps the stub healthy so the Enable click succeeds
// end-to-end.

const SCENARIO = "greenfield-and-enable-prompt";
const NOW = "2026-05-27T09:00:00.000Z";
const PROJECT_ID = "enable-prompt-greenfield";

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
  await registerFixtureProject(request, { projectId: PROJECT_ID, plugin: "github-com" });
});

test("IP-TC-152: greenfield → the modal keeps the focus, Escape gives it back, and Enter enables github-com and loads the project", async ({
  page,
  request,
}) => {
  await loadAppShell(page);

  // Open the fixture project from the sidebar so the BenchDashboard mounts
  // and renders the Enable-plugin prompt modal against its disabled
  // integration. The sidebar row carries `data-project-id` so we don't have
  // to assume the display name.
  const projectRow = page.locator(`[data-project-id="${PROJECT_ID}"] >> role=button`).first();
  await projectRow.click();

  const modal = page.getByTestId("enable-plugin-modal");
  await expect(modal).toBeVisible();

  // IP-FR-059 / IP-FR-060: title and button labels surface the plugin name.
  await expect(modal).toContainText("Enable GitHub.com to load this project?");
  const cancel = page.getByTestId("enable-plugin-cancel");
  const confirm = page.getByTestId("enable-plugin-confirm");
  await expect(cancel).toBeVisible();
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("Enable and load project");

  // IP-NFR-022: focus lands on Confirm via React Aria's `autoFocus`, and Tab
  // cycles within the modal (React Aria's ModalOverlay traps focus).
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();

  // Escape gives the focus back to the row that opened the modal. The project
  // page does not ask a second time, so the page is loaded again.
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  await expect(projectRow).toBeFocused();
  await loadAppShell(page);
  await projectRow.click();
  await expect(confirm).toBeFocused();

  // IP-NFR-022: Enter triggers the focused Confirm button (IP-FR-078 path).
  await page.keyboard.press("Enter");

  await expect(modal).toBeHidden();

  // IP-FR-080: the plugin is now enabled; the in-memory record (sourced from
  // plugins-state.json) reflects status === "enabled".
  const pluginsRes = await request.get("/api/plugins");
  expect(pluginsRes.status()).toBe(200);
  const { plugins } = (await pluginsRes.json()) as {
    plugins: Array<{ id: string; status: string }>;
  };
  const githubCom = plugins.find((p) => p.id === "github-com");
  expect(githubCom?.status).toBe("enabled");
});

// #1869: the cut list ran while the plugin was disabled, and holds that error.
// After Enable it loads again, with no press of Retry. The project has a
// repository, because the plugin is disabled at the start, and the project
// page hides the cut list of a project that has a disabled plugin and no
// repository.
test("the cut list loads again after Enable, with no press of Retry", async ({ page, request }) => {
  const projectId = "enable-prompt-cut-list";
  await resetWithScenario(request, SCENARIO, NOW);
  await registerFixtureProject(request, {
    projectId,
    plugin: "github-com",
    projectRepo: "acme/widgets",
  });
  await loadAppShell(page);
  await page.locator(`[data-project-id="${projectId}"] >> role=button`).first().click();

  const modal = page.getByTestId("enable-plugin-modal");
  await expect(modal).toBeVisible();
  const unavailable = page.getByText("Integration not available");
  await expect(unavailable, "the cut list cannot load while the plugin is disabled").toBeVisible();

  await page.getByTestId("enable-plugin-confirm").click();
  await expect(modal).toBeHidden();
  // The scenario has no issue, so a cut list that loaded shows its empty state.
  // The error text alone is no proof: it goes away as soon as a fetch starts.
  await expect(
    page.getByText("No open cuts available"),
    "the cut list loads again after Enable",
  ).toBeVisible();
  await expect(unavailable, "the error of the cut list is gone").toHaveCount(0);
});
