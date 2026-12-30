import { expect, type APIRequestContext, type Page } from "@playwright/test";
import {
  CLAUDE_PLUGIN_ID,
  consentAgent,
  enablePlugin,
  waitForAvailableAgents,
} from "../agent-plugins/_support/agent-env.js";
import { sessionTab, terminalTab } from "../agent-plugins/_support/agent-launch.js";
import { formatDivergence, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { destroyAllSessions, liveSessions, readBenches } from "../e2e-flow/_support/benches.js";
import { enableProcessPlugin } from "../hot-reload/_support/input-changes.js";
import { PROMPT, test } from "./_support/desktop-app.js";

// MBI-TC-001: pop a bench out into its own window, and close that window without
// stopping anything. The journey drives the built desktop app, because only its main
// process opens a window (./_support/desktop-app.ts). It does not use the server that
// Playwright starts for the worker.
//
// The agent is the stub of the other agent journeys, and the component is a `sleep`.
//
// Each expectation of the case is one `observe`. A failure names the step, what was
// expected and found there, and the slice that owns it (the contract of FR-020, in
// ../component-plugins/_support/step-runner.ts).

const BENCH = { projectId: "roubo", benchId: 1 };
const BENCH_PAGE = `/projects/${BENCH.projectId}/benches/${BENCH.benchId}`;
const BENCH_NAME = `Bench ${BENCH.benchId} (${BENCH.projectId})`;
const BRANCH = "issue-1421";
const COMPONENT = "web";
const TOOL = "Web App";
const PORT = 41_421;
const HOME_BENCH = {
  id: BENCH.benchId,
  projectId: BENCH.projectId,
  branch: BRANCH,
  ports: { [COMPONENT]: PORT },
  assignedIssue: {
    number: 1421,
    integrationId: "github-com",
    externalId: "1421",
    title: "Work in more than one bench",
  },
};
const CONFIG = {
  components: { [COMPONENT]: { plugin: { id: "process" }, config: { command: "sleep 300" } } },
  ports: { [COMPONENT]: { base: PORT } },
  tools: [{ name: TOOL, icon: "globe", type: "browser", url: `http://127.0.0.1:${PORT}` }],
};

const OWNERS = [{ title: "Pop a bench out into its own window" }];
const STEPS = {
  S001: {
    id: "S001",
    instruction: "Open bench roubo #1421 in the main window and press Pop out",
    owners: OWNERS,
  },
  S002: {
    id: "S002",
    instruction: "Type a command into the popped window's active terminal",
    owners: OWNERS,
  },
  S003: { id: "S003", instruction: "Close the popped window", owners: OWNERS },
} satisfies Record<string, JourneyStep>;

const KEEPS_RUNNING = "Every session, component and agent of the bench keeps running";

/** Take a step and check one expectation of it. What fails there is reported with its step. */
async function observe<T>(
  step: JourneyStep,
  id: string,
  expected: string,
  check: () => Promise<T>,
): Promise<T> {
  try {
    return await check();
  } catch (error) {
    const actual = error instanceof Error ? error.message : String(error);
    throw new Error(formatDivergence("MBI-TC-001", step, id, expected, actual), { cause: error });
  }
}

/** Start a session on the bench: the one of an agent, or a plain terminal. */
async function startSession(request: APIRequestContext, data: object): Promise<string> {
  const res = await request.post(`/api${BENCH_PAGE}/terminals`, { data });
  expect(res.status(), "precondition: POST a terminal session").toBe(201);
  return ((await res.json()) as { sessionId: string }).sessionId;
}

const readComponent = async (request: APIRequestContext) =>
  (await readBenches(request, BENCH.projectId))[0].components[COMPONENT];

/** Run a command in the terminal that the window shows, and wait for its output. */
async function runCommand(page: Page, word: string): Promise<void> {
  await expect(page.getByText(PROMPT).last()).toBeVisible();
  await page.getByRole("textbox", { name: "Terminal input" }).focus();
  // `%s` keeps the text of the command from matching.
  await page.keyboard.type(`printf '${word}%s\\n' -output`);
  await page.keyboard.press("Enter");
  await expect(page.getByText(`${word}-output`, { exact: true })).toBeVisible();
}

test.afterEach(async ({ desktop }) => {
  const request = desktop.run()?.request;
  if (!request) return;
  // A component outlives the app, and on Linux it then holds the output of the app open.
  await destroyAllSessions(request, BENCH);
  await request.post(`/api${BENCH_PAGE}/stop`, { data: {} });
});

test("MBI-TC-001 a bench pops out into its own window, and closing it stops nothing", async ({
  desktop,
}) => {
  desktop.writeHome(HOME_BENCH, CONFIG);
  const { app, main, origin, request: api } = await desktop.start();

  // Precondition: a bench with one running agent session. It also has a component that
  // runs, and a terminal for the command.
  await enableProcessPlugin(api);
  await enablePlugin(api, CLAUDE_PLUGIN_ID);
  await consentAgent(api, CLAUDE_PLUGIN_ID);
  await waitForAvailableAgents(api, [CLAUDE_PLUGIN_ID]);
  const start = await api.post(`/api${BENCH_PAGE}/start`, { data: {} });
  expect(start.status(), "precondition: POST start the bench").toBe(200);
  await expect.poll(async () => (await readComponent(api)).status).toBe("running");
  const agentId = await startSession(api, { agentPluginId: CLAUDE_PLUGIN_ID });
  const terminalId = await startSession(api, {});
  const before = await liveSessions(api, BENCH);
  expect(before.map(({ id }) => id).sort()).toEqual([agentId, terminalId].sort());
  const { pid } = await readComponent(api);
  const expectAllRunning = async () => {
    const now = await liveSessions(api, BENCH);
    expect(now.map(({ id }) => id).sort()).toEqual([agentId, terminalId].sort());
    expect(await readComponent(api)).toMatchObject({ status: "running", pid });
  };
  const countWindows = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  // A tab leaves out the name of the bench, which comes after the dash.
  const labelOf = (session: string) =>
    before.find(({ id }) => id === session)?.label.split(" - ")[0] ?? "";
  const [agentLabel, terminalLabel] = [labelOf(agentId), labelOf(terminalId)];

  const { S001, S002, S003 } = STEPS;
  const { popped, poppedWindow } = await observe(
    S001,
    "S001-O01",
    "A second OS window opens at the bench route titled with the bench name",
    async () => {
      await main.goto(origin + BENCH_PAGE);
      // The limit is below the one of the test, so that the failure says what is missing.
      const [popped] = await Promise.all([
        app.waitForEvent("window", { timeout: 10_000 }),
        main.getByRole("button", { name: "Pop out" }).click(),
      ]);
      const poppedWindow = await app.browserWindow(popped);
      await expect(popped).toHaveURL(origin + BENCH_PAGE);
      await expect.poll(() => poppedWindow.evaluate((win) => win.getTitle())).toBe(BENCH_NAME);
      expect(await poppedWindow.evaluate((win) => win.isVisible())).toBe(true);
      expect(await countWindows()).toBe(2);
      return { popped, poppedWindow };
    },
  );
  await observe(
    S001,
    "S001-O02",
    "The new window shows terminal tabs, components and tools and no project sidebar",
    async () => {
      await popped.getByRole("tab", { name: "Components" }).click();
      await expect(
        popped.getByRole("tabpanel").getByText(COMPONENT, { exact: true }),
      ).toBeVisible();
      await expect(popped.getByRole("button", { name: TOOL })).toBeVisible();
      await terminalTab(popped).click();
      await expect(sessionTab(popped, agentLabel)).toBeVisible();
      await expect(sessionTab(popped, terminalLabel)).toBeVisible();
      // The main window shows that this finds the sidebar.
      await expect(main.getByRole("navigation")).toBeVisible();
      await expect(popped.getByRole("navigation")).toHaveCount(0);
    },
  );

  // The main window shows another page, so it reads the output only after the close.
  await main.goto(`${origin}/settings`);
  await observe(
    S002,
    "S002-O01",
    "The command runs and its output appears in that terminal",
    async () => {
      await sessionTab(popped, terminalLabel).click();
      await runCommand(popped, "popped");
    },
  );
  // Not in the case: the key that leaves a terminal also works in a window of its own.
  await observe(
    S002,
    "S002-O02",
    "The keyboard goes from the terminal to its tab, and on from there",
    async () => {
      await expect(popped.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
      await popped.keyboard.press("Control+Shift+G");
      await expect(sessionTab(popped, terminalLabel)).toBeFocused();
      await popped.keyboard.press("Tab");
      await expect(popped.getByRole("button", { name: `Close ${terminalLabel}` })).toBeFocused();
    },
  );

  await observe(S003, "S003-O01", KEEPS_RUNNING, async () => {
    await poppedWindow.evaluate((win) => win.close());
    await expect.poll(countWindows).toBe(1);
    await expectAllRunning();
  });
  await observe(
    S003,
    "S003-O02",
    "The main window's sidebar still lists the bench and opening it shows the same sessions with scrollback intact",
    async () => {
      await main.getByRole("navigation").getByRole("button", { name: BRANCH }).click();
      await expect(main).toHaveURL(origin + BENCH_PAGE);
      await terminalTab(main).click();
      await sessionTab(main, agentLabel).click();
      await expect(main.getByText("roubo-e2e-claude-stub ready")).toBeVisible();
      await sessionTab(main, terminalLabel).click();
      await expect(main.getByText("popped-output", { exact: true })).toBeVisible();
    },
  );
  // A stop that comes some time after the close shows here.
  await observe(S003, "S003-O01", KEEPS_RUNNING, async () => {
    // The shell still answers.
    await runCommand(main, "main");
    await expectAllRunning();
  });
});
