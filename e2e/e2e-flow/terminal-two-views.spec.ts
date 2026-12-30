import { expect, test, type Page } from "@playwright/test";
import { openTerminalTab } from "../agent-plugins/_support/agent-launch.js";
import { destroyAllSessions } from "./_support/benches.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import { openTerminalSockets } from "./_support/terminal-sockets.js";

// E2E: a view of a session that is smaller than the view in use takes the size of
// that view (MBI-TC-015), so its terminal is larger than its pane. The user must
// still reach the last row, where the prompt is, and the last column. jsdom
// computes no layout, so only a browser shows what the pane cuts off.

const BENCH = { projectId: "terminal-two-views", benchId: 1 };

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, "terminal-two-views", "2026-01-01T00:00:00.000Z");
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "Two views of one session",
        },
      },
    ],
  });
});

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

/** One session in two pages, and the larger one is in use. */
async function openTwoViews(small: Page) {
  await small.setViewportSize({ width: 900, height: 600 });
  await openTerminalTab(small, BENCH);
  await small.getByRole("button", { name: "New Terminal", exact: true }).click();
  await expect(small.getByRole("textbox", { name: "Terminal input" })).toBeAttached();

  const large = await small.context().newPage();
  await large.setViewportSize({ width: 1600, height: 1000 });
  const open = await openTerminalSockets(large);
  await openTerminalTab(large, BENCH);
  await expect.poll(() => open.length).toBe(1);
  await large.getByRole("textbox", { name: "Terminal input" }).focus();
  return large;
}

test("a smaller view scrolls to the last row and column of the view in use", async ({
  page: small,
}) => {
  const large = await openTwoViews(small);
  // The program asks for the mouse, as an agent does, so xterm wants each wheel
  // event. The positions are past the edges, so the PTY puts the text on them.
  const ask = String.raw`\033[?1000h`;
  const lastRowText = String.raw`\033[999;1HLAST%s`;
  const lastColumnText = String.raw`\033[1;999H\033[5D\033[7mRIGHT%s\033[0m\033[2;1H`;
  await large.keyboard.type(
    `clear; printf '${ask}${lastRowText}${lastColumnText}' ROW X; cat > /dev/null`,
  );
  await large.keyboard.press("Enter");

  const lastRow = small.getByText("LASTROW", { exact: true });
  const lastColumn = small.locator("span", { hasText: /^RIGHTX$/ });
  await expect(lastRow).toBeAttached();
  await expect(lastColumn).toBeAttached();
  await expect(lastRow).not.toBeInViewport();
  await expect(lastColumn).not.toBeInViewport();

  const pane = await small
    .getByRole("textbox", { name: "Terminal input" })
    .locator("xpath=ancestor::div[@data-adopted]")
    .boundingBox();
  if (!pane) throw new Error("the smaller view has no terminal pane");
  await small.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await small.mouse.wheel(0, 2000);
  await expect(lastRow).toBeInViewport();
  await small.mouse.wheel(0, -2000);
  await small.mouse.wheel(2000, 0);
  await expect(lastColumn).toBeInViewport({ ratio: 1 });
});

test("a smaller view gets its own size back on a key while it has focus, and when the view in use closes", async ({
  page: small,
}) => {
  const large = await openTwoViews(small);
  const input = small.getByRole("textbox", { name: "Terminal input" });
  const adopted = small.locator("[data-adopted]");
  // A key sends a size only once the page has taken the size of the other one.
  const largeAdopted = large.locator("[data-adopted]");
  await expect(adopted).toBeAttached();

  // The page keeps its focus while the other one is in use, so no focus moves.
  await input.focus();
  await expect(adopted).not.toBeAttached();
  await expect(largeAdopted).toBeAttached();
  await large.keyboard.type("a");
  await expect(adopted).toBeAttached();
  await expect(input).toBeFocused();
  await small.keyboard.type("b");
  await expect(adopted).not.toBeAttached();

  await expect(largeAdopted).toBeAttached();
  await large.keyboard.type("c");
  await expect(adopted).toBeAttached();
  await large.close();
  await expect(adopted).not.toBeAttached();
});

test("a card that the pile shows by itself keeps the size of the view in use, until the user clicks in it", async ({
  page: small,
}) => {
  const large = await openTwoViews(small);
  const adopted = small.locator("[data-adopted]");
  const largeAdopted = large.locator("[data-adopted]");
  // The shell is quiet, so it waits, and the pile comes with no action of the user.
  await small.goto("/");
  const input = small.getByRole("textbox", { name: "Terminal input" });
  await expect(small.getByRole("list", { name: "Benches that need a response" })).toBeVisible();
  await expect(input).toBeAttached();
  await expect(adopted).toBeAttached();
  // The space of the card changes too when another card comes.
  await small.setViewportSize({ width: 800, height: 700 });
  await expect(adopted).toBeAttached();
  await expect(largeAdopted).not.toBeAttached();

  await input.click();
  await expect(adopted).not.toBeAttached();
  await expect(largeAdopted).toBeAttached();
});
