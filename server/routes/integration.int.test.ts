// The integration routes over real projects, real override files and a plugin
// that runs as a process. The keychain is the only stand-in: it belongs to the
// user of the machine.
import { keychain } from "../test/live-keychain.js";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import request from "supertest";
import type { IntegrationConfig, RegisteredProject } from "@roubo/shared";
import router from "./integration.js";
import * as overrides from "../services/integration-overrides.js";
import { parseConfig } from "../services/config-parser.js";
import { getRouboDir } from "../services/state.js";
import { appWith } from "../test/app.js";
import { useLivePlugins } from "../test/live-plugins.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { makePermissions } from "../../shared/test/plugins.js";
import { expectConsole } from "../../shared/test/console.js";

const app = appWith("/", router);

const live = useLiveProjects();
const configSchema = {
  type: "object",
  properties: {
    instance: { type: "string", title: "Instance URL" },
    token: { type: "string", format: "password", title: "Personal access token" },
    allowSelfSignedTls: { type: "boolean", title: "Allow self-signed TLS" },
    sources: { type: "array" },
  },
};
const permissions = makePermissions({
  credentials: { slots: [{ slot: "token", scope: "read", description: "For API calls" }] },
});
const icon = "data:image/svg+xml;utf8,<svg/>";
const plugin = useLiveTracker("github-com", {
  name: "GitHub.com",
  icon,
  configSchema,
  permissions,
  defaultIntegrationConfig: { excludedStatusCategories: ["Done"] },
});
// This host starts none of these: only their manifests matter to a route.
useLivePlugins("tracker", [
  { id: "from-the-future", kind: "integration", roubo: "^99.0.0" },
  { id: "an-agent", name: "An agent", kind: "agent", roubo: "^99.0.0" },
  { id: "a-component", name: "A component", kind: "component", roubo: "^99.0.0" },
]);

const integrations = path.join(getRouboDir(), "integrations");
const overrideFile = path.join(integrations, "demo.yaml");

beforeEach(() => {
  fs.rmSync(integrations, { recursive: true, force: true });
});

/** A project with this `integration` in its `roubo.yaml`, and this override of the user. */
function given(committed?: IntegrationConfig, override?: IntegrationConfig): RegisteredProject {
  if (override) overrides.saveOverride("demo", { schemaVersion: 1, integration: override });
  return live.addProject("demo", committed ? { integration: committed } : {});
}

/** The override that is saved for the project now. */
const saved = () => overrides.loadOverride("demo")?.integration;

const requests = {
  state: () => request(app).get("/demo/integration"),
  promote: () => request(app).post("/demo/integration/promote"),
  choose: (body: object) => request(app).put("/demo/integration/override").send(body),
  test: (config: object) => request(app).post("/demo/integration/test").send({ config }),
  configure: (body: object) => request(app).put("/demo/integration/config").send(body),
  saveSources: (body: object) => request(app).put("/demo/integration/sources").send(body),
  read: (rest: string) => request(app).get(`/demo/integration/${rest}`),
};

describe("a project that the server does not know", () => {
  it.each([
    ["get", "integration"],
    ["put", "integration/override", { plugin: "github-com" }],
    ["post", "integration/test", { config: {} }],
    ["put", "integration/config", { instance: "https://ghe.example" }],
    ["get", "integration/sources"],
    ["put", "integration/sources", { sources: { items: ["org/a"] } }],
    ["get", "integration/filter-facets"],
    ["get", "integration/facet-options?facetId=milestone"],
    ["get", "integration/source-options?category=project"],
    ["get", "integration/status-categories"],
  ] as const)("answers 404 to %s %s", async (method, route, body?: object) => {
    const res = await request(app)[method](`/missing/${route}`).send(body);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });

  it("answers 404 with its code to a promote", async () => {
    const res = await request(app).post("/missing/integration/promote");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Project not found", code: "PROJECT_NOT_FOUND" });
  });
});

describe("a project with no plugin", () => {
  const none = "No active integration plugin for this project";
  it.each([
    ["the sources", () => requests.read("sources"), 409, { error: none }],
    ["the facets", () => requests.read("filter-facets"), 409, { error: none }],
    ["the facet options", () => requests.read("facet-options?facetId=a"), 409, { error: none }],
    [
      "the source options",
      () => requests.read("source-options?category=board"),
      409,
      { error: none },
    ],
    [
      "the status categories",
      () => requests.read("status-categories"),
      200,
      { supported: false, categories: [] },
    ],
    ["a test", () => requests.test({}), 503, { error: "no-active-integration" }],
    [
      "a change of its config",
      () => requests.configure({ instance: "https://ghe.example" }),
      409,
      { error: "no-active-integration" },
    ],
  ])("answers a request for %s", async (_what, send, status, body) => {
    given();

    const res = await send();

    expect(res.status).toBe(status);
    expect(res.body).toEqual(body);
    expect(saved()).toBeUndefined();
  });
});

describe("an override file that is not valid", () => {
  it.each([
    ["a read", 500, () => requests.state()],
    ["a promote", 400, () => requests.promote()],
    ["another plugin", 400, () => requests.choose({ plugin: "github-com" })],
    ["a new config", 400, () => requests.configure({ instance: "https://ghe.example" })],
    ["new sources", 400, () => requests.saveSources({ sources: { items: ["org/a"] } })],
  ])("refuses %s with %i and the field, and keeps the file", async (_what, status, send) => {
    given({ plugin: "github-com" });
    const broken = "schemaVersion: 1\nintegration:\n  plugin: 5\n";
    fs.mkdirSync(integrations, { recursive: true });
    fs.writeFileSync(overrideFile, broken);

    const res = await send();

    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({
      code: "SCHEMA",
      fieldErrors: [{ path: "integration.plugin", message: expect.stringMatching(/string/) }],
    });
    expect(fs.readFileSync(overrideFile, "utf8")).toBe(broken);
  });
});

describe("GET /:projectId/integration", () => {
  it("answers with nothing configured", async () => {
    given();

    const res = await requests.state();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      effective: {},
      committed: null,
      override: null,
      plugin: null,
      captionKey: "none",
      integrationMismatch: null,
    });
  });

  it("says that the plugin of the project is not installed", async () => {
    given({ plugin: "jira-self-hosted" });

    const res = await requests.state();

    expect(res.body.plugin).toEqual({
      id: "jira-self-hosted",
      installed: false,
      status: null,
      manifest: null,
    });
    expect(res.body.captionKey).toBe("yaml-only");
  });

  // #454: the defaults of the plugin go with it, for the Configure dialog. The
  // header of the dialog draws the icon. For a plugin with no icon it draws a glyph
  // that depends on the source (IP-TC-109).
  it("answers with the plugin and what its manifest declares", async () => {
    given({ plugin: "github-com" });

    const res = await requests.state();

    expect(res.body.plugin).toEqual({
      id: "github-com",
      installed: true,
      status: "enabled",
      source: "user",
      manifest: {
        name: "GitHub.com",
        icon,
        configSchema,
        permissions,
        defaultIntegrationConfig: { excludedStatusCategories: ["Done"] },
      },
    });
    expect(res.body.captionKey).toBe("yaml-only");
  });

  it("puts the override of the user over the config of the team", async () => {
    given(undefined, { plugin: "github-com" });

    const own = await requests.state();

    expect(own.body).toMatchObject({
      effective: { plugin: "github-com" },
      committed: null,
      override: { plugin: "github-com" },
      captionKey: "override-only",
    });

    live.saveConfig("demo", { integration: { plugin: "ghe", pageSize: 20 } });
    const both = await requests.state();

    expect(both.body).toMatchObject({
      effective: { plugin: "github-com", pageSize: 20 },
      committed: { plugin: "ghe" },
      captionKey: "yaml-and-override",
    });
  });

  const [oldHost, newHost] = ["https://ghe.old.example", "https://ghe.new.example"];
  it.each([
    [
      "another plugin",
      { plugin: "github-com" },
      { plugin: "ghe", instance: newHost },
      {
        committedPlugin: "github-com",
        effectivePlugin: "ghe",
        committedInstance: null,
        effectiveInstance: newHost,
      },
    ],
    [
      "another instance",
      { plugin: "ghe", instance: oldHost },
      { plugin: "ghe", instance: newHost },
      {
        committedPlugin: "ghe",
        effectivePlugin: "ghe",
        committedInstance: oldHost,
        effectiveInstance: newHost,
      },
    ],
    ["the same plugin and instance", { plugin: "ghe", instance: oldHost }, undefined, null],
    ["a plugin that the team has not named", undefined, { plugin: "ghe" }, null],
  ])("compares %s of the user with the team", async (_what, committed, override, mismatch) => {
    given(committed, override);

    const res = await requests.state();

    expect(res.body.integrationMismatch).toEqual(mismatch);
  });
});

describe("POST /:projectId/integration/promote", () => {
  it("writes the plugin and the instance of the user to roubo.yaml", async () => {
    const { repoPath } = given(
      { plugin: "github-com", sources: { Repository: ["org/a"] } },
      { plugin: "ghe", instance: "https://ghe.example" },
    );

    const res = await requests.promote();

    expect(res.status).toBe(200);
    expect(res.body.integrationMismatch).toBeNull();
    expect(parseConfig(repoPath).config?.integration).toEqual({
      plugin: "ghe",
      instance: "https://ghe.example",
    });
  });

  it("answers 400 with the code when there is no plugin to promote", async () => {
    given();

    const res = await requests.promote();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "No active integration plugin to promote",
      code: "NO_ACTIVE_PLUGIN",
    });
  });
});

describe("PUT /:projectId/integration/override", () => {
  it.each([[{}], [{ plugin: "" }]])("refuses the body %j", async (body) => {
    given();

    const res = await requests.choose(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/plugin/i);
    expect(saved()).toBeUndefined();
  });

  it("saves the first plugin that a user chooses", async () => {
    given({ plugin: "ghe" });

    const res = await requests.choose({ plugin: "github-com" });

    expect(res.status).toBe(200);
    expect(res.body.effective.plugin).toBe("github-com");
    expect(saved()).toEqual({ plugin: "github-com" });
  });

  it("keeps the instance, and drops the sources of the plugin before", async () => {
    given(undefined, {
      plugin: "ghe",
      instance: "https://ghe.example",
      sources: { repos: ["org/a"] },
    });

    await requests.choose({ plugin: "github-com" }).expect(200);

    expect(saved()).toEqual({ plugin: "github-com", instance: "https://ghe.example" });
  });

  // #1868: an agent plugin or a component plugin cannot be an issue source.
  it.each([
    ["an-agent", "An agent"],
    ["a-component", "A component"],
  ])("refuses the installed plugin %s and saves nothing", async (id, name) => {
    given();

    const res = await requests.choose({ plugin: id });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("NOT_AN_INTEGRATION_PLUGIN");
    expect(res.body.error).toContain(name);
    expect(saved()).toBeUndefined();
  });
});

describe("POST /:projectId/integration/test", () => {
  const JANE = { externalId: "u-1", displayName: "Jane Doe" };
  const issuesRow = { category: "issues", label: "Issues", status: "ok" };
  const token = "ghp_secret_value";

  beforeEach(() => {
    plugin.acceptToken("token", token);
    plugin.answer("getCurrentUser", JANE);
  });

  it("refuses a body with no config", async () => {
    given({ plugin: "github-com" });

    const res = await request(app).post("/demo/integration/test").send({});

    expect(res.status).toBe(400);
  });

  it("answers 503 with the status of a plugin that does not run", async () => {
    given({ plugin: "from-the-future" });

    const res = await requests.test({});

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: "plugin-not-enabled",
      pluginId: "from-the-future",
      status: "incompatible",
    });
  });

  // The plugin reads the token from the host in validateConfig, so the token has
  // to be in the keychain before that call.
  it("saves the token, checks the config, and answers with the user", async () => {
    given({ plugin: "github-com" });
    const config = { instance: "https://ghe.example", token, allowSelfSignedTls: false };

    const res = await requests.test(config);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, identity: JANE, categories: [issuesRow] });
    expect(keychain.secret("github-com", "token")).toBe(token);
    expect(plugin.calls().map((call) => call.method)).toEqual(["validateConfig", "getCurrentUser"]);
    expect(plugin.callsOf("validateConfig")).toEqual([{ config }]);
  });

  it("answers an error of the kind auth for a token that is refused (TC-060)", async () => {
    given({ plugin: "github-com" });

    const res = await requests.test({ token: "another" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: false,
      error: { kind: "auth", message: "token: 401 Unauthorized" },
    });
  });

  it.each([
    ["network", "getaddrinfo ENOTFOUND jira.invalid"], // TC-061
    ["tls", "self-signed certificate in certificate chain"], // TC-062
    ["other", "kaboom"],
  ])("answers an error of the kind %s for: %s", async (kind, message) => {
    given({ plugin: "github-com" });
    plugin.refuse("validateConfig", message);

    const res = await requests.test({ instance: "https://jira.invalid" });

    expect(res.body.ok).toBe(false);
    expect(res.body.error.kind).toBe(kind);
    expect(res.body.error.message).toContain(message);
  });

  it("refuses a user that has no name", async () => {
    given({ plugin: "github-com" });
    plugin.answer("getCurrentUser", { externalId: "" });

    const res = await requests.test({ token });

    expect(res.body).toEqual({
      ok: false,
      error: { kind: "other", message: "Plugin returned an invalid getCurrentUser response." },
    });
  });

  it("answers 500 when the keychain does not take the token", async () => {
    given({ plugin: "github-com" });
    keychain.refuse("keychain locked");

    const res = await requests.test({ token });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "credential-store-failed", message: "keychain locked" });
    expect(plugin.calls()).toEqual([]);
  });

  const widget = {
    externalId: "octo/widget",
    includeCodeQLAlerts: true,
    includeDependabotAlerts: true,
  };
  const codeScanning = { category: "code-scanning", label: "Code Scanning alerts" };
  const dependabot = { category: "dependabot", label: "Dependabot alerts" };

  // WU-041, FR-047: each alert category of the sources has its own result.
  it("asks the plugin for the alert categories that the sources have on", async () => {
    given({ plugin: "github-com", sources: { Repository: [widget] } });
    plugin.answer("probeAlertCategories", {
      reports: [
        { category: "code-scanning", status: "ok", httpStatus: 200 },
        { category: "dependabot", status: "scope-missing", detail: "missing scope" },
      ],
    });

    const res = await requests.test({ token });

    expect(res.body.categories).toEqual([
      issuesRow,
      { ...codeScanning, status: "ok", httpStatus: 200 },
      { ...dependabot, status: "scope-missing", detail: "missing scope" },
    ]);
    expect(plugin.callsOf("probeAlertCategories")).toEqual([
      {
        sources: [{ kind: "repo", ...widget }],
        enabledCategories: ["code-scanning", "dependabot"],
        timeoutMsPerProbe: 5000,
      },
    ]);
  });

  it("asks for no alert category when no source has one on", async () => {
    given({ plugin: "github-com", sources: { Repository: [{ externalId: "octo/widget" }] } });
    plugin.answer("probeAlertCategories", { reports: [] });

    const res = await requests.test({ token });

    expect(res.body).toEqual({ ok: true, identity: JANE, categories: [issuesRow] });
    expect(plugin.callsOf("probeAlertCategories")).toEqual([]);
  });

  it("answers with the issues only when the plugin has no such request", async () => {
    given({ plugin: "github-com", sources: { Repository: [widget] } });

    const res = await requests.test({ token });

    expect(res.body).toEqual({ ok: true, identity: JANE, categories: [issuesRow] });
  });

  it("marks each category as an error, and not the test, when the request fails", async () => {
    given({ plugin: "github-com", sources: { Repository: [widget] } });
    plugin.refuse("probeAlertCategories", "plugin crashed");

    const res = await requests.test({ token });

    const failed = { status: "error", detail: expect.stringContaining("plugin crashed") };
    expect(res.body.ok).toBe(true);
    expect(res.body.categories).toEqual([
      issuesRow,
      { ...codeScanning, ...failed },
      { ...dependabot, ...failed },
    ]);
  });
});

describe("PUT /:projectId/integration/config", () => {
  const [hostA, hostB] = ["https://ghe-a.example", "https://ghe-b.example"];

  it.each([[{ plugin: "something-else" }], [{ excludedStatusCategories: "Done" }]])(
    "refuses the body %j and saves nothing",
    async (body) => {
      given({ plugin: "github-com" });

      const res = await requests.configure(body);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid body");
      expect(res.body.fieldErrors).toHaveLength(1);
      expect(saved()).toBeUndefined();
    },
  );

  // #1069: the team can name the plugin, with no override of the user yet. The
  // plugin must not go into the override, where it would hide a later change of
  // the team.
  it("saves for a plugin that the team named, and does not copy its id", async () => {
    given({ plugin: "github-com", instance: hostA });
    expectConsole("info", "discard integration-reconfigured plugin=unknown project=demo");

    const res = await requests.configure({ instance: hostB });

    expect(res.status).toBe(200);
    expect(res.body.effective).toMatchObject({ plugin: "github-com", instance: hostB });
    expect(saved()).toEqual({ instance: hostB });
  });

  it("changes the fields of the body and keeps the others (TC-038)", async () => {
    expectConsole("info", "discard integration-reconfigured plugin=unknown project=demo");
    given({ plugin: "github-com" }, { plugin: "github-com", sources: { repos: ["org/a"] } });
    const change = {
      instance: hostA,
      advanced: { allowSelfSignedTls: true },
      capturedUserId: { externalId: "u-1", displayName: "Jane Doe" },
    };

    await requests.configure(change).expect(200);

    expect(saved()).toEqual({
      plugin: "github-com",
      sources: { repos: ["org/a"] },
      ...change,
    });
  });

  // #231: old versions wrote keys that no plugin has now.
  it.each([
    [{ allowSelfSignedTls: true, legacyToggle: "x" }, { allowSelfSignedTls: true }, "legacyToggle"],
    [{ sources: "" }, undefined, "sources"],
  ])(
    "drops from the advanced block %j what the manifest does not have",
    async (sent, kept, key) => {
      given({ plugin: "github-com" }, { advanced: { allowSelfSignedTls: true } });
      const lines = expectConsole("warn", `(advanced.${key}); source=persist-project`);

      await requests.configure({ advanced: sent }).expect(200);

      expect(saved()?.advanced).toEqual(kept);
      expect(lines).toHaveLength(1);
    },
  );

  it("replaces the sources as a whole (FR-023)", async () => {
    given({ plugin: "github-com" }, { sources: { repos: ["org/a", "org/b"], boards: ["1"] } });

    await requests.configure({ sources: { repos: ["org/c"] } }).expect(200);

    expect(saved()?.sources).toEqual({ repos: ["org/c"] });
  });

  // JSS-FR-010, #454: an empty list excludes nothing, and is not the default.
  it.each([[["Done", "In Progress"]], [[]]])(
    "saves the excluded status categories %j",
    async (excludedStatusCategories) => {
      given({ plugin: "github-com" }, { excludedStatusCategories: ["To Do"] });

      const res = await requests.configure({ excludedStatusCategories });

      expect(res.status).toBe(200);
      expect(res.body.effective.excludedStatusCategories).toEqual(excludedStatusCategories);
      expect(saved()).toEqual({ excludedStatusCategories });
    },
  );

  // CLI-TC-005, CLI-NFR-009: the pages of the old instance go when the instance
  // changes, and stay when a save repeats it, whichever layer it comes from.
  describe("the cached pages of the cut list", () => {
    const pages = path.join(getRouboDir(), "issue-snapshots", "demo");

    beforeEach(() => {
      fs.mkdirSync(pages, { recursive: true });
      fs.writeFileSync(path.join(pages, "page.json"), "{}");
    });

    it("go when the instance changes", async () => {
      given({ plugin: "github-com" }, { instance: hostA });
      const lines = expectConsole("info", "[cut-list-cache] discard");

      await requests.configure({ instance: hostB }).expect(200);

      expect(fs.existsSync(pages)).toBe(false);
      expect(lines).toEqual([
        "[cut-list-cache] discard integration-reconfigured plugin=unknown project=demo",
      ]);
    });

    it.each([
      ["the user", { plugin: "github-com" }, { instance: hostA }, undefined],
      ["the team (#1069)", { plugin: "github-com", instance: hostA }, undefined, undefined],
      ["the settings of the plugin (#1069)", { plugin: "github-com" }, undefined, hostA],
    ])("stay when the instance is the one of %s", async (_who, committed, override, global) => {
      given(committed, override);
      if (global) {
        overrides.saveGlobalOverride("github-com", {
          schemaVersion: 1,
          integration: { instance: global },
        });
      }

      await requests.configure({ instance: hostA, excludedStatusCategories: ["Done"] }).expect(200);

      expect(fs.existsSync(pages)).toBe(true);
      expect(saved()?.excludedStatusCategories).toEqual(["Done"]);
    });

    it("stay when the change has no instance", async () => {
      given({ plugin: "github-com" }, { instance: hostA });

      await requests.configure({ excludedStatusCategories: ["Done"] }).expect(200);

      expect(fs.existsSync(pages)).toBe(true);
    });
  });
});

describe("GET /:projectId/integration/sources", () => {
  it.each([
    [
      {
        shape: "multi-list",
        items: [
          { externalId: "org/repo", label: "org/repo", icon: "repo" },
          { externalId: "proj-42", label: "Roadmap", icon: "project" },
        ],
      },
    ],
    [
      {
        shape: "categorized-multi-list",
        categories: [
          { id: "boards", label: "Boards", items: [{ externalId: "b1", label: "Engineering" }] },
          { id: "epics", label: "Epics", items: [] },
        ],
      },
    ],
    [
      {
        shape: "searchable-categorized",
        searchableCategories: [
          { id: "project", label: "Projects" },
          { id: "board", label: "Boards", scopedBy: "project" },
        ],
      },
    ],
  ])("answers with the candidates of the plugin: $shape", async (candidates) => {
    given({ plugin: "github-com" });
    plugin.answer("listSourceCandidates", candidates);

    const res = await requests.read("sources");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(candidates);
    expect(plugin.callsOf("listSourceCandidates")).toEqual([{ config: { plugin: "github-com" } }]);
  });

  it.each([
    [{ shape: "tree-grid", items: [] }, /unknown shape/],
    [{ shape: "multi-list" }, /items array/],
    [{ shape: "searchable-categorized" }, /searchableCategories/],
  ])("answers 502 when the plugin gives %j", async (candidates, error) => {
    given({ plugin: "github-com" });
    plugin.answer("listSourceCandidates", candidates);

    const res = await requests.read("sources");

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(error);
  });
});

describe("PUT /:projectId/integration/sources", () => {
  it.each([
    [{}, /must be an object/],
    [{ sources: { items: "not-an-array" } }, /must be an array/],
    // WU-030: an alert flag is a boolean.
    [
      { sources: { items: [{ externalId: "org/a", includeCodeQLAlerts: "yes" }] } },
      /sources\.items/,
    ],
  ])("refuses the body %j and saves nothing", async (body, error) => {
    given({ plugin: "github-com" });

    const res = await requests.saveSources(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(error);
    expect(saved()).toBeUndefined();
  });

  it.each([
    ["names", { items: ["org/a", "org/b"] }],
    [
      "alert flags (WU-030)",
      {
        items: [
          { externalId: "org/a", includeCodeQLAlerts: true, includeDependabotAlerts: true },
          "org/b",
        ],
      },
    ],
    [
      "the scope and the modes of Jira (JSS-WU-003)",
      {
        project: ["PLAT"],
        board: [{ externalId: "board:482", project: "PLAT", boardMode: "active-sprint" }],
        mine: [{ externalId: "mine", mineScope: "in-project", project: "PLAT" }],
      },
    ],
  ])("saves sources with %s as they are", async (_what, sources) => {
    given({ plugin: "github-com" });

    const res = await requests.saveSources({ sources });

    expect(res.status).toBe(200);
    expect(res.body.effective.sources).toEqual(sources);
    expect(saved()).toEqual({ sources });
  });

  it("removes the sources, and only those, for an empty object", async () => {
    given(undefined, { plugin: "github-com", sources: { items: ["stale"] } });

    await requests.saveSources({ sources: {} }).expect(200);

    expect(saved()).toEqual({ plugin: "github-com" });
  });
});

describe("the requests that the plugin answers", () => {
  it.each([
    ["sources", "listSourceCandidates"],
    ["filter-facets", "filterFacets"],
    ["facet-options?facetId=milestone", "getFacetOptions"],
    ["source-options?category=project", "getSourceOptions"],
  ])("answers 502 with the reason when %s fails", async (route, method) => {
    given({ plugin: "github-com" });
    plugin.refuse(method, "rate limited");

    const res = await requests.read(route);

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(new RegExp(`^Plugin ${method} failed: .*rate limited$`));
  });
});

describe("GET /:projectId/integration/filter-facets", () => {
  it("answers with the facets of the plugin", async () => {
    given({ plugin: "github-com" });
    const facets = [{ id: "milestone", label: "Milestone", type: "enum-async" }];
    plugin.answer("filterFacets", facets);

    const res = await requests.read("filter-facets");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(facets);
  });

  it("answers with the common facets for a plugin that has none (TC-126)", async () => {
    given({ plugin: "github-com" });

    const res = await requests.read("filter-facets");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: "status", label: "Status", type: "enum" },
      { id: "label", label: "Label", type: "enum" },
      { id: "assignee", label: "Assignee", type: "enum" },
      { id: "type", label: "Type", type: "enum" },
    ]);
  });
});

describe("GET /:projectId/integration/facet-options", () => {
  it("refuses a request that names no facet", async () => {
    given({ plugin: "github-com" });

    const res = await requests.read("facet-options");

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/facetId/);
  });

  it("asks the plugin with the facet, the sources and the search text", async () => {
    given({ plugin: "github-com", sources: { Repository: ["org/a"] } });
    plugin.answer("getFacetOptions", [{ value: "v1.0", label: "v1.0" }]);

    const res = await requests.read("facet-options?facetId=milestone&search=v1");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ value: "v1.0", label: "v1.0" }]);
    expect(plugin.callsOf("getFacetOptions")).toEqual([
      {
        facetId: "milestone",
        sources: [{ kind: "repo", externalId: "org/a" }],
        search: "v1",
      },
    ]);
  });

  it("answers with no option for a plugin that has none", async () => {
    given({ plugin: "github-com" });

    const res = await requests.read("facet-options?facetId=milestone");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe("GET /:projectId/integration/source-options", () => {
  it.each([
    ["source-options", /category/],
    ["source-options?category=sprint", /category/],
    ["source-options?category=board&scope=not-json", /scope/],
  ])("refuses %s", async (route, error) => {
    given({ plugin: "github-com" });

    const res = await requests.read(route);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(error);
  });

  it("asks the plugin with the category, the scope, the text and the page (JSS-TC-002)", async () => {
    given({ plugin: "github-com" });
    const page = {
      items: [{ externalId: "board:1", label: "Alpha", icon: "board" }],
      nextCursor: "c2",
    };
    plugin.answer("getSourceOptions", page);
    const scope = encodeURIComponent(JSON.stringify({ project: ["PLAT"] }));

    const res = await requests.read(
      `source-options?category=board&scope=${scope}&search=back&cursor=c1`,
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual(page);
    expect(plugin.callsOf("getSourceOptions")).toEqual([
      {
        category: "board",
        scope: { project: ["PLAT"] },
        search: "back",
        cursor: "c1",
        config: { plugin: "github-com" },
      },
    ]);
  });

  // The user waits for this list with the search field open.
  it("gives up after 5 seconds when the plugin does not answer", async () => {
    given({ plugin: "github-com" });
    plugin.hang("getSourceOptions");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());

    const answer = requests.read("source-options?category=board").then((res) => res);
    await vi.waitFor(() => expect(plugin.callsOf("getSourceOptions")).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(5_000);

    const res = await answer;
    expect(res.status).toBe(502);
    expect(res.body.error).toContain("timed out after 5000ms");
  });
});

// #461: the Configure dialog uses its own list for each answer that is not
// supported, so no failure here is an error.
describe("GET /:projectId/integration/status-categories", () => {
  const categories = ["To Do", "In Progress", "Done"];

  it("answers with the categories of the instance", async () => {
    given({ plugin: "github-com" }, { instance: "https://jira.example" });
    plugin.answer("listStatusCategories", categories);

    const res = await requests.read("status-categories");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ supported: true, categories });
    expect(plugin.callsOf("listStatusCategories")).toEqual([
      { config: { plugin: "github-com", instance: "https://jira.example" } },
    ]);
  });

  it("asks the plugin of the team when the override file is not valid", async () => {
    given({ plugin: "github-com" });
    fs.mkdirSync(integrations, { recursive: true });
    fs.writeFileSync(overrideFile, "integration: [");
    plugin.answer("listStatusCategories", categories);

    const res = await requests.read("status-categories");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ supported: true, categories });
  });

  it.each([
    ["has no such request", () => {}],
    ["fails", () => plugin.refuse("listStatusCategories", "upstream down")],
    ["gives no names", () => plugin.answer("listStatusCategories", [{ name: "Done" }])],
  ])("answers that it is not supported when the plugin %s", async (_what, prepare) => {
    given({ plugin: "github-com" });
    prepare();

    const res = await requests.read("status-categories");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ supported: false, categories: [] });
  });
});
