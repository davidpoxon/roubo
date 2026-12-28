import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Bench, UserPreferences } from "@roubo/shared";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { readBenches } from "../e2e-flow/_support/benches.js";
import { fetchPluginRecord, registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { noticeTexts } from "./_support/input-changes.js";
import {
  COMPOSE_FIXTURE,
  PLUGIN_ID,
  emptyFirstPartyCatalog,
  linkDockerSettings,
  startPluginSource,
  uninstallPlugin,
  type PluginSource,
} from "./plugin-update-source.js";

// HR-TC-011 (HR-US-003): the integration-level drift guard for the hot-reload
// journey "install a marketplace plugin and use it without a restart". It runs
// against the BUILT app, with the server that Playwright started and never
// restarts. The page is loaded one time, so each change reaches it in place.
//
// The assertions follow the authoritative e2e_flow steps of the case, one
// observation per expectation, and never a slice's implementation. Each
// observation routes through the FR-020 failure-output contract
// (../component-plugins/_support/step-runner.ts): a failure names the diverged
// step, the expected versus actual at that step, and the owning slice(s).
//
// The plugin comes from the marketplace source of the HR-TC-012 journey
// (./plugin-update-source.ts), and the database is its Redis container, so the
// journey needs Docker. The project binds the plugin before it is installed.

const observe = makeObserve("HR-TC-011");

const FIXTURE_CONFIG = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/hot-reload-marketplace-install/.roubo/roubo.yaml",
);
const PROJECT_ID = "lantern";
const PROJECT_NAME = "Lantern";
const COMPONENT = "database";
const PLUGIN_NAME = "Database";
const NOTICE_TEXT = `Plugin ${PLUGIN_ID} installed.`;
const BUDGET_MS = 2_000;
const WAIT_MS = 5_000;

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
  newBench: {
    title: "E2E: Save roubo.yaml and set up a new bench with the new definition, no relaunch",
  },
} as const;

const STEPS = {
  S001: {
    id: "S001",
    instruction: "Open Settings > Plugins > Marketplace and click Install on 'database'",
    owners: [SLICE.pluginsWatch],
  },
  S002: {
    id: "S002",
    instruction: "Confirm the install",
    owners: [SLICE.pluginsWatch, SLICE.events],
  },
  S003: {
    id: "S003",
    instruction: "Look at the status on the 'database' tile",
    owners: [SLICE.pluginsWatch],
  },
  S004: {
    id: "S004",
    instruction: "Set up a bench on a project that binds a database component",
    owners: [SLICE.pluginsWatch, SLICE.newBench],
  },
} satisfies Record<string, JourneyStep>;

/**
 * Do the clicks of a step. A click that finds no control is a divergence of the
 * step, so the answer is the text for its next observation, or "" for no miss.
 */
async function missedControl(page: Page, clicks: () => Promise<void>): Promise<string> {
  try {
    await clicks();
    return "";
  } catch (err) {
    return `${(err as Error).message}; the page shows ${await page.locator("body").innerText()}`;
  }
}

/** Empty the server. A reset keeps an installed plugin, so that goes too. */
async function emptyServer(request: APIRequestContext): Promise<void> {
  const reset = await request.post("/test/__reset", { data: {} });
  expect(reset.status(), "POST /test/__reset").toBe(200);
  await uninstallPlugin(request);
}

/** Turn auto-start on or off, so that "Set up bench" also starts the components or does not. */
async function setAutoStart(request: APIRequestContext, on: boolean): Promise<void> {
  const settings = (await (await request.get("/api/settings")).json()) as UserPreferences;
  const benches = { enforceIssueDependencies: false, ...settings.benches, autoStartComponents: on };
  const saved = await request.put("/api/settings", { data: { ...settings, benches } });
  expect(saved.status(), `PUT /api/settings with auto-start ${on}`).toBe(200);
}

let source: PluginSource | undefined;
let benchSetUp = false;

test.beforeEach(async ({ request }) => {
  await emptyServer(request);
  source = await startPluginSource();
});

test.afterEach(async ({ request }) => {
  try {
    // The container is not a child of the server, so it would outlive the run.
    if (benchSetUp) {
      await request.post(`/api/projects/${PROJECT_ID}/benches/1/stop`, { data: {} });
      const project = `roubo-${PROJECT_ID}-bench-1`;
      execFileSync("docker", ["compose", "-p", project, "down", "--volumes"], { stdio: "pipe" });
    }
  } finally {
    benchSetUp = false;
    await source?.stop();
    source = undefined;
    // The settings outlive a reset, and the next spec file has the same server.
    await setAutoStart(request, false);
    await emptyServer(request);
  }
});

test("HR-TC-011: a plugin installed from the marketplace runs at once, and a new bench provisions its component (S001-S004) @container", async ({
  page,
  request,
}) => {
  // On a runner of CI a missing Docker is a failure, so that the case cannot go
  // unproven there.
  test.skip(
    !process.env.CI && spawnSync("docker", ["compose", "ls"], { timeout: 20_000 }).status !== 0,
    "the database of HR-TC-011 needs Docker with the compose command",
  );
  // The first run on a machine downloads the Redis image.
  test.setTimeout(120_000);
  linkDockerSettings();
  await setAutoStart(request, true);

  // Precondition: "A project 'lantern' is registered", with a database component.
  const { repoPath } = await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
  });
  fs.copyFileSync(COMPOSE_FIXTURE, path.join(repoPath, "docker-compose.yml"));
  fs.copyFileSync(FIXTURE_CONFIG, path.join(repoPath, ".roubo", "roubo.yaml"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoPath, stdio: "pipe" });
  git("add", "docker-compose.yml", ".roubo/roubo.yaml");
  git("commit", "--quiet", "--no-gpg-sign", "--message", "Add the database");
  await expect
    .poll(async () => (await request.get(`/api/projects/${PROJECT_ID}/config`)).text(), {
      message: "precondition: the server applies the roubo.yaml with the database",
    })
    .toContain("docker-compose.yml");

  // Precondition: "'database' is not installed", and the marketplace has it.
  await emptyFirstPartyCatalog(request);
  await source?.release(request, "1.0.0");
  expect(
    await fetchPluginRecord(request, PLUGIN_ID),
    "precondition: 'database' is not installed",
  ).toBeUndefined();

  const stream = page.waitForResponse((r) => r.url().includes("/api/notifications/stream"));
  await page.goto("/settings");
  await stream;

  const dialog = page.getByRole("dialog", { name: `Install ${PLUGIN_NAME}?` });
  const tile = page
    .getByRole("region", { name: "Installed plugins" })
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: PLUGIN_NAME, exact: true }) });

  await test.step("S001: open Settings > Plugins > Marketplace and click Install on 'database'", async () => {
    const missed = await missedControl(page, async () => {
      await page.getByRole("tab", { name: "Marketplace", exact: true }).click({ timeout: WAIT_MS });
      await page
        .getByRole("article")
        .filter({ hasText: PLUGIN_ID })
        .getByRole("button", { name: "Install", exact: true })
        .click({ timeout: WAIT_MS });
    });
    await waitUntil(async () => missed !== "" || dialog.isVisible(), WAIT_MS);
    observe(
      STEPS.S001,
      "S001-O01",
      await dialog.isVisible(),
      `the install confirm dialog 'Install ${PLUGIN_NAME}?' opens`,
      missed || `the page shows ${await page.locator("body").innerText()}`,
    );
  });

  await test.step("S002: confirm the install", async () => {
    let confirmedAt = Date.now();
    const missed = await missedControl(page, async () => {
      await dialog
        .getByText("I understand this plugin runs with my privileges")
        .click({ timeout: WAIT_MS });
      confirmedAt = Date.now();
      await dialog.getByRole("button", { name: "Install plugin" }).click({ timeout: WAIT_MS });
      // The installed plugins are on the Plugins tab.
      await page.getByRole("tab", { name: "Plugins", exact: true }).click({ timeout: WAIT_MS });
    });
    await waitUntil(async () => missed !== "" || tile.isVisible(), WAIT_MS);
    const elapsed = Date.now() - confirmedAt;
    const shown = await tile.isVisible();
    observe(
      STEPS.S002,
      "S002-O01",
      shown && elapsed <= BUDGET_MS,
      `within ${BUDGET_MS} ms the tile '${PLUGIN_ID}' appears under the installed plugins`,
      missed || `after ${elapsed} ms the tile is ${shown ? "shown" : "not shown"}`,
    );

    // The whole text: a notice that also names a consent step is a divergence.
    const notice = page
      .getByTestId("input-change-notices")
      .getByText(NOTICE_TEXT, { exact: true })
      .first();
    await waitUntil(() => notice.isVisible(), WAIT_MS);
    observe(
      STEPS.S002,
      "S002-O02",
      await notice.isVisible(),
      `a notice reads '${NOTICE_TEXT}'`,
      await noticeTexts(page),
    );
  });

  await test.step("S003: look at the status on the 'database' tile", async () => {
    const enabled = tile.getByText("Enabled", { exact: true });
    const running = async () => {
      const record = await fetchPluginRecord(request, PLUGIN_ID);
      return record?.status === "enabled" && typeof record.pid === "number";
    };
    await waitUntil(async () => (await enabled.isVisible()) && (await running()), WAIT_MS);

    const consent = await request.get(`/api/plugins/${PLUGIN_ID}/consent`);
    const { consentedAt } = (await consent.json()) as { consentedAt?: string };
    const asked =
      (await tile.getByRole("button", { name: "Review permissions" }).isVisible()) ||
      (await page.getByRole("dialog").count()) > 0;
    const record = await fetchPluginRecord(request, PLUGIN_ID);
    observe(
      STEPS.S003,
      "S003-O01",
      (await enabled.isVisible()) && (await running()) && consentedAt !== undefined && !asked,
      "the plugin runs, its consent is recorded, and nothing asks for a consent step",
      `plugin ${record?.status ?? "missing"} with pid ${record?.pid}, consent recorded: ${consentedAt ?? "no"}, consent asked: ${asked}; the tile reads ${(await tile.allInnerTexts()).join()}`,
    );
  });

  await test.step("S004: set up a bench on a project that binds a database component", async () => {
    benchSetUp = true;
    const missed = await missedControl(page, async () => {
      await page
        .getByRole("navigation")
        .getByRole("button", { name: PROJECT_NAME, exact: true })
        .click({ timeout: WAIT_MS });
      await page
        .getByRole("button", { name: "Set up bench", exact: true })
        .click({ timeout: WAIT_MS });
      await page
        .getByRole("dialog", { name: "Set up bench" })
        .getByRole("button", { name: "Set up", exact: true })
        .click({ timeout: WAIT_MS });
    });

    let bench: Bench | undefined;
    await waitUntil(async () => {
      [bench] = await readBenches(request, PROJECT_ID);
      const { status, containerId } = bench?.components[COMPONENT] ?? {};
      const runs = status === "running" && containerId !== undefined;
      return missed !== "" || bench?.status === "error" || runs || status === "error";
    }, 90_000);
    const database = bench?.components[COMPONENT];
    // Docker itself says whether the container that the bench names runs.
    const container = spawnSync(
      "docker",
      ["inspect", "--format", "{{.State.Status}}", database?.containerId ?? "none"],
      { encoding: "utf-8", timeout: 20_000 },
    );
    // With no docker program there is no output, and the error says so.
    const state = container.error
      ? container.error.message
      : container.stdout.trim() || container.stderr.trim();
    observe(
      STEPS.S004,
      "S004-O01",
      database?.status === "running" && state === "running",
      `the bench provisions '${COMPONENT}': the component and its container run`,
      missed ||
        `bench ${bench?.status ?? "missing"}, '${COMPONENT}' ${database?.status ?? "missing"} (${database?.error ?? "no error"}), container ${database?.containerId}: ${state}`,
    );
  });
});
