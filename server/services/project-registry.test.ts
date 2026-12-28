import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { PluginManifest } from "@roubo/shared";
import type { ProjectLifecycleEvent } from "./project-registry.js";
import { makeConfig } from "../test/fixtures.js";

vi.mock("./config-parser.js");
vi.mock("./state.js");
vi.mock("./port-allocator.js");
// #884: the registry validates a project's component bindings against the
// installed component-kind manifests. Mock the plugin-manager boundary so the
// second pass runs against a controlled manifest set (and to keep the real,
// heavy plugin-manager module out of these unit tests). The default set carries
// the "process" component the shared fixture binds to, so makeConfig-based
// projects stay valid unless a test overrides it.
const pluginManagerMocks = vi.hoisted(() => ({
  getComponentManifests: vi.fn<() => PluginManifest[]>(() => []),
}));
vi.mock("./plugin-manager.js", () => pluginManagerMocks);
// FR-004 / NFR-001: unregisterProject evicts the persistent disk cache for the
// project. Mock the query service so the call-site is asserted without touching
// the real on-disk cache.
const cutListMocks = vi.hoisted(() => ({
  evictPlugin: vi.fn<(id: string) => void>(),
  evictProject: vi.fn<(id: string) => void>(),
}));
vi.mock("./cut-list-query-service.js", () => ({
  cutListQueryService: cutListMocks,
}));

import { parseConfig } from "./config-parser.js";
import * as state from "./state.js";
import { checkPortConflicts, getPortConflicts } from "./port-allocator.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

const mockedParseConfig = vi.mocked(parseConfig);
const mockedCheckPortConflicts = vi.mocked(checkPortConflicts);
const mockedGetPortConflicts = vi.mocked(getPortConflicts);
const mockedLoadProjects = vi.mocked(state.loadProjects);
const mockedAddProject = vi.mocked(state.addProject);
const mockedRemoveProject = vi.mocked(state.removeProject);
const mockedRemoveBench = vi.mocked(state.removeBench);
const mockedGetPersistedBenches = vi.mocked(state.getPersistedBenches);

let registryModule: typeof import("./project-registry.js");

// A minimal component-kind manifest for the "process" plugin the shared fixture
// binds to. No configSchema, so validateComponentBindings accepts any config
// block for it: makeConfig-based projects stay valid under the second pass.
const PROCESS_MANIFEST = { id: "process", kind: "component" } as unknown as PluginManifest;

// The same "process" plugin, but declaring a configSchema that REQUIRES a numeric
// `port`. The shared fixture's { command } config omits it, so this manifest
// makes the second pass fail with a path-keyed configSchema error (rule 2). Used
// by the tests that need the LOADED-plugin invalidation path, since config-load
// is now lenient about a not-loaded plugin (#884).
const PROCESS_REQUIRES_PORT_MANIFEST = {
  id: "process",
  kind: "component",
  configSchema: {
    type: "object",
    required: ["port"],
    properties: { port: { type: "number" } },
  },
} as unknown as PluginManifest;

beforeEach(async () => {
  vi.resetModules();
  cutListMocks.evictPlugin.mockReset();
  cutListMocks.evictProject.mockReset();
  pluginManagerMocks.getComponentManifests.mockReset().mockReturnValue([PROCESS_MANIFEST]);
  mockedCheckPortConflicts.mockReturnValue([]);
  registryModule = await import("./project-registry.js");
});

describe("initialize", () => {
  it("populates from state with valid configs", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "project1", repoPath: "/repos/project1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });

    registryModule.initialize();

    const projects = registryModule.getProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].id).toBe("project1");
    expect(projects[0].configValid).toBe(true);
  });

  it("handles invalid configs (configValid: false)", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "broken", repoPath: "/repos/broken" }],
    });
    mockedParseConfig.mockReturnValue({
      valid: false,
      errors: ["missing field", "bad type"],
    });

    registryModule.initialize();

    const projects = registryModule.getProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].configValid).toBe(false);
    expect(projects[0].configError).toBe("missing field; bad type");
  });

  it("loads persisted settings.worktreeSource into the in-memory project", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [
        {
          id: "project1",
          repoPath: "/repos/project1",
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: true } },
        },
      ],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });

    registryModule.initialize();

    const project = registryModule.getProject("project1");
    expect(project?.settings.worktreeSource).toEqual({
      branchFromDefault: false,
      pullLatest: true,
    });
  });

  it("treats a persisted project with no settings as both toggles on (R4 default)", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "legacy", repoPath: "/repos/legacy" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });

    registryModule.initialize();

    const project = registryModule.getProject("legacy");
    expect(project?.settings.worktreeSource).toEqual({
      branchFromDefault: true,
      pullLatest: true,
    });
  });

  it("applies R4 default settings to invalid-config projects with no persisted settings", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "broken-legacy", repoPath: "/repos/broken-legacy" }],
    });
    mockedParseConfig.mockReturnValue({ valid: false, errors: ["missing field"] });

    registryModule.initialize();

    const project = registryModule.getProject("broken-legacy");
    expect(project?.settings.worktreeSource).toEqual({
      branchFromDefault: true,
      pullLatest: true,
    });
  });
});

describe("initialize with entries that a live edit rejects (#2141)", () => {
  beforeEach(() => {
    mockedParseConfig.mockImplementation((repoPath) => {
      const config = makeConfig();
      const name = path.basename(repoPath);
      return { valid: true, config: { ...config, project: { ...config.project, name } } };
    });
  });

  it.each([
    [
      "the path of an earlier one",
      "/repos/lantern/",
      "projects lantern and lantern-2 have the same repoPath",
    ],
    [
      "the name of an earlier one",
      "/clones/lantern",
      "the project.name of project lantern-2, lantern, is taken by project lantern",
    ],
  ])("loads a project with %s config-invalid", (_, repoPath, configError) => {
    mockedLoadProjects.mockReturnValue({
      projects: [
        { id: "lantern", repoPath: "/repos/lantern" },
        { id: "lantern-2", repoPath },
      ],
    });

    registryModule.initialize();

    expect(registryModule.getProject("lantern")?.configValid).toBe(true);
    expect(registryModule.getProject("lantern-2")).toMatchObject({
      config: undefined,
      configValid: false,
      configError,
    });
  });

  it("loads a project whose ports overlap those of an earlier one config-invalid", () => {
    const conflict = "Port conflict: lantern-2.web overlaps with lantern.web";
    mockedCheckPortConflicts.mockImplementation((project, others) =>
      project.id === "lantern-2" && others.some((p) => p.id === "lantern") ? [conflict] : [],
    );
    mockedLoadProjects.mockReturnValue({
      projects: [
        { id: "lantern", repoPath: "/repos/lantern" },
        { id: "lantern-2", repoPath: "/repos/lantern-2" },
      ],
    });

    registryModule.initialize();

    expect(registryModule.getProject("lantern")?.configValid).toBe(true);
    expect(registryModule.getProject("lantern-2")).toMatchObject({
      configValid: false,
      configError: conflict,
    });
    mockedCheckPortConflicts.mockReset().mockReturnValue([]);
  });

  describe("when a collision that the launch found ends", () => {
    // The name in the roubo.yaml at each path.
    let names: Record<string, string>;

    beforeEach(() => {
      // The log line of the apply that gives a project its config back.
      allowConsole("info", "[input-watcher] surface=project-config");
      names = { "/repos/a": "lantern", "/repos/b": "lantern", "/repos/c": "lantern" };
      mockedParseConfig.mockImplementation((repoPath) => {
        const config = makeConfig();
        const name = names[repoPath];
        return { valid: true, config: { ...config, project: { ...config.project, name } } };
      });
    });

    function launch(...entries: [id: string, repoPath: string][]): void {
      mockedLoadProjects.mockReturnValue({
        projects: entries.map(([id, repoPath]) => ({ id, repoPath })),
      });
      registryModule.initialize();
    }

    const project = (id: string) => registryModule.getProject(id);

    it.each([
      {
        how: "an edit of projects.json removes the other project",
        end: () =>
          registryModule.applyProjectsFileEdit({
            projects: [{ id: "lantern-2", repoPath: "/repos/b" }],
          }),
      },
      {
        how: "an edit of projects.json moves the other project",
        end: () => {
          names["/repos/moved"] = "harbour";
          return registryModule.applyProjectsFileEdit({
            projects: [
              { id: "one", repoPath: "/repos/moved" },
              { id: "lantern-2", repoPath: "/repos/b" },
            ],
          });
        },
      },
      {
        how: "the other project is unregistered in the app",
        end: () => registryModule.unregisterProject("one"),
      },
      {
        how: "the other project takes another name",
        end: () => {
          names["/repos/a"] = "harbour";
          registryModule.applyConfig("one");
        },
      },
      {
        how: "the other project takes another name in a roubo.yaml that its plugin rejects",
        end: () => {
          // Rejected at the launch too, so the project has no last good config.
          pluginManagerMocks.getComponentManifests
            .mockReturnValueOnce([PROCESS_REQUIRES_PORT_MANIFEST])
            .mockReturnValueOnce([PROCESS_REQUIRES_PORT_MANIFEST]);
          registryModule.revalidateComponentBindings();
          names["/repos/a"] = "harbour";
          expect(registryModule.applyConfig("one").outcome).toBe("rejected");
        },
      },
    ])("gives the project its config back when $how", async ({ end }) => {
      mockedGetPersistedBenches.mockReturnValue([]);
      launch(["one", "/repos/a"], ["lantern-2", "/repos/b"]);
      expect(project("lantern-2")?.configValid).toBe(false);

      await end();

      expect(project("lantern-2")).toMatchObject({
        configValid: true,
        config: { project: { name: "lantern" } },
      });
      expect(project("lantern-2")?.configError).toBeUndefined();
    });

    it("gives the name to the first of two others, as a launch does, and says so of the second", async () => {
      mockedGetPersistedBenches.mockReturnValue([]);
      launch(["one", "/repos/a"], ["two", "/repos/b"], ["three", "/repos/c"]);
      // A save that still collides does not move the project behind the third one.
      expect(registryModule.applyConfig("two").outcome).toBe("rejected");

      await registryModule.unregisterProject("one");

      expect(project("two")?.configValid).toBe(true);
      expect(project("three")).toMatchObject({
        configValid: false,
        configError: "the project.name of project three, lantern, is taken by project two",
      });
    });
  });

  it("says which project has the id of a project as its name when that one is loaded again", () => {
    mockedParseConfig.mockImplementation((repoPath) => {
      const config = makeConfig();
      const name = repoPath === "/repos/b" ? "a" : "c";
      return { valid: true, config: { ...config, project: { ...config.project, name } } };
    });
    mockedLoadProjects.mockReturnValue({
      projects: [
        { id: "b", repoPath: "/repos/b" },
        { id: "a", repoPath: "/repos/a" },
      ],
    });
    registryModule.initialize();

    expect(registryModule.applyConfig("a")).toMatchObject({
      outcome: "rejected",
      error: { first: "project.name: project b has the name a, which is the id of this project" },
    });
  });

  it("leaves out an entry that cannot be read, and loads the others", () => {
    expectConsole("warn", "project broken has no repoPath");
    expectConsole("warn", "project lantern is listed twice");
    mockedLoadProjects.mockReturnValue({
      projects: [
        { id: "broken" } as never,
        { id: "lantern", repoPath: "/repos/lantern" },
        { id: "lantern", repoPath: "/repos/other" },
      ],
    });

    registryModule.initialize();

    expect(registryModule.getProjects().map((p) => p.repoPath)).toEqual(["/repos/lantern"]);
  });
});

describe("applyProjectsFileEdit (HR-FR-012)", () => {
  it("applies the changed settings of a registered project", async () => {
    mockedLoadProjects.mockReturnValue({
      projects: [
        { id: "project1", repoPath: "/repos/project1" },
        { id: "project2", repoPath: "/repos/project2" },
      ],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();
    const before2 = registryModule.getProject("project2")?.settings;

    const edit = await registryModule.applyProjectsFileEdit({
      projects: [
        {
          id: "project1",
          repoPath: "/repos/project1",
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: true } },
        },
        { id: "project2", repoPath: "/repos/project2" },
      ],
    });

    expect(edit).toEqual({
      outcome: "applied",
      registered: [],
      repathed: [],
      unregistered: [],
      refused: [],
      settingsChanged: ["project1"],
    });
    expect(registryModule.getProject("project1")?.settings.worktreeSource).toEqual({
      branchFromDefault: false,
      pullLatest: true,
    });
    expect(registryModule.getProject("project2")?.settings).toEqual(before2);
    expect(registryModule.getProjects()).toHaveLength(2);
  });

  it("changes nothing when the edit leaves every registered project as it is", async () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "project1", repoPath: "/repos/project1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();

    expect(
      await registryModule.applyProjectsFileEdit({
        projects: [{ id: "project1", repoPath: "/repos/project1" }],
      }),
    ).toEqual({
      outcome: "applied",
      registered: [],
      repathed: [],
      unregistered: [],
      refused: [],
      settingsChanged: [],
    });
  });
});

describe("applyProjectsFileEdit project set (HR-FR-014)", () => {
  function lifecycle(): ProjectLifecycleEvent[] {
    const events: ProjectLifecycleEvent[] = [];
    registryModule.onProjectLifecycle((e) => events.push(e));
    return events;
  }

  beforeEach(() => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "lantern", repoPath: "/repos/lantern" }],
    });
    mockedParseConfig.mockImplementation((repoPath) => {
      const config = makeConfig();
      const name = path.basename(repoPath).replace("-moved", "");
      return { valid: true, config: { ...config, project: { ...config.project, name } } };
    });
    mockedGetPersistedBenches.mockReturnValue([]);
    vi.mocked(state.saveProjects).mockReset();
    registryModule.initialize();
  });

  it("registers a project added by hand and tells the lifecycle listeners", async () => {
    const events = lifecycle();
    const edit = await registryModule.applyProjectsFileEdit({
      projects: [
        { id: "lantern", repoPath: "/repos/lantern" },
        { id: "lantern-2", repoPath: "/repos/lantern-2" },
      ],
    });

    expect(edit).toMatchObject({
      outcome: "applied",
      registered: [{ projectId: "lantern-2", repoPath: "/repos/lantern-2" }],
    });
    expect(registryModule.getProject("lantern-2")).toMatchObject({
      repoPath: "/repos/lantern-2",
      configValid: true,
    });
    expect(events).toEqual([
      { kind: "registered", project: registryModule.getProject("lantern-2") },
    ]);
    expect(mockedParseConfig).toHaveBeenLastCalledWith("/repos/lantern-2");
  });

  it("registers a project whose id is not the name in its roubo.yaml, as a relaunch does (#2172)", async () => {
    const projects = [
      { id: "lantern", repoPath: "/repos/lantern" },
      { id: "lantern-2", repoPath: "/repos/harbour" },
    ];

    const edit = await registryModule.applyProjectsFileEdit({ projects });

    expect(edit).toMatchObject({
      outcome: "applied",
      registered: [{ projectId: "lantern-2", repoPath: "/repos/harbour" }],
    });
    const live = registryModule.getProjects();
    expect(live.map((p) => [p.id, p.config?.project.name])).toEqual([
      ["lantern", "lantern"],
      ["lantern-2", "harbour"],
    ]);
    registryModule.__test.reset();
    mockedLoadProjects.mockReturnValue({ projects });
    registryModule.initialize();
    expect(registryModule.getProjects()).toEqual(live);
  });

  it.each([
    [
      "is missing",
      { valid: false, errors: ["roubo.yaml not found at /repos/x"] },
      ".roubo/roubo.yaml was not found",
      false,
    ],
    [
      "is not valid",
      { valid: false, errors: ["Failed to parse YAML: bad indentation\n quoted input"] },
      "Failed to parse YAML: bad indentation",
      true,
    ],
  ])(
    "says why the config is not valid when the roubo.yaml of an added or a moved project %s (#2142)",
    async (_, parsed, configError, exists) => {
      const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => {
        if (!exists) throw new Error("ENOENT");
        return "project: [";
      });
      mockedParseConfig.mockReturnValue(parsed);

      const edit = await registryModule.applyProjectsFileEdit({
        projects: [
          { id: "lantern", repoPath: "/repos/lantern-moved" },
          { id: "lantern-2", repoPath: "/repos/lantern-2" },
        ],
      });
      read.mockRestore();

      expect(edit).toMatchObject({
        outcome: "applied",
        repathed: [{ projectId: "lantern", configError }],
        registered: [{ projectId: "lantern-2", configError }],
      });
    },
  );

  it("registers a project added with an invalid roubo.yaml config-invalid, as a relaunch loads it", async () => {
    mockedParseConfig.mockReturnValueOnce({ valid: false, errors: ["roubo.yaml not found"] });
    const edit = await registryModule.applyProjectsFileEdit({
      projects: [
        { id: "lantern", repoPath: "/repos/lantern" },
        { id: "lantern-2", repoPath: "/repos/lantern-2" },
      ],
    });

    expect(edit.outcome).toBe("applied");
    expect(registryModule.getProject("lantern-2")).toMatchObject({
      configValid: false,
      configError: "roubo.yaml not found",
    });
  });

  it("re-paths a project whose record has a new path, and marks its benches stale", async () => {
    const { isBenchStaleFromRepath } = await import("./project-repath-state.js");
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [2],
      dropBenches: () => 0,
      removeWorkspaces: () => Promise.resolve({ leftovers: [] }),
    });
    const events = lifecycle();
    const edit = await registryModule.applyProjectsFileEdit({
      projects: [{ id: "lantern", repoPath: "/repos/lantern-moved" }],
    });

    expect(edit).toMatchObject({
      outcome: "applied",
      registered: [],
      unregistered: [],
      repathed: [{ projectId: "lantern", repoPath: "/repos/lantern-moved", staleBenchIds: [2] }],
    });
    expect(registryModule.getProject("lantern")?.repoPath).toBe("/repos/lantern-moved");
    expect(mockedParseConfig).toHaveBeenLastCalledWith("/repos/lantern-moved");
    expect(events).toEqual([
      {
        kind: "repathed",
        project: registryModule.getProject("lantern"),
        previousRepoPath: "/repos/lantern",
      },
    ]);
    expect(isBenchStaleFromRepath("lantern", 2)).toBe(true);
    registryModule.registerLiveBenchSource(null);
  });

  it("unregisters a project removed by hand and tells the lifecycle listeners", async () => {
    const events = lifecycle();
    const edit = await registryModule.applyProjectsFileEdit({ projects: [] });

    expect(edit).toMatchObject({ outcome: "applied", unregistered: ["lantern"] });
    expect(registryModule.getProject("lantern")).toBeUndefined();
    expect(cutListMocks.evictProject).toHaveBeenCalledWith("lantern");
    expect(events).toEqual([
      { kind: "unregistered", projectId: "lantern", repoPath: "/repos/lantern" },
    ]);
    // The file already lacks the project, so nothing is written back.
    expect(state.saveProjects).not.toHaveBeenCalled();
    expect(mockedRemoveProject).not.toHaveBeenCalled();
  });

  it("refuses to unregister a project removed by hand that has active benches, and writes it back", async () => {
    mockedGetPersistedBenches.mockReturnValue([
      { id: 3, projectId: "lantern", branch: "b", workspacePath: "/w", ports: {} },
    ] as never);
    const events = lifecycle();
    const edit = await registryModule.applyProjectsFileEdit({ projects: [] });

    expect(edit).toMatchObject({
      outcome: "applied",
      unregistered: [],
      refused: [{ projectId: "lantern", benchIds: [3] }],
    });
    expect(registryModule.getProject("lantern")).toBeDefined();
    expect(events).toEqual([]);
    expect(state.saveProjects).toHaveBeenCalledWith({
      projects: [
        {
          id: "lantern",
          repoPath: "/repos/lantern",
          settings: registryModule.getProject("lantern")?.settings,
        },
      ],
    });
  });

  it.each([
    ["no repoPath", [{ id: "lantern-2" }], "project lantern-2 has no repoPath"],
    [
      "a relative repoPath",
      [{ id: "lantern-2", repoPath: "Developer/lantern-2" }],
      "repoPath of project lantern-2 is not an absolute path",
    ],
    [
      "the repoPath of another project",
      [{ id: "lantern-2", repoPath: "/repos/lantern/" }],
      "projects lantern and lantern-2 have the same repoPath",
    ],
    [
      "a roubo.yaml with the name of another project",
      [{ id: "lantern-2", repoPath: "/clones/lantern" }],
      "the project.name of project lantern-2, lantern, is taken by project lantern",
    ],
    [
      "a roubo.yaml with the id of another project",
      [
        { id: "harbour", repoPath: "/repos/pier" },
        { id: "lantern-2", repoPath: "/repos/harbour" },
      ],
      "the project.name of project lantern-2, harbour, is taken by project harbour",
    ],
    [
      "a duplicate id",
      [
        { id: "lantern-2", repoPath: "/repos/a" },
        { id: "lantern-2", repoPath: "/repos/b" },
      ],
      "project lantern-2 is listed twice",
    ],
  ])(
    "rejects the whole file for an entry with %s and keeps the registry",
    async (_, added, first) => {
      const events = lifecycle();
      const edit = await registryModule.applyProjectsFileEdit({
        projects: [
          {
            id: "lantern",
            repoPath: "/repos/lantern",
            settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
          },
          ...(added as { id: string; repoPath: string }[]),
        ],
      });

      expect(edit).toEqual({ outcome: "rejected", first });
      expect(registryModule.getProjects().map((p) => p.id)).toEqual(["lantern"]);
      expect(registryModule.getProject("lantern")?.settings.worktreeSource).toEqual({
        branchFromDefault: true,
        pullLatest: true,
      });
      expect(events).toEqual([]);
    },
  );

  it("rejects a roubo.yaml that lands later with the name of another project", async () => {
    mockedParseConfig.mockReturnValueOnce({ valid: false, errors: ["roubo.yaml not found"] });
    await registryModule.applyProjectsFileEdit({
      projects: [
        { id: "lantern", repoPath: "/repos/lantern" },
        { id: "lantern-2", repoPath: "/repos/lantern-2" },
      ],
    });
    const config = makeConfig();
    mockedParseConfig.mockReturnValueOnce({
      valid: true,
      config: { ...config, project: { ...config.project, name: "lantern" } },
    });

    expect(registryModule.applyConfig("lantern-2")).toMatchObject({
      outcome: "rejected",
      error: { first: "project.name: project lantern has the name lantern" },
    });
    expect(registryModule.getProject("lantern-2")?.configValid).toBe(false);
  });

  it("rejects the whole file when an added project's ports overlap another's", async () => {
    mockedCheckPortConflicts.mockImplementation((project) =>
      project.id === "lantern-2" ? ["Port conflict: lantern-2.web overlaps with lantern.web"] : [],
    );
    const edit = await registryModule.applyProjectsFileEdit({
      projects: [{ id: "lantern-2", repoPath: "/repos/lantern-2" }],
    });

    expect(edit).toEqual({
      outcome: "rejected",
      first: "Port conflict: lantern-2.web overlaps with lantern.web",
    });
    // Nothing of it applied: the removal of lantern included.
    expect(registryModule.getProjects().map((p) => p.id)).toEqual(["lantern"]);
    expect(registryModule.getProject("lantern-2")).toBeUndefined();
    mockedCheckPortConflicts.mockReset().mockReturnValue([]);
  });
});

describe("project lifecycle in the app (HR-FR-014)", () => {
  it("tells the lifecycle listeners of an app register and unregister", async () => {
    mockedLoadProjects.mockReturnValue({ projects: [] });
    mockedGetPersistedBenches.mockReturnValue([]);
    registryModule.initialize();
    const events: ProjectLifecycleEvent[] = [];
    registryModule.onProjectLifecycle((e) => events.push(e));
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });

    const project = registryModule.registerProject("/repos/test-project");
    await registryModule.unregisterProject(project.id);

    expect(events).toEqual([
      { kind: "registered", project },
      { kind: "unregistered", projectId: project.id, repoPath: "/repos/test-project" },
    ]);
  });
});

describe("onProjectConfigLoaded", () => {
  it("fires on initialize for each project with a valid config", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [
        { id: "valid", repoPath: "/repos/valid" },
        { id: "broken", repoPath: "/repos/broken" },
      ],
    });
    mockedParseConfig
      .mockReturnValueOnce({ valid: true, config: makeConfig() })
      .mockReturnValueOnce({ valid: false, errors: ["bad"] });

    const listener = vi.fn();
    registryModule.onProjectConfigLoaded(listener);
    registryModule.initialize();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({ id: "valid", configValid: true });
  });

  it("fires on registerProject after the project is saved", () => {
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    mockedCheckPortConflicts.mockReturnValue([]);

    const listener = vi.fn();
    registryModule.onProjectConfigLoaded(listener);
    const project = registryModule.registerProject("/repos/new-project");

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(project);
  });

  it("fires on reloadConfig when the new parse is valid", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();

    const listener = vi.fn();
    registryModule.onProjectConfigLoaded(listener);
    registryModule.reloadConfig("p1");

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({ id: "p1", configValid: true });
  });

  it("does not fire on reloadConfig when the new parse is invalid", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValueOnce({ valid: true, config: makeConfig() });
    registryModule.initialize();

    const listener = vi.fn();
    registryModule.onProjectConfigLoaded(listener);
    mockedParseConfig.mockReturnValueOnce({ valid: false, errors: ["broke"] });
    expectConsole(
      "info",
      "[input-watcher] surface=project-config path=/repos/p1/.roubo/roubo.yaml outcome=rejected",
    );
    registryModule.reloadConfig("p1");

    expect(listener).not.toHaveBeenCalled();
  });

  it("isolates listener errors with a console.warn and continues notifying the rest", () => {
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    mockedCheckPortConflicts.mockReturnValue([]);

    expectConsole("warn", "config-loaded listener threw: boom");
    const throwing = vi.fn(() => {
      throw new Error("boom");
    });
    const after = vi.fn();
    registryModule.onProjectConfigLoaded(throwing);
    registryModule.onProjectConfigLoaded(after);
    registryModule.registerProject("/repos/p1");

    expect(throwing).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe("registerProject", () => {
  it("succeeds and calls state.addProject", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    const project = registryModule.registerProject("/repos/test-project");

    expect(project.id).toBe("test-project");
    expect(project.configValid).toBe(true);
    expect(project.settings).toEqual({
      worktreeSource: { branchFromDefault: true, pullLatest: true },
    });
    expect(mockedAddProject).toHaveBeenCalledWith({
      id: "test-project",
      repoPath: "/repos/test-project",
      settings: { worktreeSource: { branchFromDefault: true, pullLatest: true } },
    });
  });

  it("normalises a non-normalised repoPath through the safe-path barrier (CodeQL #92)", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    const resolved = path.resolve("/repos/a/b/../test-project");
    const project = registryModule.registerProject("/repos/a/b/../test-project");

    expect(project.repoPath).toBe(resolved);
    expect(mockedParseConfig).toHaveBeenCalledWith(resolved);
    expect(mockedAddProject).toHaveBeenCalledWith(expect.objectContaining({ repoPath: resolved }));
  });

  it("throws INVALID_PATH for a repoPath containing a NUL byte (CodeQL #92)", () => {
    mockedParseConfig.mockClear();
    const register = () => registryModule.registerProject("/repos/test\0project");
    expect(register).toThrow(registryModule.ProjectRegistryError);
    expect(register).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    expect(mockedParseConfig).not.toHaveBeenCalled();
  });

  it("throws NO_CONFIG when config not found", () => {
    mockedParseConfig.mockReturnValue({
      valid: false,
      errors: ["roubo.yaml not found at /repos/missing/.roubo/roubo.yaml"],
    });

    expect(() => registryModule.registerProject("/repos/missing")).toThrow(
      registryModule.ProjectRegistryError,
    );
    expect(() => registryModule.registerProject("/repos/missing")).toThrow(
      expect.objectContaining({ code: "NO_CONFIG" }),
    );
  });

  it("throws INVALID_CONFIG when schema invalid", () => {
    mockedParseConfig.mockReturnValue({
      valid: false,
      errors: ['(root): must have required property "project"'],
    });

    expect(() => registryModule.registerProject("/repos/bad")).toThrow(
      registryModule.ProjectRegistryError,
    );
    expect(() => registryModule.registerProject("/repos/bad")).toThrow(
      expect.objectContaining({ code: "INVALID_CONFIG" }),
    );
  });

  it("throws DUPLICATE when already registered", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    expect(() => registryModule.registerProject("/repos/test-project")).toThrow(
      registryModule.ProjectRegistryError,
    );
    expect(() => registryModule.registerProject("/repos/test-project")).toThrow(
      expect.objectContaining({ code: "DUPLICATE" }),
    );
  });

  it("throws DUPLICATE when a project that was renamed has the name", () => {
    const config = makeConfig();
    mockedLoadProjects.mockReturnValue({ projects: [{ id: "lantern", repoPath: "/repos/a" }] });
    mockedParseConfig.mockReturnValue({ valid: true, config });
    registryModule.initialize();
    const name = config.project.name;

    expect(() => registryModule.registerProject("/repos/b")).toThrow(
      `Project 'lantern' already has the name '${name}'`,
    );
  });

  it("throws PORT_CONFLICT when conflicts detected", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([
      "Port conflict: test-project.backend (5000-5004) overlaps with other.backend (5002-5006)",
    ]);

    expect(() => registryModule.registerProject("/repos/test-project")).toThrow(
      registryModule.ProjectRegistryError,
    );
    expect(() => registryModule.registerProject("/repos/test-project")).toThrow(
      expect.objectContaining({ code: "PORT_CONFLICT" }),
    );
  });
});

describe("unregisterProject", () => {
  it("succeeds and calls state.removeProject", async () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    mockedGetPersistedBenches.mockReturnValue([]);

    await registryModule.unregisterProject("test-project");

    expect(mockedRemoveProject).toHaveBeenCalledWith("test-project");
    expect(registryModule.getProject("test-project")).toBeUndefined();
    // FR-004 / NFR-001: unregister evicts the project's persistent disk cache.
    expect(cutListMocks.evictProject).toHaveBeenCalledWith("test-project");
  });

  it("does not evict the disk cache when unregister throws NOT_FOUND", async () => {
    await expect(registryModule.unregisterProject("nonexistent")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(cutListMocks.evictProject).not.toHaveBeenCalled();
  });

  it("throws NOT_FOUND", async () => {
    const refused = registryModule.unregisterProject("nonexistent");
    await expect(refused).rejects.toBeInstanceOf(registryModule.ProjectRegistryError);
    await expect(refused).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws HAS_BENCHES when benches exist", async () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    mockedGetPersistedBenches.mockReturnValue([
      {
        id: 1,
        projectId: "test-project",
        branch: "main",
        workspacePath: "/workspace",
        ports: {},
        createdAt: "now",
      },
    ]);

    const refused = registryModule.unregisterProject("test-project");
    await expect(refused).rejects.toBeInstanceOf(registryModule.ProjectRegistryError);
    await expect(refused).rejects.toMatchObject({ code: "HAS_BENCHES" });
  });

  it("carries the persisted bench count and ids on the HAS_BENCHES refusal (#1191)", async () => {
    // The guard counts state.json, which can list records the Benches view never
    // renders. The client offers a forced unregister off the back of this
    // refusal, so it has to be able to name what forcing would drop.
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    mockedGetPersistedBenches.mockReturnValue([
      {
        id: 3,
        projectId: "test-project",
        branch: "main",
        workspacePath: "/workspace/3",
        ports: {},
        createdAt: "now",
      },
      {
        id: 5,
        projectId: "test-project",
        branch: "feature",
        workspacePath: "/workspace/5",
        ports: {},
        createdAt: "now",
      },
    ]);

    await expect(registryModule.unregisterProject("test-project")).rejects.toMatchObject({
      code: "HAS_BENCHES",
      details: { benchCount: 2, benchIds: [3, 5] },
    });
  });

  it("force-unregisters by dropping persisted benches", async () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    mockedGetPersistedBenches.mockReturnValue([
      {
        id: 1,
        projectId: "test-project",
        branch: "main",
        workspacePath: "/workspace/1",
        ports: {},
        createdAt: "now",
      },
      {
        id: 2,
        projectId: "test-project",
        branch: "feature",
        workspacePath: "/workspace/2",
        ports: {},
        createdAt: "now",
      },
    ]);

    await registryModule.unregisterProject("test-project", { force: true });

    expect(mockedRemoveBench).toHaveBeenCalledWith("test-project", 1);
    expect(mockedRemoveBench).toHaveBeenCalledWith("test-project", 2);
    expect(mockedRemoveProject).toHaveBeenCalledWith("test-project");
    expect(registryModule.getProject("test-project")).toBeUndefined();
  });

  it("is blocked by an out-of-range bench, then succeeds once it is cleared (#834)", async () => {
    // makeConfig sets benches.max = 5, but a bench with id 7 is persisted (its
    // id fell out of range after benches.max was lowered). The guard counts
    // every persisted bench regardless of range, so unregister is blocked until
    // the orphan is surfaced in the UI and cleared.
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    // The state mocks accumulate calls across tests in this file (only the
    // cut-list mocks are reset in beforeEach), so clear the ones asserted below.
    mockedRemoveProject.mockClear();
    mockedRemoveBench.mockClear();

    mockedGetPersistedBenches.mockReturnValue([
      {
        id: 7,
        projectId: "test-project",
        branch: "feature",
        workspacePath: "/workspace/7",
        ports: {},
        createdAt: "now",
      },
    ]);

    const refused = registryModule.unregisterProject("test-project");
    await expect(refused).rejects.toBeInstanceOf(registryModule.ProjectRegistryError);
    await expect(refused).rejects.toMatchObject({ code: "HAS_BENCHES" });
    expect(mockedRemoveProject).not.toHaveBeenCalled();
    expect(cutListMocks.evictProject).not.toHaveBeenCalled();

    // The user clears the orphan via the normal Clear action, which removes its
    // state.json record. With no persisted benches left, unregister succeeds.
    mockedGetPersistedBenches.mockReturnValue([]);

    await registryModule.unregisterProject("test-project");

    expect(mockedRemoveProject).toHaveBeenCalledWith("test-project");
    expect(registryModule.getProject("test-project")).toBeUndefined();
    expect(cutListMocks.evictProject).toHaveBeenCalledWith("test-project");
  });
});

describe("unregisterProject with a live bench source (#1204)", () => {
  // The Benches view renders benchManager.getBenches (the in-memory map), while the
  // guard read only state.json. Memory leads persisted state during the reservation
  // window and forever for a bench whose provisioning failed, so the guard could
  // count fewer benches than the view showed. registerLiveBenchSource injects the
  // map (server/index.ts wires the real bench-manager) and the guard unions the two.
  function persisted(ids: number[]) {
    return ids.map((id) => ({
      id,
      projectId: "test-project",
      branch: `branch-${id}`,
      workspacePath: `/workspace/${id}`,
      ports: {},
      createdAt: "now",
    }));
  }

  function registerTestProject() {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);
    registryModule.registerProject("/repos/test-project");
    mockedRemoveProject.mockClear();
    mockedRemoveBench.mockClear();
  }

  it("blocks unregister during the reservation window (live bench, no persisted record)", async () => {
    // createBench puts the bench in the map and returns before the workspace
    // exists, so nothing is persisted yet. The view renders 1; the guard must
    // not read 0.
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue([]);
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [4],
      dropBenches: () => 0,
      removeWorkspaces: async () => ({ leftovers: [] }),
    });

    await expect(registryModule.unregisterProject("test-project")).rejects.toMatchObject({
      code: "HAS_BENCHES",
      details: { benchCount: 1, benchIds: [4] },
    });
    expect(mockedRemoveProject).not.toHaveBeenCalled();
  });

  it("blocks unregister for a failed-provisioning bench that is never persisted", async () => {
    // Provisioning threw, so the bench sits in the map in `error` state with no
    // state.json record. The divergence is permanent, not just a window.
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue([]);
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [2],
      dropBenches: () => 0,
      removeWorkspaces: async () => ({ leftovers: [] }),
    });

    await expect(registryModule.unregisterProject("test-project")).rejects.toMatchObject({
      code: "HAS_BENCHES",
      details: { benchCount: 1, benchIds: [2] },
    });
  });

  it("counts a bench present in both representations once", async () => {
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue(persisted([1, 2]));
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [2, 3],
      dropBenches: () => 0,
      removeWorkspaces: async () => ({ leftovers: [] }),
    });

    await expect(registryModule.unregisterProject("test-project")).rejects.toMatchObject({
      code: "HAS_BENCHES",
      details: { benchCount: 3, benchIds: [1, 2, 3] },
    });
  });

  it("force-unregister drops both the persisted records and the in-memory entries", async () => {
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue(persisted([1]));
    const dropBenches = vi.fn(() => 2);
    const removeWorkspaces = vi.fn(async () => ({ leftovers: [] }));
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [1, 9],
      dropBenches,
      removeWorkspaces,
    });

    await registryModule.unregisterProject("test-project", { force: true });

    expect(mockedRemoveBench).toHaveBeenCalledWith("test-project", 1);
    expect(dropBenches).toHaveBeenCalledWith("test-project");
    expect(mockedRemoveProject).toHaveBeenCalledWith("test-project");
    expect(registryModule.getProject("test-project")).toBeUndefined();
  });

  it("force-unregister removes the workspaces before it drops any record (#1435)", async () => {
    registerTestProject();
    const records = persisted([1, 2]);
    mockedGetPersistedBenches.mockReturnValue(records);
    const order: string[] = [];
    let finishRemoval!: () => void;
    const removeWorkspaces = vi.fn(
      () =>
        new Promise<{ leftovers: string[] }>((resolve) => {
          finishRemoval = () => {
            order.push("removeWorkspaces");
            resolve({ leftovers: [] });
          };
        }),
    );
    const dropBenches = vi.fn(() => {
      order.push("dropBenches");
      return 0;
    });
    mockedRemoveBench.mockImplementation(() => {
      order.push("removeBench");
    });
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [],
      dropBenches,
      removeWorkspaces,
    });

    const unregister = registryModule.unregisterProject("test-project", { force: true });
    await Promise.resolve();
    // Removal is still running: nothing is dropped yet, and the project stays known.
    expect(order).toEqual([]);
    expect(registryModule.getProject("test-project")).toBeDefined();
    finishRemoval();
    await unregister;

    expect(removeWorkspaces).toHaveBeenCalledWith(
      "test-project",
      path.resolve("/repos/test-project"),
      records,
    );
    expect(order).toEqual(["removeWorkspaces", "removeBench", "removeBench", "dropBenches"]);
    mockedRemoveBench.mockReset();
  });

  it("a second unregister during the removal shares the first instead of removing again (#1435)", async () => {
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue(persisted([1]));
    let finishRemoval!: () => void;
    const removeWorkspaces = vi.fn(
      () =>
        new Promise<{ leftovers: string[] }>((resolve) => {
          finishRemoval = () => resolve({ leftovers: [] });
        }),
    );
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [],
      dropBenches: () => 0,
      removeWorkspaces,
    });

    const first = registryModule.unregisterProject("test-project", { force: true });
    const second = registryModule.unregisterProject("test-project", { force: true });
    expect(second).toBe(first);
    finishRemoval();
    await Promise.all([first, second]);

    expect(removeWorkspaces).toHaveBeenCalledTimes(1);
    expect(mockedRemoveProject).toHaveBeenCalledTimes(1);
    // Once settled, a later call runs on its own and finds nothing.
    await expect(registryModule.unregisterProject("test-project")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("does not remove workspaces when unregister is refused", async () => {
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue(persisted([1]));
    const removeWorkspaces = vi.fn(async () => ({ leftovers: [] }));
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [],
      dropBenches: () => 0,
      removeWorkspaces,
    });

    await expect(registryModule.unregisterProject("test-project")).rejects.toMatchObject({
      code: "HAS_BENCHES",
    });
    expect(removeWorkspaces).not.toHaveBeenCalled();
  });

  it("behaves exactly as before when no live bench source is registered", async () => {
    registerTestProject();
    mockedGetPersistedBenches.mockReturnValue([]);

    await registryModule.unregisterProject("test-project");

    expect(mockedRemoveProject).toHaveBeenCalledWith("test-project");
    expect(registryModule.getProject("test-project")).toBeUndefined();
  });
});

describe("getProjects", () => {
  it("returns all projects", () => {
    mockedCheckPortConflicts.mockReturnValue([]);

    mockedParseConfig.mockReturnValue({
      valid: true,
      config: makeConfig({
        project: { name: "a", displayName: "A", repo: "org/a" },
      }),
    });
    registryModule.registerProject("/repos/a");

    mockedParseConfig.mockReturnValue({
      valid: true,
      config: makeConfig({
        project: { name: "b", displayName: "B", repo: "org/b" },
      }),
    });
    registryModule.registerProject("/repos/b");

    const projects = registryModule.getProjects();
    expect(projects).toHaveLength(2);
    expect(projects.map((a) => a.id).sort()).toEqual(["a", "b"]);
  });
});

describe("getProject", () => {
  it("returns undefined for unknown id", () => {
    expect(registryModule.getProject("unknown")).toBeUndefined();
  });
});

describe("reloadConfig", () => {
  it("updates existing project", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    const updatedConfig = makeConfig({
      project: { ...config.project, displayName: "Updated" },
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: updatedConfig });

    const result = registryModule.reloadConfig("test-project");

    expect(result.config?.project.displayName).toBe("Updated");
    expect(result.configValid).toBe(true);
  });

  it("throws NOT_FOUND for unknown", () => {
    expect(() => registryModule.reloadConfig("nonexistent")).toThrow(
      registryModule.ProjectRegistryError,
    );
    expect(() => registryModule.reloadConfig("nonexistent")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});

describe("applyConfig", () => {
  function bootWith(...ids: string[]) {
    mockedLoadProjects.mockReturnValue({
      projects: ids.map((id) => ({ id, repoPath: `/repos/${id}` })),
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();
  }

  it("HR-TC-003: a port base that conflicts with another project is rejected with the registration error and the previous config stays live", () => {
    bootWith("lantern", "harbor");
    const lastGood = registryModule.getProject("lantern");
    const conflict =
      "Port conflict: lantern.backend (6000-6004) overlaps with harbor.web (6000-6004)";
    mockedParseConfig.mockReturnValue({
      valid: true,
      config: makeConfig({ ports: { backend: { base: 6000 } } }),
    });
    mockedCheckPortConflicts.mockReturnValue([conflict]);

    const result = registryModule.applyConfig("lantern");

    expect(result.outcome).toBe("rejected");
    expect(result.error).toEqual({
      path: ".roubo/roubo.yaml",
      first: `Port conflicts detected: ${conflict}`,
    });
    // The same check registration runs, against every other project.
    const [candidate, others] = mockedCheckPortConflicts.mock.calls.at(-1) ?? [];
    expect(candidate?.id).toBe("lantern");
    expect(others?.map((p) => p.id)).toEqual(["harbor"]);
    expect(registryModule.getProject("lantern")).toBe(lastGood);
    expect(registryModule.getProject("lantern")?.config?.ports.backend.base).toBe(5000);
  });

  it("HR-TC-004: an invalid parse keeps the last good config, fires the rejected seam with the path and first error, and does not throw", () => {
    bootWith("lantern");
    const lastGood = registryModule.getProject("lantern");
    const rejected = vi.fn();
    registryModule.onProjectConfigRejected(rejected);
    mockedParseConfig.mockReturnValue({
      valid: false,
      errors: ['components.web: Unrecognized key: "command"', "components.web.plugin: Required"],
    });

    const result = registryModule.applyConfig("lantern");

    expect(result.outcome).toBe("rejected");
    expect(result.project).toBe(lastGood);
    expect(registryModule.getProjects()).toEqual([lastGood]);
    expect(rejected).toHaveBeenCalledWith({
      projectId: "lantern",
      error: { path: ".roubo/roubo.yaml", first: 'components.web: Unrecognized key: "command"' },
    });
    expect(result.summary).toBe(
      'Project lantern: roubo.yaml not applied. .roubo/roubo.yaml: components.web: Unrecognized key: "command". Last good config is still live.',
    );
  });

  it("HR-TC-038: the first error is the first line of the first error only", () => {
    bootWith("lantern");
    mockedParseConfig.mockReturnValue({
      valid: false,
      errors: [
        "Failed to parse YAML: Nested mappings are not allowed.\n\n  web: command: 1\n",
        "x",
      ],
    });

    const result = registryModule.applyConfig("lantern");

    expect(result.error?.first).toBe("Failed to parse YAML: Nested mappings are not allowed");
    expect(result.summary).not.toContain("web: command: 1");
    expect(result.summary.endsWith("Last good config is still live.")).toBe(true);
  });

  // The part of HR-TC-008 below the bench: benches-create.int.test.ts sets one up.
  it("an apply builds a new record and replaces the map entry once, leaving the old record whole", () => {
    bootWith("lantern");
    const before = registryModule.getProject("lantern");
    const beforeConfig = before?.config;
    const next = makeConfig({
      ports: { backend: { base: 7000 }, web: { base: 7100 } },
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: next });

    const result = registryModule.applyConfig("lantern");

    expect(result.outcome).toBe("applied");
    const after = registryModule.getProject("lantern");
    expect(after).not.toBe(before);
    expect(after?.config).toBe(next);
    expect(result.project).toBe(after);
    // A bench that took the old record mid set-up still sees only old bases.
    expect(before?.config).toBe(beforeConfig);
    expect(before?.config?.ports).toEqual({ backend: { base: 5000 } });
    expect(after?.settings).toBe(before?.settings);
  });

  it("HR-TC-002: an applied summary counts the benches left stale", () => {
    bootWith("lantern");
    registryModule.registerLiveBenchSource({
      listBenchIds: () => [2],
      dropBenches: () => 0,
      removeWorkspaces: async () => ({ leftovers: [] }),
      listStaleBenchIds: () => [2],
    });

    const result = registryModule.applyConfig("lantern");

    expect(result.staleBenchIds).toEqual([2]);
    expect(result.summary).toBe("Project lantern: roubo.yaml applied. 1 bench is stale.");
    expect(registryModule.appliedConfigSummary("lantern", 0)).toBe(
      "Project lantern: roubo.yaml applied.",
    );
    expect(registryModule.appliedConfigSummary("lantern", 3)).toBe(
      "Project lantern: roubo.yaml applied. 3 benches are stale.",
    );
  });
});

describe("checkPortConflictsForConfig", () => {
  it("works correctly", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");

    const newConfig = makeConfig({
      project: {
        name: "new-project",
        displayName: "New",
        repo: "org/new",
      },
      ports: { web: { base: 5000 } },
      benches: { max: 5 },
    });

    mockedGetPortConflicts.mockReturnValue([
      {
        newRange: { name: "web", projectId: "new-project", low: 5000, high: 5004 },
        existingRange: { name: "backend", projectId: "test-project", low: 5000, high: 5004 },
      },
    ]);

    const result = registryModule.checkPortConflictsForConfig(newConfig);

    expect(result).toHaveLength(1);
    expect(result[0].port).toBe("web");
    expect(result[0].conflictsWith.projectId).toBe("test-project");
    expect(result[0].conflictsWith.port).toBe("backend");
    expect(result[0].conflictsWith.range).toEqual([5000, 5004]);
  });
});

describe("updateProjectSettings", () => {
  it("updates in-memory settings and writes via state.addProject", () => {
    const config = makeConfig();
    mockedParseConfig.mockReturnValue({ valid: true, config });
    mockedCheckPortConflicts.mockReturnValue([]);

    registryModule.registerProject("/repos/test-project");
    mockedAddProject.mockClear();

    const next = { worktreeSource: { branchFromDefault: false, pullLatest: false } };
    const updated = registryModule.updateProjectSettings("test-project", next);

    expect(updated.settings).toEqual(next);
    expect(registryModule.getProject("test-project")?.settings).toEqual(next);
    expect(mockedAddProject).toHaveBeenCalledWith({
      id: "test-project",
      repoPath: "/repos/test-project",
      settings: next,
    });
  });

  it("throws NOT_FOUND for unknown project", () => {
    const next = { worktreeSource: { branchFromDefault: true, pullLatest: true } };
    expect(() => registryModule.updateProjectSettings("nope", next)).toThrow(
      registryModule.ProjectRegistryError,
    );
    expect(() => registryModule.updateProjectSettings("nope", next)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});

describe("ProjectRegistryError", () => {
  it("has correct name and code", () => {
    const err = new registryModule.ProjectRegistryError("test message", "TEST_CODE");
    expect(err.name).toBe("ProjectRegistryError");
    expect(err.code).toBe("TEST_CODE");
    expect(err.message).toBe("test message");
    expect(err).toBeInstanceOf(Error);
  });
});

// #884 (CP-TC-005): the plugin-aware component-binding second pass.
// makeConfig() binds components.backend to plugin { id: "process" } with config
// { command: "..." }.
describe("component-binding validation (#884)", () => {
  it("registerProject leaves a project valid when its bound component plugin is not loaded", () => {
    // Config-load is lenient (#884): no installed component manifests, so
    // the "process" binding is not loaded, but that does NOT brick the project.
    // The plugin-present check is enforced at bench-start (#663), not here.
    pluginManagerMocks.getComponentManifests.mockReturnValue([]);
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    mockedCheckPortConflicts.mockReturnValue([]);

    const project = registryModule.registerProject("/repos/unknown-plugin");

    expect(project.configValid).toBe(true);
    expect(project.fieldErrors).toBeUndefined();
  });

  it("registerProject flags component config that violates the plugin configSchema", () => {
    // The process plugin now declares a configSchema requiring a numeric `port`,
    // which the fixture's { command } config omits.
    pluginManagerMocks.getComponentManifests.mockReturnValue([
      {
        id: "process",
        kind: "component",
        configSchema: {
          type: "object",
          required: ["port"],
          properties: { port: { type: "number" } },
        },
      } as unknown as PluginManifest,
    ]);
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    mockedCheckPortConflicts.mockReturnValue([]);

    const project = registryModule.registerProject("/repos/bad-config");

    expect(project.configValid).toBe(false);
    expect(project.fieldErrors?.[0]?.path).toBe("components.backend.config.port");
  });

  it("registerProject leaves a project valid when every binding validates", () => {
    // Default beforeEach manifest set (process, no configSchema) accepts the
    // fixture config.
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    mockedCheckPortConflicts.mockReturnValue([]);

    const project = registryModule.registerProject("/repos/valid-binding");

    expect(project.configValid).toBe(true);
    expect(project.fieldErrors).toBeUndefined();
  });

  it("does not fire config-loaded listeners for a project the second pass invalidates", () => {
    // A loaded plugin whose configSchema the fixture config violates: the second
    // pass downgrades the project to invalid, so the listener must not fire.
    pluginManagerMocks.getComponentManifests.mockReturnValue([PROCESS_REQUIRES_PORT_MANIFEST]);
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    mockedCheckPortConflicts.mockReturnValue([]);

    const listener = vi.fn();
    registryModule.onProjectConfigLoaded(listener);
    registryModule.registerProject("/repos/invalidated");

    expect(listener).not.toHaveBeenCalled();
  });

  it("HR-TC-003: reloadConfig re-runs the second pass, rejects a now-invalid config block and keeps the last good config", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();
    const lastGood = registryModule.getProject("p1");
    expect(lastGood?.configValid).toBe(true);

    // The bound plugin now declares a stricter configSchema the fixture config
    // violates: the reload's second pass rejects it with a path-keyed error,
    // and the last good record stays live.
    pluginManagerMocks.getComponentManifests.mockReturnValue([PROCESS_REQUIRES_PORT_MANIFEST]);
    const rejected = vi.fn();
    registryModule.onProjectConfigRejected(rejected);
    const result = registryModule.applyConfig("p1");

    expect(result.outcome).toBe("rejected");
    expect(result.error?.first).toMatch(/^components\.backend\.config\.port: /);
    expect(registryModule.getProject("p1")).toBe(lastGood);
    expect(rejected).toHaveBeenCalledWith({ projectId: "p1", error: result.error });
  });

  it("reloadConfig flags a now-invalid config block when the project has no last good config", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValueOnce({ valid: false, errors: ["bad"] });
    registryModule.initialize();
    expect(registryModule.getProject("p1")?.configValid).toBe(false);

    pluginManagerMocks.getComponentManifests.mockReturnValue([PROCESS_REQUIRES_PORT_MANIFEST]);
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    expectConsole(
      "info",
      "[input-watcher] surface=project-config path=/repos/p1/.roubo/roubo.yaml outcome=rejected",
    );
    const reloaded = registryModule.reloadConfig("p1");

    expect(reloaded.configValid).toBe(false);
    expect(reloaded.fieldErrors?.[0]?.path).toBe("components.backend.config.port");
  });

  it("reloadConfig leaves a project valid when the bound plugin is no longer loaded", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();
    expect(registryModule.getProject("p1")?.configValid).toBe(true);

    // The bound plugin is uninstalled before the reload. Config-load is lenient
    // (#884): a not-loaded plugin does not invalidate the project.
    pluginManagerMocks.getComponentManifests.mockReturnValue([]);
    const reloaded = registryModule.reloadConfig("p1");

    expect(reloaded.configValid).toBe(true);
    expect(reloaded.fieldErrors).toBeUndefined();
  });

  it("reloadConfig clears prior field errors when the config becomes valid again", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();

    // The boot second pass runs with a configSchema the fixture config
    // violates: invalid, with no last good config.
    pluginManagerMocks.getComponentManifests.mockReturnValue([PROCESS_REQUIRES_PORT_MANIFEST]);
    registryModule.revalidateComponentBindings();
    expect(registryModule.getProject("p1")?.configValid).toBe(false);

    // Plugin's schema relaxes (accepts the config): the next reload clears the
    // field errors.
    pluginManagerMocks.getComponentManifests.mockReturnValue([PROCESS_MANIFEST]);
    const reloaded = registryModule.reloadConfig("p1");
    expect(reloaded.configValid).toBe(true);
    expect(reloaded.fieldErrors).toBeUndefined();
  });

  it("initialize skips the second pass (plugins load later); revalidate applies it", () => {
    // A binding whose loaded plugin's configSchema the fixture config violates:
    // initialize does NOT flag it (the pass is skipped at boot), revalidate does
    // once the manifests are available.
    pluginManagerMocks.getComponentManifests.mockReturnValue([PROCESS_REQUIRES_PORT_MANIFEST]);
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });

    registryModule.initialize();
    // Boot leaves the project parse-valid: the second pass is deferred.
    expect(registryModule.getProject("p1")?.configValid).toBe(true);

    registryModule.revalidateComponentBindings();
    expect(registryModule.getProject("p1")?.configValid).toBe(false);
    expect(registryModule.getProject("p1")?.fieldErrors?.[0]?.path).toBe(
      "components.backend.config.port",
    );
  });

  it("revalidate leaves projects valid when their bindings resolve", () => {
    mockedLoadProjects.mockReturnValue({
      projects: [{ id: "p1", repoPath: "/repos/p1" }],
    });
    mockedParseConfig.mockReturnValue({ valid: true, config: makeConfig() });
    registryModule.initialize();

    // Default manifest set resolves the "process" binding.
    registryModule.revalidateComponentBindings();

    expect(registryModule.getProject("p1")?.configValid).toBe(true);
    expect(registryModule.getProject("p1")?.fieldErrors).toBeUndefined();
  });
});
