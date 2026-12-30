import { expect, test, type Page } from "@playwright/test";
import { openTerminalTab } from "../agent-plugins/_support/agent-launch.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { destroyAllSessions } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject, resetWithScenario } from "../e2e-flow/_support/scenario.js";
import { openTerminalSockets } from "../e2e-flow/_support/terminal-sockets.js";
import {
  choose,
  observeStep,
  readPanes,
  readSeparators,
  SAVED,
  SETTLE_MS,
  shellNames,
  SPLITS,
} from "./_support/split-panes.js";

// MBI-TC-021: split a terminal, resize the panes by keyboard, and find the layout again
// after a reload. The journey drives the built app in a browser, with real shells. The
// title of the case says four ways, and its steps give three panes: the steps count.
//
// A browser keeps the layout in localStorage. The desktop app keeps it in a file of its
// main process, which split-layout-relaunch.spec.ts reaches.
//
// A failure names the step, what was expected and found there, and the slices that own it
// (the contract of FR-020, in ../component-plugins/_support/step-runner.ts).

const observe = makeObserve("MBI-TC-021");

const BENCH = { projectId: "split-layout", benchId: 1 };

const STEPS = {
  S001: {
    id: "S001",
    instruction: "Open a bench's terminal tab and choose Split right on the active pane",
    owners: [SPLITS, SAVED],
  },
  S002: {
    id: "S002",
    instruction: "Choose Split down on the new pane",
    owners: [SPLITS, SAVED],
  },
  S003: {
    id: "S003",
    instruction: "Tab to the vertical separator and press Shift plus Right arrow",
    owners: [SPLITS, SAVED],
  },
  S004: { id: "S004", instruction: "Reload the bench view", owners: [SAVED] },
} satisfies Record<string, JourneyStep>;

// A control that is missing then fails its step, and not the whole test at its time limit.
test.use({ actionTimeout: SETTLE_MS });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, "split-layout", "2026-01-01T00:00:00.000Z");
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "Split a terminal",
        },
      },
    ],
  });
});

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

/** The name of the pane whose terminal has the focus. */
const focusedPane = (page: Page) =>
  page.evaluate(
    () => document.activeElement?.closest('[role="group"]')?.getAttribute("aria-label") ?? null,
  );

test("MBI-TC-021 a terminal splits into panes that resize by keyboard and come back after a reload", async ({
  page,
  request,
}) => {
  const openSockets = await openTerminalSockets(page);
  const { S001, S002, S003, S004 } = STEPS;

  await observeStep(
    observe,
    S001,
    "S001-O01",
    "A new pane with a new shell session opens to the right and takes focus",
    {
      act: async () => {
        await openTerminalTab(page, BENCH);
        await page.getByRole("button", { name: "New Terminal", exact: true }).click();
        await expect.poll(() => openSockets.length).toBe(1);
        await choose(page, (await shellNames(request, BENCH))[0], "Split right");
      },
      read: async () => {
        const names = await shellNames(request, BENCH);
        return {
          panes: await readPanes(page, names),
          focusedPane: names.indexOf((await focusedPane(page)) ?? "") + 1,
        };
      },
      wanted: {
        panes: [
          { left: 0, top: 0, width: 50, height: 100 },
          { left: 50, top: 0, width: 50, height: 100 },
        ],
        focusedPane: 2,
      },
    },
  );
  // Not in the case: the focus is of use only when the shell behind it runs.
  await observeStep(
    observe,
    S001,
    "S001-O02",
    "What the user types runs in the shell of the new pane",
    {
      act: async () => {
        await expect.poll(() => openSockets.length).toBe(2);
        // `%s` keeps the text of the command from matching.
        await page.keyboard.type("printf 'new-pane%s\\n' -output");
        await page.keyboard.press("Enter");
      },
      read: async () => {
        const panes = await shellNames(request, BENCH);
        return Promise.all(
          panes.map((name) =>
            page
              .getByRole("group", { name, exact: true })
              .getByText("new-pane-output", { exact: true })
              .count(),
          ),
        );
      },
      wanted: [0, 1],
    },
  );

  const readLayout = async () => ({
    panes: await readPanes(page, await shellNames(request, BENCH)),
    separators: await readSeparators(page),
  });
  const vertical = { orientation: "vertical", valuenow: "50", focused: false };
  const horizontal = { orientation: "horizontal", valuenow: "50", focused: false };

  await observeStep(observe, S002, "S002-O01", "The right pane divides vertically into two", {
    act: async () => choose(page, (await shellNames(request, BENCH))[1], "Split down"),
    read: readLayout,
    wanted: {
      panes: [
        { left: 0, top: 0, width: 50, height: 100 },
        { left: 50, top: 0, width: 50, height: 50 },
        { left: 50, top: 50, width: 50, height: 50 },
      ],
      separators: [vertical, horizontal],
    },
  });

  // Not in the case: the only way out of a terminal is a key, so the page names it, in the
  // pane in use only.
  await observeStep(
    observe,
    S002,
    "S002-O02",
    "The pane with the focus says which key leaves its terminal",
    {
      act: async () => {
        await expect.poll(() => openSockets.length).toBe(3);
      },
      read: async () => {
        const panes = await shellNames(request, BENCH);
        return Promise.all(
          panes.map((name) =>
            page
              .getByRole("group", { name, exact: true })
              .getByText("Ctrl+Shift+G to leave")
              .isVisible(),
          ),
        );
      },
      wanted: [false, false, true],
    },
  );

  // The case has one observation for this step, which is S003-O01 below. The focus is in the
  // terminal of the new pane, which keeps the Tab key for its program. So the user leaves it
  // first, and comes to its tab.
  await observeStep(
    observe,
    S003,
    "S003-O02",
    "The keyboard goes from the terminal to its tab, and on to the vertical separator",
    {
      act: async () => {
        const third = (await shellNames(request, BENCH))[2];
        await page.keyboard.press("Control+Shift+G");
        await expect(page.getByRole("tab", { name: third })).toBeFocused();
        // The Close button of the tab, the buttons of the tab bar and the first pane menu
        // come before the separator.
        for (let stops = 0; stops < 12; stops++) {
          await page.keyboard.press("Tab");
          if ((await readSeparators(page))[0]?.focused) break;
        }
      },
      read: () => readSeparators(page),
      wanted: [{ ...vertical, focused: true }, horizontal],
    },
  );
  const resized = {
    panes: [
      { left: 0, top: 0, width: 60, height: 100 },
      { left: 60, top: 0, width: 40, height: 50 },
      { left: 60, top: 50, width: 40, height: 50 },
    ],
    separators: [{ ...vertical, valuenow: "60" }, horizontal],
  };
  await observeStep(
    observe,
    S003,
    "S003-O01",
    "The left pane grows by 10 percent and aria-valuenow updates",
    {
      act: () => page.keyboard.press("Shift+ArrowRight"),
      read: readLayout,
      wanted: { ...resized, separators: [{ ...resized.separators[0], focused: true }, horizontal] },
    },
  );

  await observeStep(
    observe,
    S004,
    "S004-O01",
    "The three-pane layout and the separator positions are restored",
    {
      // The layout must still be there when each terminal is connected again.
      act: async () => {
        await expect.poll(() => openSockets.length).toBe(3);
        await page.reload();
        await expect.poll(() => openSockets.length).toBe(6);
      },
      read: readLayout,
      wanted: resized,
    },
  );
});
