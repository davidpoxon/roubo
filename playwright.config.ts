import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { RUN_MODE } from "./e2e/hot-reload/hardening-run-mode.js";
import { WORKER_SERVER, WORKER_SERVERS, WORKERS } from "./e2e/worker-servers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// IP-WU-068: the project-settings specs need the github-com / ghe /
// jira-self-hosted plugin slots to surface scenario-pinned data instead of
// making real API calls. Pointing ROUBO_BUNDLED_PLUGINS_DIR at
// `e2e/fixtures/bundled-overlays/` swaps the bundled plugins for thin stubs
// whose entrypoints re-export the canonical e2e-stub runtime. The manifest
// ids stay `github-com` / `ghe` / `jira-self-hosted`, so hardcoded
// `plugin.id === ...` UI branches (PluginConfigureDialog: integration-fields
// section, OAuth section, instance handling) activate as they would in prod.
const E2E_BUNDLED_PLUGINS_DIR = path.resolve(__dirname, "e2e", "fixtures", "bundled-overlays");
// AP-TC-087 (#1083): the `claude-code` bundled overlay's launch descriptor and
// version probe both name `roubo-e2e-claude-stub`, which lives here. Prepending
// this directory to the server's PATH is what makes the stub resolvable to
// `resolveAgentCommand` (and to the probe) without installing anything. The stub
// is deliberately NOT named `claude`, so prepending cannot shadow a real CLI.
// AP-TC-113 (#1095) adds a second pair on the same wiring: the `codex-cli`
// overlay and `roubo-e2e-codex-stub`, and AP-TC-115 (#1127) a third, `gemini-cli`
// and `roubo-e2e-gemini-stub`, APCC-TC-022 (#1306) a fourth,
// `agent-choice-probe` and `roubo-e2e-probe-stub`, and APCC-TC-038 (#1349) a
// fifth, `cursor-cli` and `roubo-e2e-cursor-stub`. Both hooks are directory
// walks, so a new overlay directory and a new stub file are picked up with no
// config change.
const E2E_FIXTURE_BIN_DIR = path.resolve(__dirname, "e2e", "fixtures", "bin");

// The projects share one config, and each drives the built app, unless
// E2E_RUN_MODE names another one:
//   - e2e-flow: drives the BUILT Roubo app (server serving the built client
//     via express.static) with ROUBO_E2E=1 enabling POST /test/__reset. Holds
//     the IP-WU-063 user-flow specs
//     (IP-TC-156..IP-TC-160). Each spec pins the stubbed plugin to a dedicated
//     scenario + frozen-now via /test/__reset.
//   - e2e-plugin-grid: same built-app surface, holds the IP-WU-065 plugin-grid
//     responsive-layout spec (IP-TC-170). Relies on the four sibling stubbed
//     plugin fixtures (e2e-stub-2..e2e-stub-5) being present alongside the
//     canonical e2e-stub under e2e/fixtures/ so the Settings > Plugins grid
//     renders the five cards the spec asserts column wrap against.
//   - connection-status: same built-app surface, holds the IP-WU-064 specs
//     (IP-TC-168 three-placement surfacing, IP-TC-169 auth-problem flip).
//   - cut-list-ui: same built-app surface, holds the IP-WU-067 specs
//     (IP-TC-173..IP-TC-176 cut-list filtering, facets, chip taxonomy). Each spec
//     pins the stubbed plugin to a dedicated scenario + frozen-now.
//   - e2e-alerts: same built-app surface, holds the per-category
//     test-connection spec (IP-TC-167 alerts scope-missing result strip).
//   - component-plugins: same built-app surface, holds the CP-TC-028 (#662)
//     component-plugin deploy-journey drift guard. Relies on the
//     `clasp-deploy-stub` imperative component plugin fixture being present
//     and built under e2e/fixtures/ so plugin-manager discovers it via
//     ROUBO_USER_PLUGINS_DIR, and on `/test/__register-fixture-project`'s
//     `componentPlugin` option to bind a `deploy` component to it.
//   - agent-plugins: same built-app surface, holds the AP-TC-087 (#1083)
//     configure-Claude-then-launch drift guard. Relies on the `claude-code`
//     bundled overlay under ROUBO_BUNDLED_PLUGINS_DIR (an agent-kind stub whose
//     configSchema mirrors the real plugin) plus the `roubo-e2e-claude-stub`
//     binary on the server's PATH, which captures the spawned child's own argv
//     to AGENT_ARGV_LOG_PATH whenever ROUBO_E2E_AGENT_ARGV_LOG is set.
//     A second agent-kind overlay, `codex-cli` with `roubo-e2e-codex-stub`
//     (#1095, #1128), sits alongside it and carries the AP-TC-056 / AP-TC-105
//     configure-Codex-then-launch drift guard. It mirrors the shipped Codex
//     plugin's configSchema, argv mapping and quiescence window, and its stub
//     captures argv to its OWN CODEX_ARGV_LOG_PATH under the same
//     ROUBO_E2E_AGENT_ARGV_LOG gate, so the two guards' evidence cannot race.
//     It is installed but UNCONSENTED, and a `/test/__reset` disables every
//     plugin that it does not name, so no agent is available to a spec that
//     does not ask for one.
//     A third agent-kind overlay, `gemini-cli` with `roubo-e2e-gemini-stub`
//     (#1127), sits alongside both for the AP-TC-115 marketplace-install-to-
//     launch guard. It is the only one of the three declaring a configSchema
//     (S005 asks for a schema-rendered form), and its property keys deliberately
//     avoid the claude-code overlay's model / effort / mode / extraArgs so the
//     page-wide `config-field-*` count AP-TC-087 reads cannot move. Its stub
//     never writes the argv log.
//     A fourth, `agent-choice-probe` with `roubo-e2e-probe-stub` (#1306), backs
//     the APCC-TC-022 axe audit of the AI Agents screen. Its `probedModel`
//     field is populated by a choice probe that runs the stub, and the stub
//     reads a mode file (PROBE_MODE_PATH, e2e/agent-plugins/_support/
//     probe-mode-path.mjs) to answer resolved, slow or failed. The path is a
//     constant rather than an env var, because the probe spawn strips every
//     ROUBO_* variable and an env value must not steer a filesystem path, so no
//     config change is needed here. /test/__reset empties the probe cache so
//     each test's mode is read afresh.
//     A fifth, `cursor-cli` with `roubo-e2e-cursor-stub` (#1349), backs the
//     APCC-TC-038 set-a-posture-and-rules-then-launch guard. It mirrors the
//     shipped Cursor plugin's posture table, its two rule tiers and its
//     `.cursor/cli.json` rules write, and its stub captures argv to its OWN
//     CURSOR_ARGV_LOG_PATH under the ROUBO_E2E_AGENT_ARGV_LOG gate. The same overlay
//     also carries the APCC-TC-011 configure-a-Cursor-model guard: it mirrors
//     the shipped `model` field, its `choiceProbes` entry and the model and
//     extra-arguments half of the argv mapping, and the stub answers
//     `--list-models` with an excerpt of a real model listing. The APCC-TC-052
//     version-gate guard reuses the pair too: the stub reads a build file
//     (CURSOR_VERSION_PATH, e2e/agent-plugins/_support/cursor-version-path.mjs)
//     to report a build below the floor or inside the window, on the same
//     constant-path terms as PROBE_MODE_PATH. So does the APCC-TC-046
//     completed-turn notification guard: the overlay mirrors the shipped
//     plugin's file-registered `stop` hook and its quiescence fallback, and the
//     stub runs that hook when the spec drops a finish-turn file into the bench
//     worktree. The APCC-TC-031 / APCC-TC-056 jig-session and catalog-install
//     guard reuses all of that: the stub also writes its working directory to
//     CURSOR_CWD_LOG_PATH under the same gate, and the e2e catalog fixture
//     (server/services/catalog-client.ts) lists the overlay as a `cursor-cli`
//     agent-kind entry.
//   - hot-reload: each journey changes an input that Roubo watches while the server
//     runs, and never restarts the server. In a run with E2E_RUN_MODE it drives
//     `npm run dev` or the packaged app in place of the built app (HR-TC-053,
//     e2e/hot-reload/hardening-run-mode.ts). It holds:
//       - HR-TC-001 / HR-TC-045: save roubo.yaml. They read the server's
//         `[input-watcher]` apply lines through GET /test/__input-watcher-log.
//       - HR-TC-002: a bench that runs is stale after a save of roubo.yaml.
//       - HR-TC-011: install a plugin from the marketplace and use it at once.
//       - HR-TC-012: update a plugin while a bench uses it. The benches of this
//         journey and of HR-TC-011 run a container, so both need Docker with the
//         compose command. Their tag `@container` lets CI run them apart from
//         the others (.github/workflows/e2e.yml).
//       - HR-TC-013: rebuild the entry file of a plugin, and launch the new code.
//       - HR-TC-023: change the default agent in Settings and launch with it.
//       - HR-TC-026: add a project to projects.json by hand.
//       - HR-TC-035: a save of roubo.yaml keeps the text of an open form.
//       - HR-TC-039: a change of each input keeps the terminal, the agent session
//         and the component of a bench.
//       - HR-TC-048: the time from a save to its notice, for each input. It takes
//         minutes, so its tag `@budget` leaves it to perf.yml.
//     The bench legs rely on the `process` component overlay under
//     ROUBO_BUNDLED_PLUGINS_DIR, which mirrors the real plugin's translate
//     mapping. Every fixture project binds a component to `process`, so a
//     component starts only in a spec that enables and consents the overlay
//     before it sets up a bench. HR-TC-039 and HR-TC-048 put a copy of it in the
//     user plugins folder, because they also update it.
//   - multi-bench-interaction: the journeys of the terminals and the windows of benches:
//     a bench or a terminal in a window of its own, the split of the terminal area of a
//     bench, and the pile of the benches that wait. MBI-TC-021, the split of one bench,
//     is one of those on the usual server of the worker. A journey that needs a second
//     window, what only the desktop app saves, or its quit, starts the built desktop app
//     itself, on a server and a home of its own (_support/desktop-app.ts). On Linux it
//     needs a display (`xvfb-run`).
//   - product-updates: same built-app surface, holds the update page. A screen comes
//     from its fixture file (client/src/updates-fixtures), because a browser has no
//     updater.
//   - project-settings: same built-app surface, holds the IP-WU-068 specs
//     (IP-TC-177/178/179/182). These rely on the `bundled-overlays/` stub
//     plugins replacing the real github-com / ghe / jira-self-hosted under
//     ROUBO_BUNDLED_PLUGINS_DIR, plus `/test/__register-fixture-project` to
//     hand each spec a registered project pointing at the right overlay.
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  // Each worker has a server of its own, so POST /test/__reset of one spec does
  // not touch the state of another. The tests of one file run in their order.
  workers: WORKERS,
  retries: 0,
  reporter: [[process.env.CI ? "github" : "list"], ["./scripts/e2e-time-reporter.mjs"]],
  use: {
    // A click waits until its element stands still, so each fade and slide of a
    // dialog, a menu or a page is a wait. The app shows none of them to a user who
    // asks for reduced motion (#1973).
    contextOptions: { reducedMotion: "reduce" },
    baseURL: RUN_MODE.baseUrl(WORKER_SERVER),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "e2e-flow",
      testMatch: ["e2e-flow/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "e2e-plugin-grid",
      testMatch: ["plugin-grid/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "connection-status",
      testMatch: ["connection-status/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "cut-list-ui",
      testMatch: ["cut-list-ui/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "e2e-alerts",
      testMatch: ["alerts/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "project-settings",
      testMatch: ["project-settings/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "product-updates",
      testMatch: ["product-updates/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "plugin-lifecycle",
      testMatch: ["plugin-lifecycle/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "component-plugins",
      testMatch: ["component-plugins/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "agent-plugins",
      testMatch: ["agent-plugins/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "hot-reload",
      testMatch: ["hot-reload/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "multi-bench-interaction",
      testMatch: ["multi-bench-interaction/**/*.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // E2E_RUN_MODE chooses between the built app, `npm run dev` and the packaged app
  // (e2e/hot-reload/hardening-run-mode.ts).
  webServer: WORKER_SERVERS.flatMap((server) =>
    RUN_MODE.processes(server).map((own) => ({
      command: own.command,
      env: {
        ROUBO_PORT: String(server.port),
        ROUBO_E2E: "1",
        // USERPROFILE is the home directory on Windows, and TEMP and TMP name its
        // temp directory.
        HOME: server.home,
        USERPROFILE: server.home,
        TMPDIR: server.tmp,
        TEMP: server.tmp,
        TMP: server.tmp,
        // The stubbed plugin (IP-WU-060) and its siblings are in no plugins root by
        // default. From here plugin-manager finds them, next to the bundled overlays.
        ROUBO_USER_PLUGINS_DIR: server.plugins,
        ROUBO_BUNDLED_PLUGINS_DIR: E2E_BUNDLED_PLUGINS_DIR,
        // AP-TC-087 (#1083): make `roubo-e2e-claude-stub` resolvable, and switch on
        // its argv capture. `importLoginShellEnv()` merges the login shell's PATH by
        // prepending only entries this value does not already carry, so the fixture
        // dir survives that merge.
        PATH: [E2E_FIXTURE_BIN_DIR, process.env.PATH ?? ""].filter(Boolean).join(path.delimiter),
        ROUBO_E2E_AGENT_ARGV_LOG: "1",
        // ROUBO_PRODUCTION, which only the packaged app may have, and the ports of
        // the dev client.
        ...own.env,
      },
      url: own.url,
      // A server that already listens on the port belongs to another run, and has
      // the directories of that run.
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
    })),
  ),
});
