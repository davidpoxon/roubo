import fs from "node:fs";
import path from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  CLAUDE_PLUGIN_ID,
  consentAgent,
  CURSOR_PLUGIN_ID,
  enablePlugin,
  readBenchWorkspacePath,
  waitForAvailableAgents,
} from "../agent-plugins/_support/agent-env.js";
import { sessionTab, terminalTab } from "../agent-plugins/_support/agent-launch.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { destroyAllSessions, type BenchRef } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { test, type DesktopRun } from "./_support/desktop-app.js";
import { observeStep } from "./_support/split-panes.js";

// MBI-TC-029: a bench that waits comes up in the pile, and the user answers it there. The
// journey drives the built desktop app (./_support/desktop-app.ts), because the case says
// that the active window does not change, and only that app has windows of its own.
//
// The agents are the stub of the other agent journeys. The journey sends the event of a
// permission prompt to the address that the launch wrote in the hook settings of the bench.
//
// A failure names the step, what was expected and found there, and the slices that own it
// (the contract of FR-020, in ../component-plugins/_support/step-runner.ts).

const observe = makeObserve("MBI-TC-029");

// Two projects, whose waiting benches have the same number.
const PROJECT_A = "project-a";
const BENCH_A: BenchRef = { projectId: PROJECT_A, benchId: 1 };
const BENCH_B: BenchRef = { projectId: "project-b", benchId: 1 };
const CARD_A = `${PROJECT_A} Bench 1`;
/** Each fixture project has this display name. */
const CARD_B = "Roubo E2E Fixture Bench 1";

const AGENTS = [CLAUDE_PLUGIN_ID, CURSOR_PLUGIN_ID];

const PILE = {
  title:
    "NeedsResponsePile: pile every waiting bench across projects with the top card live, and label inferred entries",
};
const STEPS = {
  S001: {
    id: "S001",
    instruction: "With no bench waiting, open the main window",
    owners: [PILE],
  },
  S002: {
    id: "S002",
    instruction: "Make an agent in a bench of project A raise a permission prompt through its hook",
    owners: [PILE],
  },
  S003: {
    id: "S003",
    instruction: "Make an agent in a bench of project B start waiting",
    owners: [PILE],
  },
  S004: {
    id: "S004",
    instruction: "Answer the top card's prompt in its terminal",
    owners: [PILE],
  },
  S005: { id: "S005", instruction: "Answer that one too", owners: [PILE] },
} satisfies Record<string, JourneyStep>;

/** The issue of each bench. The journey does not look at it, but a bench must have one. */
const assignedIssue = {
  number: 1,
  integrationId: "github-com",
  externalId: "1",
  title: "Answer a waiting bench",
};

const benchPage = ({ projectId, benchId }: BenchRef) => `/projects/${projectId}/benches/${benchId}`;

/** Start the stub agent on the bench, and give its session and the name of its tab. */
async function startAgent(
  request: APIRequestContext,
  bench: BenchRef,
  agentPluginId = CLAUDE_PLUGIN_ID,
) {
  const res = await request.post(`/api${benchPage(bench)}/terminals`, {
    data: { agentPluginId },
  });
  expect(res.status(), "precondition: POST an agent session").toBe(201);
  const { sessionId, label } = (await res.json()) as { sessionId: string; label: string };
  // A tab leaves out the name of the bench, which comes after the dash.
  return { bench, sessionId, name: label.split(" - ")[0] };
}
type Agent = Awaited<ReturnType<typeof startAgent>>;

/** Send what the agent sends for a permission prompt, to the hook that its launch registered. */
async function askPermission(request: APIRequestContext, { bench, sessionId }: Agent) {
  const workspace = await readBenchWorkspacePath(request, bench.projectId, bench.benchId);
  const settings = JSON.parse(
    fs.readFileSync(path.join(workspace, ".claude", "settings.local.json"), "utf-8"),
  ) as { hooks: { Notification: { hooks: { url: string }[] }[] } };
  const res = await request.post(settings.hooks.Notification[0].hooks[0].url, {
    data: {
      session_id: sessionId,
      hook_event_name: "Notification",
      notification_type: "permission_prompt",
      message: "The agent needs your permission to run a command",
    },
  });
  if (!res.ok()) throw new Error(`The hook got ${res.status()}: ${await res.text()}`);
}

/** The text of the title bar of each card, from the top. The age changes, so it has a fixed text. */
const readPile = async (page: Page) =>
  (
    await page
      .getByRole("list", { name: "Benches that need a response" })
      .getByRole("listitem")
      .allTextContents()
  ).map((text) => text.replace(/ (\d+m )?\d+s$/, " <age>"));

/** Whether All Benches shows. The name of the section ends with the number of its benches. */
const isDashboard = (page: Page) =>
  page.getByRole("region", { name: "Roubo E2E Fixture 1", exact: true }).isVisible();

/** What the stub agent prints at its start, in the pane of its terminal. */
const readyLine = (area: Page | Locator, name: string) =>
  area.getByRole("group", { name, exact: true }).getByText("roubo-e2e-claude-stub ready");

// The reads below wait for no element, so that a card that never comes is reported as missing.

/** Whether the live bench of the top card is `card`, with the terminal of the agent active. */
const isLive = async (page: Page, card: string, { name }: Agent) =>
  (await readyLine(page.getByRole("region", { name: card }), name).isVisible()) &&
  (await sessionTab(page, name)
    .and(page.getByRole("tab", { selected: true }))
    .isVisible());

/** Whether the line under the title bar of the top card has the accent colour. */
const hasAccentRule = (page: Page) =>
  page
    .getByRole("listitem")
    .filter({ hasText: CARD_A })
    .evaluateAll((bars) => {
      const probe = document.documentElement.appendChild(document.createElement("i"));
      probe.style.color = "var(--color-accent)";
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return bars.some((bar) => {
        const { borderBottomColor, borderBottomWidth } = getComputedStyle(bar);
        return borderBottomColor === accent && borderBottomWidth !== "0px";
      });
    });

/** How the lower card comes in, and whether it is under the live bench of the top card. */
async function readLowerCard(page: Page) {
  const [bar] = await page
    .getByRole("listitem")
    .filter({ hasText: CARD_B })
    .evaluateAll((bars) =>
      bars.map((element) => ({
        motion: getComputedStyle(element).animationName,
        top: element.getBoundingClientRect().top,
      })),
    );
  const [bottom] = await page
    .getByRole("region", { name: CARD_A })
    .evaluateAll((live) => live.map((element) => element.getBoundingClientRect().bottom));
  return { motion: bar?.motion, isBeneath: bar?.top >= bottom };
}

/** Type an answer in the terminal of the top card, and see that each key of it arrived. */
async function answer(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "Terminal input" }).click();
  // The first key ends the wait. With a pause as of a person between the keys, a card that
  // leaves at that key takes the rest of the answer with it.
  await page.keyboard.type(text, { delay: 200 });
  await page.keyboard.press("Enter");
  await expect(page.getByText(text, { exact: true })).toBeVisible();
}

/**
 * From now on, note each call of the app that makes a window the active one. The result of
 * the call would depend on what else runs on the machine, because each program can take the
 * focus of the system.
 */
async function watchActivations({ app }: DesktopRun): Promise<() => Promise<string[]>> {
  const seen = await app.evaluateHandle(({ app: electron, BrowserWindow }) => {
    const calls: string[] = [];
    const watch = <K extends string>(target: Record<K, (options?: never) => void>, names: K[]) => {
      for (const name of names) {
        const call = target[name].bind(target);
        target[name] = (options) => {
          calls.push(name);
          call(options);
        };
      }
    };
    watch(electron, ["focus"]);
    electron.on("browser-window-created", () => calls.push("new window"));
    for (const win of BrowserWindow.getAllWindows()) {
      watch(win, ["focus", "show", "restore", "moveTop"]);
    }
    return calls;
  });
  return () => seen.jsonValue();
}

test.afterEach(async ({ desktop }) => {
  const request = desktop.run()?.request;
  if (!request) return;
  // Not a reset of the server: after one, the desktop app does not end when it quits.
  for (const bench of [BENCH_A, BENCH_B]) await destroyAllSessions(request, bench);
});

test("MBI-TC-029 a waiting bench comes up in the pile and is answered there, and then the next one", async ({
  desktop,
}) => {
  desktop.writeHome({
    id: BENCH_A.benchId,
    projectId: PROJECT_A,
    branch: "issue-1",
    assignedIssue,
  });
  const run = await desktop.start();
  const { main, origin, request } = run;
  await registerFixtureProject(request, {
    projectId: BENCH_B.projectId,
    seedBenches: [{ assignedIssue }],
  });
  for (const plugin of AGENTS) {
    await enablePlugin(request, plugin);
    await consentAgent(request, plugin);
  }
  await waitForAvailableAgents(request, AGENTS);
  // The bench of project A has one more agent, which works all the time. The stub of the
  // others is quiet, and the server infers a wait from 8 seconds of that.
  const working = await startAgent(request, BENCH_A, CURSOR_PLUGIN_ID);
  const agentA = await startAgent(request, BENCH_A);
  const agentB = await startAgent(request, BENCH_B);
  const titleA = `${CARD_A} ${agentA.name} · signalled <age>`;
  const titleB = `${CARD_B} ${agentB.name} · signalled <age>`;

  // What an agent prints ends its wait, so each one has to be ready before it asks.
  for (const { bench, name } of [agentB, agentA]) {
    await main.goto(origin + benchPage(bench));
    await terminalTab(main).click();
    await sessionTab(main, name).click();
    await expect(readyLine(main, name)).toBeVisible();
  }
  // The app keeps the tabs that the user chose, and the pile must not depend on them.
  await sessionTab(main, working.name).click();
  await main.getByRole("tab", { name: "Components" }).click();

  // The setting of the machine can turn the motion of the cards off.
  await main.emulateMedia({ reducedMotion: "no-preference" });

  const { S001, S002, S003, S004, S005 } = STEPS;
  await observeStep(observe, S001, "S001-O01", "The dashboard is shown and no pile is present", {
    act: () => main.goto(origin),
    read: async () => ({ dashboard: await isDashboard(main), pile: await readPile(main) }),
    wanted: { dashboard: true, pile: [] },
  });

  const focused = main.getByRole("navigation").getByRole("button", { name: /^All Benches/ });
  await focused.focus();
  const readActivations = await watchActivations(run);
  await observeStep(
    observe,
    S002,
    "S002-O01",
    "The main content area shows the pile with that bench as the top card, its waiting terminal active and the accent rule under the title bar",
    {
      act: () => askPermission(request, agentA),
      read: async () => ({
        dashboard: await isDashboard(main),
        pile: await readPile(main),
        live: await isLive(main, CARD_A, agentA),
        accentRule: await hasAccentRule(main),
      }),
      wanted: { dashboard: false, pile: [titleA], live: true, accentRule: true },
    },
  );
  await observeStep(
    observe,
    S002,
    "S002-O02",
    "Keyboard focus and the active window are unchanged",
    {
      act: () => Promise.resolve(),
      read: async () => ({
        focusKept: await focused.evaluateAll((elements) =>
          elements.includes(document.activeElement as HTMLElement),
        ),
        activations: await readActivations(),
      }),
      wanted: { focusKept: true, activations: [] },
    },
  );

  // A mark on the element shows whether the terminal of the top card is still the same one.
  const terminal = main.getByRole("textbox", { name: "Terminal input" });
  await terminal.evaluate((element) => element.setAttribute("data-journey", "top"));
  await observeStep(
    observe,
    S003,
    "S003-O01",
    "A second card slides in beneath the pile with a title bar naming project B, the bench, the terminal, signalled and the wait age",
    {
      act: () => askPermission(request, agentB),
      read: async () => ({
        pile: await readPile(main),
        lower: await readLowerCard(main),
      }),
      wanted: { pile: [titleA, titleB], lower: { motion: "slide-under", isBeneath: true } },
    },
  );
  await observeStep(observe, S003, "S003-O02", "The top card is unchanged", {
    act: () => Promise.resolve(),
    read: async () => ({
      live: await isLive(main, CARD_A, agentA),
      sameTerminal: await terminal.evaluateAll((elements) =>
        elements.some((element) => element.getAttribute("data-journey") === "top"),
      ),
    }),
    wanted: { live: true, sameTerminal: true },
  });

  await observeStep(
    observe,
    S004,
    "S004-O01",
    "The top card pops off and the project B card rises to the top",
    {
      act: () => answer(main, "yes"),
      read: async () => ({
        pile: await readPile(main),
        live: await isLive(main, CARD_B, agentB),
      }),
      wanted: { pile: [titleB], live: true },
    },
  );

  await observeStep(observe, S005, "S005-O01", "The pile is empty and the dashboard returns", {
    act: async () => {
      await answer(main, "no");
      // An answered card stays for 3 seconds after the last key, as the first one did. This
      // time the user goes on to something else, and then it leaves at once.
      await focused.focus();
    },
    read: async () => ({ dashboard: await isDashboard(main), pile: await readPile(main) }),
    wanted: { dashboard: true, pile: [] },
  });
});
