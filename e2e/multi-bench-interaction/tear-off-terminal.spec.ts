import { expect, type Page } from "@playwright/test";
import {
  CLAUDE_PLUGIN_ID,
  consentAgent,
  enablePlugin,
  waitForAvailableAgents,
} from "../agent-plugins/_support/agent-env.js";
import { sessionTab, terminalTab } from "../agent-plugins/_support/agent-launch.js";
import { destroyAllSessions, liveSessions, readBenches } from "../e2e-flow/_support/benches.js";
import { enableProcessPlugin } from "../hot-reload/_support/input-changes.js";
import { PROMPT, test, type DesktopRun } from "./_support/desktop-app.js";
import { choose } from "./_support/split-panes.js";

// A terminal in a window of its own. The tests drive the built desktop app, because only its
// main process opens a window, and only a real PTY shows that a session goes on. What the
// two pages show for their data is in FacetRoute.test.tsx and TerminalTabs.test.tsx.

const BENCH = { projectId: "tear-off", benchId: 1 };
const BENCH_PAGE = `/projects/${BENCH.projectId}/benches/${BENCH.benchId}`;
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
const AGENT_READY = "roubo-e2e-claude-stub ready";

/** Start a shell on the bench, or the stub agent, and give the name of its tab. */
async function startTerminal({ request }: DesktopRun, data: { agentPluginId?: string } = {}) {
  const res = await request.post(`/api${BENCH_PAGE}/terminals`, { data });
  expect(res.status(), "precondition: POST a terminal session").toBe(201);
  const { sessionId } = (await res.json()) as { sessionId: string };
  const session = (await liveSessions(request, BENCH)).find(({ id }) => id === sessionId);
  return { sessionId, name: session?.label.split(" - ")[0] ?? "" };
}

async function startAgent(run: DesktopRun) {
  await enablePlugin(run.request, CLAUDE_PLUGIN_ID);
  await consentAgent(run.request, CLAUDE_PLUGIN_ID);
  await waitForAvailableAgents(run.request, [CLAUDE_PLUGIN_ID]);
  return startTerminal(run, { agentPluginId: CLAUDE_PLUGIN_ID });
}

/** Show the terminals of the bench in the main window. */
async function openTerminals({ main, origin }: DesktopRun): Promise<void> {
  await main.goto(origin + BENCH_PAGE);
  await terminalTab(main).click();
}

/** Tear off the terminal `name`, and give the page of its window. */
async function tearOff({ app, main }: DesktopRun, name: string): Promise<Page> {
  const [torn] = await Promise.all([
    app.waitForEvent("window", { timeout: 10_000 }),
    choose(main, name, "Tear off"),
  ]);
  await expect(torn.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  return torn;
}

/** Type a command in the shell of a page. Its output is `word`, which the command does not hold. */
async function print(page: Page, word: string): Promise<void> {
  await page.getByRole("textbox", { name: "Terminal input" }).focus();
  await page.keyboard.type(`printf '${word.slice(0, 1)}%s\\n' ${word.slice(1)}`);
  await page.keyboard.press("Enter");
  await expect(page.getByText(word, { exact: true })).toBeVisible();
}

/** Close a window as its close control does. */
const closeWindow = async ({ app }: DesktopRun, page: Page) =>
  (await app.browserWindow(page)).evaluate((win) => win.close());

const countWindows = ({ app }: DesktopRun) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

const placeholder = (page: Page, name: string) => page.getByText(`${name} is in its own window`);
const returnButton = (page: Page) => page.getByRole("button", { name: "Return" });

test.afterEach(async ({ desktop }) => {
  const request = desktop.run()?.request;
  if (!request) return;
  // A component outlives the app, and on Linux it then holds the output of the app open.
  await destroyAllSessions(request, BENCH);
  await request.post(`/api${BENCH_PAGE}/stop`, { data: {} });
});

test("MBI-TC-012 a terminal goes to its own window, takes input there, and comes back", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH);
  const run = await desktop.start();
  const { main } = run;
  const agent = await startAgent(run);
  await openTerminals(run);
  await expect(main.getByText(AGENT_READY)).toBeVisible();

  const torn = await tearOff(run, agent.name);
  await expect(torn.getByRole("banner")).toContainText(`${agent.name}, ${BENCH_NAME}`);
  await expect(torn.getByRole("navigation")).toHaveCount(0);
  await expect(torn.getByRole("tab")).toHaveCount(0);
  await expect(torn.getByText(AGENT_READY)).toBeVisible();
  await expect(placeholder(main, agent.name)).toBeVisible();
  await expect(main.getByRole("textbox", { name: "Terminal input" })).toHaveCount(0);

  await torn.keyboard.type("typed-in-its-own-window");
  await expect(torn.getByText("typed-in-its-own-window")).toBeVisible();

  await returnButton(main).click();
  await expect.poll(() => countWindows(run)).toBe(1);
  await expect(main.getByText(AGENT_READY)).toBeVisible();
  await expect(main.getByText("typed-in-its-own-window")).toBeVisible();
  await expect(placeholder(main, agent.name)).toHaveCount(0);
  expect((await liveSessions(run.request, BENCH)).map(({ id }) => id)).toEqual([agent.sessionId]);
});

test("MBI-TC-013 MBI-TC-017 closing the window of a shell returns it, and closing that of its bench too stops nothing", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH, {
    components: { [COMPONENT]: { plugin: { id: "process" }, config: { command: "sleep 300" } } },
  });
  const run = await desktop.start();
  const { app, main, request } = run;
  await enableProcessPlugin(request);
  const start = await request.post(`/api${BENCH_PAGE}/start`, { data: {} });
  expect(start.status(), "precondition: POST start the bench").toBe(200);
  const readComponent = async () =>
    (await readBenches(request, BENCH.projectId))[0].components[COMPONENT];
  await expect.poll(async () => (await readComponent()).status).toBe("running");
  const { pid } = await readComponent();
  const agent = await startAgent(run);
  const shell = await startTerminal(run);
  await openTerminals(run);
  await sessionTab(main, shell.name).click();

  const torn = await tearOff(run, shell.name);
  const [popped] = await Promise.all([
    app.waitForEvent("window", { timeout: 10_000 }),
    main.getByRole("button", { name: "Pop out" }).click(),
  ]);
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
  const shell = await startTerminal(first);
  await openTerminals(first);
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

  await openTerminals(second);
  await expect(placeholder(second.main, shell.name)).toBeVisible();
  await returnButton(restored).click();
  await expect.poll(() => countWindows(second)).toBe(1);
  await expect(placeholder(second.main, shell.name)).toHaveCount(0);
  await expect(second.main.getByText(PROMPT)).toBeVisible();
});
