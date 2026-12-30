import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { liveSessions } from "../e2e-flow/_support/benches.js";
import { test } from "./_support/desktop-app.js";
import { choose, observeStep, SETTLE_MS } from "./_support/split-panes.js";
import {
  AGENT_READY,
  countWindows,
  openTerminals,
  placeholder,
  returnButton,
  startAgent,
  terminalInput,
  tornOffBy,
} from "./_support/terminals.js";

// MBI-TC-012: tear the terminal of an agent off, type in its window, and return it. The
// journey drives the built desktop app (./_support/desktop-app.ts), because only its main
// process opens a window. The agent is the stub of the other agent journeys. What a close and
// a relaunch do with such a window is in tear-off-terminal.spec.ts.
//
// A failure names the step, what was expected and found there, and the slice that owns it
// (the contract of FR-020, in ../component-plugins/_support/step-runner.ts).

const observe = makeObserve("MBI-TC-012");

const BENCH = { projectId: "tear-off", benchId: 1 };
const BENCH_NAME = `Bench ${BENCH.benchId} (${BENCH.projectId})`;

const OWNERS = [{ title: "Tear a terminal off into its own window and return it" }];
const STEPS = {
  S001: {
    id: "S001",
    instruction: "Open a bench with a running agent session and press Tear off on that terminal",
    owners: OWNERS,
  },
  S002: {
    id: "S002",
    instruction: "Type into the torn-off window's terminal",
    owners: OWNERS,
  },
  S003: { id: "S003", instruction: "Press Return on the placeholder", owners: OWNERS },
} satisfies Record<string, JourneyStep>;

const TYPED = "typed-in-its-own-window";

test("MBI-TC-012 a terminal goes to its own window, takes input there, and comes back", async ({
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
      title: "Tear a terminal off",
    },
  });
  const run = await desktop.start();
  const { main, request } = run;
  main.setDefaultTimeout(SETTLE_MS);
  const agent = await startAgent(run, BENCH);
  await openTerminals(run, BENCH);
  await main.getByText(AGENT_READY).waitFor();

  const { S001, S002, S003 } = STEPS;
  let torn = main;
  await observeStep(
    observe,
    S001,
    "S001-O01",
    "A window opens holding only that terminal with a header naming the session and bench",
    {
      act: async () => {
        torn = await tornOffBy(run, () => choose(main, agent.name, "Tear off"));
      },
      read: async () => ({
        windows: await countWindows(run),
        header: await torn.getByRole("banner").getByRole("heading").allTextContents(),
        terminals: await terminalInput(torn).count(),
        output: await torn.getByText(AGENT_READY).isVisible(),
        tabs: await torn.getByRole("tab").count(),
        sidebars: await torn.getByRole("navigation").count(),
      }),
      wanted: {
        windows: 2,
        header: [`${agent.name}, ${BENCH_NAME}`],
        terminals: 1,
        output: true,
        tabs: 0,
        sidebars: 0,
      },
    },
  );
  await observeStep(
    observe,
    S001,
    "S001-O02",
    "The bench view shows a placeholder for that terminal with a Return control",
    {
      act: () => Promise.resolve(),
      read: async () => ({
        placeholder: await placeholder(main, agent.name).isVisible(),
        return: await returnButton(main).isVisible(),
        terminals: await terminalInput(main).count(),
      }),
      wanted: { placeholder: true, return: true, terminals: 0 },
    },
  );

  await observeStep(
    observe,
    S002,
    "S002-O01",
    "The input reaches the session and its output appears in the torn-off window",
    {
      act: () => torn.keyboard.type(TYPED),
      read: () => torn.getByText(TYPED).isVisible(),
      wanted: true,
    },
  );

  await observeStep(
    observe,
    S003,
    "S003-O01",
    "The terminal is back in the bench view with scrollback intact",
    {
      act: () => returnButton(main).click(),
      read: async () => ({
        placeholder: await placeholder(main, agent.name).isVisible(),
        firstOutput: await main.getByText(AGENT_READY).isVisible(),
        lastOutput: await main.getByText(TYPED).isVisible(),
      }),
      wanted: { placeholder: false, firstOutput: true, lastOutput: true },
    },
  );
  await observeStep(
    observe,
    S003,
    "S003-O02",
    "The torn-off window is gone and the session keeps running",
    {
      // The terminal that comes back takes the focus with it.
      act: () => main.keyboard.type("-and-back"),
      read: async () => ({
        windows: await countWindows(run),
        live: (await liveSessions(request, BENCH)).map(({ id }) => id),
        output: await main.getByText(`${TYPED}-and-back`).isVisible(),
      }),
      wanted: { windows: 1, live: [agent.sessionId], output: true },
    },
  );
});
