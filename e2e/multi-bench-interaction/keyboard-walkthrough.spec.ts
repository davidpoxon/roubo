import { expect, type Locator, type Page } from "@playwright/test";
import { sessionTab, terminalTab } from "../agent-plugins/_support/agent-launch.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import type { BenchRef } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { PROMPT, test } from "./_support/desktop-app.js";
import {
  observeStep,
  paneMenu,
  readPanes,
  readSeparators,
  shellNames,
  SPLITS,
} from "./_support/split-panes.js";
import {
  AGENT_READY,
  countWindows,
  openedBy,
  openTerminals,
  placeholder,
  returnButton,
  startAgent,
  terminalInput,
  tornOffBy,
} from "./_support/terminals.js";

// MBI-TC-042: the five primary tasks with the keyboard only. The journey drives the built
// desktop app (./_support/desktop-app.ts), because only that app has windows of its own. Each
// window gets its own keys, so the journey does not show how the system goes from one window
// to another.
//
// A terminal takes the Tab key for its program, and Ctrl+Shift+G leaves it.
//
// A failure names the step, what was expected and found there, and the slices that own it
// (the contract of FR-020, in ../component-plugins/_support/step-runner.ts).

const observe = makeObserve("MBI-TC-042");

const FIXTURE = "keyboard-fixture";
/** The benches in the order in which they begin to wait, so the pile has them in this order. */
const [NEXT, ANSWERED, LAST]: BenchRef[] = [
  { projectId: FIXTURE, benchId: 1 },
  { projectId: "keyboard", benchId: 1 },
  { projectId: FIXTURE, benchId: 2 },
];
const CARDS = {
  next: "Roubo E2E Fixture Bench 1",
  answered: "keyboard Bench 1",
  last: "Roubo E2E Fixture Bench 2",
};

const PILE = {
  title:
    "NeedsResponsePile: pile every waiting bench across projects with the top card live, and label inferred entries",
};
const STEPS = {
  S001: {
    id: "S001",
    instruction: "Using only the keyboard, raise a lower card and answer its prompt",
    owners: [PILE],
  },
  S002: {
    id: "S002",
    instruction: "Pop the next top card's bench out with the keyboard",
    owners: [PILE, { title: "Pop a bench out into its own window" }],
  },
  S003: {
    id: "S003",
    instruction: "In the popped window, split the terminal and resize with arrow keys",
    owners: [{ title: "Move a terminal tab into a split pane and back to a tab" }, SPLITS],
  },
  S004: {
    id: "S004",
    instruction: "Tear the terminal off and return it",
    owners: [{ title: "Tear a terminal off into its own window and return it" }],
  },
  S005: {
    id: "S005",
    instruction: "Press Show benches and then the sidebar badge",
    owners: [{ title: "Show benches toggle and sidebar count badge" }],
  },
} satisfies Record<string, JourneyStep>;

/** The issue of a bench. The journey does not look at it, but a bench must have one. */
const assignedIssue = {
  number: 1,
  integrationId: "github-com",
  externalId: "1",
  title: "Work with the keyboard only",
};

const hasFocus = (target: Locator) =>
  target.evaluateAll((elements) => elements.some((element) => element === document.activeElement));

/** Press `key` until `target` has the focus, as a user with no pointer does. */
async function pressUntil(page: Page, key: string, target: Locator): Promise<void> {
  for (let presses = 0; presses < 40; presses++) {
    await page.keyboard.press(key);
    if (await hasFocus(target)) return;
    if (await hasFocus(terminalInput(page))) {
      throw new Error(`${key} goes into a terminal before ${target}`);
    }
  }
  throw new Error(`${key} does not reach ${target}`);
}

/** Go from the terminal with the focus to its tab, as the strip of the terminal says. */
async function leaveTerminal(page: Page, name: string): Promise<void> {
  await expect(terminalInput(page).and(page.locator(":focus"))).toBeVisible();
  await page.keyboard.press("Control+Shift+G");
  await expect(sessionTab(page, name)).toBeFocused();
}

/** Choose an action in the menu of a pane, which comes after the control with the focus. */
async function chooseByKey(page: Page, pane: string, action: string): Promise<void> {
  const { button, item } = paneMenu(page, pane, action);
  await pressUntil(page, "Tab", button);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").and(page.locator(":focus"))).toBeVisible();
  await pressUntil(page, "ArrowDown", item);
  await page.keyboard.press("Enter");
}

const titleBar = (page: Page, card: string) =>
  page
    .getByRole("list", { name: "Benches that need a response" })
    .getByRole("button", { name: new RegExp(`^${card}`) });

/** The live bench of the top card, and whether the pile still has a card of `other`. */
const readPile = async (page: Page, top: string, other: string) => ({
  top: await page.getByRole("region", { name: top }).isVisible(),
  other: await titleBar(page, other).isVisible(),
});

test("MBI-TC-042 the keyboard alone answers a card, pops a bench out, splits it, tears a terminal off and hides the pile", async ({
  desktop,
}) => {
  desktop.writeHome({
    id: ANSWERED.benchId,
    projectId: ANSWERED.projectId,
    branch: "issue-1",
    assignedIssue,
  });
  const run = await desktop.start();
  const { main, origin, request } = run;
  await registerFixtureProject(request, {
    projectId: FIXTURE,
    seedBenches: [{ assignedIssue }, { assignedIssue: { ...assignedIssue, number: 2 } }],
  });
  const agents = [];
  for (const bench of [NEXT, ANSWERED, LAST]) {
    const agent = await startAgent(run, bench);
    // What an agent prints ends its wait, so each one has to be ready before it asks.
    await openTerminals(run, bench);
    await expect(main.getByText(AGENT_READY)).toBeVisible();
    agents.push(agent);
  }
  // A page with the bench would dismiss its wait.
  await main.goto(`${origin}/settings`);
  for (const { sessionId } of agents) {
    const res = await request.post("/api/hooks/claude-notification", {
      data: { session_id: sessionId, notification_type: "permission_prompt" },
    });
    expect(res.status(), "precondition: POST the hook of the agent").toBe(200);
  }
  const [next, answered] = agents;
  await main.goto(origin);
  await expect(titleBar(main, CARDS.last)).toBeVisible();

  const { S001, S002, S003, S004, S005 } = STEPS;
  await observeStep(observe, S001, "S001-O01", "The card pops off", {
    act: async () => {
      await pressUntil(main, "Tab", titleBar(main, CARDS.answered));
      await main.keyboard.press("Enter");
      // The terminal drops a key that comes before its socket is open. Its output comes through
      // that socket.
      const card = main.getByRole("region", { name: CARDS.answered });
      await expect(card.getByText(AGENT_READY)).toBeVisible();
      await expect(terminalInput(main)).toBeFocused();
      await main.keyboard.type("yes");
      await main.keyboard.press("Enter");
      await expect(main.getByText("yes", { exact: true })).toBeVisible();
      // An answered card stays while the user types in it, and leaves with the focus.
      await leaveTerminal(main, answered.name);
      await pressUntil(main, "Shift+Tab", titleBar(main, CARDS.next));
    },
    read: () => readPile(main, CARDS.next, CARDS.answered),
    wanted: { top: true, other: false },
  });

  let popped = main;
  // Not the window with the focus of the system now: another program can take that at any time.
  const focusedWindows = await run.app.evaluateHandle(({ app }) => {
    const windows: { getTitle: () => string }[] = [];
    app.on("browser-window-focus", (_event, win) => windows.push(win));
    return windows;
  });
  const readFocused = () => focusedWindows.evaluate((windows) => windows.at(-1)?.getTitle());
  await observeStep(observe, S002, "S002-O01", "A popped window opens and receives focus", {
    act: async () => {
      await pressUntil(main, "Tab", main.getByRole("button", { name: "Pop out" }));
      popped = await openedBy(run, () => main.keyboard.press("Enter"));
    },
    read: async () => ({ windows: await countWindows(run), focused: await readFocused() }),
    wanted: { windows: 2, focused: "Bench 1 (Roubo E2E Fixture)" },
  });

  let shell = "";
  await observeStep(observe, S003, "S003-O01", "The split and resize apply", {
    act: async () => {
      const firstTab = popped.getByRole("tab", { name: "Components" });
      await expect(firstTab).toBeVisible();
      await pressUntil(popped, "Tab", firstTab);
      await pressUntil(popped, "ArrowRight", terminalTab(popped));
      await expect(popped.getByText(AGENT_READY)).toBeVisible();
      await chooseByKey(popped, next.name, "Split right");
      await expect.poll(() => shellNames(request, NEXT)).toHaveLength(1);
      [shell] = await shellNames(request, NEXT);
      await expect(popped.getByText(PROMPT)).toBeVisible();
      await leaveTerminal(popped, shell);
      await pressUntil(popped, "Tab", popped.getByRole("separator", { name: "Resize panes" }));
      await popped.keyboard.press("Shift+ArrowRight");
    },
    read: async () => ({
      panes: await readPanes(popped, [next.name, shell]),
      separators: await readSeparators(popped),
    }),
    wanted: {
      panes: [
        { left: 0, top: 0, width: 60, height: 100 },
        { left: 60, top: 0, width: 40, height: 100 },
      ],
      separators: [{ orientation: "vertical", valuenow: "60", focused: true }],
    },
  });

  let torn = popped;
  const readTorn = async () => ({
    windows: await countWindows(run),
    placeholder: await placeholder(popped, shell).isVisible(),
    terminal: await popped.getByRole("group", { name: shell }).getByText(PROMPT).isVisible(),
  });
  await observeStep(observe, S004, "S004-O01", "The placeholder appears", {
    act: async () => {
      torn = await tornOffBy(run, () => chooseByKey(popped, shell, "Tear off"));
    },
    read: readTorn,
    wanted: { windows: 3, placeholder: true, terminal: false },
  });
  await observeStep(observe, S004, "S004-O02", "The terminal returns", {
    act: async () => {
      // Return is the one control of this window outside its terminal.
      await torn.keyboard.press("Control+Shift+G");
      await expect(returnButton(torn)).toBeFocused();
      await torn.keyboard.press("Enter");
    },
    read: readTorn,
    wanted: { windows: 2, placeholder: false, terminal: true },
  });

  const badge = main.getByRole("navigation").getByRole("button", { name: /^Needs a response/ });
  const readMain = async () => ({
    dashboard: await main.getByRole("region", { name: /^Roubo E2E Fixture \d+$/ }).isVisible(),
    pile: (await readPile(main, CARDS.last, CARDS.last)).top,
  });
  await observeStep(observe, S005, "S005-O01", "The dashboard shows", {
    act: async () => {
      // Pop out was in the card that is gone, and Show benches comes before all cards.
      await pressUntil(main, "Shift+Tab", main.getByRole("button", { name: "Show benches" }));
      await main.keyboard.press("Enter");
      await expect(badge).toBeFocused();
    },
    read: readMain,
    wanted: { dashboard: true, pile: false },
  });
  await observeStep(observe, S005, "S005-O02", "The pile returns", {
    act: () => main.keyboard.press("Enter"),
    read: readMain,
    wanted: { dashboard: false, pile: true },
  });
});
