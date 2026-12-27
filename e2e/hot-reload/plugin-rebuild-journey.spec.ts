import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { PluginRecord } from "@roubo/shared";
import {
  consentAgent,
  enablePlugin,
  waitForAvailableAgents,
} from "../agent-plugins/_support/agent-env.js";
import {
  allAgentsRow,
  describeSessions,
  openLaunchMenu,
  openTerminalTab,
  waitForLiveSession,
} from "../agent-plugins/_support/agent-launch.js";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { destroyAllSessions } from "../e2e-flow/_support/benches.js";
import { fetchPluginRecord, registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { WORKER_SERVER } from "../worker-servers.js";
import { noticeTexts } from "./_support/input-changes.js";

// HR-TC-013 (HR-US-004): the integration-level drift guard for the hot-reload
// journey "plugin author rebuilds the entry file and the plugin is swapped
// live". It runs against the BUILT app, with the server that Playwright started
// and never restarts.
//
// The assertions follow the authoritative e2e_flow steps of the case, one
// observation per expectation, and never a slice's implementation. Each
// observation routes through the FR-020 failure-output contract
// (../component-plugins/_support/step-runner.ts): a failure names the diverged
// step, the expected versus actual at that step, and the owning slice(s).
//
// The plugins folder of the server under test stands in for `~/.roubo/plugins`
// (../worker-servers.ts). The test writes the plugin there as its author does,
// and a rebuild writes only `dist/index.js`. Each build has a name, which the
// plugin gives to the agent CLI that it launches, and which the CLI prints in
// its terminal.
//
// The case says "status running". The tile of a plugin whose process runs says
// "Enabled", so the journey looks for that word.

const observe = makeObserve("HR-TC-013");

const PLUGIN_ID = "my-agent";
const PLUGIN_NAME = "My Agent";
const BENCH = { projectId: "lantern", benchId: 1 };
const NOTICE_TEXT = `Plugin ${PLUGIN_ID} updated.`;
const SWAP_BUDGET_MS = 2_000;

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "hot-reload-plugin-rebuild",
);
const PLUGIN_DIR = path.join(WORKER_SERVER.plugins, PLUGIN_ID);

// The slices that block this journey, named by title: they are filed in a tracker
// this public repository does not link to (see step-runner.ts).
const SLICE = {
  events: {
    title:
      "input-changed event on the server stream and a non-blocking client notice with targeted refresh",
  },
  pluginsWatch: {
    title:
      "Watch ~/.roubo/plugins: register, swap, and unregister plugins live, inert until consent, converging with the marketplace path",
  },
} as const;

const STEPS: Record<string, JourneyStep> = {
  S001: {
    id: "S001",
    instruction: `With plugin '${PLUGIN_ID}' installed under ~/.roubo/plugins/${PLUGIN_ID} and consented, note its process id`,
    owners: [SLICE.pluginsWatch],
  },
  S002: {
    id: "S002",
    instruction: "Rebuild the plugin so dist/index.js changes",
    owners: [SLICE.pluginsWatch, SLICE.events],
  },
  S003: {
    id: "S003",
    instruction: "Open a terminal on a bench and launch the agent",
    owners: [SLICE.pluginsWatch],
  },
};

/** Write the entry file of the plugin, as its build does. */
function buildEntry(build: string): void {
  const runtime = pathToFileURL(path.join(FIXTURE, "my-agent-runtime.mjs")).href;
  fs.writeFileSync(
    path.join(PLUGIN_DIR, "dist", "index.js"),
    `import { startPlugin } from ${JSON.stringify(runtime)};\nstartPlugin(${JSON.stringify(build)});\n`,
  );
}

function describePlugin(plugin: PluginRecord | undefined): string {
  if (plugin === undefined) return `${PLUGIN_ID} is not registered`;
  const error = plugin.lastError ? ` (${plugin.lastError.message})` : "";
  return `${PLUGIN_ID} is ${plugin.status}${error} with process id ${plugin.pid ?? "none"}`;
}

const runs = (plugin: PluginRecord | undefined) =>
  plugin?.status === "enabled" && plugin.pid !== null;

/** Reset the server, and take the plugin away. A reset does not remove an installed plugin. */
async function resetWithoutPlugin(request: APIRequestContext): Promise<void> {
  const reset = await request.post("/test/__reset", { data: {} });
  expect(reset.status(), "POST /test/__reset").toBe(200);
  const removed = await request.delete(`/api/plugins/${PLUGIN_ID}`);
  expect([200, 404], `DELETE /api/plugins/${PLUGIN_ID}`).toContain(removed.status());
  fs.rmSync(PLUGIN_DIR, { recursive: true, force: true });
}

test.beforeEach(async ({ request }) => {
  await resetWithoutPlugin(request);
});

test.afterEach(async ({ request }) => {
  // The sessions of a bench outlive a reset, and the next spec file of this
  // worker has the same server.
  await destroyAllSessions(request, BENCH);
  await resetWithoutPlugin(request);
});

test("HR-TC-013: a rebuild of the entry file of a plugin swaps its process, and the next launch runs the rebuilt code (S001-S003)", async ({
  page,
  request,
}) => {
  // The waits before an observation reports a divergence add up to more than the
  // default limit of a test.
  test.setTimeout(90_000);

  // Precondition: "Plugin 'my-agent' is installed under ~/.roubo/plugins/my-agent
  // and consented".
  fs.mkdirSync(path.join(PLUGIN_DIR, "dist"), { recursive: true });
  fs.copyFileSync(
    path.join(FIXTURE, "my-agent-plugin.yaml"),
    path.join(PLUGIN_DIR, "roubo-plugin.yaml"),
  );
  fs.writeFileSync(path.join(PLUGIN_DIR, "package.json"), '{ "type": "module" }\n');
  buildEntry("one");
  await expect
    .poll(async () => (await fetchPluginRecord(request, PLUGIN_ID)) !== undefined, {
      message: `precondition: the server registers ${PLUGIN_ID}`,
      timeout: 15_000,
    })
    .toBe(true);
  await consentAgent(request, PLUGIN_ID);
  await enablePlugin(request, PLUGIN_ID);
  await waitForAvailableAgents(request, [PLUGIN_ID]);

  // Precondition: a project with a bench.
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "Run the agent of the plugin author",
        },
      },
    ],
  });

  let oldPid: number | null = null;

  await test.step("S001: with plugin 'my-agent' installed and consented, note its process id", async () => {
    const plugin = await fetchPluginRecord(request, PLUGIN_ID);
    oldPid = plugin?.pid ?? null;
    observe(
      STEPS.S001,
      "S001-O01",
      runs(plugin),
      `${PLUGIN_ID} is enabled and has a process id`,
      describePlugin(plugin),
    );
  });

  await test.step("S002: rebuild the plugin so dist/index.js changes", async () => {
    const stream = page.waitForResponse((r) => r.url().includes("/api/notifications/stream"));
    await page.goto("/settings");
    await stream;
    await page.getByRole("tab", { name: "Plugins", exact: true }).click();
    const tile = page.getByRole("article").filter({ hasText: PLUGIN_NAME });
    await expect(tile, `precondition: the tile of ${PLUGIN_ID}`).toBeVisible();

    // The tile said "Enabled" before the rebuild too, so read it only after the
    // page has the record of the new process. The page gets it after the notice, or
    // from its timed read: the case sets no limit for the tile.
    const pageHasNewProcess = page
      .waitForResponse(
        async (res) => {
          if (new URL(res.url()).pathname !== "/api/plugins" || res.status() !== 200) return false;
          const { plugins } = (await res.json()) as { plugins: PluginRecord[] };
          const listed = plugins.find(({ id }) => id === PLUGIN_ID);
          return runs(listed) && listed?.pid !== oldPid;
        },
        { timeout: 15_000 },
      )
      .then(
        () => true,
        () => false,
      );

    const start = Date.now();
    buildEntry("two");

    let plugin: PluginRecord | undefined;
    const swapped = () => runs(plugin) && plugin?.pid !== oldPid;
    await waitUntil(async () => {
      plugin = await fetchPluginRecord(request, PLUGIN_ID);
      return swapped();
    }, 10_000);
    const elapsed = Date.now() - start;
    observe(
      STEPS.S002,
      "S002-O01",
      swapped() && elapsed <= SWAP_BUDGET_MS,
      `within ${SWAP_BUDGET_MS} ms ${PLUGIN_ID} has a process id other than ${oldPid}`,
      `after ${elapsed} ms ${describePlugin(plugin)}`,
    );

    const notice = page.getByRole("status").filter({ hasText: NOTICE_TEXT });
    await waitUntil(() => notice.isVisible(), 5_000);
    observe(
      STEPS.S002,
      "S002-O02",
      await notice.isVisible(),
      `a notice reads '${NOTICE_TEXT}'`,
      await noticeTexts(page),
    );

    const listed = await pageHasNewProcess;
    const enabled = tile.getByRole("switch", { name: "Enabled", exact: true });
    await waitUntil(() => enabled.isChecked({ timeout: 1_000 }), 2_000);
    observe(
      STEPS.S002,
      "S002-O03",
      listed && (await enabled.count()) === 1,
      `the tile of ${PLUGIN_ID} shows the new process as Enabled`,
      `the page ${listed ? "has" : "does not have"} the new process, and the tile reads ${JSON.stringify(await tile.innerText())}`,
    );
  });

  await test.step("S003: open a terminal on a bench and launch the agent", async () => {
    await openTerminalTab(page, BENCH);
    await openLaunchMenu(page);
    // The row of an agent that cannot launch is disabled, and its name has the
    // reason. The observation reports it, so a click that fails is no error here.
    const row = allAgentsRow(page, PLUGIN_NAME);
    const rowNames = await row.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")),
    );
    await row.click({ timeout: 5_000 }).catch(() => {});

    const { live, seen } = await waitForLiveSession(request, BENCH, PLUGIN_ID);
    const output = page.getByText("my-agent runs build two", { exact: true });
    await waitUntil(async () => live === undefined || (await output.count()) > 0, 10_000);
    observe(
      STEPS.S003,
      "S003-O01",
      live !== undefined && (await output.count()) > 0,
      "the terminal of the agent prints 'my-agent runs build two'",
      `the launch menu lists ${JSON.stringify(rowNames)}; ${describeSessions(seen)}; the page shows ${await page.locator("body").innerText()}`,
    );
  });
});
