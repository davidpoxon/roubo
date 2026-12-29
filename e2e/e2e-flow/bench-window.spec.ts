import { expect, test, type Page } from "@playwright/test";
import { openTerminalTab } from "../agent-plugins/_support/agent-launch.js";
import { destroyAllSessions, liveSessions, readBenches } from "./_support/benches.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import { openTerminalSockets } from "./_support/terminal-sockets.js";

// E2E: a bench in a window of its own is one more view of the same sessions, so the
// bench keeps them when that window closes. Two pages stand for the two windows: a
// stand-in for the desktop app gives each page the key of its window. That the desktop
// app opens a window for Pop out is in `electron/src/main.test.ts`.

const BENCH = { projectId: "bench-window", benchId: 1 };
const BENCH_PAGE = `/projects/${BENCH.projectId}/benches/${BENCH.benchId}`;

/** The page is the one of the window of `windowKey`. It keeps the windows that it asks for. */
async function runInDesktopApp(page: Page, windowKey: string) {
  const asked: unknown[] = [];
  await page.exposeFunction("askForWindow", (...bench: unknown[]) => void asked.push(bench));
  await page.addInitScript((key) => {
    const stop = () => () => undefined;
    const { askForWindow } = window as unknown as {
      askForWindow: (...bench: unknown[]) => Promise<void>;
    };
    Object.assign(window, {
      roubo: {
        windowKey: key,
        platform: "darwin",
        openBenchWindow: async (projectId: string, benchId: number) => {
          await askForWindow(projectId, benchId);
          return { status: "opened", open: 1, cap: 8 };
        },
        listWindows: async () => ({ keys: ["main"] }),
        onWindowsChanged: stop,
        onDeepLink: stop,
        onNavigate: stop,
        setTitleBarOverlayTheme: stop,
        setBadgeCount: stop,
        showNotification: stop,
      },
    });
  }, windowKey);
  return asked;
}

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

test("MBI-TC-001 a bench works in its own window, and keeps its sessions when that one closes", async ({
  page: main,
  request,
}) => {
  await resetWithScenario(request, "bench-window", "2026-01-01T00:00:00.000Z");
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "A bench in its own window",
        },
      },
    ],
  });
  const asked = await runInDesktopApp(main, "main");
  await openTerminalTab(main, BENCH);
  await main.getByRole("button", { name: "New Terminal", exact: true }).click();
  await expect(main.getByRole("textbox", { name: "Terminal input" })).toBeAttached();
  const before = await liveSessions(request, BENCH);
  expect(before).toHaveLength(1);
  await main.getByRole("button", { name: "Pop out" }).click();
  await expect.poll(() => asked).toEqual([[BENCH.projectId, BENCH.benchId]]);

  const popped = await main.context().newPage();
  await runInDesktopApp(popped, `bench:${BENCH.projectId}:${BENCH.benchId}`);
  const open = await openTerminalSockets(popped);
  await openTerminalTab(popped, BENCH);
  await expect(popped).toHaveTitle(/^Bench 1 \(.+\)$/);
  await expect(popped.getByRole("tab", { name: "Components" })).toBeVisible();
  await expect(popped.getByRole("navigation")).toHaveCount(0);
  await expect(popped.getByRole("button", { name: "Pop out" })).toHaveCount(0);

  // The main window shows another page, so it reads the output only after the close.
  await main.goto("/settings");
  await expect.poll(() => open.length).toBe(1);
  await popped.getByRole("textbox", { name: "Terminal input" }).focus();
  // `%s` keeps the text of the command from matching.
  await popped.keyboard.type("printf 'POPPED%s\\n' OUT");
  await popped.keyboard.press("Enter");
  await expect(popped.getByText("POPPEDOUT", { exact: true })).toBeVisible();
  await popped.close();

  const [bench] = await readBenches(request, BENCH.projectId);
  await main.getByRole("navigation").getByRole("button", { name: bench.branch }).click();
  await expect(main).toHaveURL(BENCH_PAGE);
  await expect(main.getByText("POPPEDOUT", { exact: true })).toBeVisible();
  const after = await liveSessions(request, BENCH);
  expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
});
