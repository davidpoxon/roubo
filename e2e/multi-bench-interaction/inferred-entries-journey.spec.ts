import fs from "node:fs";
import path from "node:path";
import { test as base, type APIRequestContext, type Page } from "@playwright/test";
import type { PersistedBench } from "@roubo/shared";
import {
  consentAgent,
  CURSOR_PLUGIN_ID,
  enablePlugin,
} from "../agent-plugins/_support/agent-env.js";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { readBenches } from "../e2e-flow/_support/benches.js";
import {
  makeOwnedHome,
  startOwnedServer,
  type OwnedServer,
} from "../e2e-flow/_support/owned-server.js";
import { registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { observeStep, SETTLE_MS } from "./_support/split-panes.js";

// MBI-TC-033: the pile says which of its entries Roubo only inferred from a quiet terminal,
// and offers Dismiss for those. The journey drives the built app in a browser, with real
// shells and the stand-in agent of the `cursor-cli` overlay, which declares a quiet time.
//
// The spec owns its server, because it reads the log of that server and edits its state file.
//
// A failure names the step, what was expected and found there, and the slices that own it
// (the contract of FR-020, in ../component-plugins/_support/step-runner.ts).

const observe = makeObserve("MBI-TC-033");

const PROJECT = "inferred-entries";
const [QUIET, AGENT, OLD] = [1, 2, 3];

const PILE = {
  title:
    "NeedsResponsePile: pile every waiting bench across projects with the top card live, and label inferred entries",
};
const ORIGIN = { title: "Give waiting notifications an origin and log each stack raise and drop" };

const STEPS = {
  S001: {
    id: "S001",
    instruction: "Let a plain shell go quiet past its quiescence window",
    owners: [PILE, ORIGIN],
  },
  S002: { id: "S002", instruction: "Press Dismiss", owners: [PILE, ORIGIN] },
  S003: {
    id: "S003",
    instruction: "Let an agent POST its hook and then go quiet with no input in between",
    owners: [ORIGIN, PILE],
  },
  S004: {
    id: "S004",
    instruction: "Read a persisted waiting notification with no origin field",
    owners: [ORIGIN, PILE],
  },
} satisfies Record<string, JourneyStep>;

const FIXTURE_BIN = path.resolve(import.meta.dirname, "..", "fixtures", "bin");
/** The stand-in agent ends its turn, and is quiet from then on, when its bench has this file. */
const FINISH_TURN_FILE = ".roubo-e2e-cursor-finish-turn";

interface Owned {
  server: OwnedServer;
  request: APIRequestContext;
  stateFile: string;
}

const test = base.extend<{ owned: Owned }>({
  owned: async ({ playwright }, use) => {
    const home = makeOwnedHome();
    const server = await startOwnedServer(home, {
      PATH: [FIXTURE_BIN, process.env.PATH ?? ""].join(path.delimiter),
      SHELL: "/bin/sh",
    });
    const request = await playwright.request.newContext({ baseURL: server.baseUrl });
    try {
      await use({ server, request, stateFile: path.join(home.stateDir, "state.json") });
    } finally {
      // The reset removes the folders of the fixture projects, which are not in the home.
      await request.post("/test/__reset", { data: {} });
      await request.dispose();
      await server.stop();
      home.remove();
    }
  },
});

const issue = (number: number) => ({
  assignedIssue: {
    number,
    integrationId: "github-com",
    externalId: String(number),
    title: `Bench ${number}`,
  },
});

/** Start a terminal in the bench, and give the id of its session. */
async function startTerminal(request: APIRequestContext, benchId: number, data = {}) {
  const res = await request.post(`/api/projects/${PROJECT}/benches/${benchId}/terminals`, { data });
  const { sessionId, error } = (await res.json()) as { sessionId?: string; error?: string };
  if (sessionId === undefined) throw new Error(`No terminal in bench ${benchId}: ${error}`);
  return sessionId;
}

/**
 * What the title bar of the card of the bench says, or null when the bench has no card. No
 * read here waits for an element: one that did would wait without end for a card that leaves.
 */
async function readCard(page: Page, benchId: number) {
  const card = page
    .getByRole("list", { name: "Benches that need a response" })
    .getByRole("listitem")
    .filter({ hasText: `Bench ${benchId}` });
  const texts = await card.allTextContents();
  if (texts.length > 1) throw new Error(`Bench ${benchId} has ${texts.length} cards, not 1`);
  if (texts.length === 0) return null;
  return {
    origin: /· (inferred|signalled)/.exec(texts[0])?.[1],
    dismiss: await card.getByRole("button", { name: /^Dismiss/ }).isVisible(),
  };
}

/** What the log says of the waits of a session: the origin of each raise, and why each left. */
const readLog = (server: OwnedServer, sessionId: string) =>
  server
    .output()
    .split("\n")
    .filter((line) => line.includes("[notifications] stack-") && line.includes(sessionId))
    .map((line) => line.match(/stack-(?:raise|drop)|(?:origin|reason)=\w+/g)?.join(" "));

const INFERRED = { origin: "inferred", dismiss: true };

test("MBI-TC-033 the pile labels an inferred entry and dismisses it, and a hook keeps its origin", async ({
  page,
  owned: { server, request, stateFile },
}) => {
  const { S001, S002, S003, S004 } = STEPS;
  await enablePlugin(request, CURSOR_PLUGIN_ID);
  await consentAgent(request, CURSOR_PLUGIN_ID);
  await registerFixtureProject(request, {
    projectId: PROJECT,
    seedBenches: [QUIET, AGENT, OLD].map(issue),
  });
  await page.goto(server.baseUrl);
  let quiet = "";

  await observeStep(observe, S001, "S001-O01", "Its card is labelled inferred, with a Dismiss", {
    act: async () => (quiet = await startTerminal(request, QUIET)),
    read: () => readCard(page, QUIET),
    wanted: INFERRED,
  });

  await observeStep(
    observe,
    S002,
    "S002-O01",
    "The card leaves the pile, and the server logs a stack-drop with reason dismissed",
    {
      act: () => page.getByRole("button", { name: /^Dismiss/ }).click(),
      read: async () => ({ card: await readCard(page, QUIET), log: readLog(server, quiet) }),
      wanted: {
        card: null,
        log: ["stack-raise origin=quiescence", "stack-drop reason=dismissed"],
      },
    },
  );

  // Its two seconds of quiet pass during the next step.
  await startTerminal(request, OLD);

  let agent = "";
  await observeStep(observe, S003, "S003-O01", "The entry that the quiet raises has origin hook", {
    act: async () => {
      agent = await startTerminal(request, AGENT, { agentPluginId: CURSOR_PLUGIN_ID });
      const bench = (await readBenches(request, PROJECT)).find(({ id }) => id === AGENT);
      const workspace = bench?.workspacePath ?? "";
      // The end of its turn then sends no second hook, so only the quiet can raise the entry.
      fs.rmSync(path.join(workspace, ".cursor", "hooks.json"));
      const res = await request.post("/api/hooks/agent-notification", {
        data: { token: agent, payload: "{}" },
      });
      if (!res.ok()) throw new Error(`The hook got ${res.status()}: ${await res.text()}`);
      // The agent works on after its hook, which drops the entry of the hook after the
      // three seconds of output that tell work from a repaint.
      await waitUntil(async () => readLog(server, agent).length === 2, 3 * SETTLE_MS);
      fs.writeFileSync(path.join(workspace, FINISH_TURN_FILE), "");
    },
    read: async () => ({ card: await readCard(page, AGENT), log: readLog(server, agent) }),
    wanted: {
      card: { origin: "signalled", dismiss: false },
      log: ["stack-raise origin=hook", "stack-drop reason=output", "stack-raise origin=hook"],
    },
  });

  await observeStep(observe, S004, "S004-O01", "Its card is labelled inferred, with a Dismiss", {
    act: async () => {
      // The state file of an earlier version of Roubo. A start of the server drops each wait,
      // so the server reads the file while it runs, as it does for each new fixture project.
      const state = JSON.parse(fs.readFileSync(stateFile, "utf-8")) as {
        benches: PersistedBench[];
      };
      const waits = state.benches.find(({ id }) => id === OLD)?.notifications ?? [];
      if (waits.length !== 1) throw new Error(`Bench ${OLD} has ${waits.length} waits, not 1`);
      delete waits[0].metadata?.origin;
      fs.writeFileSync(stateFile, JSON.stringify(state));
      await registerFixtureProject(request, {
        projectId: `${PROJECT}-next`,
        portBase: 29300,
        seedBenches: [issue(1)],
      });
      await page.reload();
    },
    read: async () => {
      const bench = (await readBenches(request, PROJECT)).find(({ id }) => id === OLD);
      return {
        origins: bench?.notifications.map(({ metadata }) => metadata?.origin ?? "none"),
        card: await readCard(page, OLD),
      };
    },
    wanted: { origins: ["none"], card: INFERRED },
  });
});
