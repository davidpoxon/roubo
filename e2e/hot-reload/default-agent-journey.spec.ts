import { expect, test } from "@playwright/test";
import {
  CLAUDE_AGENT_NAME,
  CLAUDE_PLUGIN_ID,
  CODEX_AGENT_NAME,
  CODEX_PLUGIN_ID,
  consentAgent,
  setDefaultAgent,
  waitForAvailableAgents,
} from "../agent-plugins/_support/agent-env.js";
import {
  describeSessions,
  openLaunchMenu,
  openTerminalTab,
  waitForCaptured,
  waitForLiveSession,
} from "../agent-plugins/_support/agent-launch.js";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { openSettingsTab } from "../agent-plugins/_support/agent-settings.js";
import {
  clearCapturedArgv,
  clearCapturedCodexArgv,
  readCapturedArgv,
  readCapturedCodexArgv,
} from "../agent-plugins/_support/argv-log.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { destroyAllSessions } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { noticeTexts } from "./_support/input-changes.js";

// HR-TC-023 (HR-US-006): the integration-level drift guard for the hot-reload
// journey "change the default agent in Settings and launch with it without a
// relaunch". It runs against the BUILT app, with the server that Playwright
// started and never restarts.
//
// The assertions follow the authoritative e2e_flow steps of the case, and never
// a slice's implementation. Each observation routes through the FR-020
// failure-output contract (../component-plugins/_support/step-runner.ts): a
// failure names the diverged step, the expected versus actual at that step, and
// the owning slice(s).
//
// Both agents are available and the journey starts on Claude Code. With one
// available agent the launch falls back to it, so a server that ignored the
// change would still start the agent that the journey expects.

const observe = makeObserve("HR-TC-023");

const PROJECT_ID = "lantern";
const BENCH = { projectId: PROJECT_ID, benchId: 1 };
const CONFIRMATION = `Default agent set to ${CODEX_AGENT_NAME}`;
// The server sends the notice of a save before it answers the save, and the
// watch of settings.json reads a write within a fraction of this time.
const NOTICE_WINDOW_MS = 1_000;

// The slices of this journey, named by title: they are filed in a tracker this
// public repository does not link to (see step-runner.ts).
const SLICE = {
  events: {
    title:
      "input-changed event on the server stream and a non-blocking client notice with targeted refresh",
  },
  settings: {
    title: "App-level settings, the .env file, and OAuth client values apply without a relaunch",
  },
} as const;

const STEPS: Record<string, JourneyStep> = {
  S001: {
    id: "S001",
    instruction: "Open Settings > Jigs and change the default agent",
    owners: [SLICE.settings, SLICE.events],
  },
  S002: {
    id: "S002",
    instruction: "Open a terminal on a bench and launch the 'Agent' preset",
    owners: [SLICE.settings],
  },
};

test.beforeEach(async ({ request }) => {
  // The waits of the launch take up to 15 seconds each. The limit lets a launch
  // that starts nothing reach the report of its step.
  test.setTimeout(90_000);
  await destroyAllSessions(request, BENCH);

  const reset = await request.post("/test/__reset", {
    data: { plugins: [CLAUDE_PLUGIN_ID, CODEX_PLUGIN_ID] },
  });
  expect(reset.status(), "POST /test/__reset").toBe(200);

  await consentAgent(request, CLAUDE_PLUGIN_ID);
  await consentAgent(request, CODEX_PLUGIN_ID);
  await waitForAvailableAgents(request, [CLAUDE_PLUGIN_ID, CODEX_PLUGIN_ID]);
  await setDefaultAgent(request, CLAUDE_PLUGIN_ID);

  await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    seedBenches: [
      {
        assignedIssue: {
          number: 23,
          integrationId: "github-com",
          externalId: "23",
          title: "Launch with the new default agent",
        },
      },
    ],
  });
  clearCapturedArgv();
  clearCapturedCodexArgv();
});

test.afterEach(async ({ request }) => {
  await destroyAllSessions(request, BENCH);
  // Settings outlive the reset, so no default agent may stay pinned.
  await setDefaultAgent(request, null);
  clearCapturedArgv();
  clearCapturedCodexArgv();
});

test("HR-TC-023: a default agent changed in Settings is the one that the 'Agent' preset launches, with no relaunch (S001-S002)", async ({
  page,
  request,
}) => {
  await test.step("S001: open Settings > Jigs and change the default agent", async () => {
    // A notice comes on this stream. Before it is open, no notice can show, and
    // the read of "no notice" below would say nothing.
    const stream = page.waitForResponse((res) => res.url().includes("/api/notifications/stream"));
    await openSettingsTab(page, "Jigs");
    await stream;
    const claudeTile = page.getByTestId(`default-agent-tile-${CLAUDE_PLUGIN_ID}`);
    await expect(
      claudeTile,
      `precondition: ${CLAUDE_AGENT_NAME} starts as the default`,
    ).toHaveAttribute("data-selected", "true");

    // Armed before the click. The next step loads another page, which would
    // cancel a save that is still on its way.
    const saveResponse = page
      .waitForResponse(
        (res) =>
          res.request().method() === "PUT" && new URL(res.url()).pathname === "/api/settings",
        { timeout: 15_000 },
      )
      .catch(() => null);
    // The tile, not the radio input: React Aria renders a zero-size input inside
    // the label, so the tile is what a user presses.
    await page.getByTestId(`default-agent-tile-${CODEX_PLUGIN_ID}`).click();

    // Read first, because the confirmation goes away after 3 seconds.
    const statuses = page.getByRole("status");
    const confirmations = statuses.filter({ hasText: "Default agent set to" });
    await confirmations
      .first()
      .waitFor({ state: "visible", timeout: 5_000 })
      .catch(() => {});
    const confirmed = (await confirmations.allInnerTexts()).map((text) => text.trim());
    observe(
      STEPS.S001,
      "S001-O01",
      confirmed.length === 1 && confirmed[0] === CONFIRMATION,
      `one confirmation reads '${CONFIRMATION}'`,
      confirmed.length === 0
        ? `no confirmation; notices: ${await noticeTexts(page)}`
        : `${confirmed.length} confirmation(s): ${JSON.stringify(confirmed)}`,
    );

    const saved = await saveResponse;
    observe(
      STEPS.S001,
      "S001-O02",
      saved?.status() === 200,
      `the change of the default agent to ${CODEX_AGENT_NAME} is saved`,
      saved === null ? "no save was answered" : `PUT /api/settings answered ${saved.status()}`,
    );

    const applied = statuses.filter({ hasText: "Settings applied" });
    await waitUntil(async () => (await applied.count()) > 0, NOTICE_WINDOW_MS);
    const appliedTexts = await applied.allInnerTexts();
    observe(
      STEPS.S001,
      "S001-O03",
      appliedTexts.length === 0,
      "no 'Settings applied' notice appears",
      `${appliedTexts.length} notice(s): ${JSON.stringify(appliedTexts)}`,
    );
  });

  await test.step("S002: open a terminal on a bench and launch the 'Agent' preset", async () => {
    await openTerminalTab(page, BENCH);
    const menu = await openLaunchMenu(page, "presets");
    // The name of a row is "<preset>: <what it launches>", so this matches
    // neither "Agent (Plan)" nor "Agent (Auto)".
    const preset = menu.getByRole("menuitem", { name: /^Agent: / });
    const rows = await preset.evaluateAll((items) =>
      items.map((item) => item.getAttribute("aria-label")),
    );
    // Tolerated and with a limit: a row that is missing or blocked is reported by
    // the observation below, with its label, and not by the limit of the test.
    await preset.click({ timeout: 5_000 }).catch(() => {});

    const { live, seen } = await waitForLiveSession(request, BENCH, CODEX_PLUGIN_ID);
    // Each stub CLI writes its own command line, so these say which one ran.
    const codexArgv = await waitForCaptured(readCapturedCodexArgv);
    const claudeArgv = readCapturedArgv();
    observe(
      STEPS.S002,
      "S002-O01",
      live !== undefined && seen.length === 1 && codexArgv !== null && claudeArgv === null,
      `the 'Agent' preset opens one live session, and the CLI that runs in it is ${CODEX_AGENT_NAME}`,
      `'Agent' rows: ${JSON.stringify(rows)}; sessions: ${describeSessions(seen)}; ` +
        `${CODEX_AGENT_NAME} ran: ${codexArgv !== null}; ${CLAUDE_AGENT_NAME} ran: ${claudeArgv !== null}`,
    );
  });
});
