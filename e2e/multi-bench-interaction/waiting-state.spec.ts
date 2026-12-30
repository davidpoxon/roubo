import { expect, test, type Page } from "@playwright/test";
import { openTerminalTab } from "../agent-plugins/_support/agent-launch.js";
import { destroyAllSessions } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject, resetWithScenario } from "../e2e-flow/_support/scenario.js";

// A look at a terminal that waits does not end its wait. The strip and the card of the pile
// must therefore outlive the page that the user looked at first. Only a real shell shows it, because
// a new page also changes the size of the terminal, and the shell then draws its prompt again.

const BENCH = { projectId: "waiting-state", benchId: 1 };

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, "waiting-state", "2026-01-01T00:00:00.000Z");
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "Wait for the user",
        },
      },
    ],
  });
});

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

const strip = (page: Page) => page.getByText("Waiting for your input");
const card = (page: Page) =>
  page.getByRole("list", { name: "Benches that need a response" }).getByRole("listitem");

/** Start a shell on the page of the bench, and look at it until it waits. */
async function lookAtQuietShell(page: Page) {
  await openTerminalTab(page, BENCH);
  // The page answers the wait that it sees with one request.
  const looked = page.waitForResponse((res) => res.url().endsWith("/seen"));
  await page.getByRole("button", { name: "New Terminal", exact: true }).click();
  await expect(strip(page)).toBeVisible();
  await looked;
}

test("a second page of the bench shows the strip of a wait that the user has seen", async ({
  page,
}) => {
  await lookAtQuietShell(page);
  const second = await page.context().newPage();
  await second.setViewportSize({ width: 900, height: 600 });
  await openTerminalTab(second, BENCH);
  await expect(strip(second)).toBeVisible();

  await second.getByRole("textbox", { name: "Terminal input" }).focus();
  await second.keyboard.type("a");
  await expect(strip(second)).toBeHidden();
  await expect(strip(page)).toBeHidden();
});

test("the card of a wait that the user has seen stays, until Dismiss", async ({ page }) => {
  await lookAtQuietShell(page);
  await page.goto("/projects");
  await expect(card(page)).toHaveCount(1);
  await page.getByRole("button", { name: /^Dismiss/ }).click();
  await expect(card(page)).toHaveCount(0);
});
