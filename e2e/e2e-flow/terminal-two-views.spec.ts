import { expect, test } from "@playwright/test";
import { openTerminalTab } from "../agent-plugins/_support/agent-launch.js";
import { destroyAllSessions } from "./_support/benches.js";

// E2E: a view of a session that is smaller than the view in use takes the size of
// that view (MBI-TC-015), so its terminal is larger than its pane. The user must
// still reach the last row, where the prompt is, and the last column. jsdom
// computes no layout, so only a browser shows what the pane cuts off.

const BENCH = { projectId: "terminal-two-views", benchId: 1 };

test.beforeEach(async ({ request }) => {
  const reset = await request.post("/test/__reset", { data: {} });
  expect(reset.status(), "POST /test/__reset").toBe(200);
  const register = await request.post("/test/__register-fixture-project", {
    data: {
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
    },
  });
  expect(register.status(), "POST /test/__register-fixture-project").toBe(200);
});

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

test("a smaller view scrolls to the last row and column of the view in use", async ({
  page: small,
  context,
}) => {
  await small.setViewportSize({ width: 900, height: 600 });
  await openTerminalTab(small, BENCH);
  await small.getByRole("button", { name: "New Terminal", exact: true }).click();
  await expect(small.getByRole("textbox", { name: "Terminal input" })).toBeAttached();

  const large = await context.newPage();
  await large.setViewportSize({ width: 1600, height: 1000 });
  await openTerminalTab(large, BENCH);
  await large.getByRole("textbox", { name: "Terminal input" }).focus();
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
