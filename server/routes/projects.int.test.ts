// The project routes over a real registry, real `roubo.yaml` files, and trackers
// that run as plugins. Nothing here has a stand-in.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import type { RouboConfig } from "@roubo/shared";
import router from "./projects.js";
import * as projectRegistry from "../services/project-registry.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { makeConfig } from "../test/fixtures.js";
import { inputEventsOf } from "../test/input-events.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { useStreamedFrames } from "../test/sse-frames.js";
import { waitFor } from "../test/waits.js";
import { whileWriteFails } from "../test/write-fails.js";
import { expectConsole } from "../../shared/test/console.js";

const app = appWith("/", router);
const live = useLiveProjects();
const github = useLiveTracker("github-com");
const ghe = useLiveTracker("ghe");
const jira = useLiveTracker("jira-self-hosted");
const frames = useStreamedFrames();

/** A `roubo.yaml` with this project name. */
const named = (name: string, config: Partial<RouboConfig> = {}): RouboConfig => {
  const { project, ...rest } = makeConfig(config);
  return { project: { ...project, name }, ...rest };
};
const NO_PORTS = { components: {}, ports: {} };
/** Put this text in the `roubo.yaml` of a folder, and answer the path of the file. */
function writeYaml(repoPath: string, yaml: string): string {
  const file = path.join(repoPath, ".roubo", "roubo.yaml");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, yaml);
  return file;
}
const configOf = (id: string) => projectRegistry.getProject(id)?.config;

// Each of these routes reads or writes the disk for a path of the request, so a
// limiter stands in front of it (CodeQL js/missing-rate-limiting).
it.each([
  ["post", "/check-config"],
  ["post", "/scan"],
  ["post", "/save-config"],
  ["get", "/p1/config/raw"],
  ["put", "/p1/config/raw"],
] as const)("%s %s has a limit of 30 requests a minute", async (method, url) => {
  const res = await request(app)[method](url).send({});
  expect(res.headers["ratelimit-policy"]).toBe("30;w=60");
});

describe("GET / and POST /", () => {
  it("lists the projects that were registered", async () => {
    const repoPath = path.join(live.dir, "repo");
    writeYaml(repoPath, stringify(named("p1")));

    const res = await request(app).post("/").send({ repoPath }).expect(201);

    expect(res.body).toMatchObject({ id: "p1", repoPath, configValid: true });
    const list = await request(app).get("/").expect(200);
    expect(list.body).toEqual([res.body]);
    expect(state.loadProjects().projects).toMatchObject([{ id: "p1", repoPath }]);
  });

  it.each([{}, { repoPath: 5 }])("answers 400 to the body %j", async (body) => {
    const res = await request(app).post("/").send(body).expect(400);
    expect(res.body).toEqual({ error: "repoPath is required" });
  });

  it.each([
    ["a name that is taken", 409, "DUPLICATE", stringify(named("p1", NO_PORTS))],
    ["ports that are taken", 409, "PORT_CONFLICT", stringify(named("p2"))],
    ["a config that is not valid", 400, "INVALID_CONFIG", "project: {}\n"],
  ])("refuses a repository with %s", async (_what, status, code, yaml) => {
    live.addProject("p1");
    const repoPath = path.join(live.dir, "other");
    writeYaml(repoPath, yaml);

    const res = await request(app).post("/").send({ repoPath });

    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: expect.any(String), code });
    expect(projectRegistry.getProjects()).toHaveLength(1);
  });
});

describe("a folder that the user names", () => {
  let folder: string;
  const check = (repoPath = folder) => request(app).post("/check-config").send({ repoPath });
  const scan = (repoPath = folder) => request(app).post("/scan").send({ repoPath });

  // The routes read a folder in the home directory only.
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.homedir(), "repo-"));
  });

  it.each(["/check-config", "/scan"])("%s needs a path in the allowed roots", async (url) => {
    for (const body of [{}, { repoPath: 5 }, { repoPath: "a\0b" }]) {
      const res = await request(app).post(url).send(body).expect(400);
      expect(res.body).toEqual({ error: "repoPath is required" });
    }
    // The folder is there, so an answer about its content would give it away.
    writeYaml(live.dir, stringify(named("p1")));
    const res = await request(app).post(url).send({ repoPath: live.dir }).expect(403);
    expect(res.body).toEqual({ error: "Path is outside the allowed roots" });
  });

  it("has no config when it is not there, or has no roubo.yaml", async () => {
    const none = { hasConfig: false, configValid: false, alreadyRegistered: false };

    const empty = await check().expect(200);
    expect(empty.body).toEqual(none);
    const gone = await check(path.join(folder, "gone")).expect(200);
    expect(gone.body).toEqual({ ...none, error: "Directory not found" });
  });

  it("shows what a project of it would be", async () => {
    const ports = { server: { base: 5300 }, client: { base: 5301 } };
    const config = named("atlas", { components: {}, ports, benches: { max: 4 } });
    writeYaml(folder, stringify(config));

    const res = await check().expect(200);

    expect(res.body).toEqual({
      hasConfig: true,
      configValid: true,
      projectName: "atlas",
      displayName: "Test Project",
      alreadyRegistered: false,
      preview: {
        name: "atlas",
        displayName: "Test Project",
        ports: [
          { name: "server", base: 5300 },
          { name: "client", base: 5301 },
        ],
        benchCap: 4,
      },
    });
  });

  it("names the project that it has, also when its config broke since", async () => {
    live.addProject("p1", {}, folder);
    const valid = await check().expect(200);
    expect(valid.body).toMatchObject({
      configValid: true,
      alreadyRegistered: true,
      project: { id: "p1" },
    });

    writeYaml(folder, "project: {}\n");
    const broken = await check().expect(200);

    expect(broken.body).toMatchObject({
      hasConfig: true,
      configValid: false,
      alreadyRegistered: true,
      project: { id: "p1" },
      error: expect.stringContaining("project.name"),
    });
  });

  it("is scanned for what its config can start with", async () => {
    fs.writeFileSync(path.join(folder, ".env"), "PORT=3000\n");

    const res = await scan().expect(200);

    expect(res.body.detected).toMatchObject({
      hasGit: false,
      suggestedName: expect.any(String),
      envFiles: [expect.stringContaining(".env")],
    });
  });

  it("is not scanned when it is not there", async () => {
    const gone = path.join(folder, "gone");
    const missing = await scan(gone).expect(404);
    expect(missing.body).toEqual({ error: `Directory not found: ${gone}` });
  });

  it("is not scanned when its .gitmodules cannot be read", async () => {
    fs.mkdirSync(path.join(folder, ".gitmodules"));
    const { body } = await scan().expect(500);
    expect(body.error).toMatch(/^EISDIR/);
  });
});

describe("POST /validate-config", () => {
  const validate = (body: object) => request(app).post("/validate-config").send(body);

  it("answers 400 with no config", async () => {
    const res = await validate({}).expect(400);
    expect(res.body).toEqual({ error: "config is required" });
  });

  it("names each field that is wrong", async () => {
    const res = await validate({ config: { ...named("p1"), layout: {} } }).expect(200);
    expect(res.body).toEqual({
      valid: false,
      errors: [{ path: "layout.type", message: expect.any(String) }],
      portConflicts: [],
    });
  });

  it("names the project that has the ports, but not for a config of that project", async () => {
    live.addProject("p1");

    const other = await validate({ config: named("p2") }).expect(200);

    expect(other.body).toEqual({
      valid: false,
      errors: [],
      portConflicts: [
        {
          port: "backend",
          base: 5000,
          conflictsWith: {
            projectId: "p1",
            projectName: "Test Project",
            port: "backend",
            range: [5000, 5004],
          },
        },
      ],
    });
    const own = await validate({ config: named("p1"), currentProjectId: "p1" }).expect(200);
    expect(own.body).toEqual({ valid: true, errors: [], portConflicts: [] });
  });
});

describe("POST /save-config", () => {
  const save = (body: object) => request(app).post("/save-config").send(body);
  const inRepo = (name = "repo") => path.join(live.dir, name);

  it("writes the config of a folder that is no project yet", async () => {
    const config = named("p1");

    const res = await save({ repoPath: inRepo(), config }).expect(200);

    expect(res.body).toEqual({ path: path.join(inRepo(), ".roubo", "roubo.yaml"), config });
    expect(fs.readFileSync(res.body.path, "utf8")).toBe(stringify(config));
    expect(projectRegistry.getProjects()).toEqual([]);
  });

  it.each([
    [{}, { error: "repoPath and config are required" }],
    [{ config: {} }, { error: "repoPath and config are required" }],
    [{ repoPath: "a\0b", config: {} }, { error: "repoPath and config are required" }],
    [
      { repoPath: "/repo", config: { ...named("p1"), layout: {} } },
      {
        error: "Invalid config: layout.type needs attention",
        errors: [{ path: "layout.type", message: expect.any(String) }],
        details: [expect.stringContaining("layout.type")],
      },
    ],
    [
      { repoPath: "/repo", config: { ...named("p1"), layout: {}, benches: {} } },
      {
        error: "Invalid config: layout.type, benches.max need attention",
        errors: [expect.any(Object), expect.any(Object)],
        details: [expect.any(String), expect.any(String)],
      },
    ],
    [
      // An error of the whole file has no field.
      { repoPath: "/repo", config: { ...named("p1"), blueprints: {} } },
      {
        error: "Invalid config",
        errors: [],
        details: [expect.stringContaining("legacy top-level `blueprints:`")],
      },
    ],
  ])("refuses the body %j", async (body, answer) => {
    const res = await save(body).expect(400);
    expect(res.body).toEqual(answer);
  });

  it("answers 500 when the file cannot be written", async () => {
    fs.writeFileSync(inRepo(), "a file, and no folder");
    const res = await save({ repoPath: inRepo(), config: named("p1") }).expect(500);
    expect(res.body.error).toMatch(/ENOTDIR|EEXIST/);
  });

  it("loads the config of the project that is in the folder, and sends no notice", async () => {
    live.addProject("p1", {}, inRepo());

    await save({ repoPath: `${inRepo()}/`, config: named("p1", { benches: { max: 2 } }) });

    expect(configOf("p1")?.benches.max).toBe(2);
    expect(inputEventsOf(frames)).toEqual([]);
  });

  // The id of a project stays the name that it was registered with.
  it("HR-TC-003: loads it under the id that the project has when the saved name is another", async () => {
    live.addProject("lantern", {}, inRepo());
    live.addProject("other", NO_PORTS, inRepo("other"));

    await save({ repoPath: inRepo(), config: named("beacon", { benches: { max: 2 } }) });

    expect(configOf("lantern")?.benches.max).toBe(2);
    expect(configOf("other")?.benches.max).toBe(5);
  });

  it("does not load it for a project that has only the name of the config", async () => {
    live.addProject("lantern", {}, inRepo("elsewhere"));

    await save({ repoPath: inRepo(), config: named("lantern", { benches: { max: 2 } }) });

    expect(configOf("lantern")?.benches.max).toBe(5);
  });

  it("answers 200 when the config is saved and cannot be applied", async () => {
    live.addProject("p1");
    live.addProject("p2", NO_PORTS, inRepo());
    const lines = expectConsole("info", "outcome=rejected");

    // The ports of the other project.
    await save({ repoPath: inRepo(), config: named("p2") }).expect(200);

    expect(configOf("p2")?.ports).toEqual({});
    expect(lines).toHaveLength(1);
  });
});

describe("POST /:projectId/reload-config", () => {
  const reload = (id = "p1") => request(app).post(`/${id}/reload-config`);

  it("HR-TC-009: applies the file that did not change, and says so", async () => {
    live.addProject("p1");
    const lines = expectConsole("info", "outcome=applied");

    const res = await reload().expect(200);

    expect(res.body).toMatchObject({ id: "p1", configValid: true });
    expect(lines).toHaveLength(1);
    expect(inputEventsOf(frames)).toMatchObject([{ outcome: "applied", projectId: "p1" }]);
  });

  it("answers 404 for a project that is not there", async () => {
    const res = await reload("ghost").expect(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });
});

describe("DELETE /:projectId", () => {
  const remove = (query = "") => request(app).delete(`/p1${query}`);

  it("removes a project that has no bench", async () => {
    live.addProject("p1");
    const lines = expectConsole("info", "[cut-list-cache] discard");
    await remove().expect(204);
    expect(projectRegistry.getProjects()).toEqual([]);
    expect(state.loadProjects().projects).toEqual([]);
    expect(lines).toEqual(["[cut-list-cache] discard project-evicted plugin=unknown project=p1"]);
  });

  it("answers 404 for a project that is not there", async () => {
    const res = await remove().expect(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });

  // #1191: the client says what a removal by force would drop.
  it("names the benches that are in the way, and removes them with force", async () => {
    live.addProject("p1");
    for (const id of [1, 4]) {
      live.addBench({ id, projectId: "p1", workspacePath: path.join(live.dir, `bench-${id}`) });
    }

    const res = await remove().expect(409);

    expect(res.body).toEqual({
      error: expect.stringContaining("2 active bench(es)"),
      code: "HAS_BENCHES",
      benchCount: 2,
      benchIds: [1, 4],
    });
    expectConsole("info", "[cut-list-cache] discard project-evicted");
    await remove("?force=true").expect(204);
    expect(projectRegistry.getProjects()).toEqual([]);
    expect(state.loadState().benches).toEqual([]);
  });

  it("answers 500 when the list of projects cannot be written", async () => {
    live.addProject("p1");
    const file = path.join(state.getRouboDir(), "projects.json");
    const res = await whileWriteFails(file, async () => remove().expect(500));
    expect(res.body.error).toMatch(/projects\.json/);
  });
});

describe("GET /:projectId/config", () => {
  it("gives the config of the project", async () => {
    const { config } = live.addProject("p1");
    const res = await request(app).get("/p1/config").expect(200);
    expect(res.body).toEqual({ config, configValid: true });
  });

  it("answers 404 for a project that is not there", async () => {
    const res = await request(app).get("/ghost/config").expect(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });

  // #884
  it.each([
    ["a field", { layout: {} }, [{ path: "layout.type", message: expect.any(String) }]],
    ["the whole file", { blueprints: {} }, []],
  ])("answers 400 with the errors of %s", async (_what, wrong, fieldErrors) => {
    const { repoPath } = live.addProject("p1");
    writeYaml(repoPath, stringify({ ...named("p1"), ...wrong }));
    projectRegistry.__test.reset();
    projectRegistry.initialize();

    const res = await request(app).get("/p1/config").expect(400);

    expect(res.body).toEqual({ error: expect.any(String), configValid: false, fieldErrors });
  });
});

describe("/:projectId/config/raw", () => {
  const put = (yaml: unknown, id = "p1") => request(app).put(`/${id}/config/raw`).send({ yaml });
  const text = (config: Partial<RouboConfig> = {}) => {
    const { project, ...rest } = named("p1", config);
    delete project.repo;
    return `# mine\n${stringify({ project, ...rest })}`;
  };
  let repoPath: string;

  beforeEach(() => {
    repoPath = live.addProject("p1").repoPath;
  });

  it("saves the text as it is, loads it, and gives it back", async () => {
    const yaml = text({ benches: { max: 2 } });

    const res = await put(yaml).expect(200);

    expect(res.body).toEqual({ path: path.join(repoPath, ".roubo", "roubo.yaml") });
    expect(fs.readFileSync(res.body.path, "utf8")).toBe(yaml);
    expect(configOf("p1")?.benches.max).toBe(2);
    const read = await request(app).get("/p1/config/raw").expect(200);
    expect(read.body).toEqual({ yaml });
  });

  it("answers 404 with no project, and a read with no file", async () => {
    for (const each of [put(text(), "ghost"), request(app).get("/ghost/config/raw")]) {
      const res = await each.expect(404);
      expect(res.body).toEqual({ error: "Project not found" });
    }
    fs.rmSync(path.join(repoPath, ".roubo"), { recursive: true });
    const res = await request(app).get("/p1/config/raw").expect(404);
    expect(res.body).toEqual({ error: "Config file not found on disk" });
  });

  it.each([
    [{ nested: "object" }, { error: "yaml must be a string" }],
    [
      "a: 1\nb: [",
      { yamlError: { line: 2, column: expect.any(Number), message: expect.any(String) } },
    ],
    [
      stringify({ ...named("p1"), layout: {} }),
      {
        error: "Invalid config: layout.type needs attention",
        errors: [{ path: "layout.type", message: expect.any(String) }],
        details: [expect.stringContaining("layout.type")],
      },
    ],
  ])("refuses the text %j and saves nothing", async (yaml, answer) => {
    const res = await put(yaml).expect(400);
    expect(res.body).toEqual(answer);
    expect(configOf("p1")?.layout.type).toBe("single-repo");
    expect(fs.readFileSync(path.join(repoPath, ".roubo", "roubo.yaml"), "utf8")).toContain(
      "single-repo",
    );
  });

  it("answers 200 when the text is saved and cannot be applied", async () => {
    live.addProject("p2", { components: {}, ports: { web: { base: 7000 } } });
    const lines = expectConsole("info", "outcome=rejected");

    await put(text({ ports: { backend: { base: 7000 } } })).expect(200);

    expect(configOf("p1")?.ports.backend.base).toBe(5000);
    expect(lines).toHaveLength(1);
  });

  it("answers 500 when the file cannot be written", async () => {
    const file = path.join(repoPath, ".roubo", "roubo.yaml");
    const res = await whileWriteFails(file, async () => put(text()).expect(500));
    expect(res.body.error).toMatch(/roubo\.yaml/);
  });

  it("warns that another route saves the fields of the plugin", async () => {
    const lines = expectConsole("warn", /deprecated.*plugin-owned/);
    await put(stringify(named("p1"))).expect(200);
    expect(lines).toHaveLength(1);
  });
});

describe("GET /:projectId/issue-types", () => {
  const types = () => request(app).get("/p1/issue-types");
  const SECURITY = ["security-code-scanning", "security-secret-scanning", "security-dependabot"];
  const optionsOf = (names: string[]) => names.map((name, i) => ({ id: `T_${i}`, name }));

  it("has none for a project with no plugin", async () => {
    live.addProject("p1");
    const res = await types().expect(200);
    expect(res.body).toEqual({ configured: false, reason: "not-connected", types: [] });
  });

  // An alert has a type that GitHub does not list, and a jig can be for one.
  it.each([
    [github, ["Bug", "Epic"], ["Bug", "Epic", ...SECURITY]],
    [ghe, ["Bug"], ["Bug", ...SECURITY]],
    [jira, ["Story"], ["Story"]],
    [
      github,
      ["Bug", "security-dependabot"],
      ["Bug", "security-dependabot", "security-code-scanning", "security-secret-scanning"],
    ],
  ])(
    "gives the names of the plugin, and those of the alerts for GitHub (IP-TC-033, IP-TC-096), case %#",
    async (tracker, given, expected) => {
      const sources = { Repository: [{ externalId: "foo/bar" }] };
      live.addProject("p1", { integration: { plugin: tracker.id, sources } });
      tracker.answer("listIssueTypes", optionsOf(given));

      const res = await types().expect(200);

      expect(res.body).toEqual({ configured: true, types: expected });
      expect(tracker.callsOf("listIssueTypes")).toEqual([
        { sources: [expect.objectContaining({ externalId: "foo/bar" })] },
      ]);
    },
  );

  it("answers 502 when the plugin refuses its config, and does not ask for the types", async () => {
    live.addProject("p1", {
      integration: { plugin: ghe.id, instance: "https://ghe.example.com" },
    });
    ghe.answer("setActiveConfig", { ok: false, errors: [{ message: "bad config" }] });
    ghe.answer("listIssueTypes", optionsOf(["Bug"]));

    const res = await types().expect(502);

    expect(res.body).toEqual({
      error: "[ghe] setActiveConfig rejected: bad config",
      code: "rpc-error",
      params: {},
    });
    expect(ghe.callsOf("listIssueTypes")).toEqual([]);
  });
});

describe("/:projectId/integration/fields", () => {
  const url = "/p1/integration/fields";
  const put = (body: object) => request(app).put(url).send(body);
  const sources = () => configOf("p1")?.integration?.sources;
  const listed = { categories: [{ id: "Repository", items: [{ externalId: "acme/new" }] }] };

  it("gives the fields that the plugin owns", async () => {
    live.addProject("p1", {
      project: {
        name: "p1",
        displayName: "P1",
        repo: "acme/demo",
        github: { project: 7 },
      },
      layout: { type: "meta-repo", submodules: { api: "services/api" } },
    });
    const res = await request(app).get(url).expect(200);
    expect(res.body).toEqual({
      layoutType: "meta-repo",
      repo: "acme/demo",
      githubProject: 7,
      submodules: { api: "services/api" },
    });
  });

  it("saves them, and then the sources that follow from them", async () => {
    live.addProject("p1", { integration: { plugin: github.id } });
    github.answer("listSourceCandidates", listed);

    const res = await put({ repo: "acme/new" }).expect(200);

    expect(res.body).toEqual({ layoutType: "single-repo", repo: "acme/new" });
    await waitFor(() => sources() !== undefined);
    expect(sources()).toMatchObject({ Repository: [{ externalId: "acme/new" }] });
  });

  it("saves them when the plugin cannot give the sources", async () => {
    live.addProject("p1", { integration: { plugin: github.id } });
    github.refuse("listSourceCandidates", "plugin offline");
    const lines = expectConsole("warn", "derivation failed for project p1");

    await put({ repo: "acme/new" }).expect(200);

    await waitFor(() => lines.length > 0);
    expect(lines).toHaveLength(1);
    expect(configOf("p1")?.project.repo).toBe("acme/new");
    expect(sources()).toBeUndefined();
  });

  it.each([
    [409, "NO_ACTIVE_PLUGIN", undefined, { repo: "acme/new" }],
    [409, "PLUGIN_NOT_SUPPORTED", jira.id, { repo: "acme/new" }],
    [400, "INVALID_FIELD", github.id, { githubProject: "not-a-number" }],
  ])("answers %i %s for the plugin %s", async (status, code, plugin, body) => {
    live.addProject("p1", plugin ? { integration: { plugin } } : {});
    const res = await put(body);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: expect.any(String), code });
    expect(configOf("p1")?.project.repo).toBe("org/test-project");
  });

  it("answers 404 for a project that is not there, and 400 for a body that is no object", async () => {
    for (const each of [request(app).get(url), put({ repo: "acme/new" })]) {
      const res = await each.expect(404);
      expect(res.body.code).toBe("PROJECT_NOT_FOUND");
    }
    const res = await put([]).expect(400);
    expect(res.body).toEqual({ error: "Request body must be an object" });
  });

  it("answers 400 while the config of the project is not valid", async () => {
    const { repoPath } = live.addProject("p1");
    writeYaml(repoPath, "project: {}\n");
    projectRegistry.__test.reset();
    projectRegistry.initialize();
    for (const each of [request(app).get(url), put({ repo: "acme/new" })]) {
      const res = await each.expect(400);
      expect(res.body.code).toBe("CONFIG_INVALID");
    }
  });

  it("answers 500 when the file cannot be written", async () => {
    const { repoPath } = live.addProject("p1", { integration: { plugin: github.id } });
    const file = path.join(repoPath, ".roubo", "roubo.yaml");
    const res = await whileWriteFails(file, async () => put({ repo: "acme/new" }).expect(500));
    expect(res.body.code).toBe("WRITE_FAILED");
  });
});

describe("GET /:projectId/integration/derived-sources", () => {
  const derived = (query = "") => request(app).get(`/p1/integration/derived-sources${query}`);
  const ALERTS = ["code-scanning", "secret-scanning", "dependabot"];

  beforeEach(() => {
    live.addProject("p1", { integration: { plugin: github.id } });
    const repositories = ["org/test-project", "acme/other"].map((externalId) => ({ externalId }));
    github.answer("listSourceCandidates", {
      categories: [
        { id: "Repository", items: repositories },
        { id: "Project", items: [{ externalId: "org/#1", label: "Planning" }] },
      ],
    });
  });

  // #1878: the Configure dialog gives the repository of its field, which the user
  // may not have saved yet.
  it("follow from the saved repository, or from the one of the query", async () => {
    const saved = await derived().expect(200);
    expect(saved.body).toEqual({
      repos: ["org/test-project"],
      projects: [{ externalId: "org/#1", label: "Planning" }],
      alertsRequested: ALERTS,
    });
    const asked = await derived("?repo=%20acme/other%20").expect(200);
    expect(asked.body).toEqual({ repos: ["acme/other"], projects: [], alertsRequested: ALERTS });
    expect(configOf("p1")?.project.repo).toBe("org/test-project");
  });

  it.each(["?repo=acme", "?repo=", "?repo=acme/one&repo=acme/two"])(
    "are refused for %s, and the plugin is not asked",
    async (query) => {
      const res = await derived(query).expect(400);
      expect(res.body.code).toBe("INVALID_REPO");
      expect(github.calls()).toEqual([]);
    },
  );

  it("answers with the cause that the user can do something about", async () => {
    github.answer("probeRepoAccess", { accessible: false, status: 403, message: "Forbidden" });
    const res = await derived("?repo=closed/one").expect(403);
    expect(res.body).toEqual({
      error: "Forbidden",
      code: "ORG_APPROVAL_REQUIRED",
      params: { owner: "closed" },
    });
  });

  it("answers 500 for each other cause", async () => {
    const res = await request(app).get("/ghost/integration/derived-sources").expect(500);
    expect(res.body).toEqual({ error: "Project not found: ghost", code: "UNKNOWN", params: {} });
  });
});
