import { expect, test, type Page } from "@playwright/test";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { clearCapturedArgv } from "./_support/argv-log.js";
import {
  CLAUDE_AGENT_NAME,
  CLAUDE_PLUGIN_ID,
  CODEX_PLUGIN_ID,
  DEFAULT_AGENT_BINDING,
  clearAgentConfig,
  consentAgent,
  enablePlugin,
  setAppAgentTools,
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
} from "./_support/agent-launch.js";

// One FR-020 observer per case, so a divergence block names the case it belongs
// to rather than whichever id the file happens to lead with.
const observe026 = makeObserve("AP-TC-026");
const observe027 = makeObserve("AP-TC-027");

// AP-TC-026 and AP-TC-027 (#1101, AP-WU-036) - E2E: what the bench Terminal
// launch menu lists, and what a launch fired from it actually starts.
//
// The two cases share a surface (the grouped launch menu), a fixture project and
// a bench, so they share a file; each has ONE test carrying its bare id and
// asserting EVERY observation of that case (#1097). The id is never on the
// describe, because the suite mapper matches `classname` + `name` and every test
// would inherit it.
//
// WHY A BROWSER, not jsdom. Both cases are about a menu that only exists once a
// project, a bench and a resolved preset list are all real, and both end in a
// launch. AgentLaunchMenu's unit tests can prove the grouping given a props
// array; only this can prove that a `roubo.yaml tools:` entry travels through
// config load, preset resolution and the launch pipeline into a spawned child.
//
// The launched argv is read back from the child's OWN `process.argv` (the
// `roubo-e2e-claude-stub` binary writes it to AGENT_ARGV_LOG_PATH), so "launched
// with the preset's overrides" is evidence rather than a host-side
// reconstruction of our own arithmetic. See the AP-TC-087 guard's header for the
// full account of that channel.
//
// AP-TC-027 S001-O01 asserts the case's own wording, that all three built-ins
// name the resolved agent. It once diverged: `presetSummary` spent its single
// summary slot on the param summary whenever a preset had params, so the two
// built-ins carrying `mode` rendered "plan" and "auto" where the case expects
// the arrow. #1104 decided that in favour of the case, and the slot now
// carries both halves, as `plan → Claude Code`.

const PROJECT_ID = "ap-tc-026-launch-menu";
const BENCH_ID = 1;
const BENCH = { projectId: PROJECT_ID, benchId: BENCH_ID };

/** The `roubo.yaml tools:` preset AP-TC-026 is about. */
const PROJECT_PRESET_NAME = "Project deep work";
const PROJECT_PRESET_ID = `project:${PROJECT_PRESET_NAME}`;
const PROJECT_PRESET_PARAMS = { model: "opus" } as const;

/** An app-level preset, so "alongside app-level presets" has something to be alongside. */
const APP_PRESET_ID = "ap-tc-026-app";
const APP_PRESET_NAME = "App deep work";

/** Built-in preset ids (shared/types.ts). */
const BUILTIN_IDS = ["__builtin_agent__", "__builtin_agent_plan__", "__builtin_agent_auto__"];
const BUILTIN_PLAN_ID = "__builtin_agent_plan__";

const BUILTIN_SECTION = "Built-in · default agent";
const AGENT_TOOLS_SECTION = "Agent tools";

// The slices that own this behaviour, used by the FR-020 failure-output
// contract to attribute a divergence.
const SLICE = {
  menu: { title: "Bench Terminal grouped agent launch menu" },
  presets: { title: "Agent tool presets: editor, built-ins, resolution" },
  gate: { title: "Verify gate: Phase 2 Claude Parity & Launch Surfaces" },
} as const;

const STEPS: Record<string, JourneyStep> = {
  "026-S001": {
    id: "S001",
    instruction: "Open a bench Terminal tab for the project and open the launch menu",
    owners: [SLICE.menu, SLICE.presets],
  },
  "026-S002": {
    id: "S002",
    instruction: "Launch the project-level preset from the menu",
    owners: [SLICE.menu, SLICE.gate],
  },
  "027-S001": {
    id: "S001",
    instruction: "Open the launch menu and inspect the 'Built-in · default agent' section",
    owners: [SLICE.presets, SLICE.menu],
  },
  "027-S002": {
    id: "S002",
    instruction: "Launch the built-in 'Agent (Plan)' preset",
    owners: [SLICE.presets, SLICE.gate],
  },
};

/** The summary text each named preset row renders, keyed by preset id. */
async function readPresetSummaries(page: Page, ids: string[]): Promise<Record<string, string>> {
  const summaries: Record<string, string> = {};
  for (const id of ids) {
    const item = page.getByTestId(`launch-preset-${id}`);
    if ((await item.count()) !== 1) {
      summaries[id] = "<row not rendered>";
      continue;
    }
    const summary = item.getByTestId("launch-preset-summary");
    summaries[id] =
      (await summary.count()) === 1
        ? ((await summary.textContent()) ?? "").trim()
        : "<no summary slot: the row is blocked or degraded>";
  }
  return summaries;
}

test.beforeEach(async ({ request }) => {
  // The waits of the launch take up to 15 seconds each. The limit lets a launch
  // that starts nothing reach the report of its step.
  test.setTimeout(90_000);
  await destroyAllSessions(request, BENCH);

  const reset = await request.post("/test/__reset", { data: { plugins: ["claude-code"] } });
  expect(reset.status(), "POST /test/__reset").toBe(200);

  // Precondition: "Claude Code and Codex CLI are both installed and configured"
  // and "Claude Code is the default agent" (AP-TC-027).
  //
  // The SECOND agent is what makes the observation discriminating. With only one
  // available agent, `resolveLaunchAgentId` (server/services/agent-launch-pipeline.ts)
  // falls back to it whenever the pinned default is missing or unusable, so a
  // regression that stopped honouring `jigs.defaultAgentPluginId` would still
  // resolve to Claude Code and the case would pass anyway. With two available
  // agents that fallback is unreachable, and the pin is the only thing that can
  // make the built-ins resolve to Claude Code.
  await enablePlugin(request, CODEX_PLUGIN_ID);
  await consentAgent(request, CLAUDE_PLUGIN_ID);
  await consentAgent(request, CODEX_PLUGIN_ID);
  await waitForAvailableAgents(request, [CLAUDE_PLUGIN_ID, CODEX_PLUGIN_ID]);
  await setDefaultAgent(request, CLAUDE_PLUGIN_ID);
  // Both cases assert an argv, and an app-level default left behind by another
  // spec would layer underneath the preset's overrides and change it.
  await clearAgentConfig(request, CLAUDE_PLUGIN_ID);

  // "alongside app-level presets" (AP-TC-026 S001-O01) needs an app-level preset
  // to be alongside. Written through the same settings route the editor uses.
  await setAppAgentTools(request, [
    { id: APP_PRESET_ID, name: APP_PRESET_NAME, agent: DEFAULT_AGENT_BINDING, params: {} },
  ]);

  // Precondition: "The project's roubo.yaml declares a valid agent tool preset
  // under tools:". A project preset has no other route into the app (the editor
  // writes app-level presets into settings.json), which is why the fixture route
  // grew an `agentTools` option for this case.
  const register = await request.post("/test/__register-fixture-project", {
    data: {
      projectId: PROJECT_ID,
      agentTools: [
        {
          name: PROJECT_PRESET_NAME,
          agent: CLAUDE_PLUGIN_ID,
          params: PROJECT_PRESET_PARAMS,
        },
      ],
      seedBenches: [
        {
          assignedIssue: {
            number: 681,
            integrationId: "github-com",
            externalId: "681",
            title: "Launch a project-level agent tool preset from the Terminal tab",
          },
        },
      ],
    },
  });
  expect(register.status(), "POST /test/__register-fixture-project").toBe(200);
});

test.afterEach(async ({ request }) => {
  await destroyAllSessions(request, BENCH);
  await setAppAgentTools(request, []);
  await setDefaultAgent(request, null);
  clearCapturedArgv();
});

test("AP-TC-026: a roubo.yaml tools: preset is listed and launches with its binding (S001-S002)", async ({
  page,
  request,
}) => {
  await openTerminalTab(page, BENCH);

  // --- S001: the project preset is grouped under Agent tools ----------------
  await openLaunchMenu(page, "presets");

  const agentToolsGroup = page.getByRole("group", { name: AGENT_TOOLS_SECTION });
  const projectItem = agentToolsGroup.getByTestId(`launch-preset-${PROJECT_PRESET_ID}`);
  const appItem = agentToolsGroup.getByTestId(`launch-preset-${APP_PRESET_ID}`);
  // Counts are read ONCE so the boolean and the reported actual cannot disagree.
  const groupCount = await agentToolsGroup.count();
  const projectCount = await projectItem.count();
  const appCount = await appItem.count();
  const projectLabel = projectCount === 1 ? await projectItem.getAttribute("aria-label") : null;
  observe026(
    STEPS["026-S001"],
    "S001-O01",
    groupCount === 1 && projectCount === 1 && appCount === 1,
    `the menu has one "${AGENT_TOOLS_SECTION}" section listing both the roubo.yaml preset "${PROJECT_PRESET_NAME}" and the app-level preset "${APP_PRESET_NAME}"`,
    `sections named "${AGENT_TOOLS_SECTION}"=${groupCount}, project preset rows=${projectCount}, app preset rows=${appCount}, project row label=${JSON.stringify(projectLabel)}`,
  );

  // --- S002: launching it uses that binding and those overrides -------------
  // Unlink first so the argv read below can only be this launch's.
  clearCapturedArgv();
  await projectItem.click();

  const { live, seen } = await waitForLiveSession(request, BENCH, CLAUDE_PLUGIN_ID);
  const argv = await waitForCapturedArgv();
  const captured = argv ?? [];
  // `--session-id <uuid>` is the descriptor's stable argv tail, so everything
  // before it is exactly the region the preset's overrides assemble into.
  const sessionIdIndex = captured.indexOf("--session-id");
  const generated = sessionIdIndex >= 0 ? captured.slice(0, sessionIdIndex) : captured;
  observe026(
    STEPS["026-S002"],
    "S002-O01",
    live !== undefined &&
      argv !== null &&
      sessionIdIndex >= 0 &&
      JSON.stringify(generated) === JSON.stringify(["--model", PROJECT_PRESET_PARAMS.model]),
    `a live ${CLAUDE_AGENT_NAME} session opens (the preset's agent binding) whose argv carries the preset's overrides: --model ${PROJECT_PRESET_PARAMS.model}`,
    `session: ${live ? `${live.id} live agent=${live.agentPluginId}` : describeSessions(seen)}; argv: ${argv === null ? "never captured, the child did not run" : JSON.stringify(captured)}`,
  );
});

test("AP-TC-027: built-in presets resolve to the default agent and launch with their mode (S001-S002)", async ({
  page,
  request,
}) => {
  // The server's own resolution, which is what "resolve to the default agent"
  // means: the menu renders from this list, so reading it is not a second
  // resolution path, it is the one the surface uses.
  const presetsRes = await request.get(`/api/projects/${PROJECT_ID}/agent-presets`);
  expect(presetsRes.status(), "GET agent-presets").toBe(200);
  const { presets } = (await presetsRes.json()) as {
    presets: { id: string; source: string; resolvedAgentName?: string; agent: string }[];
  };
  const builtins = presets.filter((preset) => preset.source === "builtin");

  await openTerminalTab(page, BENCH);

  // --- S001: the Built-in section, and what each row resolves to ------------
  await openLaunchMenu(page, "presets");

  const builtinGroup = page.getByRole("group", { name: BUILTIN_SECTION });
  const builtinGroupCount = await builtinGroup.count();
  const listedBuiltins: string[] = [];
  for (const id of BUILTIN_IDS) {
    if ((await builtinGroup.getByTestId(`launch-preset-${id}`).count()) === 1)
      listedBuiltins.push(id);
  }
  observe027(
    STEPS["027-S001"],
    "S001-O01",
    builtinGroupCount === 1 &&
      listedBuiltins.length === BUILTIN_IDS.length &&
      builtins.length === BUILTIN_IDS.length &&
      builtins.every(
        (preset) =>
          preset.agent === DEFAULT_AGENT_BINDING && preset.resolvedAgentName === CLAUDE_AGENT_NAME,
      ),
    `one "${BUILTIN_SECTION}" section listing all three built-ins, each bound to the default agent and resolved to ${CLAUDE_AGENT_NAME}`,
    `sections=${builtinGroupCount}, listed=${JSON.stringify(listedBuiltins)}, resolved=${JSON.stringify(
      builtins.map((preset) => `${preset.id}: ${preset.agent} -> ${preset.resolvedAgentName}`),
    )}`,
  );

  // The rendered summary slot. Every built-in names the agent it resolves to,
  // and the two parameterised ones still lead with their mode, so the row says
  // both what it will launch with and what it will launch (#1104).
  const summaries = await readPresetSummaries(page, BUILTIN_IDS);
  const arrow = `→ ${CLAUDE_AGENT_NAME}`;
  observe027(
    STEPS["027-S001"],
    "S001-O01",
    summaries["__builtin_agent__"] === arrow &&
      summaries[BUILTIN_PLAN_ID] === `plan ${arrow}` &&
      summaries["__builtin_agent_auto__"] === `auto ${arrow}`,
    `all three built-in preset rows show "${arrow}" as the resolved agent, the two parameterised ones prefixed by their mode ("plan ${arrow}", "auto ${arrow}")`,
    JSON.stringify(summaries),
  );

  // --- S002: launching Agent (Plan) starts Claude Code with mode=plan -------
  clearCapturedArgv();
  await page.getByTestId(`launch-preset-${BUILTIN_PLAN_ID}`).click();

  const { live, seen } = await waitForLiveSession(request, BENCH, CLAUDE_PLUGIN_ID);
  const argv = await waitForCapturedArgv();
  const captured = argv ?? [];
  const sessionIdIndex = captured.indexOf("--session-id");
  const generated = sessionIdIndex >= 0 ? captured.slice(0, sessionIdIndex) : captured;
  observe027(
    STEPS["027-S002"],
    "S002-O01",
    live !== undefined &&
      argv !== null &&
      sessionIdIndex >= 0 &&
      JSON.stringify(generated) === JSON.stringify(["--permission-mode", "plan"]),
    `a live ${CLAUDE_AGENT_NAME} session opens whose argv carries mode=plan as --permission-mode plan`,
    `session: ${live ? `${live.id} live agent=${live.agentPluginId}` : describeSessions(seen)}; argv: ${argv === null ? "never captured, the child did not run" : JSON.stringify(captured)}`,
  );
});
