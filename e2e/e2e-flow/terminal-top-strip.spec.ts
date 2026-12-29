import { expect, test, type Locator, type WebSocketRoute } from "@playwright/test";
import { openTerminalTab } from "../agent-plugins/_support/agent-launch.js";
import { destroyAllSessions } from "./_support/benches.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";

// E2E: a strip at the top of a terminal pane covers no row of the terminal, and the
// terminal does not change size for it. A program redraws after a change of size,
// and that output would clear the waiting strip again. The strips share one place,
// and this journey shows the one of an ended session, which nothing clears. jsdom
// computes no layout, so only a browser shows what the pane cuts off.

const BENCH = { projectId: "terminal-top-strip", benchId: 1 };

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("the element has no box");
  return box;
}

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

test("a strip hides neither the first nor the last row, and does not move them", async ({
  page,
  request,
}) => {
  await resetWithScenario(request, "terminal-top-strip", "2026-01-01T00:00:00.000Z");
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "A session that waits",
        },
      },
    ],
  });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openTerminalTab(page, BENCH);
  // The sockets that gave the terminal a frame, so they are open. The terminal
  // drops a key that comes before that.
  const open: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/ws\/terminal\//, (socket) => {
    socket.connectToServer().onMessage((frame) => {
      socket.send(frame);
      if (!open.includes(socket)) open.push(socket);
    });
  });
  await page.getByRole("button", { name: "New Terminal", exact: true }).click();
  await expect.poll(() => open.length).toBe(1);

  // The last position is past the edge, so the PTY puts the text on the last row.
  // `%s` keeps the text of the command from matching.
  await page.getByRole("textbox", { name: "Terminal input" }).focus();
  const rows = String.raw`\033[1;1HFIRST%s\033[999;1HLAST%s`;
  await page.keyboard.type(`clear; printf '${rows}' ROW ROW; cat > /dev/null`);
  await page.keyboard.press("Enter");
  const firstRow = page.getByText("FIRSTROW", { exact: true });
  const lastRow = page.getByText("LASTROW", { exact: true });
  await expect(lastRow).toBeInViewport({ ratio: 1 });
  const before = [await boxOf(firstRow), await boxOf(lastRow)];

  // The code with which the server says that the session has ended.
  await open[0].close({ code: 4410 });
  const strip = page.getByRole("status").filter({ hasText: "Process ended" });
  await expect(strip).toBeVisible();
  await expect(firstRow).toBeInViewport({ ratio: 1 });
  await expect(lastRow).toBeInViewport({ ratio: 1 });
  expect([await boxOf(firstRow), await boxOf(lastRow)]).toEqual(before);
  const stripBox = await boxOf(strip);
  expect(before[0].y).toBeGreaterThanOrEqual(stripBox.y + stripBox.height);
});
