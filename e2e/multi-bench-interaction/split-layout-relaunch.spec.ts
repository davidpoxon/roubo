import { expect, type Page } from "@playwright/test";
import { terminalTab } from "../agent-plugins/_support/agent-launch.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { PROMPT, test } from "./_support/desktop-app.js";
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

// MBI-FR-018 and MBI-NFR-003: the desktop app finds the split of a bench again after a
// reload, and after a quit and a relaunch. The page gives the layout to the main process
// through the preload script, and the main process keeps it in a file. The journey starts the
// built app two times on one home, so a break between any two of these parts fails here. The
// split in a browser, which has no such file, is MBI-TC-021 (split-layout-journey.spec.ts).

const observe = makeObserve("MBI-FR-018");

const BENCH = { projectId: "split-layout", benchId: 1 };
const BENCH_PAGE = `/projects/${BENCH.projectId}/benches/${BENCH.benchId}`;

const STEPS = {
  S001: {
    id: "S001",
    instruction: "Split a terminal right, split the new pane down, and resize both splits",
    owners: [SPLITS, SAVED],
  },
  S002: { id: "S002", instruction: "Reload the window", owners: [SAVED] },
  S003: { id: "S003", instruction: "Quit Roubo and start it again", owners: [SAVED] },
} satisfies Record<string, JourneyStep>;

const vertical = { orientation: "vertical", valuenow: "60", focused: false };
const horizontal = { orientation: "horizontal", valuenow: "40", focused: false };
const RESIZED = {
  panes: [
    { left: 0, top: 0, width: 60, height: 100 },
    { left: 60, top: 0, width: 40, height: 40 },
    { left: 60, top: 40, width: 40, height: 60 },
  ],
  separators: [vertical, horizontal],
  prompts: [true, true, true],
};

async function openTerminals(page: Page, origin: string): Promise<void> {
  await page.goto(origin + BENCH_PAGE);
  await terminalTab(page).click();
}

const promptIn = (page: Page, name: string) =>
  page.getByRole("group", { name, exact: true }).getByText(PROMPT).first();

/** The layout, and if the terminal of each pane shows what its shell wrote. */
const readLayout = async (page: Page, names: string[]) => ({
  panes: await readPanes(page, names),
  separators: await readSeparators(page),
  prompts: await Promise.all(names.map((name) => promptIn(page, name).isVisible())),
});

test("the desktop app finds the panes and their sizes again after a reload and after a relaunch", async ({
  desktop,
}) => {
  desktop.writeHome({
    id: BENCH.benchId,
    projectId: BENCH.projectId,
    branch: "issue-1",
    assignedIssue: {
      number: 1,
      integrationId: "github-com",
      externalId: "1",
      title: "Split a terminal",
    },
  });
  const first = await desktop.start();
  const { main, request } = first;
  main.setDefaultTimeout(SETTLE_MS);
  const { S001, S002, S003 } = STEPS;
  let names: string[] = [];

  /** Wait for the next shell, and give the name of its pane. */
  const nextPane = async (count: number) => {
    await expect
      .poll(async () => (names = await shellNames(request, BENCH)).length, { timeout: SETTLE_MS })
      .toBe(count);
    await promptIn(main, names[count - 1]).waitFor();
    return names[count - 1];
  };
  await observeStep(observe, S001, "S001-O01", "Three panes at the sizes that the user gave them", {
    act: async () => {
      await openTerminals(main, first.origin);
      await main.getByRole("button", { name: "New Terminal", exact: true }).click();
      await choose(main, await nextPane(1), "Split right");
      await choose(main, await nextPane(2), "Split down");
      await nextPane(3);
      const separators = main.getByRole("separator", { name: "Resize panes" });
      await separators.first().press("Shift+ArrowRight");
      await separators.last().press("Shift+ArrowUp");
      await separators.last().blur();
    },
    read: () => readLayout(main, names),
    wanted: RESIZED,
  });

  await observeStep(observe, S002, "S002-O01", "The same panes at the same sizes", {
    act: () => main.reload(),
    read: () => readLayout(main, names),
    wanted: RESIZED,
  });

  // The server of the second run has another port, so nothing that the page keeps for its
  // address, such as `localStorage`, comes back.
  await desktop.quit();
  const second = await desktop.start();
  second.main.setDefaultTimeout(SETTLE_MS);
  await observeStep(observe, S003, "S003-O01", "The same panes at the same sizes", {
    act: () => openTerminals(second.main, second.origin),
    // The shells ended with the app, and their terminals show their last output.
    read: () => readLayout(second.main, names),
    wanted: RESIZED,
  });
});
