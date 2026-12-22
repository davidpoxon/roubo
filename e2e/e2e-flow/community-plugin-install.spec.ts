import { expect, test } from "@playwright/test";
import {
  COMMUNITY_PLUGIN,
  removeCommunityPlugin,
  servePluginRepo,
  type ServedPluginRepo,
} from "./_support/plugin-repo.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";

// IP-TC-159 (IP-US-004/IP-US-007, IP-FR-004/008/009/010/016): the user installs
// a community plugin from a git URL, configures it and uses it.
//
// The case, in one step: "User opens Settings > Plugins, clicks Install > git
// URL, accepts permissions dialog (allowlist, credential slot), enables,
// configures with a PAT, picks sources, sees issues."
//
// The plugin is a repository that `git daemon` serves on the loopback address
// (see _support/plugin-repo.ts). The app clones it, shows the permissions of
// its manifest, and installs it. Its process runs the e2e stub, so the
// `community-plugin-install` scenario gives its sources and its issues.
//
// Two notes on the wording of the case:
//   - The button of the permissions dialog is "Install and enable", so "enables"
//     is not a step of its own. The journey reads the switch of the plugin card.
//   - The sources of a plugin belong to a project, so the journey configures
//     the plugin from the Source tile of a project.

const SCENARIO = "community-plugin-install";
const NOW = "2026-05-24T10:00:00.000Z";
const PROJECT_ID = "ip-tc-159-community-plugin";
const CASE = "IP-TC-159";

let repo: ServedPluginRepo;

test.beforeAll(async () => {
  repo = await servePluginRepo();
});

test.afterAll(async () => {
  await repo.stop();
});

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
  await removeCommunityPlugin(request);
  // The project has a repository, because the project page hides the cut list
  // of a project that has none (#1867).
  await registerFixtureProject(request, { projectId: PROJECT_ID, projectRepo: "acme/widgets" });
});

test.afterEach(async ({ request }) => {
  // The reset drops the project, which lets the app uninstall the plugin.
  await resetWithScenario(request, SCENARIO, NOW);
  await removeCommunityPlugin(request);
});

test("IP-TC-159: install a community plugin from a git URL, configure it, and see its issues", async ({
  page,
  request,
}) => {
  await test.step("Settings > Plugins > Install plugin > Git URL", async () => {
    await page.goto("/settings#plugins");
    await page.getByTestId("install-plugin").click();
    const install = page.getByRole("dialog");
    await expect(
      install.getByRole("tab", { name: "Git URL" }),
      `${CASE}: the Git URL tab is the one that opens`,
    ).toHaveAttribute("aria-selected", "true");
    await install.getByTestId("install-plugin-git-url").fill(repo.url);
    await install.getByTestId("install-plugin-submit").click();
  });

  await test.step("The permissions dialog names the allowlist and the credential slot", async () => {
    const install = page.getByRole("dialog");
    await expect(
      install.getByRole("heading", {
        name: `Install ${COMMUNITY_PLUGIN.name} ${COMMUNITY_PLUGIN.version}?`,
      }),
      `${CASE}: the dialog asks to install the plugin of the repository`,
    ).toBeVisible();
    await expect(install, `${CASE}: the dialog names the git URL`).toContainText(repo.url);
    await expect(
      install.getByRole("region", { name: "Network hosts" }).getByRole("listitem"),
      `${CASE}: the network allowlist of the manifest`,
    ).toHaveText([COMMUNITY_PLUGIN.host]);
    const slot = install.getByRole("region", { name: "Credentials" }).getByRole("listitem");
    await expect(slot, `${CASE}: one credential slot`).toHaveCount(1);
    await expect(slot, `${CASE}: the name of the credential slot`).toContainText(
      COMMUNITY_PLUGIN.slot,
    );
    await expect(slot, `${CASE}: the scope of the credential slot`).toContainText(
      COMMUNITY_PLUGIN.slotScope,
    );
    await expect(slot, `${CASE}: the description of the credential slot`).toContainText(
      COMMUNITY_PLUGIN.slotDescription,
    );
    await install.getByTestId("install-plugin-confirm").click();
    await expect(install, `${CASE}: the dialog closes after the install`).toBeHidden();
  });

  await test.step("The plugin is installed and enabled", async () => {
    const card = page.getByTestId("plugin-card").filter({ hasText: COMMUNITY_PLUGIN.name });
    await expect(card, `${CASE}: the card of the plugin`).toHaveCount(1);
    await expect(
      card.getByTestId("plugin-enable-switch"),
      `${CASE}: the plugin is enabled`,
    ).toBeChecked();
  });

  await test.step("Choose the plugin as the source of a project", async () => {
    await page.goto(`/projects/${PROJECT_ID}/settings`);
    await page.getByTestId("issue-source-choose-integration").click();
    const choose = page.getByRole("dialog");
    // The radio is a visually hidden input: press its label, as a user does.
    await choose.locator("label").filter({ hasText: COMMUNITY_PLUGIN.name }).click();
    await expect(
      choose.getByRole("radio", { name: new RegExp(COMMUNITY_PLUGIN.name) }),
      `${CASE}: the plugin is the chosen integration`,
    ).toBeChecked();
    await choose.getByTestId("switch-integration-confirm").click();
    await expect(choose).toBeHidden();
  });

  await test.step("Configure with a personal access token, and pick the two sources", async () => {
    await page.getByTestId("issue-source-primary-action").click();
    const configure = page.getByRole("dialog", { name: new RegExp(COMMUNITY_PLUGIN.name) });
    const token = configure.getByLabel(COMMUNITY_PLUGIN.tokenFieldTitle);
    await expect(token, `${CASE}: the token field hides its value`).toHaveAttribute(
      "type",
      "password",
    );
    await token.fill("acme-pat-0001");
    await configure.getByTestId("test-connection").click();
    await expect(
      configure.getByTestId("test-result-success"),
      `${CASE}: the connection test passes with the token`,
    ).toBeVisible();
    const picker = configure.getByTestId("source-picker");
    await expect(picker, `${CASE}: the source picker shows`).toBeVisible();
    const sources = picker.getByRole("button", { name: "Select sources" });
    await sources.click();
    // The list is in a popover, outside the dialog.
    await page.getByRole("option", { name: /Widgets/ }).click();
    await page.getByRole("option", { name: /Gadgets/ }).click();
    // The list covers the Save button, and a press outside the list closes it.
    // That press lands on the underlay of the list, so it is a mouse press at a
    // point of the dialog header, and not a click on an element. Escape would
    // close the dialog too.
    const header = await configure.getByTestId("plugin-configure-dialog-header").boundingBox();
    expect(header, `${CASE}: the dialog header has a box`).not.toBeNull();
    await page.mouse.click((header?.x ?? 0) + 8, (header?.y ?? 0) + 8);
    await expect(sources, `${CASE}: the list of sources is closed`).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(sources, `${CASE}: the two sources are picked`).toContainText("Widgets");
    await expect(sources, `${CASE}: the two sources are picked`).toContainText("Gadgets");
    await configure.getByTestId("save-config").click();
    await expect(configure, `${CASE}: the configuration is saved`).toBeHidden();
    const saved = await request.get(`/api/projects/${PROJECT_ID}/integration`);
    const { effective } = (await saved.json()) as {
      effective: { plugin?: string; sources?: Record<string, unknown[]> };
    };
    expect(effective.plugin, `${CASE}: the project uses the plugin`).toBe(COMMUNITY_PLUGIN.id);
    expect(
      Object.values(effective.sources ?? {}).flat(),
      `${CASE}: the project holds the two picked sources`,
    ).toEqual(["acme/widgets", "acme/gadgets"]);
  });

  await test.step("The cut list of the project shows the issues of the plugin", async () => {
    await page.goto(`/projects/${PROJECT_ID}`);
    await expect(
      page.getByText("Widget frame is out of square"),
      `${CASE}: the cut list shows the first issue of the plugin`,
    ).toBeVisible();
    await expect(
      page.getByText("Gadget hinge needs a shim"),
      `${CASE}: the cut list shows the second issue of the plugin`,
    ).toBeVisible();
  });
});
