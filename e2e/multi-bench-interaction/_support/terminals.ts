// The terminals of a bench in the desktop app, and the windows that they are in.
import { expect, type Page } from "@playwright/test";
import {
  CLAUDE_PLUGIN_ID,
  consentAgent,
  enablePlugin,
  waitForAvailableAgents,
} from "../../agent-plugins/_support/agent-env.js";
import { terminalTab } from "../../agent-plugins/_support/agent-launch.js";
import { liveSessions, type BenchRef } from "../../e2e-flow/_support/benches.js";
import type { DesktopRun } from "./desktop-app.js";

/** What the stub agent prints when it takes input. */
export const AGENT_READY = "roubo-e2e-claude-stub ready";

export const benchPage = ({ projectId, benchId }: BenchRef) =>
  `/projects/${projectId}/benches/${benchId}`;

/** Start a shell on the bench, or the stub agent, and give the name of its tab. */
export async function startTerminal(
  { request }: DesktopRun,
  bench: BenchRef,
  data: { agentPluginId?: string } = {},
) {
  const res = await request.post(`/api${benchPage(bench)}/terminals`, { data });
  expect(res.status(), "precondition: POST a terminal session").toBe(201);
  const { sessionId } = (await res.json()) as { sessionId: string };
  const session = (await liveSessions(request, bench)).find(({ id }) => id === sessionId);
  // A tab leaves out the name of the bench, which comes after the dash.
  return { sessionId, name: session?.label.split(" - ")[0] ?? "" };
}

export async function startAgent(run: DesktopRun, bench: BenchRef) {
  await enablePlugin(run.request, CLAUDE_PLUGIN_ID);
  await consentAgent(run.request, CLAUDE_PLUGIN_ID);
  await waitForAvailableAgents(run.request, [CLAUDE_PLUGIN_ID]);
  return startTerminal(run, bench, { agentPluginId: CLAUDE_PLUGIN_ID });
}

/** Show the terminals of the bench in the main window. */
export async function openTerminals({ main, origin }: DesktopRun, bench: BenchRef): Promise<void> {
  await main.goto(origin + benchPage(bench));
  await terminalTab(main).click();
}

/** The page of the window that `act` opens. */
export async function openedBy({ app }: DesktopRun, act: () => Promise<unknown>): Promise<Page> {
  // The limit is below the one of a test, so that the failure says what is missing.
  const [page] = await Promise.all([app.waitForEvent("window", { timeout: 10_000 }), act()]);
  return page;
}

/** The page of the window that `act` tears a terminal off into, when its terminal takes keys. */
export async function tornOffBy(run: DesktopRun, act: () => Promise<unknown>): Promise<Page> {
  const torn = await openedBy(run, act);
  await expect(terminalInput(torn)).toBeFocused();
  return torn;
}

export const countWindows = ({ app }: DesktopRun) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

export const terminalInput = (page: Page) => page.getByRole("textbox", { name: "Terminal input" });
export const placeholder = (page: Page, name: string) =>
  page.getByText(`${name} is in its own window`);
export const returnButton = (page: Page) => page.getByRole("button", { name: "Return" });
