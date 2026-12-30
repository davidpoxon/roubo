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

/** What the stub agent of `CLAUDE_PLUGIN_ID` prints when it takes input. */
export const AGENT_READY = "roubo-e2e-claude-stub ready";

export const benchPage = ({ projectId, benchId }: BenchRef) =>
  `/projects/${projectId}/benches/${benchId}`;

/** Start a shell on the bench, or a stub agent, and give the name of its tab. */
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
  return { bench, sessionId, name: session?.label.split(" - ")[0] ?? "" };
}

export async function startAgent(
  run: DesktopRun,
  bench: BenchRef,
  agentPluginId = CLAUDE_PLUGIN_ID,
) {
  await enablePlugin(run.request, agentPluginId);
  await consentAgent(run.request, agentPluginId);
  await waitForAvailableAgents(run.request, [agentPluginId]);
  return startTerminal(run, bench, { agentPluginId });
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

/**
 * From now on, note each step of the app that makes a window the active one, with the title of
 * that window. The result of the step would depend on what else runs on the machine: each
 * program can take the focus of the system, and an app in the background gets no focus event.
 */
export async function watchActivations({ app }: DesktopRun) {
  const seen = await app.evaluateHandle(({ app: electron, BrowserWindow }) => {
    type Win = InstanceType<typeof BrowserWindow>;
    const steps: { step: string; win?: Win; activates: boolean }[] = [];
    const watch = <K extends string>(
      target: Record<K, (options?: never) => void>,
      names: K[],
      win?: Win,
    ) => {
      for (const step of names) {
        const call = target[step].bind(target);
        target[step] = (options) => {
          steps.push({ step, win, activates: true });
          call(options);
        };
      }
    };
    const watchWindow = (win: Win) => watch(win, ["focus", "show", "restore", "moveTop"], win);
    watch(electron, ["focus"]);
    BrowserWindow.getAllWindows().forEach(watchWindow);
    electron.on("browser-window-created", (_event, win) => {
      watchWindow(win);
      // The constructor sends this event, and then shows the window as the active one, unless
      // the app asks for a hidden window. It can show that one later, also as not active.
      const created = { step: "new window", win, activates: true };
      steps.push(created);
      process.nextTick(() => (created.activates &&= win.isVisible()));
      const showInactive = win.showInactive.bind(win);
      win.showInactive = () => {
        if (!win.isVisible()) created.activates = false;
        showInactive();
      };
    });
    return steps;
  });
  return () =>
    seen.evaluate((steps) =>
      steps
        .filter(({ activates }) => activates)
        .map(({ step, win }) => ({ step, window: win?.getTitle() })),
    );
}

export const countWindows = ({ app }: DesktopRun) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

export const terminalInput = (page: Page) => page.getByRole("textbox", { name: "Terminal input" });
export const placeholder = (page: Page, name: string) =>
  page.getByText(`${name} is in its own window`);
export const returnButton = (page: Page) => page.getByRole("button", { name: "Return" });
