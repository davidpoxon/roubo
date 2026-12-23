import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  makeOwnedHome,
  startOwnedServer,
  type OwnedHome,
  type OwnedServer,
} from "./_support/owned-server.js";

// IP-TC-158 (IP-US-003, IP-FR-026/027/028): the migration of a legacy
// github.com user at the first start.
//
// The case, in one step: "Pre-populate the state directory of the server with
// auth.json, one legacy project and one bench; start the built server two
// times; observe the migration banner, the token in the credential slot of the
// plugin, the deletion of auth.json, the bench snapshot tagged github-com, and
// no migration, banner or prompt on the second start."
//
// The spec owns its server (see _support/owned-server.ts). It writes the state
// of an earlier Roubo to a home directory of its own: the GitHub token in
// auth.json, one project with a GitHub Project in its roubo.yaml, and one bench
// with an issue that has only a number and a title. Then it starts the built
// server on that home, two times.
//
// The state directory is that of a server which is not the released app, under
// the home directory of the spec. The spec does not call /test/__reset, which
// clears the state that the journey is about. The github.com plugin is its e2e
// overlay with the default scenario of the stub.
//
// One limit of the journey: the keyring of an e2e run is in memory. The journey
// reads that the slot of the plugin holds a value after the first start. It
// cannot show that the value outlives a restart.

const CASE = "IP-TC-158";
const PROJECT_ID = "ip-tc-158-legacy";
const GITHUB_PROJECT = 7;
const LEGACY_ISSUE = { number: 12, title: "Legacy drawer sticks in the winter" };
// An issue of the default scenario of the stub.
const STUB_ISSUE_TITLE = "First widget bug";

let owned: OwnedHome;
let server: OwnedServer | undefined;

function statePath(...parts: string[]): string {
  return path.join(owned.stateDir, ...parts);
}

function readState(): {
  schemaVersion?: number;
  migration?: { status: string; at: string; migratedProjectIds: string[] };
  migrationBannerDismissed?: string;
} {
  return JSON.parse(fs.readFileSync(statePath("state.json"), "utf-8")) as ReturnType<
    typeof readState
  >;
}

/** Write the state of a Roubo from before the plugin runtime. */
function writeLegacyHome(): void {
  const repo = path.join(owned.home, "legacy-repo");
  fs.mkdirSync(path.join(repo, ".roubo"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, ".roubo", "roubo.yaml"),
    `project:
  name: ${PROJECT_ID}
  displayName: Legacy Project
  type: web
  repo: legacy-org/legacy-repo
  github:
    project: ${GITHUB_PROJECT}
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
    base: 4970
benches:
  max: 2
`,
  );
  const workspace = statePath("workspaces", PROJECT_ID, "bench-1");
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(
    statePath("auth.json"),
    JSON.stringify({
      githubToken: "gho_legacy_journey_token",
      username: "legacy-user",
      scopes: ["repo", "project"],
      authorizedAt: "2026-04-01T09:00:00.000Z",
    }),
  );
  fs.writeFileSync(
    statePath("projects.json"),
    JSON.stringify({ projects: [{ id: PROJECT_ID, repoPath: repo }] }),
  );
  // No schemaVersion, and an issue with no integrationId and no externalId.
  fs.writeFileSync(
    statePath("state.json"),
    JSON.stringify({
      benches: [
        {
          id: 1,
          projectId: PROJECT_ID,
          branch: "issue-12-legacy-drawer",
          workspacePath: workspace,
          ports: { app: 4971 },
          createdAt: "2026-04-01T09:00:00.000Z",
          assignedIssue: LEGACY_ISSUE,
        },
      ],
    }),
  );
}

test.beforeAll(() => {
  owned = makeOwnedHome();
  writeLegacyHome();
});

test.afterAll(async () => {
  await server?.stop();
  owned.remove();
});

test("IP-TC-158: a legacy github.com user is migrated at the first start, with a banner, and not again at the second", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const success = page.getByRole("status", { name: "GitHub integration moved to a plugin" });
  let migratedAt = "";

  await test.step("First start: the banner explains the change", async () => {
    server = await startOwnedServer(owned);
    await page.goto(server.baseUrl);
    await expect(success, `${CASE}: the migration banner shows`).toBeVisible();
    await expect(success, `${CASE}: the banner explains the change`).toContainText(
      "Roubo now manages GitHub integration through a plugin. Your projects have been migrated",
    );
    await expect(
      success.getByRole("link", { name: "Learn more" }),
      `${CASE}: the banner links to the docs`,
    ).toHaveAttribute("href", /docs\/integrations\.md#github$/);
  });

  await test.step("The token moved to the keyring, and auth.json is deleted", async () => {
    const slot = await request.get(
      `${server?.baseUrl}/test/__credential-present?pluginId=github-com&slot=github-token`,
    );
    expect(
      ((await slot.json()) as { present: boolean }).present,
      `${CASE}: the token slot of the github.com plugin holds a value`,
    ).toBe(true);
    expect(fs.existsSync(statePath("auth.json")), `${CASE}: auth.json is deleted`).toBe(false);
    const state = readState();
    expect(state.schemaVersion, `${CASE}: the migration is committed`).toBe(1);
    expect(state.migration?.status, `${CASE}: the migration succeeded`).toBe("success");
    expect(state.migration?.migratedProjectIds, `${CASE}: the project is migrated`).toEqual([
      PROJECT_ID,
    ]);
    migratedAt = state.migration?.at ?? "";
    expect(migratedAt, `${CASE}: the migration record has its time`).not.toBe("");
  });

  await test.step("The project uses the github.com plugin with its GitHub Project, and asks for nothing", async () => {
    const integration = await request.get(
      `${server?.baseUrl}/api/projects/${PROJECT_ID}/integration`,
    );
    const { plugin, effective } = (await integration.json()) as {
      plugin: { id: string; installed: boolean; status: string | null };
      effective: { sources?: Record<string, unknown[]> };
    };
    expect(plugin, `${CASE}: the project uses the enabled github.com plugin`).toMatchObject({
      id: "github-com",
      installed: true,
      status: "enabled",
    });
    expect(effective.sources, `${CASE}: the GitHub Project is the source`).toEqual({
      project: [String(GITHUB_PROJECT)],
    });
    expect(
      fs.readFileSync(path.join(owned.home, "legacy-repo", ".roubo", "roubo.yaml"), "utf-8"),
      `${CASE}: the migration does not write to roubo.yaml`,
    ).not.toContain("integration:");

    await page.goto(`${server?.baseUrl}/projects/${PROJECT_ID}`);
    await expect(
      page.getByText(STUB_ISSUE_TITLE),
      `${CASE}: the cut list loads with no sign-in and no pick of a source`,
    ).toBeVisible();
    await expect(page.getByRole("dialog"), `${CASE}: no prompt opens`).toHaveCount(0);
  });

  await test.step("The bench keeps its issue, tagged github-com", async () => {
    const benches = await request.get(`${server?.baseUrl}/api/projects/${PROJECT_ID}/benches`);
    const list = (await benches.json()) as Array<{
      id: number;
      assignedIssue?: { integrationId?: string; externalId?: string; title?: string };
    }>;
    expect(
      list.map((bench) => [bench.id, bench.assignedIssue]),
      `${CASE}: the issue of the bench has the integration and the external id`,
    ).toEqual([
      [
        1,
        { ...LEGACY_ISSUE, integrationId: "github-com", externalId: String(LEGACY_ISSUE.number) },
      ],
    ]);
    await expect(
      page.getByText(LEGACY_ISSUE.title),
      `${CASE}: the bench card shows its issue`,
    ).toBeVisible();
  });

  await test.step("The banner goes away when dismissed", async () => {
    await success.getByRole("button", { name: "Dismiss" }).click();
    await expect(success, `${CASE}: the banner is dismissed`).toHaveCount(0);
    expect(
      readState().migrationBannerDismissed,
      `${CASE}: the dismissal is kept with the key of the migration`,
    ).toBe(migratedAt);
  });

  await test.step("Second start: no migration, no banner, no prompt", async () => {
    await server?.stop();
    server = await startOwnedServer(owned);
    await page.goto(`${server.baseUrl}/projects/${PROJECT_ID}`);
    await expect(
      page.getByText(STUB_ISSUE_TITLE),
      `${CASE}: the cut list loads at the second start`,
    ).toBeVisible();
    await expect(success, `${CASE}: the banner does not come back`).toHaveCount(0);
    await expect(page.getByRole("dialog"), `${CASE}: no prompt opens`).toHaveCount(0);
    expect(readState().migration?.at, `${CASE}: the migration did not run a second time`).toBe(
      migratedAt,
    );
    expect(fs.existsSync(statePath("auth.json")), `${CASE}: auth.json stays deleted`).toBe(false);
  });
});
