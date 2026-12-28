import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  dockerService,
  processManager,
  ledgerService,
  portAllocator,
  configParser,
  execModule,
  fs,
  pluginManager,
  LOGIN_SHELL_FLAGS,
  setupDockerServiceMocks,
  setupProcessMocks,
  setupExistingBench,
  setupBenchWithSetupState,
} from "../test/bench-manager.js";
import { COMPONENT_STEP_PREFIX } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { getLoginShell, loginShellScriptArgs } from "./env.js";
import { thrownBy } from "../test/thrown.js";
import { oneTurn } from "../test/waits.js";
import { expectConsole } from "../../shared/test/console.js";

useBenchManager();

describe("startAllComponents / stopAllComponents", () => {
  it("throws INVALID_STATE for a blank-workspace-path bench (allowlist-rejected)", async () => {
    expectConsole(
      "warn",
      "Bench test-project:1 loaded in error state: unsafe persisted workspace path",
    );
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [
        makePersistedBench({
          id: 1,
          workspacePath: "/home/.roubo/workspaces/test-project/bench-1; rm -rf x",
        }),
      ],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    // Start must be refused so setup/launch commands never run with cwd="" (the
    // server's own working directory) and the bench's error state is preserved.
    const err = await thrownBy(() => benchManager.startAllComponents("test-project", 1));
    expect((err as { code: string }).code).toBe("INVALID_STATE");

    expect(benchManager.getBench("test-project", 1)?.error).toBeTruthy();
  });

  it("returns bench in provisioning state with pending steps", () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
        app: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "app" },
        },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
        app: { base: 5432 },
      },
    });
    setupExistingBench({
      config,
      ports: { frontend: 3000, backend: 5000, app: 5432 },
    });
    setupProcessMocks();
    setupDockerServiceMocks();

    const bench = benchManager.startAllComponents("test-project", 1);

    expect(bench.status).toBe("preparing");
    expect(bench.provisioningSteps).toHaveLength(3);
    expect(bench.provisioningSteps.every((s) => s.status === "pending")).toBe(true);
    expect(bench.provisioningSteps.map((s) => s.id)).toEqual([
      "component:app",
      "component:backend",
      "component:frontend",
    ]);
    // No workspace step
    expect(bench.provisioningSteps.find((s) => s.id === "workspace")).toBeUndefined();
  });

  it("starts all services in background", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
        app: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "app" },
        },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
        app: { base: 5432 },
      },
    });
    setupExistingBench({
      config,
      ports: { frontend: 3000, backend: 5000, app: 5432 },
    });
    setupProcessMocks();
    setupDockerServiceMocks();

    benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.components.app.status).toBe("running");
      expect(bench?.components.backend.status).toBe("running");
      expect(bench?.components.frontend.status).toBe("running");
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench).toBeDefined();
    expect(bench?.provisioningSteps.every((s) => s.status === "done")).toBe(true);
  });

  it("resets provisioning steps on subsequent startAllServices", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
      },
    });
    setupExistingBench({ config, ports: { frontend: 3000, backend: 5000 } });
    setupProcessMocks();

    // First start
    benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).not.toBe("preparing");
    });

    const benchAfterFirst = benchManager.getBench("test-project", 1);
    expect(benchAfterFirst).toBeDefined();
    expect(benchAfterFirst?.provisioningSteps.every((s) => s.status === "done")).toBe(true);

    // Stop all
    await benchManager.stopAllComponents("test-project", 1);

    // Second start: steps should reset
    const bench = benchManager.startAllComponents("test-project", 1);
    expect(bench.status).toBe("preparing");
    expect(bench.provisioningSteps.every((s) => s.status === "pending")).toBe(true);
  });

  it("respects dependsOn ordering", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
          dependsOn: ["backend"],
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
          dependsOn: ["db"],
        },
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
        db: { base: 5432 },
      },
    });
    setupExistingBench({
      config,
      ports: { frontend: 3000, backend: 5000, db: 5432 },
    });
    setupProcessMocks();
    setupDockerServiceMocks();

    const startOrder: string[] = [];
    vi.mocked(dockerService.composeUp).mockImplementation(async () => {
      startOrder.push("db");
      return { success: true, stdout: "", stderr: "" };
    });
    vi.mocked(processManager.startProcess).mockImplementation(async (...args) => {
      // Extract component name from the engine process id: "<pluginId>:<projectId>:<benchId>:<component>"
      const pid = args[0] as string;
      const componentKey = pid.split(":").pop() ?? "";
      startOrder.push(componentKey);
      return { pid: 123 };
    });

    benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => {
      expect(startOrder).toEqual(["db", "backend", "frontend"]);
    });
  });

  it("stopAllServices stops all services", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
        app: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "app" },
        },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
        app: { base: 5432 },
      },
    });
    setupExistingBench({
      config,
      ports: { frontend: 3000, backend: 5000, app: 5432 },
    });
    setupProcessMocks();
    setupDockerServiceMocks();

    await benchManager.stopAllComponents("test-project", 1);

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.app.status).toBe("stopped");
    expect(bench.components.backend.status).toBe("stopped");
    expect(bench.components.frontend.status).toBe("stopped");
  });

  // Closes the CP-TC-033 S008 / CP-TC-034 S005 gap the hermetic responda
  // e2e guard could not assert: that guard drives the startup orphan-reap
  // (sweepOrphanedComposeProjects) instead of the integrated stop path, so it
  // never proves that the recorded PIDs are terminated. stopAllComponents calls
  // processManager.stopProcess once per engine-recorded id
  // (`<pluginId>:<projectId>:<benchId>:<name>`) and once for the legacy host id
  // (processId(projectId, benchId, name)) of every component, alongside
  // transitioning each component to stopped.
  it("calls stopProcess for each engine-recorded id while stopping every component", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
        db: { base: 5432 },
      },
    });
    setupExistingBench({
      config,
      ports: { frontend: 3000, backend: 5000, db: 5432 },
    });
    setupProcessMocks();
    setupDockerServiceMocks();

    await benchManager.stopAllComponents("test-project", 1);

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    // Every component reached stopped (S008 / S005 'all components stopped').
    expect(bench.components.db.status).toBe("stopped");
    expect(bench.components.backend.status).toBe("stopped");
    expect(bench.components.frontend.status).toBe("stopped");

    // The recorded PIDs are terminated: stopProcess is invoked once per
    // engine-recorded id (`<pluginId>:<projectId>:<benchId>:<name>`, the binding the
    // resolver returns: database for db, process for the rest) and once for the
    // legacy host id (`<projectId>-bench-<benchId>-<name>`) of each component.
    for (const [pluginId, name] of [
      ["process", "frontend"],
      ["process", "backend"],
      ["database", "db"],
    ] as const) {
      expect(processManager.stopProcess).toHaveBeenCalledWith(`${pluginId}:test-project:1:${name}`);
      expect(processManager.stopProcess).toHaveBeenCalledWith(`test-project-bench-1-${name}`);
    }
    // One engine id + one legacy id per component (3 components) and no extras.
    expect(processManager.stopProcess).toHaveBeenCalledTimes(6);
  });

  // #888 finding #1 (CP-TC-050): a dependsOn cycle has no valid start
  // order, so the bench must be rejected at start (nothing partially started)
  // rather than warned-and-broken. Stop must still tear a cyclic config down.
  const cyclicConfig = () =>
    makeConfig({
      components: {
        a: { type: "process", command: "run-a", dependsOn: ["b"] },
        b: { type: "process", command: "run-b", dependsOn: ["a"] },
      },
      ports: { a: { base: 3000 }, b: { base: 4000 } },
    });

  it("rejects a dependsOn cycle at bench start without spawning any process (CP-TC-050)", () => {
    setupExistingBench({ config: cyclicConfig(), ports: { a: 3000, b: 4000 } });
    setupProcessMocks();

    expect(() => benchManager.startAllComponents("test-project", 1)).toThrow(
      /[Cc]ircular dependency/,
    );
    // Neither component started; no engine process was spawned (S001-O02).
    expect(processManager.startProcess).not.toHaveBeenCalled();
  });

  it("still tears a cyclic dependsOn config down (unordered) instead of throwing (CP-TC-050)", async () => {
    setupExistingBench({ config: cyclicConfig(), ports: { a: 3000, b: 4000 } });
    setupProcessMocks();

    await expect(benchManager.stopAllComponents("test-project", 1)).resolves.toBeUndefined();

    // The unordered fallback still stopped every component's engine process.
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:a");
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:b");
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.a.status).toBe("stopped");
    expect(bench.components.b.status).toBe("stopped");
  });

  // #888 finding #2 (CP-TC-002 S002-O01): a second start for the same bench
  // reuses the descriptor cached from the first start rather than re-invoking the
  // plugin's translate.
  it("reuses the cached descriptor on a second start and does not re-translate (CP-TC-002)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.startComponent("test-project", 1, "backend");

    const translateCalls = vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter((call) => call[1] === "translate");
    expect(translateCalls).toHaveLength(1);
  });

  it("re-translates on the next start after a container assignment invalidates the cache", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "container-xyz",
      name: "ext",
      port: 5999,
      status: "running",
    } as never);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.assignContainer("test-project", 1, "backend", "container-xyz");
    await benchManager.startComponent("test-project", 1, "backend");

    const translateCalls = vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter((call) => call[1] === "translate");
    // First start translated; assignment dropped the cache; second start
    // translated again so the descriptor now reflects the assigned container.
    expect(translateCalls).toHaveLength(2);
  });

  // #888 finding #3 (CP-TC-033 S008-O03, CP-TC-056 S002): a normal stop
  // clears the component's own resource-ownership rows, and a full bench stop
  // leaves no residual ledger entry for the bench.
  it("clears the stopped component's own ledger rows on a normal stop (CP-TC-056)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(ledgerService.removeProcess).toHaveBeenCalledWith(
      "process",
      "test-project",
      1,
      "process:test-project:1:backend",
    );
    expect(ledgerService.removeProcess).toHaveBeenCalledWith(
      "process",
      "test-project",
      1,
      "process:test-project:1:backend:migration",
    );
    expect(ledgerService.removeProcess).toHaveBeenCalledWith(
      "process",
      "test-project",
      1,
      "process:test-project:1:backend:setup",
    );
  });

  it("clears any residual process of the bench from the ledger on a full stop (CP-TC-033 S008-O03)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 1,
        processIds: ["database:test-project:1:extra"],
        composeProjects: [],
      },
    ]);

    await benchManager.stopAllComponents("test-project", 1);

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", "test-project", 1);
  });

  // #1499: bench ids restart at 1 per project, so a full stop of one project's
  // bench 1 must leave another project's bench 1 rows in place.
  it("leaves another project's rows for the same bench id on a full stop (#1499)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      },
      {
        pluginId: "database",
        projectId: "other-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-other-project-bench-1"],
      },
    ]);

    await benchManager.stopAllComponents("test-project", 1);

    expect(vi.mocked(ledgerService.stopComposeProjectForAll).mock.calls).toEqual([
      ["roubo-test-project-bench-1"],
    ]);
    expect(ledgerService.clearEntry).not.toHaveBeenCalledWith("database", "other-project", 1);
  });

  // #888 review follow-ups: finding #2's switch to trusting the descriptor
  // cache on start surfaced two cache-staleness paths. Teardown must drop the cache
  // (bench ids are reused), and the shared reconcile/stop resolver must merge an
  // assigned container so it cannot re-cache an assignment-omitting descriptor that
  // the next start would then trust.
  it("drops the descriptor cache on teardown so a reused bench id re-translates (CP-TC-002)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");
    benchManager.teardownBench("test-project", 1, false);
    await oneTurn();

    // A new bench reusing id 1 (see findNextBenchNumber) must
    // NOT inherit the cleared bench's cached descriptor: re-establish bench 1, start
    // again, and translate should run a second time rather than serve the previous
    // generation's descriptor.
    setupExistingBench();
    await benchManager.startComponent("test-project", 1, "backend");

    const translateCalls = vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter((call) => call[1] === "translate");
    expect(translateCalls).toHaveLength(2);
  });

  // A bench with no component snapshot reads the live roubo.yaml, so a status refresh
  // can ask for the descriptor of a component that the bench does not list (#2168).
  describe("a descriptor that a status refresh cached for a bench with no snapshot (#2168)", () => {
    const withConfig = (name: string, config: Record<string, unknown>) =>
      makeConfig({ components: { [name]: { plugin: { id: "process" }, config } } });
    const withCommand = (name: string, command: string) =>
      withConfig(name, { kind: "process", command });
    // A Stop trusts the cache whatever the definition is, and Compose shows its trace.
    const oldDatabase = { kind: "docker", composeFile: "old.yml", service: "old" };

    function save(config: ReturnType<typeof makeConfig>) {
      vi.mocked(projectRegistry.getProject).mockReturnValue(makeProject({ config }));
    }

    beforeEach(() => {
      vi.mocked(pluginManager.invoke).mockImplementation((async (
        _pluginId: string,
        _method: string,
        params: { config: Record<string, unknown> },
      ) => ({ schemaVersion: 1, ...params.config })) as never);
      setupDockerServiceMocks();
      vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(new Map());
    });

    /** Hold the next answer of the plugin until the function that this gives is called. */
    function holdNextAnswer(descriptor: object): () => void {
      let answer: () => void = () => {};
      vi.mocked(pluginManager.invoke).mockReturnValueOnce(
        new Promise((resolve) => {
          answer = () => resolve(descriptor);
        }) as never,
      );
      return answer;
    }

    /** Stop the component of a bench that did not start it. */
    async function stopNewBench(): Promise<void> {
      setupExistingBench({ config: withCommand("web", "npm start") });
      vi.mocked(dockerService.composeStop).mockClear();
      await benchManager.stopComponent("test-project", 1, "web");
    }

    const startedCommands = () =>
      vi
        .mocked(processManager.startProcess)
        .mock.calls.map(([, command, args]) => [command, ...args].join(" "));

    it("is not given to the next bench with its number", async () => {
      setupExistingBench({ config: withCommand("app", "true") });
      setupProcessMocks();
      save(withConfig("web", oldDatabase));
      await benchManager.refreshComponentStatuses();
      benchManager.teardownBench("test-project", 1, false);
      await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

      await stopNewBench();
      expect(dockerService.composeStop).not.toHaveBeenCalled();
      await benchManager.startComponent("test-project", 1, "web");
      expect(startedCommands()).toEqual(["npm start"]);
    });

    it("is not given to the next bench when the plugin answers after the Clear", async () => {
      setupExistingBench({ config: withConfig("web", oldDatabase) });
      setupProcessMocks();
      const answer = holdNextAnswer({ schemaVersion: 1, ...oldDatabase });
      const refresh = benchManager.refreshComponentStatuses();
      await vi.waitFor(() => expect(pluginManager.invoke).toHaveBeenCalledTimes(1));
      benchManager.teardownBench("test-project", 1, false);
      await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());
      setupExistingBench({ config: withCommand("web", "npm start") });
      answer();
      await refresh;

      await stopNewBench();
      expect(dockerService.composeStop).not.toHaveBeenCalled();
      await benchManager.startComponent("test-project", 1, "web");
      expect(startedCommands()).toEqual(["npm start"]);
    });

    it.each([
      { asker: "a status refresh", ask: () => benchManager.refreshComponentStatuses() },
      { asker: "a start", ask: () => benchManager.startComponent("test-project", 1, "web") },
    ])(
      "is not used for a start after a container was assigned while the plugin answered $asker",
      async ({ ask }) => {
        setupExistingBench({ config: withCommand("web", "npm start") });
        setupProcessMocks();
        vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
          id: "container-xyz",
          name: "ext",
          port: 5999,
          status: "running",
        } as never);
        const answer = holdNextAnswer({ schemaVersion: 1, kind: "process", command: "npm start" });
        const asked = ask();
        await vi.waitFor(() => expect(pluginManager.invoke).toHaveBeenCalledTimes(1));
        await benchManager.assignContainer("test-project", 1, "web", "container-xyz");
        answer();
        await asked;

        await benchManager.startComponent("test-project", 1, "web");

        expect(vi.mocked(pluginManager.invoke).mock.lastCall?.[2]).toMatchObject({
          config: { assignedContainerId: "container-xyz" },
        });
      },
    );

    it("is not used for a start after a save of roubo.yaml changed the component", async () => {
      setupExistingBench({ config: withCommand("web", "sleep 300") });
      setupProcessMocks();
      await benchManager.refreshComponentStatuses();
      save(withCommand("web", "npm start"));

      await benchManager.startComponent("test-project", 1, "web");

      expect(startedCommands()).toEqual(["npm start"]);
    });
  });

  it("re-caches the assigned container on reconcile so a later start still adopts it (CP-TC-056)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(dockerService.getContainerInfoById).mockResolvedValue({
      id: "container-xyz",
      name: "ext",
      port: 5999,
      status: "running",
    } as never);
    // reconcile guards: the workspace exists and git tracks the worktree.
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout:
        "worktree /home/.roubo/workspaces/test-project/bench-1\nHEAD abc123\nbranch refs/heads/bench-1\n\n",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.assignContainer("test-project", 1, "backend", "container-xyz");
    // The periodic reconcile fires while the bench is idle. getOrResolveDescriptor
    // (shared by reconcile and stop) must merge the assignment into its translate, or
    // it would re-cache an assignment-omitting descriptor that the next start trusts,
    // defeating the assignContainer cache invalidation.
    await benchManager.reconcile();

    const reconcileTranslatedWithAssignment = vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter((call) => call[1] === "translate")
      .some((call) => {
        const params = call[2] as { config?: Record<string, unknown> };
        return params.config?.assignedContainerId === "container-xyz";
      });
    expect(reconcileTranslatedWithAssignment).toBe(true);
  });
});

describe("startAllComponents (Start endpoint setup gating)", () => {
  it("first Start runs setup, persists setupComplete: true, then launches", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: false });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    benchManager.startAllComponents("test-project", 1);

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("active");
    });

    // Setup is now run by the LifecycleEngine through process-manager (#663),
    // under the engine's per-component setup id, not core's runCommand.
    expect(processManager.runProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend:setup",
      "npm",
      ["ci"],
      expect.any(Object),
      "/home/.roubo/workspaces/test-project/bench-1",
      0,
    );
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ componentSetupState: { backend: true } }),
    );
    expect(processManager.startProcess).toHaveBeenCalled();
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.setupComplete).toBe(true);
  });

  it("second Start (after stop) skips setup and only launches", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    benchManager.startAllComponents("test-project", 1);

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("active");
    });

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(processManager.startProcess).toHaveBeenCalled();
  });

  it("does not run setup for components that have no setup command", async () => {
    setupExistingBench();
    setupProcessMocks();

    benchManager.startAllComponents("test-project", 1);

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("active");
    });

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(processManager.startProcess).toHaveBeenCalled();
  });

  it("setup failure halts chain at the failing component, leaves setupComplete: false", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
        worker: { type: "process", command: "npm run worker" },
      },
      ports: { backend: { base: 5000 }, worker: { base: 5001 } },
    });
    setupBenchWithSetupState(
      config,
      { backend: false, worker: true },
      { backend: 5001, worker: 5002 },
    );
    setupProcessMocks();
    // The engine runs setup via process-manager; a non-zero setup exit drives
    // the component to error before the process is started (#663).
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 1, timedOut: false });

    benchManager.startAllComponents("test-project", 1);

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.setupComplete).toBe(false);
    expect(bench?.error).toContain("backend");
    expect(processManager.startProcess).not.toHaveBeenCalled();
  });

  it("seeds bench-setup step, runs bench-level setup before components, persists completion", async () => {
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const bench = benchManager.startAllComponents("test-project", 1);
    expect(bench.provisioningSteps[0]).toMatchObject({ id: "bench-setup", status: "pending" });

    await vi.waitFor(() => {
      const b = benchManager.getBench("test-project", 1);
      expect(b?.status).toBe("active");
    });

    expect(execModule.runCommand).toHaveBeenCalledWith(
      getLoginShell(),
      loginShellScriptArgs("npm ci"),
      "/home/.roubo/workspaces/test-project/bench-1",
      undefined,
      600_000,
    );
    const finalBench = benchManager.getBench("test-project", 1);
    expect(finalBench?.provisioningSteps.find((s) => s.id === "bench-setup")?.status).toBe("done");
    // Success is recorded and persisted so a later Start can skip it (#997).
    expect(finalBench?.benchSetupComplete).toBe(true);
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, benchSetupComplete: true }),
    );
  });

  it("runs bench setup through benches.shell when the project overrides it (#1218)", async () => {
    // `benches.setup` already runs through the user's login shell (#996). The
    // override exists for a project the login shell does not suit, and it goes
    // through the same resolveSpawn helper the component command lines use.
    const config = makeConfig({
      benches: { max: 5, setup: "nvm use && npm ci", shell: "zsh -i" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    benchManager.startAllComponents("test-project", 1);

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });

    expect(execModule.runCommand).toHaveBeenCalledWith(
      "zsh",
      ["-i", "-c", "nvm use && npm ci"],
      "/home/.roubo/workspaces/test-project/bench-1",
      undefined,
      600_000,
    );
  });

  it("does not re-seed or re-run bench setup on a second Start (#997)", async () => {
    // `benches.setup` is documented as running once per bench, after worktree
    // creation. Re-running it on every Start re-executes commands such as
    // `npm ci`, which deletes and reinstalls node_modules from scratch, and
    // re-applies anything non-idempotent in the command.
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(execModule.runCommand).toHaveBeenCalledTimes(1);

    await benchManager.stopAllComponents("test-project", 1);

    const second = benchManager.startAllComponents("test-project", 1);
    expect(second.provisioningSteps.find((s) => s.id === "bench-setup")).toBeUndefined();

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    // Still the single call from the first Start.
    expect(execModule.runCommand).toHaveBeenCalledTimes(1);
  });

  it("retries bench setup on the next Start when it failed (#997)", async () => {
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 1,
      stdout: "",
      stderr: "install failed",
    });

    benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("error");
    });
    // A failed run must not record completion, or the bench could never be
    // provisioned again.
    expect(benchManager.getBench("test-project", 1)?.benchSetupComplete).toBe(false);

    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const second = benchManager.startAllComponents("test-project", 1);
    expect(second.provisioningSteps.find((s) => s.id === "bench-setup")).toMatchObject({
      status: "pending",
    });

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(execModule.runCommand).toHaveBeenCalledTimes(2);
    expect(benchManager.getBench("test-project", 1)?.benchSetupComplete).toBe(true);
  });

  it("skips bench setup for a bench persisted before benchSetupComplete existed (#997)", async () => {
    // Legacy records carry no flag. They were provisioned under the old flow,
    // which always ran `benches.setup`, so they migrate to complete rather than
    // re-running it on their next Start.
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    const project = makeProject({ config });
    const ports = { backend: 5001 };
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports, componentSetupState: { backend: true } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    vi.mocked(portAllocator.allocatePorts).mockReturnValue(ports);
    vi.mocked(stateService.getWorkspacePath).mockReturnValue(
      "/home/.roubo/workspaces/test-project/bench-1",
    );
    vi.mocked(configParser.buildTemplateContext).mockReturnValue({
      ports,
      portHttps: {},
      workspace: "/home/.roubo/workspaces/test-project/bench-1",
      components: {},
    });
    vi.mocked(configParser.resolveTemplate).mockImplementation((s) => s);
    vi.mocked(configParser.resolveServiceEnv).mockImplementation((env) => env);
    benchManager.initialize();
    setupProcessMocks();

    expect(benchManager.getBench("test-project", 1)?.benchSetupComplete).toBe(true);

    const bench = benchManager.startAllComponents("test-project", 1);
    expect(bench.provisioningSteps.find((s) => s.id === "bench-setup")).toBeUndefined();

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(execModule.runCommand).not.toHaveBeenCalled();
  });

  it("runs a benches.setup added to roubo.yaml after the bench was created (#997)", async () => {
    // The bench predates the setup command, so it carries benchSetupComplete
    // false and the newly configured command is seeded and run once. Seeding
    // `true` for no-setup projects at create would have made this impossible:
    // hydration cannot tell that `true` apart from a genuine completion.
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true }, { backend: 5001 }, false);
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const bench = benchManager.startAllComponents("test-project", 1);
    expect(bench.provisioningSteps.find((s) => s.id === "bench-setup")).toMatchObject({
      status: "pending",
    });

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(execModule.runCommand).toHaveBeenCalledTimes(1);
    expect(benchManager.getBench("test-project", 1)?.benchSetupComplete).toBe(true);
  });

  /** Press Start, and return with the bench setup running. The return ends it. */
  async function startUntilBenchSetup() {
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();

    let finishSetup: (result: { code: number; stdout: string; stderr: string }) => void = () => {};
    const setupRunning = new Promise<{ code: number; stdout: string; stderr: string }>(
      (resolve) => {
        finishSetup = resolve;
      },
    );
    // Only the bench setup command hangs. Teardown drives runCommand too, and
    // has to be able to complete while setup is still in flight.
    vi.mocked(execModule.runCommand).mockImplementation((_command, args) =>
      args.some((a) => a.includes("npm ci"))
        ? setupRunning
        : Promise.resolve({ code: 0, stdout: "", stderr: "" }),
    );

    benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => {
      expect(execModule.runCommand).toHaveBeenCalled();
    });
    return async () => {
      vi.mocked(stateService.updateBench).mockClear();
      finishSetup({ code: 0, stdout: "", stderr: "" });
      await oneTurn();
    };
  }

  const benchIsGone = () =>
    vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

  it("does not persist bench setup completion when the bench was cleared mid-run (#997)", async () => {
    // `benches.setup` can run for up to ten minutes, so Clear can land while it
    // is still going. A persist for the bench that is gone could overwrite a new
    // bench that has taken its id since.
    const endBenchSetup = await startUntilBenchSetup();
    benchManager.teardownBench("test-project", 1);
    await benchIsGone();

    await endBenchSetup();

    expect(stateService.updateBench).not.toHaveBeenCalled();
  });

  it("starts no component when the bench setup ends while the bench is cleared (#2030)", async () => {
    const endBenchSetup = await startUntilBenchSetup();
    let stopped: () => void = () => {};
    vi.mocked(processManager.stopProcess).mockReturnValue(
      new Promise((resolve) => {
        stopped = resolve;
      }),
    );
    const bench = benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => expect(processManager.stopProcess).toHaveBeenCalled());
    expect(() => benchManager.startAllComponents("test-project", 1)).toThrow(/being stopped/);

    await endBenchSetup();

    expect(processManager.startProcess).not.toHaveBeenCalled();
    expect(stateService.updateBench).not.toHaveBeenCalled();
    expect(bench.status).toBe("clearing");
    stopped();
    await benchIsGone();
  });

  it("does not run the bench setup when Clear comes right after Start (#2030)", async () => {
    setupBenchWithSetupState(
      makeConfig({
        benches: { max: 5, setup: "npm ci" },
        components: { backend: { type: "process", command: "npm start" } },
      }),
      { backend: true },
    );
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    benchManager.startAllComponents("test-project", 1);
    benchManager.teardownBench("test-project", 1);
    await benchIsGone();

    expect(execModule.runCommand).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([expect.stringContaining("npm ci")]),
      expect.anything(),
      undefined,
      expect.anything(),
    );
  });

  it("can start again when a retry that called a start off does not remove the workspace (#2030)", async () => {
    const endBenchSetup = await startUntilBenchSetup();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.error = "Component 'worker' failed to start";
    vi.mocked(stateService.removeBench).mockImplementationOnce(() => {
      throw new Error("the state file is read-only");
    });

    await expect(benchManager.cleanupAndRetryBench("test-project", 1)).rejects.toThrow("read-only");
    await endBenchSetup();

    expect(bench.status).toBe("error");
    expect(processManager.startProcess).not.toHaveBeenCalled();
    expect(benchManager.startAllComponents("test-project", 1).status).toBe("preparing");
    await endBenchSetup();
  });

  /** Press Start, and return with the setup of its component running. The return ends it. */
  async function startUntilComponentSetup() {
    setupBenchWithSetupState(
      makeConfig({
        components: { backend: { type: "process", command: "npm start", setup: "npm ci" } },
      }),
      { backend: false },
    );
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    let endSetup: () => void = () => {};
    vi.mocked(processManager.runProcess).mockReturnValue(
      new Promise((resolve) => {
        endSetup = () => resolve({ exitCode: 143, timedOut: false });
      }),
    );
    const bench = benchManager.startAllComponents("test-project", 1);
    await vi.waitFor(() => expect(processManager.runProcess).toHaveBeenCalled());
    return { bench, endSetup: () => endSetup() };
  }

  it.each([
    ["Cleanup & Retry", () => benchManager.cleanupAndRetryBench("test-project", 1)],
    ["Clear", async () => benchManager.teardownBench("test-project", 1)],
  ])(
    "shows a component as stopped when its start was called off and %s fails (#2030)",
    async (_, stop) => {
      const { bench, endSetup } = await startUntilComponentSetup();
      expect(bench.components.backend.status).toBe("starting");
      bench.error = "Component 'worker' failed to start";
      vi.mocked(stateService.removeBench).mockImplementationOnce(() => {
        throw new Error("the state file is read-only");
      });

      await stop().catch(() => {});
      await vi.waitFor(() => expect(bench.status).toBe("error"));
      endSetup();
      await oneTurn();

      expect(bench.components.backend).toMatchObject({ status: "stopped", startedAt: undefined });
      expect(bench.provisioningSteps.map((step) => step.status)).toEqual(["cancelled"]);
    },
  );

  it("leaves no status of an old start on a bench that a retry set up again (#2030)", async () => {
    const { bench, endSetup } = await startUntilComponentSetup();
    bench.error = "Component 'worker' failed to start";
    await benchManager.cleanupAndRetryBench("test-project", 1);
    await benchManager.whenWorkspaceProvisioned("test-project", 1);

    endSetup();
    await oneTurn();

    expect(bench.components.backend).toEqual({
      name: "backend",
      status: "stopped",
      setupComplete: false,
    });
  });

  it("passes a multi-part bench setup command to the login shell as a single script", async () => {
    // Regression guard for #996. `benches.setup` is a shell command line, not a
    // bare binary invocation, so a value chaining with `&&` and calling an
    // rc-defined shell function must reach runCommand whole, as the single
    // script argument. Splitting it into argv turned this into
    // ["cd", "roubo", "&&", "nvm", "use", "&&", "npm", "i"], which on macOS
    // spawned /usr/bin/cd and exited 0 without installing anything, so the
    // bench-setup step was marked done while doing nothing at all.
    const setup = "cd roubo && nvm use && npm i";
    const config = makeConfig({
      benches: { max: 5, setup },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    benchManager.startAllComponents("test-project", 1);

    await vi.waitFor(() => {
      const b = benchManager.getBench("test-project", 1);
      expect(b?.status).toBe("active");
    });

    expect(execModule.runCommand).toHaveBeenCalledWith(
      getLoginShell(),
      loginShellScriptArgs(setup),
      "/home/.roubo/workspaces/test-project/bench-1",
      undefined,
      600_000,
    );
    // The command must survive whole, never split on whitespace into argv.
    const shellCalls = vi
      .mocked(execModule.runCommand)
      .mock.calls.filter((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS);
    expect(shellCalls).toHaveLength(1);
    expect(shellCalls[0][1]).toEqual(loginShellScriptArgs(setup));
    // The whole command line survives as one argument, never split on whitespace.
    expect(shellCalls[0][1][1]).toBe(setup);
    const finalBench = benchManager.getBench("test-project", 1);
    expect(finalBench?.provisioningSteps.find((s) => s.id === "bench-setup")?.status).toBe("done");
  });

  // The assertions above derive the expected flags from loginShellScriptArgs,
  // which keeps them correct on any developer machine but means they cannot
  // catch the call site inlining a literal "-lc" instead of delegating to the
  // helper: on CI, where $SHELL is unset or bash, both sides resolve to "-lc".
  // These two cases pin $SHELL so each branch is asserted literally and CI and
  // local runs check the same thing (#996).
  describe("login shell flag selection", () => {
    const originalShell = process.env.SHELL;

    afterEach(() => {
      if (originalShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = originalShell;
    });

    async function runSetupWithShell(shell: string, setup: string) {
      process.env.SHELL = shell;
      const config = makeConfig({
        benches: { max: 5, setup },
        components: { backend: { type: "process", command: "npm start" } },
      });
      setupBenchWithSetupState(config, { backend: true });
      setupProcessMocks();
      vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

      benchManager.startAllComponents("test-project", 1);

      await vi.waitFor(() => {
        expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
      });
    }

    it("runs the setup command interactively on zsh so rc-defined tools resolve", async () => {
      const setup = "nvm use && npm ci";
      await runSetupWithShell("/bin/zsh", setup);
      expect(execModule.runCommand).toHaveBeenCalledWith(
        "/bin/zsh",
        ["-ilc", setup],
        "/home/.roubo/workspaces/test-project/bench-1",
        undefined,
        600_000,
      );
    });

    it("runs the setup command non-interactively on bash", async () => {
      const setup = "npm ci";
      await runSetupWithShell("/bin/bash", setup);
      expect(execModule.runCommand).toHaveBeenCalledWith(
        "/bin/bash",
        ["-lc", setup],
        "/home/.roubo/workspaces/test-project/bench-1",
        undefined,
        600_000,
      );
    });
  });

  it("does not seed bench-setup step when config has no bench-level setup", () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.startAllComponents("test-project", 1);

    expect(bench.provisioningSteps.find((s) => s.id === "bench-setup")).toBeUndefined();
  });
});

describe("startComponentsAndWait", () => {
  const fourComponents = (backendSetup?: string) =>
    makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        frontend: { type: "process", command: "npm run dev", dependsOn: ["backend"] },
        backend: {
          type: "process",
          command: "npm start",
          dependsOn: ["db"],
          ...(backendSetup === undefined ? {} : { setup: backendSetup }),
        },
        db: { type: "process", command: "run-db" },
        worker: { type: "process", command: "npm run worker" },
      },
      ports: {
        frontend: { base: 3000 },
        backend: { base: 5000 },
        db: { base: 5432 },
        worker: { base: 6000 },
      },
    });
  const fourPorts = { frontend: 3000, backend: 5000, db: 5432, worker: 6000 };

  function recordLaunchOrder(): string[] {
    const order: string[] = [];
    vi.mocked(processManager.startProcess).mockImplementation(async (...args) => {
      order.push((args[0] as string).split(":").pop() ?? "");
      return { pid: 123 };
    });
    return order;
  }

  it("launches only the named components, in dependency order, and skips an unknown name", async () => {
    setupBenchWithSetupState(fourComponents(), {}, fourPorts);
    setupProcessMocks();
    const order = recordLaunchOrder();

    const bench = await benchManager.startComponentsAndWait("test-project", 1, [
      "frontend",
      "ghost",
      "backend",
    ]);

    expect(order).toEqual(["backend", "frontend"]);
    expect(bench.components.backend.status).toBe("running");
    expect(bench.components.frontend.status).toBe("running");
    expect(bench.components.db.status).toBe("stopped");
    expect(bench.components.worker.status).toBe("stopped");
    expect(bench.components).not.toHaveProperty("ghost");
    expect(bench.provisioningSteps.map((s) => [s.id, s.status])).toEqual([
      [`${COMPONENT_STEP_PREFIX}backend`, "done"],
      [`${COMPONENT_STEP_PREFIX}frontend`, "done"],
    ]);
    // A subset leaves the rest stopped, so the bench settles to idle.
    expect(bench.status).toBe("idle");
    expect(bench.error).toBeUndefined();
  });

  it("never runs the bench-level setup command, even when it has not run yet", async () => {
    setupBenchWithSetupState(fourComponents(), {}, fourPorts, false);
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const bench = await benchManager.startComponentsAndWait("test-project", 1, ["db"]);

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(bench.provisioningSteps.find((s) => s.id === "bench-setup")).toBeUndefined();
    expect(bench.benchSetupComplete).not.toBe(true);
    expect(processManager.startProcess).toHaveBeenCalledTimes(1);
  });

  it("settles the bench to active when every component it names runs", async () => {
    setupBenchWithSetupState(fourComponents(), {}, fourPorts);
    setupProcessMocks();
    const order = recordLaunchOrder();

    const bench = await benchManager.startComponentsAndWait("test-project", 1, [
      "worker",
      "frontend",
      "backend",
      "db",
    ]);

    expect(order.indexOf("db")).toBeLessThan(order.indexOf("backend"));
    expect(order.indexOf("backend")).toBeLessThan(order.indexOf("frontend"));
    expect(order).toHaveLength(4);
    expect(bench.status).toBe("active");
  });

  it("resolves with the bench in error when a component fails to start, and launches nothing after it", async () => {
    setupBenchWithSetupState(
      fourComponents("npm ci"),
      { backend: false, frontend: true, db: true, worker: true },
      fourPorts,
    );
    setupProcessMocks();
    const order = recordLaunchOrder();
    // The backend's one-time setup exits non-zero, so its lifecycle reports error.
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 1, timedOut: false });

    const bench = await benchManager.startComponentsAndWait("test-project", 1, [
      "db",
      "backend",
      "frontend",
    ]);

    expect(order).toEqual(["db"]);
    expect(bench.status).toBe("error");
    expect(bench.error).toContain("backend");
    expect(bench.components.backend.status).toBe("error");
    expect(bench.components.frontend.status).toBe("stopped");
    expect(
      bench.provisioningSteps.find((s) => s.id === `${COMPONENT_STEP_PREFIX}backend`)?.status,
    ).toBe("error");
  });

  it("leaves the bench untouched when none of the names is configured", async () => {
    setupBenchWithSetupState(fourComponents(), {}, fourPorts);
    setupProcessMocks();
    const before = benchManager.getBench("test-project", 1);
    const statusBefore = before?.status;
    const stepsBefore = before?.provisioningSteps;

    const bench = await benchManager.startComponentsAndWait("test-project", 1, ["ghost"]);

    expect(bench.status).toBe(statusBefore);
    expect(bench.provisioningSteps).toBe(stepsBefore);
    expect(processManager.startProcess).not.toHaveBeenCalled();
  });
});
