import { describe, it, expect, vi, afterEach } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  dockerService,
  processManager,
  componentLogStore,
  portAllocator,
  execModule,
  fs,
  pluginManager,
  setupCreateBenchMocks,
  setupDockerServiceMocks,
  setupProcessMocks,
  setupExistingBench,
} from "../test/bench-manager.js";
import type { BenchNotification } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";

useBenchManager();

describe("initialize", () => {
  it("populates benches from persisted state with component statuses set to stopped", () => {
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench();

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.id).toBe(1);
    expect(bench.projectId).toBe("test-project");
    expect(bench.branch).toBe("bench-1");
    expect(bench.status).toBe("idle");
    expect(bench.components.backend.status).toBe("stopped");
    expect(bench.provisioningSteps).toEqual([]);
  });

  it("handles missing project config gracefully", () => {
    const persisted = makePersistedBench();
    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(undefined as any);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components).toEqual({});
  });

  it("loads a persisted bench whose workspace path fails the safe-path allowlist in an error state", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const config = makeConfig();
    const project = makeProject({ config });
    const safe = makePersistedBench({ id: 1 });
    const unsafe = makePersistedBench({
      id: 2,
      workspacePath: "/home/.roubo/workspaces/test-project/bench-2; rm -rf x",
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [safe, unsafe] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    expect(benchManager.getBench("test-project", 1)?.status).toBe("idle");

    // The unsafe bench stays visible (so it can be cleared from the UI) but is
    // marked errored, and the tainted path never enters the live bench model.
    const errored = benchManager.getBench("test-project", 2);
    expect(errored).toBeDefined();
    expect(errored?.status).toBe("error");
    expect(errored?.workspacePath).toBe("");
    expect(errored?.error).toMatch(/safe-path allowlist/);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("unsafe persisted workspace path"),
    );

    warnSpy.mockRestore();
  });

  it("restores notifications from persisted state", () => {
    const notification: BenchNotification = {
      id: "n1",
      type: "bench-ready",
      priority: "info",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench({ notifications: [notification] });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.notifications).toEqual([notification]);
  });

  it("drops persisted notifications of the removed inspection-complete type", () => {
    const kept: BenchNotification = {
      id: "n1",
      type: "bench-ready",
      priority: "info",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const legacy = {
      id: "n2",
      type: "inspection-complete",
      priority: "info",
      metadata: { passed: true },
      createdAt: "2026-01-01T00:00:00.000Z",
    } as unknown as BenchNotification;
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench({ notifications: [kept, legacy] });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.notifications).toEqual([kept]);
  });

  it("restores injectedJigId from persisted state", () => {
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      injectedJigId: "my-jig",
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.injectedJigId).toBe("my-jig");
  });

  it("restores injectedJigSource from persisted state", () => {
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      injectedJigId: "my-jig",
      injectedJigSource: "issue-type-mapping",
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.injectedJigSource).toBe("issue-type-mapping");
  });

  it("preserves assignedIssue.issueType even when the category is no longer enabled (IP-TC-097, frozen snapshot)", () => {
    // The snapshot-read path must not validate issueType against the current
    // listIssueTypes catalog: an alert-backed bench whose source has since
    // toggled its category off should still render with its original frozen
    // metadata. The initialize loop simply copies assignedIssue through, so
    // any value the user persisted (including the security-* alert types)
    // survives intact.
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      assignedIssue: {
        number: 42,
        integrationId: "github-com",
        externalId: "42",
        title: "Bump lodash from 4.17.20 to 4.17.21",
        issueType: "security-dependabot",
      },
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.assignedIssue).toEqual({
      number: 42,
      integrationId: "github-com",
      externalId: "42",
      title: "Bump lodash from 4.17.20 to 4.17.21",
      issueType: "security-dependabot",
    });
  });

  it("coerces missing componentSetupState to true (legacy migration)", () => {
    // Even though backend defines a setup command, a bench persisted before
    // setupComplete existed is treated as already-setup-complete because it
    // was created under the old full-provisioning flow.
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    const project = makeProject({ config });
    const persisted = makePersistedBench(); // no componentSetupState

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.setupComplete).toBe(true);
  });

  it("preserves setupComplete=false from persisted componentSetupState", () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      componentSetupState: { backend: false },
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.setupComplete).toBe(false);
  });

  it("rehydrates a runtime-reported url from persisted componentUrls (#1206)", () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      componentSetupState: { backend: true },
      componentUrls: { backend: "https://example.test/sheet" },
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.url).toBe("https://example.test/sheet");
  });

  it("leaves url undefined for benches persisted without componentUrls", () => {
    const project = makeProject({ config: makeConfig() });
    vi.mocked(stateService.loadState).mockReturnValue({ benches: [makePersistedBench()] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();
    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBeUndefined();
  });

  // state.json is untrusted on disk (the same reason the workspace path is
  // re-validated on load), and rehydration is the second route into a field
  // that reaches `open` and /bin/sh, so it gets the same gate as a live push.
  it.each([
    ["a non-web scheme", "file:///etc/passwd"],
    ["a command separator", "https://example.test/x;id"],
    ["a newline", "https://example.test/x\ntouch /tmp/pwned"],
    ["a malformed url", "not a url"],
  ])("drops a persisted componentUrls entry carrying %s (#1206)", (_label, url) => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      componentSetupState: { backend: true },
      componentUrls: { backend: url },
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();
    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBeUndefined();
  });

  it("falls back to !setup default for components new to roubo.yaml after bench creation", () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start" }, // no setup
        worker: { type: "process", command: "npm run worker", setup: "npm ci" },
      },
    });
    const project = makeProject({ config });
    // Persisted state mentions only backend: worker was added to roubo.yaml later.
    const persisted = makePersistedBench({
      componentSetupState: { backend: true },
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.setupComplete).toBe(true);
    expect(bench.components.worker.setupComplete).toBe(false);
  });
});

describe("reconcile", () => {
  it("uses batched getContainerStatuses for docker services", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432, backend: 5001 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: `worktree /home/.roubo/workspaces/test-project/bench-1\nHEAD abc123\nbranch refs/heads/bench-1\n\n`,
      stderr: "",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );
    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    benchManager.initialize();
    await benchManager.reconcile();

    expect(dockerService.getContainerStatuses).toHaveBeenCalledWith([
      { projectName: "roubo-test-project-bench-1", service: "db" },
    ]);
    expect(dockerService.getContainerStatus).not.toHaveBeenCalled();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
    // The crash-recovery reconcile populates the container id from the same
    // batched call, mirroring the pid the process branch tracks
    // (#892).
    expect(bench.components.db.containerId).toBe("db-container-xyz");
  });

  it("marks bench as error when workspace directory is missing", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    vi.mocked(fs.default.existsSync).mockReturnValue(false);

    benchManager.initialize();
    await benchManager.reconcile();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("error");
    expect(bench.error).toBe("Workspace directory not found");
    expect(dockerService.getContainerStatuses).not.toHaveBeenCalled();
  });
});

describe("setFocusedSpecPath", () => {
  const FOCUS_A = "/repos/test-project/.specifications/spec-a/test-cases.json";
  const FOCUS_B = "/repos/test-project/.specifications/spec-b/test-cases.json";

  function seedTestbench() {
    setupCreateBenchMocks();
    setupProcessMocks();
    return benchManager.createBench("test-project", undefined, {
      variant: "testbench",
      focusedSpecPath: FOCUS_A,
    });
  }

  it("re-points the focused spec and persists", () => {
    const created = seedTestbench();
    vi.mocked(stateService.updateBench).mockClear();

    const updated = benchManager.setFocusedSpecPath("test-project", created.id, FOCUS_B);

    expect(updated.focusedSpecPath).toBe(FOCUS_B);
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ focusedSpecPath: FOCUS_B, variant: "testbench" }),
    );
  });

  it("throws NOT_FOUND for an unknown bench", () => {
    setupCreateBenchMocks();
    expect(() => benchManager.setFocusedSpecPath("test-project", 999, FOCUS_B)).toThrow(
      /Bench not found/,
    );
  });

  it("throws NOT_TESTBENCH for a normal bench", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    const normal = benchManager.createBench("test-project");
    expect(() => benchManager.setFocusedSpecPath("test-project", normal.id, FOCUS_B)).toThrow(
      /not a testbench/,
    );
  });

  it("throws INVALID_FOCUS for an out-of-repo path", () => {
    const created = seedTestbench();
    expect(() =>
      benchManager.setFocusedSpecPath("test-project", created.id, "/etc/passwd"),
    ).toThrow(/Invalid focusedSpecPath/);
  });
});

describe("getBench / getBenches", () => {
  it("getBench returns undefined for unknown", () => {
    expect(benchManager.getBench("test-project", 99)).toBeUndefined();
  });

  it("getBenches with projectId filters", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    benchManager.createBench("test-project");

    const benchs = benchManager.getBenches("test-project");
    expect(benchs).toHaveLength(1);
    expect(benchs[0].projectId).toBe("test-project");

    const noBenches = benchManager.getBenches("other-app");
    expect(noBenches).toHaveLength(0);
  });

  it("getBenches without projectId returns all", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    benchManager.createBench("test-project");

    const benchs = benchManager.getBenches();
    expect(benchs).toHaveLength(1);
  });
});

describe("getComponentLogs", () => {
  afterEach(() => {
    componentLogStore._resetForTest();
  });

  it("delegates to processManager.getProcessLogLines for a built-in component", () => {
    const lines = [
      { source: "stdout" as const, text: "log line 1", ts: "2026-06-21T00:00:00.000Z" },
      { source: "stderr" as const, text: "log line 2", ts: "2026-06-21T00:00:01.000Z" },
    ];
    vi.mocked(processManager.getProcessLogLines).mockReturnValue(lines);

    const logs = benchManager.getComponentLogs("test-project", 1, "backend");

    expect(processManager.getProcessLogLines).toHaveBeenCalledWith("process:1:backend", undefined);
    expect(logs).toEqual(lines);
  });

  it("reads the structured store for a plugin-backed component", () => {
    componentLogStore.appendComponentLog("test-project", 1, "db", {
      source: "stdout",
      text: "compose up",
      ts: "2026-06-21T00:00:00.000Z",
    });

    const logs = benchManager.getComponentLogs("test-project", 1, "db");

    expect(logs).toEqual([
      { source: "stdout", text: "compose up", ts: "2026-06-21T00:00:00.000Z" },
    ]);
    // Plugin-backed read does not fall through to the process buffer.
    expect(processManager.getProcessLogLines).not.toHaveBeenCalledWith("database:1:db", undefined);
  });
});

describe("updateBenchStatus (tested implicitly)", () => {
  it("sets error when any service has error", async () => {
    const config = makeConfig({
      components: {
        component1: {
          type: "process",
          command: "dotnet run --project a.csproj",
        },
        component2: {
          type: "process",
          command: "dotnet run --project b.csproj",
        },
      },
      ports: { component1: { base: 5000 }, component2: { base: 5100 } },
    });
    setupExistingBench({
      config,
      ports: { component1: 5000, component2: 5100 },
    });
    setupProcessMocks();

    vi.mocked(processManager.startProcess).mockImplementation(() => {
      throw new Error("process failed");
    });
    await benchManager.startComponent("test-project", 1, "component1");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("error");
  });

  it("sets running when all running", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("active");
  });

  it("stays idle when individual component is stopping (no longer derives clearing state)", async () => {
    const config = makeConfig({
      components: {
        component1: {
          type: "process",
          command: "dotnet run --project a.csproj",
        },
        component2: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { component1: { base: 5000 }, component2: { base: 5100 } },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { component1: 5000, component2: 5100 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.component1.status = "stopping";
    bench.components.component2.status = "running";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );
    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: true,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.status).toBe("idle");
  });

  it("stays idle when individual component is starting (no longer derives preparing state)", async () => {
    const config = makeConfig({
      components: {
        component1: {
          type: "process",
          command: "dotnet run --project a.csproj",
        },
        component2: {
          type: "process",
          command: "dotnet run --project b.csproj",
        },
      },
      ports: { component1: { base: 5000 }, component2: { base: 5100 } },
    });
    setupExistingBench({
      config,
      ports: { component1: 5000, component2: 5100 },
    });
    setupProcessMocks();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.component1.status = "starting";
    bench.components.component1.startedAt = new Date().toISOString();
    bench.components.component2.status = "stopped";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: 0,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.status).toBe("idle");
  });

  it("sets inactive when some running but not all", async () => {
    const config = makeConfig({
      components: {
        component1: {
          type: "process",
          command: "dotnet run --project a.csproj",
        },
        component2: {
          type: "process",
          command: "dotnet run --project b.csproj",
        },
      },
      ports: { component1: { base: 5000 }, component2: { base: 5100 } },
    });
    setupExistingBench({
      config,
      ports: { component1: 5000, component2: 5100 },
    });
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "component1");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("idle");
  });

  it("sets inactive when all stopped", () => {
    setupExistingBench();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("idle");
    expect(bench.components.backend.status).toBe("stopped");
  });
});

describe("assignContainer", () => {
  const dbConfig = makeConfig({
    components: {
      backend: {
        type: "process",
        command: "dotnet run --project src/Api/Api.csproj",
      },
      db: { type: "database", image: "postgres:16" },
    },
    ports: {
      backend: { base: 5000 },
      db: { base: 5432 },
    },
  });

  it("throws NOT_FOUND when bench does not exist", async () => {
    vi.mocked(projectRegistry.getProject).mockReturnValue(makeProject());
    vi.mocked(stateService.loadState).mockReturnValue({ benches: [] });
    benchManager.initialize();

    await expect(
      benchManager.assignContainer("test-project", 99, "db", "abc123"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("throws PROJECT_NOT_FOUND when project config is missing", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(makeProject({ config: null as any }));

    await expect(
      benchManager.assignContainer("test-project", 1, "db", "abc123"),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("throws COMPONENT_NOT_FOUND when component is not in config", async () => {
    setupExistingBench();

    await expect(
      benchManager.assignContainer("test-project", 1, "db", "abc123"),
    ).rejects.toMatchObject({ code: "COMPONENT_NOT_FOUND" });
  });

  it("no longer rejects a non-database component with a core type guard (#663)", async () => {
    // #663 removed the `type === "database"` guard: assignment is gated by the
    // plugin (via the docker permission), not a core component-type literal. A
    // non-database component is no longer rejected with INVALID_COMPONENT_TYPE;
    // it falls through to generic container validation instead.
    setupExistingBench();
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue(null);

    await expect(
      benchManager.assignContainer("test-project", 1, "backend", "abc123"),
    ).rejects.toMatchObject({ code: "CONTAINER_NOT_FOUND" });
  });

  it("throws CONTAINER_NOT_FOUND when container ID not found", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue(null);

    await expect(
      benchManager.assignContainer("test-project", 1, "db", "abc123"),
    ).rejects.toMatchObject({ code: "CONTAINER_NOT_FOUND" });
  });

  it("throws NO_PORT when container has no published port", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "abc123",
      name: "my-postgres",
      status: "running",
      port: undefined,
    });

    await expect(
      benchManager.assignContainer("test-project", 1, "db", "abc123"),
    ).rejects.toMatchObject({ code: "NO_PORT" });
  });

  it("assigns container, sets port, and updates service status", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "abc123",
      name: "my-postgres",
      status: "running",
      port: 5433,
    });

    const bench = await benchManager.assignContainer("test-project", 1, "db", "abc123");

    expect(bench.assignedContainers?.db).toEqual({
      containerId: "abc123",
      containerName: "my-postgres",
      port: 5433,
    });
    expect(bench.ports.db).toBe(5433);
    expect(bench.components.db?.status).toBe("running");
    expect(stateService.updateBench).toHaveBeenCalled();
  });

  it("routes an assigned container through the plugin path on start (#663)", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    setupDockerServiceMocks();
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "abc123",
      name: "my-postgres",
      status: "running",
      port: 5433,
    });

    await benchManager.assignContainer("test-project", 1, "db", "abc123");
    await benchManager.startComponent("test-project", 1, "db");

    // The assignment reaches the database plugin's translate as
    // `config.assignedContainerId`, so the engine adopts it (no core
    // type === "database" guard).
    expect(pluginManager.invoke).toHaveBeenCalledWith(
      "database",
      "translate",
      expect.objectContaining({
        config: expect.objectContaining({ assignedContainerId: "abc123" }),
      }),
    );
  });

  it("preserves injectedJigSource in updateBench call", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "abc123",
      name: "my-postgres",
      status: "running",
      port: 5433,
    });
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.injectedJigId = "my-jig";
    bench.injectedJigSource = "issue-type-mapping";

    await benchManager.assignContainer("test-project", 1, "db", "abc123");

    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({
        injectedJigSource: "issue-type-mapping",
      }),
    );
  });

  it("preserves componentSetupState in updateBench call", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "abc123",
      name: "my-postgres",
      status: "running",
      port: 5433,
    });
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.setupComplete = false;
    bench.components.db.setupComplete = true;

    await benchManager.assignContainer("test-project", 1, "db", "abc123");

    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({
        componentSetupState: { backend: false, db: true },
      }),
    );
  });

  // Guard against CodeQL js/prototype-polluting-assignment (alert #66): the
  // component name is user-controlled and indexes plain bench objects.
  describe("prototype-polluting component names", () => {
    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>).status;
    });

    it.each(["__proto__", "constructor", "prototype"])(
      "rejects %s with INVALID_COMPONENT and does not pollute Object.prototype",
      async (componentName) => {
        setupExistingBench({
          config: dbConfig,
          ports: { backend: 5001, db: 5432 },
        });

        await expect(
          benchManager.assignContainer("test-project", 1, componentName, "abc123"),
        ).rejects.toMatchObject({ code: "INVALID_COMPONENT" });

        expect(({} as Record<string, unknown>).status).toBeUndefined();
      },
    );
  });
});

describe("unassignContainer", () => {
  const dbConfig = makeConfig({
    components: {
      backend: {
        type: "process",
        command: "dotnet run --project src/Api/Api.csproj",
      },
      db: { type: "database", image: "postgres:16" },
    },
    ports: {
      backend: { base: 5000 },
      db: { base: 5432 },
    },
  });

  it("throws NOT_FOUND when bench does not exist", async () => {
    vi.mocked(projectRegistry.getProject).mockReturnValue(makeProject());
    vi.mocked(stateService.loadState).mockReturnValue({ benches: [] });
    benchManager.initialize();

    await expect(benchManager.unassignContainer("test-project", 99, "db")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("throws PROJECT_NOT_FOUND when project config is missing", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(makeProject({ config: null as any }));

    await expect(benchManager.unassignContainer("test-project", 1, "db")).rejects.toMatchObject({
      code: "PROJECT_NOT_FOUND",
    });
  });

  it("throws NOT_ASSIGNED when no container is assigned to the service", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });

    await expect(benchManager.unassignContainer("test-project", 1, "db")).rejects.toMatchObject({
      code: "NOT_ASSIGNED",
    });
  });

  it("removes assignment, restores allocated port, and resets service status", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(portAllocator.allocatePorts).mockReturnValue({
      backend: 5001,
      db: 5432,
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.assignedContainers = {
      db: { containerId: "abc123", containerName: "my-postgres", port: 5433 },
    };
    bench.ports.db = 5433;
    if (bench.components.db) bench.components.db.status = "running";

    const result = await benchManager.unassignContainer("test-project", 1, "db");

    expect(result.assignedContainers).toBeUndefined();
    expect(result.ports.db).toBe(5432);
    expect(result.components.db?.status).toBe("stopped");
    expect(stateService.updateBench).toHaveBeenCalled();
  });

  it("preserves injectedJigSource in updateBench call", async () => {
    setupExistingBench({
      config: dbConfig,
      ports: { backend: 5001, db: 5432 },
    });
    vi.mocked(portAllocator.allocatePorts).mockReturnValue({
      backend: 5001,
      db: 5432,
    });
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.assignedContainers = {
      db: { containerId: "abc123", containerName: "my-postgres", port: 5433 },
    };
    bench.injectedJigId = "my-jig";
    bench.injectedJigSource = "project";

    await benchManager.unassignContainer("test-project", 1, "db");

    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ injectedJigSource: "project" }),
    );
  });

  // Guard against CodeQL js/prototype-polluting-assignment (alert #66): the
  // component name is user-controlled and indexes plain bench objects.
  describe("prototype-polluting component names", () => {
    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>).status;
    });

    it.each(["__proto__", "constructor", "prototype"])(
      "rejects %s with INVALID_COMPONENT and does not pollute Object.prototype",
      async (componentName) => {
        setupExistingBench({
          config: dbConfig,
          ports: { backend: 5001, db: 5432 },
        });

        await expect(
          benchManager.unassignContainer("test-project", 1, componentName),
        ).rejects.toMatchObject({ code: "INVALID_COMPONENT" });

        expect(({} as Record<string, unknown>).status).toBeUndefined();
      },
    );
  });
});

describe("baseBranch/baseCommit hydration", () => {
  it("hydrates baseBranch/baseCommit from PersistedBench into Bench", () => {
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench({
      baseBranch: "main",
      baseCommit: "abc1234",
    });

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBe("main");
    expect(bench.baseCommit).toBe("abc1234");
  });

  it("hydrates baseBranch/baseCommit as undefined when absent in PersistedBench (legacy)", () => {
    const config = makeConfig();
    const project = makeProject({ config });
    const persisted = makePersistedBench();

    vi.mocked(stateService.loadState).mockReturnValue({ benches: [persisted] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);

    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBeUndefined();
    expect(bench.baseCommit).toBeUndefined();
  });
});

// The registry's unregister guard reads persisted state, which the in-memory map
// leads during the reservation window and forever for a failed provisioning. These
// two exports are the seam server/index.ts injects into project-registry so the
// guard sees exactly what the Benches view renders, and so unregistering hands the
// project's map entries back to the global cap (#1204).
describe("getLiveBenchIds / dropProjectBenches (#1204)", () => {
  function setCap(maxGlobal?: number) {
    vi.mocked(stateService.loadSettings).mockReturnValue({
      theme: "dark",
      benches: {
        enforceIssueDependencies: false,
        autoStartComponents: false,
        ...(maxGlobal === undefined ? {} : { maxGlobal }),
      },
    } as any);
  }

  function seedProjects(spec: Array<{ projectId: string; id: number }>) {
    setupCreateBenchMocks({
      project: makeProject({
        config: makeConfig({ benches: { max: 200 } }),
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
      }),
    });
    setupProcessMocks();
    setupDockerServiceMocks();
    vi.mocked(stateService.getWorkspacePath).mockImplementation(
      (_appName: string, benchNum: number) => `/home/.roubo/workspaces/bench-${benchNum}`,
    );
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: spec.map(({ projectId, id }) =>
        makePersistedBench({
          id,
          projectId,
          branch: `bench-${id}`,
          workspacePath: `/home/.roubo/workspaces/bench-${id}`,
        }),
      ),
    });
    benchManager.initialize();
  }

  it("returns benches the persisted store never sees: reserved (preparing) and failed (error)", () => {
    seedProjects([]);
    setCap(undefined);

    // createBench reserves the map entry synchronously, before any record is
    // written: this is the reservation window the guard used to miss.
    const reserved = benchManager.createBench("test-project");
    expect(reserved.status).toBe("preparing");

    // A bench whose provisioning threw stays in the map in `error` state and is
    // never persisted at all.
    const failed = benchManager.createBench("test-project");
    const failedBench = benchManager.getBench("test-project", failed.id);
    expect(failedBench).toBeDefined();
    if (failedBench) failedBench.status = "error";

    expect(benchManager.getLiveBenchIds("test-project").sort((a, b) => a - b)).toEqual(
      [reserved.id, failed.id].sort((a, b) => a - b),
    );
    // Same set the Benches view renders.
    expect(benchManager.getLiveBenchIds("test-project").sort((a, b) => a - b)).toEqual(
      benchManager
        .getBenches("test-project")
        .map((b) => b.id)
        .sort((a, b) => a - b),
    );
  });

  it("returns an empty list for a project with no benches", () => {
    seedProjects([{ projectId: "other-project", id: 1 }]);

    expect(benchManager.getLiveBenchIds("test-project")).toEqual([]);
  });

  it("dropProjectBenches removes only the named project's entries", () => {
    seedProjects([
      { projectId: "test-project", id: 1 },
      { projectId: "test-project", id: 2 },
      { projectId: "other-project", id: 3 },
    ]);

    expect(benchManager.dropProjectBenches("test-project")).toBe(2);

    expect(benchManager.getBenches("test-project")).toHaveLength(0);
    expect(benchManager.getBenches("other-project").map((b) => b.id)).toEqual([3]);
    expect(benchManager.isBenchLive("test-project", 1)).toBe(false);
  });

  it("dropProjectBenches returns the freed slots to the global cap without a restart", () => {
    seedProjects([
      { projectId: "test-project", id: 1 },
      { projectId: "test-project", id: 2 },
      { projectId: "other-project", id: 3 },
    ]);
    setCap(3);

    // At the cap: the map holds 3 benches, so a create is refused.
    let thrown: any;
    try {
      benchManager.createBench("other-project");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");

    // Unregistering test-project drops its map entries, which is what
    // readGlobalBenchCap measures (benches.size).
    expect(benchManager.dropProjectBenches("test-project")).toBe(2);

    const bench = benchManager.createBench("other-project");
    expect(bench.status).toBe("preparing");
  });
});
