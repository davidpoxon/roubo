import { expect, type Page } from "@playwright/test";
import { sessionTab, terminalTab } from "../agent-plugins/_support/agent-launch.js";
import { liveSessions, readBenches } from "../e2e-flow/_support/benches.js";
import { enableProcessPlugin } from "../hot-reload/_support/input-changes.js";
import { PROMPT, test, type DesktopRun } from "./_support/desktop-app.js";
import { choose } from "./_support/split-panes.js";
import {
  benchPage,
  countWindows,
  openedBy,
  openTerminals,
  placeholder,
  returnButton,
  startAgent,
  startTerminal,
  terminalInput,
  tornOffBy,
} from "./_support/terminals.js";

// A terminal in a window of its own. The tests drive the built desktop app, because only its
// main process opens a window, and only a real PTY shows that a session goes on. What the
// two pages show for their data is in FacetRoute.test.tsx and TerminalTabs.test.tsx. The way
// of a terminal to its own window and back is MBI-TC-012 (tear-off-journey.spec.ts).

const BENCH = { projectId: "tear-off", benchId: 1 };
const BENCH_NAME = `Bench ${BENCH.benchId} (${BENCH.projectId})`;
const HOME_BENCH = {
  id: BENCH.benchId,
  projectId: BENCH.projectId,
  branch: "issue-1",
  assignedIssue: {
    number: 1,
    integrationId: "github-com",
    externalId: "1",
    title: "Tear a terminal off",
  },
};
const COMPONENT = "web";

/** Tear off the terminal `name` in the main window, and give the page of its window. */
const tearOff = (run: DesktopRun, name: string) =>
  tornOffBy(run, () => choose(run.main, name, "Tear off"));

/** Type a command in the shell of a page. Its output is `word`, which the command does not hold. */
async function print(page: Page, word: string): Promise<void> {
  await terminalInput(page).focus();
  await page.keyboard.type(`printf '${word.slice(0, 1)}%s\\n' ${word.slice(1)}`);
  await page.keyboard.press("Enter");
  await expect(page.getByText(word, { exact: true })).toBeVisible();
}

/** Close a window as its close control does. */
const closeWindow = async ({ app }: DesktopRun, page: Page) =>
  (await app.browserWindow(page)).evaluate((win) => win.close());

/**
 * Click the desktop notification of the next session that waits, as if no window had the focus.
 * A shell waits when it is quiet for 2 seconds.
 */
async function clickNextNotification({ app }: DesktopRun): Promise<void> {
  // The test cannot click a notification of the system, so the main process sends the click.
  await app.evaluate(({ BrowserWindow, Notification }) => {
    BrowserWindow.prototype.isFocused = () => false;
    return new Promise<void>((clicked) => {
      Notification.prototype.show = function (this: Electron.Notification) {
        // The next one gets no click, which could hide that this one did not work.
        Notification.prototype.show = () => undefined;
        this.emit("click");
        clicked();
      };
    });
  });
}

test("MBI-TC-013 MBI-TC-017 closing the window of a shell returns it, and closing that of its bench too stops nothing", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH, {
    components: { [COMPONENT]: { plugin: { id: "process" }, config: { command: "sleep 300" } } },
  });
  const run = await desktop.start();
  const { main, request } = run;
  await enableProcessPlugin(request);
  const start = await request.post(`/api${benchPage(BENCH)}/start`, { data: {} });
  expect(start.status(), "precondition: POST start the bench").toBe(200);
  const readComponent = async () =>
    (await readBenches(request, BENCH.projectId))[0].components[COMPONENT];
  await expect.poll(async () => (await readComponent()).status).toBe("running");
  const { pid } = await readComponent();
  const agent = await startAgent(run, BENCH);
  const shell = await startTerminal(run, BENCH);
  await openTerminals(run, BENCH);
  await sessionTab(main, shell.name).click();

  const torn = await tearOff(run, shell.name);
  const popped = await openedBy(run, () => main.getByRole("button", { name: "Pop out" }).click());
  await expect(popped).toHaveTitle(BENCH_NAME);
  expect(await countWindows(run)).toBe(3);
  await expect(placeholder(main, shell.name)).toBeVisible();
  await expect(torn.getByText(PROMPT).last()).toBeVisible();
  await print(torn, "typed-in-its-own-window");
  await closeWindow(run, torn);
  await expect(placeholder(main, shell.name)).toHaveCount(0);
  await closeWindow(run, popped);
  await expect.poll(() => countWindows(run)).toBe(1);

  // The output from the other window is there, and the shell still answers.
  await expect(main.getByText("typed-in-its-own-window", { exact: true })).toBeVisible();
  await print(main, "still-here");
  const live = (await liveSessions(request, BENCH)).map(({ id }) => id);
  expect(live.sort()).toEqual([agent.sessionId, shell.sessionId].sort());
  expect(await readComponent()).toMatchObject({ status: "running", pid });
});

test("MBI-TC-020 a torn-off terminal is in its own window again after a relaunch, with its last output", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH);
  const first = await desktop.start();
  const shell = await startTerminal(first, BENCH);
  await openTerminals(first, BENCH);
  const torn = await tearOff(first, shell.name);
  await expect(torn.getByText(PROMPT)).toBeVisible();

  // The quit ends the shell.
  await desktop.quit();
  const second = await desktop.start();
  // The pages, and not `countWindows`: a window is there before Playwright tells of its page.
  await expect.poll(() => second.app.windows().length).toBe(2);
  const restored = second.app.windows().find((page) => page !== second.main);
  if (!restored) throw new Error("no page for the second window");
  await expect(restored.getByText("Process ended")).toBeVisible();
  await expect(restored.getByText(PROMPT)).toBeVisible();

  await openTerminals(second, BENCH);
  await expect(placeholder(second.main, shell.name)).toBeVisible();
  await returnButton(restored).click();
  await expect.poll(() => countWindows(second)).toBe(1);
  await expect(placeholder(second.main, shell.name)).toHaveCount(0);
  await expect(second.main.getByText(PROMPT)).toBeVisible();
});

test("a wait that the user has seen keeps its strip in the window of the terminal, and after Return", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH);
  const run = await desktop.start();
  const strip = (page: Page) => page.getByText("Waiting for your input");
  const readWaits = async () => (await readBenches(run.request, BENCH.projectId))[0].notifications;
  const shell = await startTerminal(run, BENCH);
  await openTerminals(run, BENCH);
  await expect(strip(run.main)).toBeVisible();
  await expect.poll(readWaits).toEqual([expect.objectContaining({ seenAt: expect.any(String) })]);
  const [{ id }] = await readWaits();

  const torn = await tearOff(run, shell.name);
  await expect(strip(torn)).toBeVisible();
  await returnButton(torn).click();
  await expect.poll(() => countWindows(run)).toBe(1);
  await expect(strip(run.main)).toBeVisible();
  // It is still the first wait, and not one that came after it.
  expect((await readWaits()).map((wait) => wait.id)).toEqual([id]);
});

test("a click on the notification of a torn-off terminal goes to its own window", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH);
  const run = await desktop.start();
  const shell = await startTerminal(run, BENCH);
  await openTerminals(run, BENCH);
  const torn = await tearOff(run, shell.name);
  await run.main.getByRole("tab", { name: "Components" }).click();
  await expect(torn.getByText(PROMPT)).toBeVisible();
  await print(torn, "more-output");
  await returnButton(torn).focus();
  await clickNextNotification(run);
  await expect(terminalInput(torn)).toBeFocused();
  await expect(terminalTab(run.main)).toHaveAttribute("aria-selected", "false");
});

test("a click on the notification of a terminal with no window shows it in the main window", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH);
  const run = await desktop.start();
  const clicked = clickNextNotification(run);
  await startTerminal(run, BENCH);
  // The bench opens on its Components tab, and a terminal that is hidden cannot get the focus.
  await run.main.goto(run.origin + benchPage(BENCH));
  await clicked;
  await expect(terminalInput(run.main)).toBeFocused();
});
