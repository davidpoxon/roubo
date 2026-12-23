import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  COMMUNITY_PLUGIN,
  removeCommunityPlugin,
  servePluginRepo,
  type ServedPluginRepo,
} from "./_support/plugin-repo.js";
import { resetWithScenario } from "./_support/scenario.js";

// IP-TC-160 (IP-US-005, IP-FR-024/025): a project requires a community plugin
// that is not installed.
//
// The case, in one step: "Open a project whose roubo.yaml references plugin
// "acme-custom" not installed; the Missing-plugin prompt offers Install from URL
// or Cancel; user installs from URL; project loads."
//
// The project is a directory that the spec writes, with a committed
// `integration` block that names the plugin, its git URL and one source. The
// git URL is of a repository that `git daemon` serves on the loopback address
// (see _support/plugin-repo.ts). After the install the process of the plugin
// runs the e2e stub, so the `missing-plugin-prompt` scenario gives its issues.
//
// One note on the wording of the case: the prompt has no "Cancel". Its other
// buttons are "Skip for now" and "Use a different source".

const SCENARIO = "missing-plugin-prompt";
const NOW = "2026-05-24T11:00:00.000Z";
const PROJECT_ID = "ip-tc-160-missing-plugin";
const CASE = "IP-TC-160";

let repo: ServedPluginRepo;
let projectDir: string;

function rouboYaml(pluginSource: string): string {
  return `project:
  name: ${PROJECT_ID}
  displayName: Missing Plugin Journey
  type: web
  repo: acme/widgets
layout:
  type: single-repo
components:
  app:
    plugin:
      id: process
    config:
      command: "echo noop"
ports:
  app:
    base: 4960
benches:
  max: 1
integration:
  plugin: ${COMMUNITY_PLUGIN.id}
  pluginSource: ${pluginSource}
  sources:
    items:
      - acme/widgets
`;
}

test.beforeAll(async () => {
  repo = await servePluginRepo();
  projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-e2e-ip-tc-160-")));
  fs.mkdirSync(path.join(projectDir, ".roubo"));
  fs.writeFileSync(path.join(projectDir, ".roubo", "roubo.yaml"), rouboYaml(repo.url));
});

test.afterAll(async () => {
  await repo.stop();
  fs.rmSync(projectDir, { recursive: true, force: true });
});

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
  await removeCommunityPlugin(request);
  const registered = await request.post("/api/projects", { data: { repoPath: projectDir } });
  expect(registered.status(), "register the project that names the plugin").toBe(201);
  expect(((await registered.json()) as { id: string }).id).toBe(PROJECT_ID);
});

test.afterEach(async ({ request }) => {
  // The reset drops the project, which lets the app uninstall the plugin.
  await resetWithScenario(request, SCENARIO, NOW);
  await removeCommunityPlugin(request);
});

test("IP-TC-160: a project that names a plugin that is not installed offers the install, and loads after it", async ({
  page,
  request,
}) => {
  const prompt = page.getByRole("dialog", { name: "Plugin needed for this project" });

  await test.step("Open the project: the prompt names the plugin and its source", async () => {
    await page.goto(`/projects/${PROJECT_ID}`);
    await expect(prompt, `${CASE}: the prompt opens with the project`).toBeVisible();
    await expect(prompt, `${CASE}: the prompt names the plugin`).toContainText(
      `references plugin ${COMMUNITY_PLUGIN.id}, which isn't installed locally`,
    );
    await expect(
      prompt.getByTestId("missing-plugin-suggested-source"),
      `${CASE}: the prompt shows the git URL of roubo.yaml`,
    ).toHaveText(repo.url);
  });

  await test.step("The prompt offers the install from the URL, and a way out", async () => {
    await expect(
      prompt.getByTestId("missing-plugin-one-click-install"),
      `${CASE}: the install from the URL`,
    ).toContainText("Install from ");
    await expect(
      prompt.getByTestId("missing-plugin-skip"),
      `${CASE}: the way out of the prompt`,
    ).toHaveText("Skip for now");
    await expect(
      prompt.getByTestId("missing-plugin-use-different-source"),
      `${CASE}: another source`,
    ).toHaveText("Use a different source");
    const before = await request.get(`/api/projects/${PROJECT_ID}/integration`);
    expect(
      ((await before.json()) as { plugin: { installed: boolean } }).plugin.installed,
      `${CASE}: the plugin is not installed before the user answers`,
    ).toBe(false);
  });

  await test.step("Install from the URL, and accept the permissions", async () => {
    await prompt.getByTestId("missing-plugin-one-click-install").click();
    const install = page.getByRole("dialog", {
      name: `Install ${COMMUNITY_PLUGIN.name} ${COMMUNITY_PLUGIN.version}?`,
    });
    await expect(install, `${CASE}: the permissions of the plugin`).toBeVisible();
    await expect(
      install.getByRole("region", { name: "Network hosts" }).getByRole("listitem"),
      `${CASE}: the network allowlist of the manifest`,
    ).toHaveText([COMMUNITY_PLUGIN.host]);
    await install.getByTestId("install-plugin-confirm").click();
    await expect(page.getByRole("dialog"), `${CASE}: no dialog is left`).toHaveCount(0);
  });

  await test.step("The project loads with the plugin", async () => {
    const after = await request.get(`/api/projects/${PROJECT_ID}/integration`);
    const state = (await after.json()) as {
      plugin: { installed: boolean; status: string | null };
      effective: { sources?: Record<string, unknown[]> };
    };
    expect(state.plugin.installed, `${CASE}: the plugin is installed`).toBe(true);
    expect(state.plugin.status, `${CASE}: the plugin is enabled`).toBe("enabled");
    expect(
      Object.values(state.effective.sources ?? {}).flat(),
      `${CASE}: the project keeps the source of its roubo.yaml`,
    ).toEqual(["acme/widgets"]);
    await expect(
      page.getByText("Widget drawer sticks in the winter"),
      `${CASE}: the cut list shows the issue of the plugin, with no press of Retry`,
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByText("Widget drawer sticks in the winter"),
      `${CASE}: the cut list shows the issue after a reload`,
    ).toBeVisible();
    await expect(prompt, `${CASE}: the prompt does not come again`).toHaveCount(0);
  });
});
