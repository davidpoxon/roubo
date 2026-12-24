import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  dockerService,
  processManager,
  ledgerService,
  componentLogStore,
  execModule,
  terminalService,
  notificationService,
  sseService,
  fs,
  pluginManager,
  setupCreateBenchMocks,
  setupDockerServiceMocks,
  setupProcessMocks,
  setupMetaRepoGitmodulesMocks,
  gitlinks,
  setupExistingBench,
} from "../test/bench-manager.js";
import { makeConfig, makeProject } from "../test/fixtures.js";
import { oneTurn } from "../test/waits.js";

useBenchManager();

describe("teardownBench", () => {
  it("returns bench with teardownSteps and status stopping", () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1);

    expect(bench.status).toBe("clearing");
    expect(bench.teardownSteps.length).toBeGreaterThan(0);
    expect(bench.teardownSteps.every((s) => s.status === "pending")).toBe(true);
  });

  it("removes the persisted record and flips isBenchLive false (#1191)", async () => {
    // The durable half of a clear. Background writers (notification persists,
    // component-setup tails) gate on isBenchLive, and state.updateBench refuses
    // to recreate an absent record, so both representations have to end empty
    // for a cleared bench to stay cleared across a relaunch.
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(stateService.removeBench).mockClear();

    expect(benchManager.isBenchLive("test-project", 1)).toBe(true);

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.isBenchLive("test-project", 1)).toBe(false);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
  });

  // #2030: a project can lose its config while a bench runs.
  it.each([
    ["with its config", true],
    ["with no config left", false],
  ])("stops all processes and docker services of a project %s", async (_, hasConfig) => {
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
    const project = setupExistingBench({ config, ports: { db: 5432, backend: 5001 } });
    setupProcessMocks();
    setupDockerServiceMocks();

    // Start the components first so the engine caches their descriptors, which
    // teardown consults (the plugin's output) instead of config docker-fields.
    await benchManager.startComponent("test-project", 1, "db");
    await benchManager.startComponent("test-project", 1, "backend");
    vi.mocked(processManager.stopProcess).mockClear();
    if (!hasConfig) {
      const invalid = { ...project, config: undefined, configValid: false };
      vi.mocked(projectRegistry.getProject).mockReturnValue(invalid);
    }

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(processManager.stopProcess).not.toHaveBeenCalledWith("database:test-project:1:db");
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
    expect(dockerService.composeDown).toHaveBeenCalled();
  });

  describe("what only the ledger lists (#2030)", () => {
    const tunnel = "process:test-project:1:tunnel";
    const composeProject = "roubo-test-project-bench-1";

    beforeEach(() => {
      // No component was started, so there is no cached descriptor.
      setupExistingBench();
      setupProcessMocks();
      vi.mocked(dockerService.getComposeProjectName).mockReturnValue(composeProject);
      vi.mocked(ledgerService.getAllEntries).mockReturnValue([
        {
          pluginId: "process",
          projectId: "test-project",
          benchId: 1,
          processIds: [tunnel],
          composeProjects: [composeProject],
        },
      ]);
    });

    it("stops with a clear", async () => {
      const { teardownSteps } = benchManager.teardownBench("test-project", 1);
      await oneTurn();

      expect(teardownSteps).toContainEqual(
        expect.objectContaining({ id: "docker-down", status: "done" }),
      );
      expect(processManager.stopProcess).toHaveBeenCalledWith(tunnel);
      expect(dockerService.composeDownByProject).toHaveBeenCalledWith(composeProject);
    });

    it("stops with the bench", async () => {
      await benchManager.stopAllComponents("test-project", 1);

      expect(processManager.stopProcess).toHaveBeenCalledWith(tunnel);
    });

    it("stops with a retry", async () => {
      vi.mocked(fs.default.existsSync).mockReturnValue(false);
      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      bench.error = "workspace error";
      vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

      await benchManager.cleanupAndRetryBench("test-project", 1);

      expect(processManager.stopProcess).toHaveBeenCalledWith(tunnel);
      expect(dockerService.composeDownByProject).toHaveBeenCalledWith(composeProject);
    });

    it("stops with a forced unregister", async () => {
      await benchManager.removeProjectBenchWorkspaces("test-project", "/repos/test-project", []);

      expect(processManager.stopProcess).toHaveBeenCalledWith(tunnel);
    });
  });

  it("removes worktree and branch when removeWorktree=true", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", "/home/.roubo/workspaces/test-project/bench-1"],
      "/repos/test-project",
    );
    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["branch", "-D", "bench-1"],
      "/repos/test-project",
    );
  });

  it("keeps workspace when removeWorkspace=false", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    benchManager.teardownBench("test-project", 1, false);
    await oneTurn();

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const workspaceRemoveCalls = calls.filter(
      (c) => c[1].includes("workspace") && c[1].includes("remove"),
    );
    expect(workspaceRemoveCalls).toHaveLength(0);
  });

  it("removes bench from state and memory after background completes", async () => {
    setupExistingBench();
    setupProcessMocks();

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
  });

  it("marks all teardown steps as done after successful teardown", async () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1);
    await oneTurn();

    // Bench is removed from memory but we still hold a reference
    for (const step of bench.teardownSteps) {
      expect(step.status).toBe("done");
    }
  });

  it("throws NOT_FOUND for unknown bench", () => {
    expect(() => benchManager.teardownBench("test-project", 99)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("returns existing bench when teardown already in progress", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Make stopProcess hang so teardown stays in progress
    vi.mocked(processManager.stopProcess).mockImplementation(() => new Promise(() => {}));

    const first = benchManager.teardownBench("test-project", 1);
    const second = benchManager.teardownBench("test-project", 1);

    expect(second).toBe(first);
  });

  it("marks provisioning steps as cancelled when tearing down during provisioning", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    // Make workspace creation hang so we can teardown mid-provisioning
    vi.mocked(execModule.runCommand).mockImplementation(
      () => new Promise(() => {}), // never resolves
    );

    const bench = benchManager.createBench("test-project");
    expect(bench.status).toBe("preparing");

    // Reset runCommand so teardown's git cleanup calls can complete
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    // Bench should be removed
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);

    // Steps should have been marked cancelled before removal
    // (We verify via the bench object we still hold a reference to)
    for (const step of bench.provisioningSteps) {
      expect(step.status).toBe("cancelled");
    }
  });

  it("removes workspace when tearing down during provisioning", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockImplementation(() => new Promise(() => {}));

    benchManager.createBench("test-project");

    // Override runCommand for teardown to resolve; report workspace as registered
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", "/home/.roubo/workspaces/test-project/bench-1"],
      "/repos/test-project",
    );
  });

  it("populates correct teardown steps based on provisioned descriptors", async () => {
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
    setupExistingBench({ config, ports: { db: 5432, backend: 5001 } });
    setupProcessMocks();
    setupDockerServiceMocks();

    // Start so the engine caches the docker descriptor that teardown reads for
    // its docker-down step (#663: step derivation is no longer config-driven).
    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.teardownBench("test-project", 1, true);

    const stepIds = bench.teardownSteps.map((s) => s.id);
    expect(stepIds).toContain("terminals");
    expect(stepIds).toContain("stop-components");
    expect(stepIds).toContain("docker-down");
    expect(stepIds).toContain("save-permissions");
    expect(stepIds).toContain("remove-workspace");
    expect(stepIds).toContain("cleanup");
  });

  it("omits docker-down step when no docker services", () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1);

    const stepIds = bench.teardownSteps.map((s) => s.id);
    expect(stepIds).not.toContain("docker-down");
  });

  it("omits remove-workspace step when removeWorkspace=false", () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1, false);

    const stepIds = bench.teardownSteps.map((s) => s.id);
    expect(stepIds).not.toContain("remove-workspace");
  });

  it("always includes save-permissions step", () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1);

    const stepIds = bench.teardownSteps.map((s) => s.id);
    expect(stepIds).toContain("save-permissions");
  });

  it("save-permissions step appears before remove-workspace", () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1, true);

    const stepIds = bench.teardownSteps.map((s) => s.id);
    const saveIdx = stepIds.indexOf("save-permissions");
    const removeIdx = stepIds.indexOf("remove-workspace");
    expect(saveIdx).toBeGreaterThan(-1);
    expect(removeIdx).toBeGreaterThan(-1);
    expect(saveIdx).toBeLessThan(removeIdx);
  });

  it("transitions bench to error state when worktree remove fails", async () => {
    setupExistingBench();
    setupProcessMocks();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Directory exists on disk and worktree is registered, but remove fails (e.g. locked)
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { code: 128, stdout: "", stderr: "fatal: worktree is locked" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).toBe("error");
    expect(bench.error).toMatch(/Teardown failed/);
    expect(bench.error).toMatch(/worktree remove/);
    const removeStep = bench.teardownSteps.find((s) => s.id === "remove-workspace");
    expect(removeStep?.status).toBe("error");
    expect(removeStep?.error).toMatch(/worktree remove/);
    expect(errorSpy.mock.calls[0][0]).toContain("bench 1");
    expect(errorSpy.mock.calls[0][0]).toContain("/home/.roubo/workspaces/test-project/bench-1");
    expect(errorSpy.mock.calls[0][0]).toContain("worktree remove");
    // Both representations survive together (#1205, AC1): the persisted record is
    // never dropped while the in-memory bench is kept, which is the divergence
    // #1191 fixed from the other direction.
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(benchManager.getBench("test-project", 1)).toBeDefined();
    expect(benchManager.isBenchLive("test-project", 1)).toBe(true);
    // The leftovers are named rather than silently orphaned (#1205, AC2), and the
    // error says the bench can be cleared again.
    expect(bench.error).toContain("/home/.roubo/workspaces/test-project/bench-1");
    expect(bench.error).toMatch(/branch bench-1/);
    expect(bench.error).toMatch(/clear it again/i);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      "bench-error",
      undefined,
      expect.objectContaining({
        leftoverWorkspacePath: "/home/.roubo/workspaces/test-project/bench-1",
        leftoverBranch: "bench-1",
        retryable: true,
      }),
    );
    errorSpy.mockRestore();
    expect(benchManager.startAllComponents("test-project", 1).status).toBe("preparing");
    await oneTurn();
  });

  it("transitions bench to error state when branch delete fails", async () => {
    setupExistingBench();
    setupProcessMocks();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Directory exists on disk and worktree is registered; remove succeeds but branch is checked out elsewhere
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      if (args[0] === "branch" && args[1] === "-D") {
        return {
          code: 1,
          stdout: "",
          stderr: "error: Cannot delete branch 'bench-1' checked out at '/repos/test-project'",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).toBe("error");
    expect(bench.error).toMatch(/Teardown failed/);
    expect(bench.error).toMatch(/branch -D/);
    const removeStep = bench.teardownSteps.find((s) => s.id === "remove-workspace");
    expect(removeStep?.status).toBe("error");
    expect(removeStep?.error).toMatch(/branch -D/);
    expect(errorSpy.mock.calls[0][0]).toContain("branch -D");
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(benchManager.getBench("test-project", 1)).toBeDefined();
    expect(benchManager.isBenchLive("test-project", 1)).toBe(true);
    // The workspace WAS removed before the branch delete threw, so only the
    // branch is reported as left behind (#1205, AC2).
    expect(bench.error).toMatch(/branch bench-1/);
    expect(bench.error).not.toContain("workspace directory");
    expect(bench.error).toMatch(/clear it again/i);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      "bench-error",
      undefined,
      expect.objectContaining({
        leftoverWorkspacePath: undefined,
        leftoverBranch: "bench-1",
        retryable: true,
      }),
    );
    errorSpy.mockRestore();
  });

  it("reports no leftovers when the failure happens before workspace removal (#1205)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // The terminals step runs before remove-workspace, so a throw there means
    // nothing on disk was touched yet: the error must not claim leftovers.
    vi.mocked(terminalService.destroyBenchSessions).mockImplementationOnce(() => {
      throw new Error("terminal teardown exploded");
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).toBe("error");
    expect(bench.error).not.toContain("workspace directory");
    expect(bench.error).not.toContain("branch bench-1");
    expect(bench.error).toMatch(/Nothing was left behind/i);
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(benchManager.getBench("test-project", 1)).toBeDefined();
  });

  it("re-persists and re-broadcasts on a repeated teardown failure (#1205)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { code: 128, stdout: "", stderr: "fatal: worktree is locked" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    // notificationService.createNotification persists a repeat bench-error only
    // when its metadata changed, so teardown persists and broadcasts itself to
    // make every retry reach the client.
    vi.mocked(stateService.updateBench).mockClear();
    vi.mocked(sseService.broadcastBenchStatus).mockClear();

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).toBe("error");
    expect(stateService.updateBench).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    expect(sseService.broadcastBenchStatus).toHaveBeenCalledWith(bench);
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(benchManager.getBench("test-project", 1)).toBeDefined();
    errorSpy.mockRestore();
  });

  it("succeeds when worktree directory is missing on disk (stale metadata)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Directory is gone but git still has the worktree registered
    vi.mocked(fs.default.existsSync).mockReturnValue(false);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    // Teardown should complete, not get stuck
    expect(bench.status).not.toBe("error");
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    const removeStep = bench.teardownSteps.find((s) => s.id === "remove-workspace");
    expect(removeStep?.status).toBe("done");
    const cleanupStep = bench.teardownSteps.find((s) => s.id === "cleanup");
    expect(cleanupStep?.status).toBe("done");
    // Recovery path should use targeted remove, not project-wide prune
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const removeCalls = calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "remove");
    expect(removeCalls).toHaveLength(1);
    const pruneCalls = calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "prune");
    expect(pruneCalls).toHaveLength(0);
    // Recovery path should not log any errors
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("succeeds when branch is already deleted", async () => {
    setupExistingBench();
    setupProcessMocks();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
          stderr: "",
        };
      }
      if (args[0] === "branch" && args[1] === "-D") {
        return {
          code: 1,
          stdout: "",
          stderr: "error: branch 'bench-1' not found",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    // "branch not found" is tolerated: teardown completes without logging an error
    expect(bench.status).not.toBe("error");
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("succeeds when workspace is an orphaned directory not registered as a worktree", async () => {
    setupExistingBench();
    setupProcessMocks();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Directory exists on disk but is no longer tracked as a worktree
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        // Workspace path is NOT in the list; include a path that is a prefix of
        // the bench path to ensure we use an exact line match, not a substring check
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-10\nHEAD abc123\n",
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).not.toBe("error");
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    // Should rm the orphaned directory, not call worktree remove
    expect(fs.default.rmSync).toHaveBeenCalledWith("/home/.roubo/workspaces/test-project/bench-1", {
      recursive: true,
      force: true,
    });
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const removeCalls = calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "remove");
    expect(removeCalls).toHaveLength(0);
    // rmSync should have succeeded cleanly: no warnings
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("keeps the bench and names the directory when rmSync cannot remove the orphan (#1205)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Directory exists on disk but is no longer tracked as a worktree, and the
    // rmSync that would clear it fails. Before #1205 this warn was swallowed and
    // teardown carried on to drop the bench from state and memory, orphaning the
    // directory with nothing left to report it against.
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(fs.default.rmSync).mockImplementationOnce(() => {
      throw new Error("EACCES: permission denied");
    });
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout: "worktree /home/.roubo/workspaces/test-project/bench-10\nHEAD abc123\n",
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).toBe("error");
    // Both representations still agree (#1205, AC1)
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(benchManager.getBench("test-project", 1)).toBeDefined();
    // The surviving directory is named, not silently orphaned (#1205, AC2)
    expect(bench.error).toContain("/home/.roubo/workspaces/test-project/bench-1");
    expect(bench.error).toContain("EACCES: permission denied");
    expect(bench.error).toMatch(/clear it again/i);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      "bench-error",
      undefined,
      expect.objectContaining({
        leftoverWorkspacePath: "/home/.roubo/workspaces/test-project/bench-1",
        retryable: true,
      }),
    );
    warnSpy.mockRestore();
  });

  it("falls back to worktree remove --force when worktree list fails", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 128,
          stdout: "",
          stderr: "fatal: not a git repository",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).not.toBe("error");
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    // Should fall back to worktree remove --force, not rmSync
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const removeCalls = calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "remove");
    expect(removeCalls).toHaveLength(1);
    expect(fs.default.rmSync).not.toHaveBeenCalled();
    // Branch deletion must still run even when the list check fails
    const branchCalls = calls.filter((c) => c[1][0] === "branch" && c[1][1] === "-D");
    expect(branchCalls).toHaveLength(1);
  });
});

describe("a cleared bench leaves nothing behind (#1433)", () => {
  const workspacePath = "/home/.roubo/workspaces/test-project/bench-1";
  // The state dir sits behind a symlink: git records the real path.
  const realWorkspacePath = "/Volumes/data/roubo/workspaces/test-project/bench-1";
  const ok = { code: 0, stdout: "", stderr: "" };

  function modelSymlinkedStateDir() {
    vi.mocked(fs.default.realpathSync).mockImplementation(((p: string) =>
      p.replace("/home/.roubo", "/Volumes/data/roubo")) as typeof fs.default.realpathSync);
  }

  it("teardown removes a worktree git recorded under its real path, through git", async () => {
    setupExistingBench();
    setupProcessMocks();
    modelSymlinkedStateDir();
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return { code: 0, stdout: `worktree ${realWorkspacePath}\n`, stderr: "" };
      }
      return ok;
    });

    const bench = benchManager.teardownBench("test-project", 1, true);
    await oneTurn();

    expect(bench.status).not.toBe("error");
    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", realWorkspacePath],
      "/repos/test-project",
    );
    // An rmSync of the directory alone is what left the admin dir behind.
    expect(fs.default.rmSync).not.toHaveBeenCalledWith(workspacePath, expect.anything());
  });

  it("pre-flight removes a stale worktree recorded under its real path, through git", async () => {
    setupCreateBenchMocks();
    modelSymlinkedStateDir();
    vi.mocked(fs.default.existsSync).mockImplementation((p) => p === workspacePath);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return { code: 0, stdout: `worktree ${realWorkspacePath}\n`, stderr: "" };
      }
      return ok;
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(execModule.runCommand).toHaveBeenCalledWith(
        "git",
        ["worktree", "remove", "--force", realWorkspacePath],
        "/repos/test-project",
      );
    });
  });

  it("clearing during submodule init stops the clone before the worktree is removed", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
      }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });

    const order: string[] = [];
    let cloneSignal: AbortSignal | undefined;
    vi.mocked(execModule.runCommand).mockImplementation(
      async (_cmd, args, _cwd, _env, _timeout, _stdin, options) => {
        order.push(args.slice(0, 2).join(" "));
        if (args[0] === "submodule") {
          cloneSignal = options?.signal;
          // A clone that runs until something kills it.
          return new Promise((resolve) => {
            options?.signal?.addEventListener("abort", () => {
              order.push("clone exited");
              resolve({ ...ok, code: 1, aborted: true });
            });
          });
        }
        if (args[0] === "worktree" && args[1] === "list") {
          return { code: 0, stdout: `worktree ${workspacePath}\n`, stderr: "" };
        }
        return ok;
      },
    );

    benchManager.createBench("test-project");
    await vi.waitFor(() => expect(order).toContain("submodule update"));

    benchManager.teardownBench("test-project", 1, true);
    await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

    expect(cloneSignal?.aborted).toBe(true);
    expect(order.indexOf("worktree remove")).toBeGreaterThan(order.indexOf("clone exited"));
    // Provisioning stopped where it was: no record for a bench that is gone.
    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  it("a forced unregister during submodule init stops the clone before the worktree is removed (#1435)", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
      }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });
    // The repository is present, alongside whatever the gitmodules mocks model.
    const existsSync = vi.mocked(fs.default.existsSync);
    const modelled = existsSync.getMockImplementation();
    existsSync.mockImplementation((p) => p === "/repos/test-project" || !!modelled?.(p));

    const order: string[] = [];
    let cloneSignal: AbortSignal | undefined;
    vi.mocked(execModule.runCommand).mockImplementation(
      async (_cmd, args, _cwd, _env, _timeout, _stdin, options) => {
        order.push(args.slice(0, 2).join(" "));
        if (args[0] === "submodule") {
          cloneSignal = options?.signal;
          return new Promise((resolve) => {
            options?.signal?.addEventListener("abort", () => {
              order.push("clone exited");
              resolve({ ...ok, code: 1, aborted: true });
            });
          });
        }
        if (args[0] === "worktree" && args[1] === "list") {
          return { code: 0, stdout: `worktree ${workspacePath}\n`, stderr: "" };
        }
        return ok;
      },
    );

    benchManager.createBench("test-project");
    await vi.waitFor(() => expect(order).toContain("submodule update"));

    // The bench has no persisted record yet: the in-memory map alone names it.
    const { leftovers } = await benchManager.removeProjectBenchWorkspaces(
      "test-project",
      "/repos/test-project",
      [],
    );

    expect(leftovers).toEqual([]);
    expect(cloneSignal?.aborted).toBe(true);
    expect(order.indexOf("worktree remove")).toBeGreaterThan(order.indexOf("clone exited"));
    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", workspacePath],
      "/repos/test-project",
    );
    // Branches are kept, and nothing project-wide runs.
    expect(order).not.toContain("branch -D");
    expect(order).not.toContain("worktree prune");
    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  it("a forced unregister reports a workspace it could not remove, and finishes (#1435)", async () => {
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(fs.default.rmSync).mockImplementation(() => {
      throw new Error("EACCES: permission denied");
    });
    // Git does not track the directory, so only rmSync can remove it.
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { leftovers } = await benchManager.removeProjectBenchWorkspaces(
      "test-project",
      "/repos/test-project",
      [{ id: 1, workspacePath }],
    );
    const warnings = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    vi.mocked(fs.default.rmSync).mockReset();

    expect(leftovers).toEqual([workspacePath]);
    expect(
      warnings.some((w) => w.includes(workspacePath) && w.includes("stays on disk: EACCES")),
    ).toBe(true);
  });

  it("refuses a new bench while a forced unregister removes workspaces (#1435)", async () => {
    setupCreateBenchMocks();
    vi.mocked(fs.default.existsSync).mockImplementation((p) => p === "/repos/test-project");
    let releaseList!: () => void;
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        await new Promise<void>((r) => (releaseList = r));
      }
      return ok;
    });

    const removal = benchManager.removeProjectBenchWorkspaces(
      "test-project",
      "/repos/test-project",
      [{ id: 7, workspacePath: "/home/.roubo/workspaces/test-project/bench-7" }],
    );
    await vi.waitFor(() => expect(releaseList).toBeDefined());

    expect(() => benchManager.createBench("test-project")).toThrow(/being unregistered/);
    expect(benchManager.getLiveBenchIds("test-project")).toEqual([]);

    releaseList();
    await removal;
    // The refusal ends with the removal: the caller drops the project in the same tick.
    expect(benchManager.createBench("test-project").id).toBe(1);
  });

  describe("Cleanup & Retry during a forced unregister (#1435)", () => {
    // Holds the first `git worktree list` until released; later calls answer at once.
    function holdFirstWorktreeList(): { released: () => boolean; release: () => void } {
      let release: (() => void) | undefined;
      let held = false;
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        if (args[0] === "worktree" && args[1] === "list" && !held) {
          held = true;
          await new Promise<void>((r) => (release = r));
        }
        return ok;
      });
      return { released: () => release !== undefined, release: () => release?.() };
    }

    function erroredBench() {
      setupExistingBench();
      setupProcessMocks();
      vi.mocked(fs.default.existsSync).mockImplementation((p) => p === "/repos/test-project");
      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      bench.status = "error";
      bench.error = "workspace error";
    }

    const worktreeAdds = () =>
      vi
        .mocked(execModule.runCommand)
        .mock.calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "add");

    it("refuses a retry that starts while the removal runs", async () => {
      erroredBench();
      const hold = holdFirstWorktreeList();

      const removal = benchManager.removeProjectBenchWorkspaces(
        "test-project",
        "/repos/test-project",
        [],
      );
      await vi.waitFor(() => expect(hold.released()).toBe(true));

      await expect(benchManager.cleanupAndRetryBench("test-project", 1)).rejects.toThrow(
        /being unregistered/,
      );
      hold.release();
      await removal;
      await oneTurn();

      expect(worktreeAdds()).toHaveLength(0);
    });

    it("stops a retry that was already running when the removal started", async () => {
      erroredBench();
      const hold = holdFirstWorktreeList();

      // The retry's own worktree removal is the held call.
      const retry = benchManager.cleanupAndRetryBench("test-project", 1);
      await vi.waitFor(() => expect(hold.released()).toBe(true));
      const removal = benchManager.removeProjectBenchWorkspaces(
        "test-project",
        "/repos/test-project",
        [],
      );
      hold.release();

      await expect(retry).rejects.toThrow(/being unregistered/);
      // The retry has ended, and the removal still stops the bench (#2030).
      expect(() => benchManager.startAllComponents("test-project", 1)).toThrow(/being stopped/);
      await removal;
      await oneTurn();

      expect(worktreeAdds()).toHaveLength(0);
      // The caller drops the bench now. If it cannot, the bench can start again.
      expect(benchManager.startAllComponents("test-project", 1).status).toBe("preparing");
      await oneTurn();
    });
  });

  it("a forced unregister with the repo missing runs no git and reports every workspace (#1435)", async () => {
    setupExistingBench();
    vi.mocked(fs.default.existsSync).mockReturnValue(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { leftovers } = await benchManager.removeProjectBenchWorkspaces(
      "test-project",
      "/repos/test-project",
      [
        { id: 1, workspacePath },
        { id: 7, workspacePath: "/home/.roubo/workspaces/test-project/bench-7" },
      ],
    );
    const warnings = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();

    expect(leftovers).toEqual([workspacePath, "/home/.roubo/workspaces/test-project/bench-7"]);
    expect(warnings.filter((w) => w.includes("stay on disk"))).toHaveLength(2);
    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(fs.default.rmSync).not.toHaveBeenCalled();
  });

  describe("a forced unregister stops what runs in each bench (#1441)", () => {
    const bench7Path = "/home/.roubo/workspaces/test-project/bench-7";

    // Bench 1 is live, with a process-backed and a docker-backed component that
    // have both been started, so the engine has cached their descriptors.
    async function liveBenchWithComponents() {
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
      setupExistingBench({ config, ports: { db: 5432, backend: 5001 } });
      setupProcessMocks();
      setupDockerServiceMocks();
      await benchManager.startComponent("test-project", 1, "db");
      await benchManager.startComponent("test-project", 1, "backend");
      vi.mocked(processManager.stopProcess).mockClear();
      vi.mocked(dockerService.composeDown).mockClear();
    }

    function repoPresent(order: string[] = []) {
      vi.mocked(fs.default.existsSync).mockImplementation(
        (p) => p === "/repos/test-project" || p === workspacePath || p === bench7Path,
      );
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        order.push(args.slice(0, 2).join(" "));
        if (args[0] === "worktree" && args[1] === "list") {
          return {
            code: 0,
            stdout: `worktree ${workspacePath}\n\nworktree ${bench7Path}\n`,
            stderr: "",
          };
        }
        return ok;
      });
    }

    it("closes terminals, stops processes, downs compose projects and clears the bench's state before removal", async () => {
      await liveBenchWithComponents();
      const order: string[] = [];
      repoPresent(order);
      vi.mocked(dockerService.composeDown).mockImplementationOnce(async () => {
        order.push("compose down");
      });
      // Another project's bench 1 has its own rows, which must survive (#1499).
      vi.mocked(ledgerService.getAllEntries).mockReturnValue([
        {
          pluginId: "database",
          projectId: "test-project",
          benchId: 1,
          processIds: [],
          composeProjects: ["roubo-test-project-bench-1"],
        },
        {
          pluginId: "process",
          projectId: "test-project",
          benchId: 1,
          processIds: ["process:test-project:1:backend"],
          composeProjects: [],
        },
        {
          pluginId: "database",
          projectId: "other",
          benchId: 1,
          processIds: [],
          composeProjects: ["roubo-other-bench-1"],
        },
      ]);
      benchManager.recordAuditEntry("test-project", 1, {
        ts: "2026-10-18T00:00:00.000Z",
        pluginId: "process",
        benchId: 1,
        method: "host.process.start",
        params: {},
        outcome: "allowed",
      });
      componentLogStore.appendComponentLog("test-project", 1, "db", {
        source: "stdout",
        text: "compose up",
        ts: "2026-10-18T00:00:00.000Z",
      });

      const { leftovers } = await benchManager.removeProjectBenchWorkspaces(
        "test-project",
        "/repos/test-project",
        [{ id: 1, workspacePath }],
      );

      expect(leftovers).toEqual([]);
      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 1);
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
      expect(processManager.stopProcess).not.toHaveBeenCalledWith("database:test-project:1:db");
      expect(dockerService.composeDown).toHaveBeenCalledTimes(1);
      expect(dockerService.composeDown).toHaveBeenCalledWith(
        "roubo-test-project-bench-1",
        expect.any(String),
        workspacePath,
      );
      // Compose down reads the compose file from the workspace, so it runs first.
      expect(order.indexOf("compose down")).toBeLessThan(order.indexOf("worktree remove"));
      // This project's bench 1 leaves the ledger; the other project's stays (#1499).
      expect(ledgerService.clearEntry).toHaveBeenCalledTimes(2);
      expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", "test-project", 1);
      expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
      expect(ledgerService.clearEntry).not.toHaveBeenCalledWith("database", "other", 1);
      expect(pluginManager.unregisterBrokerContextsOfBench).toHaveBeenCalledWith("test-project", 1);
      expect(sseService.clearComponentStatusForBench).toHaveBeenCalledWith("test-project", 1);
      expect(benchManager.queryAuditLog("test-project", 1)).toEqual([]);
      expect(componentLogStore.hasComponentLogs("test-project", 1, "db")).toBe(false);
    });

    it("stops a bench that only has a persisted record, by the project's component names", async () => {
      setupExistingBench();
      setupProcessMocks();
      repoPresent();

      await benchManager.removeProjectBenchWorkspaces("test-project", "/repos/test-project", [
        { id: 1, workspacePath },
        { id: 7, workspacePath: bench7Path },
      ]);

      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 1);
      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 7);
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:7:backend");
    });

    it("stops every bench when the repo is missing", async () => {
      await liveBenchWithComponents();
      vi.mocked(fs.default.existsSync).mockImplementation((p) => p === workspacePath);

      await benchManager.removeProjectBenchWorkspaces("test-project", "/repos/test-project", [
        { id: 1, workspacePath },
      ]);

      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 1);
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
      expect(dockerService.composeDown).toHaveBeenCalledWith(
        "roubo-test-project-bench-1",
        expect.any(String),
        workspacePath,
      );
    });

    it("takes down a compose project the ledger lists when no descriptor names it", async () => {
      // No docker component was started, so there is no cached descriptor.
      setupExistingBench();
      setupProcessMocks();
      repoPresent();
      vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
      const row = {
        pluginId: "database",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      };
      vi.mocked(ledgerService.getAllEntries).mockReturnValue([row]);

      await benchManager.removeProjectBenchWorkspaces("test-project", "/repos/test-project", [
        { id: 1, workspacePath },
      ]);

      expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
      expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", "test-project", 1);
    });

    it("takes a compose project down by name when its workspace is already gone", async () => {
      await liveBenchWithComponents();
      vi.mocked(fs.default.existsSync).mockReturnValue(false);

      await benchManager.removeProjectBenchWorkspaces("test-project", "/repos/test-project", [
        { id: 1, workspacePath },
      ]);

      expect(dockerService.composeDown).not.toHaveBeenCalled();
      expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
    });

    it("logs each stop that fails and carries on with the rest and with the removal", async () => {
      await liveBenchWithComponents();
      repoPresent();
      vi.mocked(terminalService.destroyBenchSessions).mockImplementationOnce(() => {
        throw new Error("pty boom");
      });
      vi.mocked(processManager.stopProcess).mockRejectedValueOnce(new Error("kill boom"));
      vi.mocked(dockerService.composeDown).mockRejectedValueOnce(new Error("down boom"));
      vi.mocked(ledgerService.getAllEntries).mockReturnValue([
        {
          pluginId: "database",
          projectId: "test-project",
          benchId: 1,
          processIds: ["database:test-project:1:db:migration"],
          composeProjects: ["roubo-test-project-bench-1"],
        },
      ]);
      vi.mocked(ledgerService.getAllEntries).mockImplementationOnce(() => {
        throw new Error("ledger boom");
      });
      const warn = vi.mocked(console.warn);
      warn.mockClear();

      const { leftovers } = await benchManager.removeProjectBenchWorkspaces(
        "test-project",
        "/repos/test-project",
        [
          { id: 1, workspacePath },
          { id: 7, workspacePath: bench7Path },
        ],
      );
      const warnings = warn.mock.calls.map((c) => String(c[0]));

      expect(leftovers).toEqual([]);
      for (const boom of ["pty boom", "ledger boom", "kill boom", "down boom"]) {
        expect(warnings.some((w) => w.includes("Force unregister") && w.includes(boom))).toBe(true);
      }
      // The failures on bench 1 stop neither bench 1's other steps nor bench 7.
      expect(dockerService.composeDown).toHaveBeenCalled();
      expect(pluginManager.unregisterBrokerContextsOfBench).toHaveBeenCalledWith("test-project", 1);
      // The compose project bench 1 could not take down stays in the ledger, so
      // the startup sweep still takes it down.
      expect(ledgerService.removeComposeProject).not.toHaveBeenCalledWith(
        "database",
        "test-project",
        1,
        expect.anything(),
      );
      expect(ledgerService.clearEntry).not.toHaveBeenCalled();
      // Its processes were stopped, so their rows go (#1499).
      expect(ledgerService.removeProcess).toHaveBeenCalledWith(
        "database",
        "test-project",
        1,
        "database:test-project:1:db:migration",
      );
      expect(warnings.some((w) => w.includes("stays in the ledger"))).toBe(true);
      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 7);
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:7:backend");
      for (const ws of [workspacePath, bench7Path]) {
        expect(execModule.runCommand).toHaveBeenCalledWith(
          "git",
          ["worktree", "remove", "--force", ws],
          "/repos/test-project",
        );
      }
    });
  });

  it("clearing during the pull-latest fetch kills it, and no worktree is created", async () => {
    setupCreateBenchMocks({
      project: makeProject({
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: true } },
      }),
    });
    let fetchSignal: AbortSignal | undefined;
    vi.mocked(execModule.runCommand).mockImplementation(
      async (_cmd, args, _cwd, _env, _timeout, _stdin, options) => {
        if (args[0] === "fetch") {
          fetchSignal = options?.signal;
          return new Promise((resolve) =>
            options?.signal?.addEventListener("abort", () =>
              resolve({ ...ok, code: 1, aborted: true }),
            ),
          );
        }
        return ok;
      },
    );

    benchManager.createBench("test-project");
    await vi.waitFor(() => expect(fetchSignal).toBeDefined());

    const bench = benchManager.teardownBench("test-project", 1, true);
    await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

    expect(fetchSignal?.aborted).toBe(true);
    // The aborted fetch is not reported as a provisioning failure.
    expect(bench.error).toBeUndefined();
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    expect(calls.some((c) => c[1][0] === "worktree" && c[1][1] === "add")).toBe(false);
  });

  it("a main-checkout command that outlasts the wait: teardown goes on, provisioning still stops", async () => {
    // The pull-latest submodule update runs in the main checkout and a clear
    // does not kill it. Teardown stops waiting after its cap; when the update returns,
    // provisioning must still stop before `worktree add`.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const config = makeConfig({
        layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
      });
      setupCreateBenchMocks({
        project: makeProject({
          config,
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: true } },
        }),
      });
      setupProcessMocks();
      setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });
      let releaseUpdate: (() => void) | undefined;
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        if (args[0] === "ls-files") return gitlinks("path/to/sub1");
        if (args[0] === "submodule" && args.includes("--remote")) {
          return new Promise((resolve) => (releaseUpdate = () => resolve(ok)));
        }
        return ok;
      });

      benchManager.createBench("test-project");
      for (let i = 0; i < 50 && !releaseUpdate; i++) await vi.advanceTimersByTimeAsync(0);
      expect(releaseUpdate).toBeDefined();

      benchManager.teardownBench("test-project", 1, true);
      await vi.advanceTimersByTimeAsync(14_000);
      expect(benchManager.getBench("test-project", 1)).toBeDefined();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(benchManager.getBench("test-project", 1)).toBeUndefined();

      releaseUpdate?.();
      await vi.advanceTimersByTimeAsync(0);

      const calls = vi.mocked(execModule.runCommand).mock.calls;
      expect(calls.some((c) => c[1][0] === "worktree" && c[1][1] === "add")).toBe(false);
      expect(stateService.addBench).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Cleanup & Retry removes a worktree git recorded under its real path, through git", async () => {
    setupExistingBench();
    setupProcessMocks();
    modelSymlinkedStateDir();
    vi.mocked(fs.default.existsSync).mockReturnValue(false);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return { code: 0, stdout: `worktree ${realWorkspacePath}\n`, stderr: "" };
      }
      return ok;
    });
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";

    await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", realWorkspacePath],
      "/repos/test-project",
    );
  });

  it("reconcile treats a worktree git recorded under its real path as tracked", async () => {
    setupExistingBench();
    modelSymlinkedStateDir();
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return { code: 0, stdout: `worktree ${realWorkspacePath}\nHEAD abc\n`, stderr: "" };
      }
      return ok;
    });

    await benchManager.reconcile();

    expect(benchManager.getBench("test-project", 1)?.error).toBeUndefined();
  });

  it("no removal path runs a project-wide worktree prune", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.existsSync).mockReturnValue(false);
    vi.mocked(execModule.runCommand).mockResolvedValue(ok);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";

    await benchManager.cleanupAndRetryBench("test-project", 1);
    await oneTurn();

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    expect(calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "prune")).toHaveLength(0);
  });

  describe("startup sweep", () => {
    const root = "/home/.roubo/workspaces/test-project";
    const listing = [
      "worktree /repos/test-project",
      "HEAD abc",
      "branch refs/heads/main",
      "",
      // Leaked by an earlier clear: under Roubo's root, gone, no bench.
      `worktree ${root}/bench-3-old`,
      "HEAD abc",
      "prunable gitdir file points to non-existent location",
      "",
      // Not Roubo's: outside the project's workspaces root.
      "worktree /tmp/someone-elses-worktree",
      "HEAD abc",
      "prunable gitdir file points to non-existent location",
      "",
      // Still owned by a bench record, whose own error state reports it.
      `worktree ${root}/bench-1`,
      "HEAD abc",
      "prunable gitdir file points to non-existent location",
      "",
    ].join("\n");

    it("removes only prunable worktrees under the project root that no bench owns", async () => {
      setupExistingBench();
      const project = vi.mocked(projectRegistry.getProject)("test-project");
      vi.mocked(projectRegistry.getProjects).mockReturnValue(project ? [project] : []);
      vi.mocked(fs.default.existsSync).mockReturnValue(false);
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        if (args[0] === "worktree" && args[1] === "list") {
          return { code: 0, stdout: listing, stderr: "" };
        }
        return ok;
      });

      await benchManager.reconcile();

      const removes = vi
        .mocked(execModule.runCommand)
        .mock.calls.filter((c) => c[1][0] === "worktree" && c[1][1] === "remove")
        .map((c) => c[1][3]);
      expect(removes).toEqual([`${root}/bench-3-old`]);
    });

    it("logs and keeps an admin dir whose gitdir file is unreadable", async () => {
      setupExistingBench();
      const project = vi.mocked(projectRegistry.getProject)("test-project");
      vi.mocked(projectRegistry.getProjects).mockReturnValue(project ? [project] : []);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.mocked(fs.default.readdirSync).mockReturnValueOnce(["bench-9"] as never);
      vi.mocked(fs.default.readFileSync).mockImplementation(() => {
        throw new Error("ENOENT");
      });
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        if (args[0] === "rev-parse") {
          return { code: 0, stdout: "/repos/test-project/.git\n", stderr: "" };
        }
        return ok;
      });

      await benchManager.reconcile();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("/repos/test-project/.git/worktrees/bench-9"),
      );
      expect(fs.default.rmSync).not.toHaveBeenCalled();
    });
  });
});

describe("extractWorkspacePermissions via teardown", () => {
  it("merges extracted permissions into project master list", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue(
      JSON.stringify({ permissions: { allow: ["Bash(npm:*)"] } }),
    );
    vi.mocked(stateService.getProjectPermissions).mockReturnValue({
      allow: ["Read"],
      deny: [],
      ask: [],
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).toHaveBeenCalledWith("test-project", {
      allow: ["Read", "Bash(npm:*)"],
      deny: [],
      ask: [],
    });
  });

  // The harvest rebuilds the stored record, and setProjectPermissions writes it
  // verbatim with no read-merge, so any key it fails to carry forward is erased.
  it("preserves the project posture across the harvest", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue(
      JSON.stringify({ permissions: { allow: ["Bash(npm:*)"] } }),
    );
    vi.mocked(stateService.getProjectPermissions).mockReturnValue({
      allow: ["Read"],
      deny: [],
      ask: [],
      posture: "guarded",
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).toHaveBeenCalledWith(
      "test-project",
      expect.objectContaining({ posture: "guarded" }),
    );
  });

  // AP-TC-081: these rules come out of the bench's own settings file, so they
  // never passed the API boundary's guard.
  it("drops a path-escaping rule the agent persisted mid-session", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue(
      JSON.stringify({
        permissions: { allow: ["Bash(npm:*)", "Read(/etc/shadow)", "Read(../../other/**)"] },
      }),
    );
    vi.mocked(stateService.getProjectPermissions).mockReturnValue({
      allow: [],
      deny: [],
      ask: [],
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).toHaveBeenCalledWith(
      "test-project",
      expect.objectContaining({ allow: ["Bash(npm:*)"] }),
    );
  });

  it("does not call setProjectPermissions when file is missing", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockImplementation(() => {
      const err = Object.assign(new Error("ENOENT: no such file"), {
        code: "ENOENT",
      });
      throw err;
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).not.toHaveBeenCalled();
  });

  it("does not call setProjectPermissions when file is malformed JSON", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue("not valid json{{");

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).not.toHaveBeenCalled();
  });

  it("deduplicates permissions when extracted entries overlap with existing", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue(
      JSON.stringify({ permissions: { allow: ["Read", "Bash(npm:*)"] } }),
    );
    vi.mocked(stateService.getProjectPermissions).mockReturnValue({
      allow: ["Read", "Write"],
      deny: [],
      ask: [],
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).toHaveBeenCalledWith("test-project", {
      allow: ["Read", "Write", "Bash(npm:*)"],
      deny: [],
      ask: [],
    });
  });

  it("merges deny rules from workspace", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue(
      JSON.stringify({
        permissions: { allow: ["Read"], deny: ["Bash(rm:*)"] },
      }),
    );
    vi.mocked(stateService.getProjectPermissions).mockReturnValue({
      allow: ["Read"],
      deny: [],
      ask: [],
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).toHaveBeenCalledWith("test-project", {
      allow: ["Read"],
      deny: ["Bash(rm:*)"],
      ask: [],
    });
  });

  it("does not call setProjectPermissions when permissions.allow and deny are both empty", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue(
      JSON.stringify({ permissions: { allow: [] } }),
    );

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(stateService.setProjectPermissions).not.toHaveBeenCalled();
  });

  it("does not fail teardown when settings.local.json is missing", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });
    vi.mocked(fs.default.readFileSync).mockImplementation(() => {
      const err = Object.assign(new Error("ENOENT: no such file"), {
        code: "ENOENT",
      });
      throw err;
    });

    const bench = benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(bench.error).toBeUndefined();
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
  });

  it("logs a warning for unexpected errors and does not fail teardown", async () => {
    setupExistingBench();
    setupProcessMocks();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });
    vi.mocked(fs.default.readFileSync).mockImplementation(() => {
      const err = Object.assign(new Error("EPERM: permission denied"), {
        code: "EPERM",
      });
      throw err;
    });

    const bench = benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(warnSpy).toHaveBeenCalledWith(
      "[bench-manager] extractWorkspacePermissions failed:",
      expect.any(Error),
    );
    expect(bench.error).toBeUndefined();
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    warnSpy.mockRestore();
  });
});

describe("teardown clears the ledger (#657)", () => {
  it("clears every ledger entry for the torn-down bench after resources stop (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: [],
      },
      // A different bench's entry must be left alone.
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 2,
        processIds: [],
        composeProjects: [],
      },
    ]);

    benchManager.teardownBench("test-project", 1, false);
    await oneTurn();

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(ledgerService.clearEntry).not.toHaveBeenCalledWith("process", "test-project", 2);
  });

  // #1499: bench ids restart at 1 in each project, so Clear of one project's
  // bench 1 must leave another project's bench 1 rows for the startup sweep.
  it("leaves another project's entries for the same bench id (#1499)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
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

    benchManager.teardownBench("test-project", 1, false);
    await oneTurn();

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", "test-project", 1);
    expect(ledgerService.clearEntry).not.toHaveBeenCalledWith("database", "other-project", 1);
  });

  it("leaves a row written before #1499, which the startup sweep reaps (#1499)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      { pluginId: "database", benchId: 1, processIds: [], composeProjects: ["roubo-x-bench-1"] },
    ]);

    benchManager.teardownBench("test-project", 1, false);
    await oneTurn();

    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });
});

describe("per-bench audit log registry (#680)", () => {
  const entry = (overrides: Partial<import("@roubo/shared").AuditEntry> = {}) => ({
    ts: "2026-06-21T00:00:00.000Z",
    pluginId: "github-com",
    benchId: 1,
    method: "host.process.start",
    params: {},
    outcome: "allowed" as const,
    ...overrides,
  });

  beforeEach(() => {
    benchManager._resetAuditLogsForTest();
  });

  it("returns an empty array for a bench with no recorded calls", () => {
    expect(benchManager.queryAuditLog("test-project", 1)).toEqual([]);
  });

  it("records and queries entries per (projectId, benchId) in chronological order", () => {
    const first = entry({ ts: "2026-06-21T00:00:00.000Z", method: "host.process.start" });
    const second = entry({ ts: "2026-06-21T00:00:01.000Z", method: "host.process.stop" });
    benchManager.recordAuditEntry("test-project", 1, first);
    benchManager.recordAuditEntry("test-project", 1, second);

    expect(benchManager.queryAuditLog("test-project", 1)).toEqual([first, second]);
  });

  it("scopes entries to their bench: a different bench's log is unaffected", () => {
    benchManager.recordAuditEntry("test-project", 1, entry({ benchId: 1 }));
    benchManager.recordAuditEntry("test-project", 2, entry({ benchId: 2 }));

    expect(benchManager.queryAuditLog("test-project", 1)).toHaveLength(1);
    expect(benchManager.queryAuditLog("test-project", 2)).toHaveLength(1);
    expect(benchManager.queryAuditLog("test-project", 1)[0].benchId).toBe(1);
  });

  it("filters by pluginId when supplied", () => {
    benchManager.recordAuditEntry("test-project", 1, entry({ pluginId: "github-com" }));
    benchManager.recordAuditEntry("test-project", 1, entry({ pluginId: "jira-com" }));

    const filtered = benchManager.queryAuditLog("test-project", 1, "jira-com");
    expect(filtered).toHaveLength(1);
    expect(filtered[0].pluginId).toBe("jira-com");
  });

  it("clearAuditLog drops a bench's accumulated entries", () => {
    benchManager.recordAuditEntry("test-project", 1, entry());
    benchManager.clearAuditLog("test-project", 1);

    expect(benchManager.queryAuditLog("test-project", 1)).toEqual([]);
  });
});

describe("per-bench BrokerContext wiring on provision/teardown (#686)", () => {
  beforeEach(() => {
    benchManager._resetAuditLogsForTest();
    // Default: no record (so hasPermission denies everything) unless a test
    // overrides it. Reset so a manifest set by one test does not leak.
    vi.mocked(pluginManager.getRecord).mockReturnValue(undefined);
  });

  // A complete, schema-shaped permissions block (parseManifest guarantees these
  // fields exist in production). Tests vary only the broker categories.
  const fullPermissions = (over: Record<string, unknown>) => ({
    network: { hosts: [] },
    credentials: { slots: [] },
    filesystem: { paths: [] },
    processes: false as const,
    ...over,
  });

  it("registers a per-bench BrokerContext when a plugin-bound component is provisioned", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    // The backend component is plugin-bound (pluginId "process" via the mocked
    // registry), so provisioning wires its BrokerContext onto the plugin's
    // connection through plugin-manager.
    expect(pluginManager.registerBrokerContext).toHaveBeenCalledWith(
      "process",
      expect.objectContaining({ pluginId: "process", projectId: "test-project", benchId: 1 }),
    );
    // The wired context records audit entries into THIS bench's log.
    const ctx = vi.mocked(pluginManager.registerBrokerContext).mock.calls[0][1];
    ctx.recordAudit({
      ts: "2026-06-21T00:00:00.000Z",
      pluginId: "process",
      benchId: 1,
      method: "host.process.start",
      params: {},
      outcome: "allowed",
    });
    expect(benchManager.queryAuditLog("test-project", 1)).toHaveLength(1);
  });

  it("derives hasPermission from the plugin manifest's declared categories", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue({
      id: "process",
      manifest: {
        permissions: fullPermissions({ processes: { executables: ["node"] }, docker: false }),
      },
    } as unknown as ReturnType<typeof pluginManager.getRecord>);

    await benchManager.startComponent("test-project", 1, "backend");

    const ctx = vi.mocked(pluginManager.registerBrokerContext).mock.calls.at(-1)?.[1];
    expect(ctx).toBeDefined();
    // "process" maps to the manifest "processes" category (declared); "docker"
    // is false (not declared); "ports" is absent (not declared).
    expect(ctx?.hasPermission("process")).toBe(true);
    expect(ctx?.hasPermission("docker")).toBe(false);
    expect(ctx?.hasPermission("ports")).toBe(false);
  });

  it("drops the per-bench BrokerContext on teardown", async () => {
    setupExistingBench();
    setupProcessMocks();
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "backend");
    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(pluginManager.unregisterBrokerContextsOfBench).toHaveBeenCalledWith("test-project", 1);
  });

  it("drops the BrokerContexts of a bench whose project has no readable config (#1886)", async () => {
    const project = setupExistingBench();
    setupProcessMocks();
    await benchManager.startComponent("test-project", 1, "backend");
    vi.mocked(projectRegistry.getProject).mockReturnValue({
      ...project,
      config: undefined,
      configValid: false,
    });

    benchManager.teardownBench("test-project", 1);
    await oneTurn();

    expect(pluginManager.unregisterBrokerContextsOfBench).toHaveBeenCalledWith("test-project", 1);
  });
});
