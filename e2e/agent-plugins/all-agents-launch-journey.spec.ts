import { expect, test, type Page } from "@playwright/test";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { clearCapturedArgv } from "./_support/argv-log.js";
import {
  CLAUDE_AGENT_NAME,
  CLAUDE_PLUGIN_ID,
  CODEX_AGENT_NAME,
  CODEX_PLUGIN_ID,
  clearAgentConfig,
  consentAgent,
  enablePlugin,
  setDefaultAgent,
  waitForAvailableAgents,
} from "./_support/agent-env.js";
import { destroyAllSessions } from "../e2e-flow/_support/benches.js";
import {
  describeSessions,
  waitForLiveSession,
  waitForCapturedArgv,
  openTerminalTab,
  openLaunchMenu,
  allAgentsRow,
  ALL_AGENTS_SECTION,
} from "./_support/agent-launch.js";

// Bind the FR-020 observer to this guard's case id so its divergence blocks read
// "AP-TC-022".
const observe = makeObserve("AP-TC-022");

// AP-TC-022 (#1120, AP-WU-026) - E2E: launch any configured agent from the
// Terminal tab's "All agents" menu section.
//
// The integration-level drift guard for the AP-US-004 journey (AP-FR-007,
// AP-FR-011), spanning the slices this unit covers (delivered in #1048, #1063, #1110). It
// walks the authoritative AP-TC-022 e2e_flow steps S001-S003 as ordered,
// attributable observations against the REAL built app. On divergence each
// observation routes through the FR-020 failure-output contract (see
// ../component-plugins/_support/step-runner.ts): the failure reports which step
// diverged, the expected-vs-actual, and the owning slice(s).
//
// WHAT MAKES THIS CASE DIFFERENT from its sibling guard in
// launch-menu-presets.spec.ts, which shares almost all of this scaffolding: this
// one launches from the "All agents" section rather than from a preset section,
// it launches TWO agents in sequence, and its precondition pins Bench 2, so the
// fixture project is registered with two seeded benches.
//
// WHY A BROWSER, not jsdom. The case is about a menu that only exists once a
// project, a bench and a resolved agent inventory are all real, and it ends in
// two live PTY sessions. AgentLaunchMenu's unit tests can prove the grouping
// given a props array; only this can prove that two installed agent plugins each
// travel from a menu row through the launch pipeline into a spawned child, and
// that the tab bar then holds both.
//
// EVIDENCE IS ASYMMETRIC BETWEEN THE TWO LAUNCHES. Claude Code's launch is
// proved from the child's OWN `process.argv`: `roubo-e2e-claude-stub` writes it
// to AGENT_ARGV_LOG_PATH, so "its PTY runs the claude CLI" is the child's own
// report rather than a host-side reconstruction. Codex CLI's S003-O01 is proved
// from the session record instead (`agentPluginId` plus the
// `TerminalSession.command` the descriptor named), read back through the real
// terminals route. That is weaker, and it stays that way because this case is
// about the MENU rather than the argv: the AP-TC-056 / AP-TC-105 journeys own
// the Codex argv, reading it from CODEX_ARGV_LOG_PATH, the codex stub's own
// separate capture file (#1128).

const PROJECT_ID = "ap-tc-022-all-agents";
// "Bench 2 Terminal tab is open" (precondition). `/test/__register-fixture-project`
// writes `seedBenches[i]` with `id: i + 1`, so two seeded benches is what makes
// bench 2 exist.
const BENCH_ID = 2;
const BENCH = { projectId: PROJECT_ID, benchId: BENCH_ID };

const BUILTIN_SECTION = "Built-in · default agent";
const AGENT_TOOLS_SECTION = "Agent tools";

/** The command the `codex-cli` overlay's launch descriptor names. */
const CODEX_COMMAND = "roubo-e2e-codex-stub";

// The slices this unit covers, used by the FR-020 failure-output contract
// to attribute a divergence.
const SLICE = {
  contract: { title: "Spike: agent-contract shape against Claude Code and Codex" },
  pipeline: { title: "Core agent launch pipeline: PTY sessions from descriptors" },
  menu: { title: "Terminal tab agent launch UX: split-button and grouped launch menu" },
  a11y: { title: "Accessibility audit of the agent surfaces (WCAG 2.1 AA)" },
} as const;

const STEPS: Record<string, JourneyStep> = {
  S001: {
    id: "S001",
    instruction: "Click the chevron segment of the Agent split-button to open the launch menu",
    owners: [SLICE.menu, SLICE.a11y],
  },
  S002: {
    id: "S002",
    instruction: "Under 'All agents', click Claude Code",
    owners: [SLICE.menu, SLICE.pipeline, SLICE.contract],
  },
  S003: {
    id: "S003",
    instruction: "Reopen the launch menu and under 'All agents', click Codex CLI",
    owners: [SLICE.menu, SLICE.pipeline, SLICE.contract],
  },
};

/**
 * The rendered tab-bar text of every agent session tab, once `count` of them are
 * present (or after 15s). The tab bar renders each session as a plain div with
 * no ARIA tab role, so an agent tab is identified by the `session-agent-icon`
 * only agent sessions render, and its label is read from the enclosing div.
 * #1110 audited these surfaces and left the tab bar without tab semantics, so
 * this structural read is current intended state, not a regression.
 */
async function readAgentTabLabels(page: Page, count: number): Promise<string[]> {
  const icons = page.getByTestId("session-agent-icon");
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if ((await icons.count()) >= count) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const labels: string[] = [];
  const seen = await icons.count();
  for (let i = 0; i < seen; i += 1) {
    labels.push(((await icons.nth(i).locator("xpath=..").textContent()) ?? "").trim());
  }
  return labels;
}

test.beforeEach(async ({ request }) => {
  // The waits of the launch take up to 15 seconds each. The limit lets a launch
  // that starts nothing reach the report of its step.
  test.setTimeout(90_000);
  await destroyAllSessions(request, BENCH);

  const reset = await request.post("/test/__reset", { data: { plugins: ["claude-code"] } });
  expect(reset.status(), "POST /test/__reset").toBe(200);

  // Precondition: "Claude Code and Codex CLI are both installed and configured".
  // The reset does not name the codex-cli overlay, so it has to be enabled here.
  await enablePlugin(request, CODEX_PLUGIN_ID);
  await consentAgent(request, CLAUDE_PLUGIN_ID);
  await consentAgent(request, CODEX_PLUGIN_ID);
  await waitForAvailableAgents(request, [CLAUDE_PLUGIN_ID, CODEX_PLUGIN_ID]);
  // Pinned explicitly rather than left to the lone-available-agent fallback,
  // which this spec removes for itself by installing a second agent. The
  // built-in section's header names the default agent, so S001 needs one.
  await setDefaultAgent(request, CLAUDE_PLUGIN_ID);
  // Application-level defaults saved by another spec would layer under both
  // launches and change the argv S002 reads.
  await clearAgentConfig(request, CLAUDE_PLUGIN_ID);
  await clearAgentConfig(request, CODEX_PLUGIN_ID);

  // Two seeded benches, so the case's "Bench 2" precondition is met literally.
  const register = await request.post("/test/__register-fixture-project", {
    data: {
      projectId: PROJECT_ID,
      seedBenches: [
        {
          assignedIssue: {
            number: 526,
            integrationId: "github-com",
            externalId: "526",
            title: "A first bench, so the bench under test is the second",
          },
        },
        {
          assignedIssue: {
            number: 527,
            integrationId: "github-com",
            externalId: "527",
            title: "Launch any configured agent from the Terminal tab All-agents menu",
          },
        },
      ],
    },
  });
  expect(register.status(), "POST /test/__register-fixture-project").toBe(200);
});

test.afterEach(async ({ request }) => {
  await destroyAllSessions(request, BENCH);
  await setDefaultAgent(request, null);
  clearCapturedArgv();
});

test("AP-TC-022: both installed agents launch from the All agents section as distinct tabs (S001-S003)", async ({
  page,
  request,
}) => {
  await openTerminalTab(page, BENCH);

  // --- S001: the menu opens with all three sections -------------------------
  await openLaunchMenu(page);

  // Counts are read ONCE so the boolean and the reported actual cannot disagree.
  const builtinCount = await page.getByRole("group", { name: BUILTIN_SECTION }).count();
  const agentToolsCount = await page.getByRole("group", { name: AGENT_TOOLS_SECTION }).count();
  const allAgentsCount = await page.getByRole("group", { name: ALL_AGENTS_SECTION }).count();
  observe(
    STEPS.S001,
    "S001-O01",
    builtinCount === 1 && agentToolsCount === 1 && allAgentsCount === 1,
    `the launch menu opens with one section each named "${BUILTIN_SECTION}", "${AGENT_TOOLS_SECTION}" and "${ALL_AGENTS_SECTION}"`,
    `sections found: "${BUILTIN_SECTION}"=${builtinCount}, "${AGENT_TOOLS_SECTION}"=${agentToolsCount}, "${ALL_AGENTS_SECTION}"=${allAgentsCount}`,
  );

  // --- S002: clicking Claude Code under All agents launches it --------------
  // Unlink first so the argv read below can only be this launch's.
  clearCapturedArgv();
  await allAgentsRow(page, CLAUDE_AGENT_NAME).click();

  const claude = await waitForLiveSession(request, BENCH, CLAUDE_PLUGIN_ID);
  const argv = await waitForCapturedArgv();
  observe(
    STEPS.S002,
    "S002-O01",
    claude.live !== undefined && argv !== null,
    `a new live ${CLAUDE_AGENT_NAME} session opens (agentPluginId=${CLAUDE_PLUGIN_ID}) whose PTY actually ran the claude CLI, evidenced by the child writing its own argv`,
    `session: ${claude.live ? `${claude.live.id} live agent=${claude.live.agentPluginId} command=${claude.live.command}` : describeSessions(claude.seen)}; argv: ${
      argv === null ? "never captured, the child did not run" : JSON.stringify(argv)
    }`,
  );

  const menuAfterLaunch = page.getByRole("menu");
  // TOLERATED: give the menu a chance to close so a slow unmount is not read as
  // a menu that stayed open. A menu that never closes still reports below.
  await menuAfterLaunch.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
  const openMenus = await menuAfterLaunch.count();
  observe(
    STEPS.S002,
    "S002-O02",
    openMenus === 0,
    "the launch menu closes after the launch",
    `menus still rendered after the launch: ${openMenus}`,
  );

  // --- S003: reopening it and clicking Codex CLI launches the second agent ---
  await openLaunchMenu(page);
  await allAgentsRow(page, CODEX_AGENT_NAME).click();

  const codex = await waitForLiveSession(request, BENCH, CODEX_PLUGIN_ID);
  observe(
    STEPS.S003,
    "S003-O01",
    codex.live !== undefined && codex.live.command === CODEX_COMMAND,
    `a new live ${CODEX_AGENT_NAME} session opens (agentPluginId=${CODEX_PLUGIN_ID}) whose PTY runs the codex CLI the overlay's descriptor names, "${CODEX_COMMAND}"`,
    `session: ${codex.live ? `${codex.live.id} live agent=${codex.live.agentPluginId} command=${codex.live.command}` : describeSessions(codex.seen)}`,
  );

  const tabLabels = await readAgentTabLabels(page, 2);
  const distinct = new Set(tabLabels);
  observe(
    STEPS.S003,
    "S003-O02",
    tabLabels.length === 2 &&
      distinct.size === 2 &&
      tabLabels.some((label) => label.startsWith(CLAUDE_AGENT_NAME)) &&
      tabLabels.some((label) => label.startsWith(CODEX_AGENT_NAME)),
    `the tab bar holds two distinct agent session tabs, one labelled for ${CLAUDE_AGENT_NAME} and one for ${CODEX_AGENT_NAME}`,
    `agent session tabs rendered: ${JSON.stringify(tabLabels)}`,
  );
});
