import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
} from "@playwright/test";
import {
  FAKE_LOGIN,
  FAKE_USER_CODE,
  startFakeGitHub,
  type FakeGitHub,
} from "./_support/fake-github.js";
import {
  makeOwnedHome,
  startOwnedServer,
  type OwnedHome,
  type OwnedServer,
} from "./_support/owned-server.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";

// IP-TC-156 (IP-US-001, IP-FR-001/005/019/021/034/039): a new user makes
// github.com the issue source of a project and starts a bench from an issue.
//
// The case, in one step: "User opens project, clicks GitHub tab > Connect,
// completes OAuth (stubbed), picks two repos in source picker, sees issues in
// cut list, creates a bench from an issue."
//
// The sign-in runs the device flow of the app from end to end: the Connect
// button, the code on the screen, the approval on the page that GitHub would
// serve, the polls of the server, and the token in the credential slot of the
// plugin. The spec owns its server (see _support/owned-server.ts), which sends
// its GitHub requests to a local fake (see _support/fake-github.ts). The
// github.com plugin is its e2e overlay, and it reports a connection only while
// the host holds a token in its slot.
//
// Three notes on the wording of the case, which is older than the app:
//   - There is no GitHub tab. The sign-in is in the Source tile of the
//     settings of the project.
//   - github.com has no source picker. The user enters one repository, and
//     Roubo derives the sources from it.
//   - The stub gives every issue of its scenario whatever the sources are. So
//     the journey reads the saved repository and the derived source, and does
//     not show that the cut list is narrowed to them.

const CASE = "IP-TC-156";
const SCENARIO = "github-com-first-run";
const NOW = "2026-05-21T12:00:00.000Z";
const PROJECT_ID = "ip-tc-156-first-run";
const REPOSITORY = "acme/widgets";
const ISSUE = { externalId: "acme/widgets#101", title: "Widget login fails after refresh" };
// The client id of the OAuth App of Roubo, and the scopes of a sign-in.
const CLIENT_ID = "Ov23li8FytWzZPHmc7fm";
const SCOPES = "repo read:org read:project security_events";

let fake: FakeGitHub;
let owned: OwnedHome;
let server: OwnedServer;
let api: APIRequestContext;

async function tokenPresent(): Promise<boolean> {
  const res = await api.get("/test/__credential-present?pluginId=github-com&slot=github-token");
  return ((await res.json()) as { present: boolean }).present;
}

test.beforeAll(async () => {
  fake = await startFakeGitHub();
  owned = makeOwnedHome();
  server = await startOwnedServer(owned, {
    ROUBO_E2E_GITHUB_ORIGIN: fake.origin,
    // The journey reads the client id of Roubo in the requests. An empty value
    // keeps a GITHUB_CLIENT_ID of the shell of the developer out of the server.
    GITHUB_CLIENT_ID: "",
  });
  api = await playwrightRequest.newContext({ baseURL: server.baseUrl });
  await resetWithScenario(api, SCENARIO, NOW);
  // A project with no integration and no repository, in a git repository so
  // that a bench gets a real workspace.
  await registerFixtureProject(api, { projectId: PROJECT_ID, gitInit: true });
});

test.afterAll(async () => {
  await api?.dispose();
  await server?.stop();
  await fake?.stop();
  owned?.remove();
});

test("IP-TC-156: a new user signs in to GitHub, names a repository, sees its issues, and starts a bench from one", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const tile = page.getByTestId("issue-source-tile");
  const dialog = page.getByRole("dialog");
  let signedIn: Promise<Response> = Promise.reject(new Error("the sign-in did not start"));
  signedIn.catch(() => undefined);

  await test.step("The user makes github.com the issue source of the project", async () => {
    expect(await tokenPresent(), `${CASE}: no token is stored at the start`).toBe(false);
    await page.goto(`${server.baseUrl}/projects/${PROJECT_ID}/settings`);
    await page.getByTestId("issue-source-choose-integration").click();
    await dialog.locator("label").filter({ hasText: "GitHub.com" }).click();
    await dialog.getByTestId("switch-integration-confirm").click();
    await expect(dialog).toBeHidden();
    await expect(
      tile.getByTestId("connection-status-pill"),
      `${CASE}: with no token the plugin is not connected`,
    ).toHaveAttribute("data-state", "auth-problem");
  });

  await test.step("Connect shows a code, and the user approves it on the page of GitHub", async () => {
    await page.getByTestId("issue-source-primary-action").click();
    await expect(dialog.getByTestId("plugin-configure-dialog-header")).toBeVisible();
    await expect(
      dialog.getByTestId("integration-fields-section"),
      `${CASE}: the form waits for the sign-in`,
    ).toHaveCount(0);

    await dialog.getByTestId("github-connect").click();
    await expect(
      dialog.getByTestId("github-device-code"),
      `${CASE}: the app shows the code that GitHub gave`,
    ).toHaveText(FAKE_USER_CODE);
    expect(fake.deviceCodeRequests, `${CASE}: the app asked for one device code`).toEqual([
      { client_id: CLIENT_ID, scope: SCOPES },
    ]);

    signedIn = page.waitForResponse(
      async (res) =>
        res.url().endsWith("/oauth/device/poll") &&
        ((await res.json()) as { status?: string }).status === "complete",
    );
    const [github] = await Promise.all([
      context.waitForEvent("page"),
      dialog.getByTestId("github-device-open").click(),
    ]);
    await expect(github, `${CASE}: the app opens the address that GitHub gave`).toHaveURL(
      `${fake.origin}/login/device`,
    );
    await github.getByLabel("Code").fill(FAKE_USER_CODE);
    await github.getByRole("button", { name: "Authorize" }).click();
    await expect(github.getByRole("heading")).toHaveText("Your device is now connected.");
    await github.close();
  });

  await test.step("The app takes the token and shows the account", async () => {
    // The server reads the account with the new token and gives it to the
    // page. After that the label of the page comes from the plugin, and the
    // scenario of the stub names the same account.
    expect(
      await (await signedIn).json(),
      `${CASE}: the sign-in ends with the account of the token`,
    ).toEqual({ status: "complete", username: FAKE_LOGIN });
    expect(await tokenPresent(), `${CASE}: the token is in the slot of the plugin`).toBe(true);
    await expect(
      dialog.getByTestId("github-oauth-section"),
      `${CASE}: the app shows the account`,
    ).toContainText(`Connected as ${FAKE_LOGIN}`);
    expect(
      fake.tokenRequests.at(-1),
      `${CASE}: the server asked for the token with the device code`,
    ).toEqual({
      client_id: CLIENT_ID,
      device_code: "fake-device-code",
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    expect(fake.userRequests, `${CASE}: the server read the account with the token`).toHaveLength(
      1,
    );
    await expect(
      dialog.getByTestId("connection-status-pill"),
      `${CASE}: the plugin is connected with the token`,
    ).toHaveAttribute("data-state", "connected");
  });

  await test.step("The user names the repository, and Roubo derives the source", async () => {
    await dialog.getByLabel("Repository").fill(REPOSITORY);
    await dialog.getByTestId("save-config").click();
    await expect(dialog).toBeHidden();

    const projects = (await (await api.get("/api/projects")).json()) as Array<{
      id: string;
      config?: { project?: { repo?: string } };
    }>;
    expect(
      projects.find((project) => project.id === PROJECT_ID)?.config?.project?.repo,
      `${CASE}: the repository is saved in the config of the project`,
    ).toBe(REPOSITORY);

    // The line under the field reads the saved repository, and not the field
    // (#1878). So the journey reads it after Save, with the dialog open again.
    await page.getByTestId("issue-source-primary-action").click();
    await expect(
      dialog.getByTestId("derived-sources-preview"),
      `${CASE}: Roubo derives the source from the repository`,
    ).toHaveText(`Roubo will pull from ${REPOSITORY} · security alerts when enabled on the repo.`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(
      tile.getByTestId("connection-status-pill"),
      `${CASE}: the Source tile shows the connection`,
    ).toHaveAttribute("data-state", "connected");
  });

  await test.step("The cut list shows the issues", async () => {
    await page.goto(`${server.baseUrl}/projects/${PROJECT_ID}`);
    await expect(
      page.getByText(ISSUE.title),
      `${CASE}: the cut list shows the issue`,
    ).toBeVisible();
  });

  await test.step("The user starts a bench from an issue", async () => {
    await page.getByRole("button", { name: /^Bench 1\s*Available$/ }).click();
    await page.getByRole("button", { name: "Pick an issue" }).click();
    await expect(dialog.getByRole("heading", { name: "Pick an issue" })).toBeVisible();
    await dialog.getByText(ISSUE.title).click();
    await expect
      .poll(
        async () => {
          const res = await api.get(`/api/projects/${PROJECT_ID}/benches`);
          const benches = (await res.json()) as Array<{
            assignedIssue?: { externalId?: string; integrationId?: string };
          }>;
          return benches.map((bench) => bench.assignedIssue);
        },
        { message: `${CASE}: a bench has the issue`, timeout: 30_000 },
      )
      .toEqual([
        expect.objectContaining({ externalId: ISSUE.externalId, integrationId: "github-com" }),
      ]);
    const card = page.getByTestId("bench-card-frame");
    await expect(card, `${CASE}: the card of the bench shows the issue`).toContainText(ISSUE.title);
    await expect(
      card,
      `${CASE}: the issue of the bench is of the integration of the project`,
    ).not.toContainText("Issue from previous integration");
  });
});
