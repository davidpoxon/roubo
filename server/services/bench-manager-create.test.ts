import { describe, it, expect, vi, afterEach } from "vitest";
import {
  ABORTABLE,
  benchManager,
  claudeSettingsLocal,
  dockerService,
  ledgerService,
  execModule,
  fs,
  gitHelpers,
  LOGIN_SHELL_FLAGS,
  notificationService,
  portAllocator,
  processManager,
  projectRegistry,
  setCap,
  setupCreateBenchMocks,
  setupDockerServiceMocks,
  setupExistingBench,
  setupMetaRepoGitmodulesMocks,
  setupProcessMocks,
  sseService,
  stateService,
  useBenchManager,
} from "../test/bench-manager.js";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { oneTurn } from "../test/waits.js";
import { expectConsole, unexpectedConsole } from "../../shared/test/console.js";

useBenchManager();

describe("createBench", () => {
  it("returns bench with correct properties and provisioning steps", () => {
    setupCreateBenchMocks();
    setupProcessMocks();

    const bench = benchManager.createBench("test-project", "feature-branch");

    expect(bench.id).toBe(1);
    expect(bench.projectId).toBe("test-project");
    expect(bench.branch).toBe("feature-branch");
    expect(bench.workspacePath).toBe("/home/.roubo/workspaces/test-project/bench-1");
    expect(bench.ports).toEqual({ backend: 5001 });
    expect(bench.components.backend).toBeDefined();
    // Worktree-only create: provisioningSteps contains only the workspace step.
    // Component steps are populated when Start runs.
    expect(bench.provisioningSteps).toHaveLength(1);
    expect(bench.provisioningSteps[0].id).toBe("workspace");
  });

  it("seeds benchSetupComplete false even when the project has no benches.setup (#997)", () => {
    // Recording `true` here would be indistinguishable from a genuine
    // completion once the bench is hydrated (initialize coerces an absent flag
    // to `true`), so a `benches.setup` added to roubo.yaml later would never
    // run on this bench. The flag is inert until a setup command exists.
    setupCreateBenchMocks();
    setupProcessMocks();

    const bench = benchManager.createBench("test-project", "feature-branch");

    expect(bench.benchSetupComplete).toBe(false);
  });

  it("includes submodules as a phase of the workspace step for meta-repo", () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        },
      }),
    });
    setupProcessMocks();

    const bench = benchManager.createBench("test-project");

    expect(bench.provisioningSteps).toHaveLength(1);
    expect(bench.provisioningSteps[0].id).toBe("workspace");
    expect(bench.provisioningSteps[0].phases).toEqual([
      { label: "Initializing submodules", status: "pending" },
    ]);
  });

  it("passes branch to getWorkspacePath when provided", () => {
    setupCreateBenchMocks();
    setupProcessMocks();

    benchManager.createBench("test-project", "feature/x");

    expect(stateService.getWorkspacePath).toHaveBeenCalledWith("test-project", 1, "feature/x");
  });

  it("passes undefined branch to getWorkspacePath when not provided", () => {
    setupCreateBenchMocks();
    setupProcessMocks();

    benchManager.createBench("test-project");

    expect(stateService.getWorkspacePath).toHaveBeenCalledWith("test-project", 1, undefined);
  });

  it("throws PROJECT_NOT_FOUND when project not found", () => {
    vi.mocked(projectRegistry.getProject).mockReturnValue(undefined as any);

    expect(() => benchManager.createBench("nonexistent")).toThrow(
      expect.objectContaining({ code: "PROJECT_NOT_FOUND" }),
    );
  });

  it("throws NO_BENCHES when all benches used", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    for (let i = 0; i < 5; i++) {
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({
        backend: 5000 + i,
      });
      vi.mocked(stateService.getWorkspacePath).mockReturnValue(
        `/home/.roubo/workspaces/test-project/bench-${i + 1}`,
      );
      benchManager.createBench("test-project");
    }

    expect(() => benchManager.createBench("test-project")).toThrow(
      expect.objectContaining({ code: "NO_BENCHES" }),
    );
  });

  it.each([
    [2, "takes another number than", 5, { projectId: "test-project" }],
    [2, "takes, with the ledger of v0.4.5, another number than", 5, {}],
    [1, "takes, when no other is free, the number of", 1, { projectId: "test-project" }],
  ])("%i: %s a removed bench whose containers wait for the sweep (#2065)", (id, _, max, key) => {
    const config = makeConfig({ benches: { max } });
    setupCreateBenchMocks({ project: makeProject({ config }) });
    setupProcessMocks();
    vi.mocked(dockerService.getComposeProjectName).mockImplementation(
      (projectId, benchNumber) => `roubo-${projectId}-bench-${benchNumber}`,
    );
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        ...key,
        pluginId: "database",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);

    expect(benchManager.createBench("test-project").id).toBe(id);
  });

  it("does not take the number of a bench whose record was left out", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    vi.mocked(stateService.isLeftOutBench).mockImplementation(
      (record) => (record as { id: number }).id === 1,
    );

    expect(benchManager.createBench("test-project").id).toBe(2);
    vi.mocked(stateService.isLeftOutBench).mockReset();
  });

  it("does not take the folder that a left-out record with no valid project names", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    const root = "/home/.roubo/workspaces/test-project";
    vi.mocked(stateService.getProjectWorkspacesDir).mockReturnValue(root);
    vi.mocked(stateService.getLeftOutWorkspaces).mockReturnValueOnce([
      `${root}/bench-1`,
      "/home/.roubo/workspaces/other-project/bench-2",
    ]);

    expect(benchManager.createBench("test-project").id).toBe(2);
  });

  it("assigns different bench IDs when called concurrently", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    vi.mocked(stateService.getWorkspacePath).mockImplementation(
      (_appName: string, benchNum: number, _branch?: string) =>
        `/home/.roubo/workspaces/test-project/bench-${benchNum}`,
    );

    const bench1 = benchManager.createBench("test-project");
    const bench2 = benchManager.createBench("test-project");

    expect(bench1.id).not.toBe(bench2.id);
    expect(new Set([bench1.id, bench2.id])).toEqual(new Set([1, 2]));
  });

  it("initialises setupComplete=true for components without a setup command", () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start" },
      },
      ports: { backend: { base: 5000 } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
      }),
    });
    setupProcessMocks();

    const bench = benchManager.createBench("test-project");
    expect(bench.components.backend.setupComplete).toBe(true);
  });

  it("initialises setupComplete=false for components with a setup command", () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          setup: "npm ci",
        },
      },
      ports: { frontend: { base: 3000 } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
      }),
    });
    setupProcessMocks();

    const bench = benchManager.createBench("test-project");
    expect(bench.components.frontend.setupComplete).toBe(false);
  });

  describe("testbench variant", () => {
    const FOCUS = "/repos/test-project/.specifications/testbench/test-cases.json";

    it("sets variant + focusedSpecPath on the bench and persists them", () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      const bench = benchManager.createBench("test-project", undefined, {
        variant: "testbench",
        focusedSpecPath: FOCUS,
      });

      expect(bench.variant).toBe("testbench");
      expect(bench.focusedSpecPath).toBe(FOCUS);
    });

    it("throws INVALID_FOCUS when focusedSpecPath is missing", () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      expect(() =>
        benchManager.createBench("test-project", undefined, { variant: "testbench" }),
      ).toThrow(/focusedSpecPath is required/);
    });

    it("throws INVALID_FOCUS when focusedSpecPath escapes the repo", () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      expect(() =>
        benchManager.createBench("test-project", undefined, {
          variant: "testbench",
          focusedSpecPath: "/etc/passwd",
        }),
      ).toThrow(/Invalid focusedSpecPath/);
    });

    it("leaves variant + focusedSpecPath undefined for a normal bench", () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      const bench = benchManager.createBench("test-project");
      expect(bench.variant).toBeUndefined();
      expect(bench.focusedSpecPath).toBeUndefined();
    });
  });
});

describe("background provisioning", () => {
  it("completes the workspace step and persists bench on success", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();

    benchManager.createBench("test-project", "my-branch");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          projectId: "test-project",
          branch: "my-branch",
          workspacePath: "/home/.roubo/workspaces/test-project/bench-1",
          ports: { backend: 5001 },
        }),
      );
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps).toHaveLength(1);
    expect(bench.provisioningSteps[0].id).toBe("workspace");
    expect(bench.provisioningSteps[0].status).toBe("done");
  });

  it("does not create a record for a bench cleared mid-provisioning (#1191)", async () => {
    // Clearing during provisioning is supported, and `worktree add` is slow
    // enough to be interrupted. Teardown removes nothing (no record exists yet)
    // and drops the bench from the map, so an unguarded create would write a
    // record with no bench behind it: the phantom this issue is about, reached
    // through creation rather than through a resurrecting update.
    setupCreateBenchMocks();
    setupProcessMocks();

    // `worktree add` runs until teardown's abort kills it (#1433), and teardown
    // waits for that before it drops the bench.
    const worktreeAddReached = new Promise<void>((resolveReached) => {
      vi.mocked(execModule.runCommand).mockImplementation(
        async (_cmd, args, _cwd, _env, _timeout, _stdin, options) => {
          if (Array.isArray(args) && args[0] === "worktree" && args[1] === "add") {
            resolveReached();
            await new Promise<void>((killed) =>
              options?.signal?.addEventListener("abort", () => killed()),
            );
            return { code: 1, stdout: "", stderr: "", aborted: true };
          }
          return { code: 0, stdout: "", stderr: "" };
        },
      );
    });

    benchManager.createBench("test-project", "my-branch");
    await worktreeAddReached;

    benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => expect(benchManager.isBenchLive("test-project", 1)).toBe(false));
    await oneTurn();

    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  it("carries fields set while provisioning was still running onto the created record (#1191)", async () => {
    // The record is only created once the workspace exists, so anything a
    // caller persisted before that point found no record to update and no-opped
    // (`updateBench` is deliberately no-op-when-absent). Issue assignment sets
    // `assignedIssue` on this same bench object and persists it ahead of its
    // session work, so the create has to snapshot the whole live bench. Naming a
    // subset here dropped `assignedIssue` whenever assignment resolved before
    // provisioning did, and the next launch hydrated a bench with no issue.
    setupCreateBenchMocks();
    setupProcessMocks();

    const bench = benchManager.createBench("test-project", "my-branch");
    bench.assignedIssue = {
      integrationId: "github-com",
      externalId: "owner/repo#7",
      title: "Some issue",
    };

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          assignedIssue: expect.objectContaining({ externalId: "owner/repo#7" }),
        }),
      );
    });
  });

  it("broadcasts a bench-status event with status idle once provisioning completes", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();

    benchManager.createBench("test-project", "feature-branch");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("idle");
    });

    expect(sseService.broadcastBenchStatus).toHaveBeenCalledTimes(1);
    const broadcastedBench = vi.mocked(sseService.broadcastBenchStatus).mock.calls[0][0];
    expect(broadcastedBench.id).toBe(1);
    expect(broadcastedBench.projectId).toBe("test-project");
    expect(broadcastedBench.status).toBe("idle");
  });

  it("does not broadcast a bench-status event when provisioning fails", async () => {
    setupCreateBenchMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 1,
      stdout: "",
      stderr: "git error",
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    expect(sseService.broadcastBenchStatus).not.toHaveBeenCalled();
  });

  it("transitions bench to idle with components stopped and runs only bench setup at create time", async () => {
    const config = makeConfig({
      components: {
        backend: {
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
          setup: "dotnet restore",
        },
      },
      ports: { backend: { base: 5000 } },
      benches: { max: 5, setup: "npm ci" },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        },
      }),
    });
    setupProcessMocks();
    vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("idle");
      const calls = vi.mocked(execModule.runCommand).mock.calls;
      expect(calls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS && c[1]?.[1] === "npm ci")).toBe(
        true,
      );
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.status).toBe("stopped");
    expect(bench.components.backend.setupComplete).toBe(false); // component setup hasn't run yet
    expect(processManager.startProcess).not.toHaveBeenCalled();
    expect(dockerService.composeUp).not.toHaveBeenCalled();
    // The bench-level setup ("npm ci") runs once at init (#995), but the
    // component setup ("dotnet restore") stays deferred to the Start path.
    const runCommandCalls = vi.mocked(execModule.runCommand).mock.calls;
    expect(runCommandCalls.some((c) => c[0] === "dotnet")).toBe(false);
    expect(
      runCommandCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS && c[1]?.[1] === "npm ci"),
    ).toBe(true);
  });

  it("retries without -b flag when branch already exists", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({
        code: 1,
        stdout: "",
        stderr: "branch already exists",
      })
      .mockResolvedValueOnce({ code: 0, stdout: "", stderr: "" });

    benchManager.createBench("test-project", "existing-branch");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    expect(calls[0]).toEqual([
      "git",
      ["worktree", "add", "/home/.roubo/workspaces/test-project/bench-1", "-b", "existing-branch"],
      "/repos/test-project",
      ...ABORTABLE,
    ]);
    expect(calls[1]).toEqual([
      "git",
      ["worktree", "add", "/home/.roubo/workspaces/test-project/bench-1", "existing-branch"],
      "/repos/test-project",
      ...ABORTABLE,
    ]);
  });

  it("initializes submodules for meta-repo structure", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        },
      }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(execModule.runCommand).toHaveBeenCalledWith(
        "git",
        ["submodule", "update", "--init", "--recursive"],
        "/home/.roubo/workspaces/test-project/bench-1",
        ...ABORTABLE,
      );
    });
  });

  describe("submodule object reuse (#1434)", () => {
    const workspace = "/home/.roubo/workspaces/test-project/bench-1";
    const mainSub = "/repos/test-project/path/to/sub1";
    const store = "/repos/test-project/.git/modules/sub1";
    const ok = { code: 0, stdout: "", stderr: "" };

    function setupReuse(
      submoduleInit: { reuseMainCheckout?: boolean; jobs?: number } | undefined,
      opts: { storeOnDisk?: boolean; toplevel?: string; referenceFails?: boolean } = {},
    ) {
      const config = makeConfig({
        layout: {
          type: "meta-repo",
          submodules: { sub1: "path/to/sub1" },
          ...(submoduleInit ? { submoduleInit } : {}),
        },
      });
      setupCreateBenchMocks({
        project: makeProject({
          config,
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });
      const storeOnDisk = opts.storeOnDisk ?? true;
      vi.mocked(fs.existsSync).mockImplementation(
        (p: unknown) =>
          typeof p === "string" &&
          (p.endsWith(".gitmodules") || (storeOnDisk && p === `${mainSub}/.git`)),
      );
      vi.mocked(execModule.runCommand).mockImplementation(
        async (_cmd: string, args: string[], cwd: string) => {
          if (args[0] === "rev-parse" && cwd === mainSub) {
            return { ...ok, stdout: `${opts.toplevel ?? mainSub}\n${store}\n` };
          }
          if (args.includes("--reference") && opts.referenceFails) {
            return { code: 128, stdout: "", stderr: "fatal: reference repository is shallow" };
          }
          return ok;
        },
      );
    }

    const gitCalls = () =>
      vi.mocked(execModule.runCommand).mock.calls.map((c) => ({ args: c[1], cwd: c[2] }));
    const finalUpdate = (extra: string[] = []) => [
      "git",
      ["submodule", "update", "--init", "--recursive", ...extra],
      workspace,
      ...ABORTABLE,
    ];

    it("borrows from the main checkout's store, then runs the recursive update", async () => {
      setupReuse({ reuseMainCheckout: true });

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      const calls = vi.mocked(execModule.runCommand).mock.calls;
      const refIdx = calls.findIndex((c) => c[1].includes("--reference"));
      // The path, not the .gitmodules name, finds the store and is the pathspec.
      expect(calls[refIdx]).toEqual([
        "git",
        ["submodule", "update", "--init", "--reference", store, "--", "path/to/sub1"],
        workspace,
        ...ABORTABLE,
      ]);
      const finalIdx = calls.findIndex(
        (c) => c[1].includes("--recursive") && !c[1].includes("--remote"),
      );
      expect(calls[finalIdx]).toEqual(finalUpdate());
      expect(finalIdx).toBeGreaterThan(refIdx);
    });

    it("runs today's commands when the block is absent", async () => {
      setupReuse(undefined);

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      expect(gitCalls().some((c) => c.cwd === mainSub)).toBe(false);
      expect(gitCalls().some((c) => c.args.includes("--reference"))).toBe(false);
      expect(execModule.runCommand).toHaveBeenCalledWith(...finalUpdate());
    });

    it("clones normally when the main checkout has no store for the submodule", async () => {
      setupReuse({ reuseMainCheckout: true }, { storeOnDisk: false });

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      expect(gitCalls().some((c) => c.args.includes("--reference"))).toBe(false);
      expect(execModule.runCommand).toHaveBeenCalledWith(...finalUpdate());
    });

    it("rejects a store lookup that resolved to the superproject", async () => {
      // An uninitialised submodule dir makes git walk up to the superproject.
      setupReuse({ reuseMainCheckout: true }, { toplevel: "/repos/test-project" });

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      expect(gitCalls().some((c) => c.args.includes("--reference"))).toBe(false);
    });

    it("falls through to the recursive update when a --reference call fails", async () => {
      expectConsole("warn", "Could not borrow objects for submodule 'path/to/sub1'");
      setupReuse({ reuseMainCheckout: true }, { referenceFails: true });

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      expect(execModule.runCommand).toHaveBeenCalledWith(...finalUpdate());
      const bench = benchManager.getBench("test-project", 1);
      const phase = bench?.provisioningSteps[0].phases?.find(
        (p) => p.label === "Initializing submodules",
      );
      expect(phase?.status).toBe("done");
    });

    it.each([4, 1])("passes jobs: %s to the recursive update", async (jobs) => {
      // 1 too: unset, git would use the user's submodule.fetchJobs instead.
      setupReuse({ jobs });

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      expect(execModule.runCommand).toHaveBeenCalledWith(...finalUpdate(["--jobs", String(jobs)]));
    });

    it("borrows only for submodules the main checkout has, then clones the rest", async () => {
      setupReuse({ reuseMainCheckout: true });
      setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1", sub2: "path/to/sub2" });
      // Only sub1 has a store in the main checkout.
      vi.mocked(fs.existsSync).mockImplementation(
        (p: unknown) =>
          typeof p === "string" && (p.endsWith(".gitmodules") || p === `${mainSub}/.git`),
      );

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      const refCalls = gitCalls().filter((c) => c.args.includes("--reference"));
      expect(refCalls.map((c) => c.args.at(-1))).toEqual(["path/to/sub1"]);
      expect(execModule.runCommand).toHaveBeenCalledWith(...finalUpdate());
    });

    it("a clear during the borrow loop stops it before the recursive update", async () => {
      setupReuse({ reuseMainCheckout: true });
      setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1", sub2: "path/to/sub2" });
      vi.mocked(fs.existsSync).mockImplementation(
        (p: unknown) =>
          typeof p === "string" &&
          (p.endsWith(".gitmodules") || p === `${mainSub}/.git` || p.endsWith("sub2/.git")),
      );
      let borrowSignal: AbortSignal | undefined;
      vi.mocked(execModule.runCommand).mockImplementation(
        async (_cmd, args, cwd, _env, _timeout, _stdin, options) => {
          if (args[0] === "rev-parse" && cwd === mainSub) {
            return { ...ok, stdout: `${mainSub}\n${store}\n` };
          }
          if (args.includes("--reference")) {
            // The first borrow runs until the clear kills it.
            borrowSignal = options?.signal;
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
      await vi.waitFor(() => expect(borrowSignal).toBeDefined());
      benchManager.teardownBench("test-project", 1, true);
      await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

      expect(borrowSignal?.aborted).toBe(true);
      const calls = gitCalls();
      // The store lookup carries the signal too.
      const lookup = vi
        .mocked(execModule.runCommand)
        .mock.calls.find((c) => c[1][0] === "rev-parse" && c[2] === mainSub);
      expect(lookup?.slice(3)).toEqual([...ABORTABLE]);
      expect(calls.filter((c) => c.args.includes("--reference"))).toHaveLength(1);
      expect(
        calls.some((c) => c.args.includes("--recursive") && !c.args.includes("--remote")),
      ).toBe(false);
      expect(stateService.addBench).not.toHaveBeenCalled();
    });
  });

  it("sets error status when workspace creation fails", async () => {
    setupCreateBenchMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 1,
      stdout: "",
      stderr: "git error",
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("error");
    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  describe("whenWorkspaceProvisioned", () => {
    it("does not resolve until `git worktree add` has run", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      let releaseWorktreeAdd!: () => void;
      const worktreeAddReached = new Promise<void>((resolveReached) => {
        const gate = new Promise<void>((release) => {
          releaseWorktreeAdd = () => release();
        });
        vi.mocked(execModule.runCommand).mockImplementation(async (_cmd, args) => {
          if (Array.isArray(args) && args[0] === "worktree" && args[1] === "add") {
            resolveReached();
            await gate;
          }
          return { code: 0, stdout: "", stderr: "" };
        });
      });

      benchManager.createBench("test-project", "my-branch");
      await worktreeAddReached;

      let resolved = false;
      void benchManager.whenWorkspaceProvisioned("test-project", 1).then(() => {
        resolved = true;
      });
      await oneTurn();
      expect(resolved).toBe(false);

      releaseWorktreeAdd();
      await vi.waitFor(() => expect(resolved).toBe(true));
    });

    it("refuses a start until the workspace exists, and accepts it then (#1922)", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      let releaseWorktreeAdd!: () => void;
      const worktreeAdd = new Promise<void>((release) => {
        releaseWorktreeAdd = release;
      });
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd, args) => {
        if (Array.isArray(args) && args[0] === "worktree" && args[1] === "add") await worktreeAdd;
        return { code: 0, stdout: "", stderr: "" };
      });

      const bench = benchManager.createBench("test-project", "my-branch");
      const steps = structuredClone(bench.provisioningSteps.map((step) => step.id));

      expect(() => benchManager.startAllComponents("test-project", 1)).toThrow(
        expect.objectContaining({ code: "INVALID_STATE" }),
      );
      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        { code: "INVALID_STATE" },
      );
      // The refused starts leave the setup of the bench as it was.
      expect(bench.status).toBe("preparing");
      expect(bench.provisioningSteps.map((step) => step.id)).toEqual(steps);

      releaseWorktreeAdd();
      await benchManager.whenWorkspaceProvisioned("test-project", 1);
      await benchManager.startComponent("test-project", 1, "backend");
      expect(bench.components.backend.status).toBe("running");
    });

    it("resolves once provisioning fails, not just once it succeeds", async () => {
      setupCreateBenchMocks();
      vi.mocked(execModule.runCommand).mockResolvedValue({
        code: 1,
        stdout: "",
        stderr: "git error",
      });

      benchManager.createBench("test-project");

      await benchManager.whenWorkspaceProvisioned("test-project", 1);
      expect(benchManager.getBench("test-project", 1)?.status).toBe("error");
    });

    it("resolves immediately for a bench it has no entry for (e.g. hydrated from persisted state)", async () => {
      const config = makeConfig();
      const project = makeProject({ config });
      vi.mocked(stateService.loadState).mockReturnValue({ benches: [makePersistedBench()] });
      vi.mocked(projectRegistry.getProject).mockReturnValue(project);

      benchManager.initialize();

      // Must not hang: there is nothing to await for a bench this map never
      // tracked (already provisioned in a prior process).
      await expect(
        benchManager.whenWorkspaceProvisioned("test-project", 1),
      ).resolves.toBeUndefined();
    });
  });

  it("cleans up workspace on failure when path exists", async () => {
    expectConsole("warn", "Pre-flight worktree remove failed for bench 1");
    expectConsole("warn", "Failed-provisioning worktree remove failed for bench 1");
    setupCreateBenchMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 1,
      stdout: "",
      stderr: "fail",
    });
    vi.mocked(fs.existsSync).mockReturnValue(true);

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const cleanupCall = calls.find((c) => c[1][0] === "worktree" && c[1][1] === "remove");
    if (!cleanupCall) throw new Error("expected cleanup call");
    expect(cleanupCall[1]).toEqual([
      "worktree",
      "remove",
      "--force",
      "/home/.roubo/workspaces/test-project/bench-1",
    ]);
  });

  it("cleans up stale worktree directory before creation when path already exists", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    // Only the pre-flight checks (the gate, then the removal's own check) see the
    // directory; later calls (e.g. error-cleanup path) use the default false from
    // setupCreateBenchMocks.
    vi.mocked(fs.existsSync).mockReturnValueOnce(true).mockReturnValueOnce(true);

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    // Pre-flight cleanup looks the path up in git's registry first (no prune:
    // prune is project-wide and can race against concurrent bench creation).
    // Unregistered here, so the stale directory is removed directly.
    expect(calls[0]).toEqual(["git", ["worktree", "list", "--porcelain"], "/repos/test-project"]);
    expect(calls.some((c) => c[1][0] === "worktree" && c[1][1] === "remove")).toBe(false);
    expect(fs.rmSync).toHaveBeenCalledWith("/home/.roubo/workspaces/test-project/bench-1", {
      recursive: true,
      force: true,
    });
    // Bench should end up idle after cleanup (worktree-only create)
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.status).toBe("idle");
  });

  it("pre-flight removes a locked stale worktree with a second --force (#1433)", async () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    vi.mocked(fs.existsSync).mockReturnValueOnce(true);
    // A killed `worktree add` leaves the worktree locked, which one --force refuses.
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({
        code: 0,
        stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
        stderr: "",
      })
      .mockResolvedValueOnce({
        code: 128,
        stdout: "",
        stderr: "fatal: cannot remove a locked working tree",
      });

    benchManager.createBench("test-project");
    await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", "--force", "/home/.roubo/workspaces/test-project/bench-1"],
      "/repos/test-project",
    );
    expect(fs.rmSync).not.toHaveBeenCalled();
  });

  it("pre-flight removes the admin dir by hand when git refuses both removes (#1433)", async () => {
    expectConsole("warn", "Pre-flight worktree remove failed");
    setupCreateBenchMocks();
    setupProcessMocks();
    // The workspace, the admin dir that it names, and the workspace again.
    vi.mocked(fs.existsSync)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true);
    // The worktree's .git file names its admin dir, whose gitdir records it back.
    const files: Record<string, string> = {
      "/home/.roubo/workspaces/test-project/bench-1/.git":
        "gitdir: /repos/test-project/.git/worktrees/bench-1\n",
      "/repos/test-project/.git/worktrees/bench-1/gitdir":
        "/home/.roubo/workspaces/test-project/bench-1/.git\n",
    };
    vi.mocked(fs.readFileSync).mockImplementation((p) => {
      const content = files[String(p)];
      if (content === undefined) throw new Error("ENOENT");
      return content;
    });
    vi.mocked(fs.readdirSync).mockReturnValue(["bench-1"] as never);
    const refused = {
      code: 128,
      stdout: "",
      stderr: "error: failed to delete '.git/worktrees/bench-1': Permission denied",
    };
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({
        code: 0,
        stdout: "worktree /home/.roubo/workspaces/test-project/bench-1\n",
        stderr: "",
      })
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce({ code: 0, stdout: "/repos/test-project/.git\n", stderr: "" });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    // Neither the admin dir nor the directory is left behind.
    expect(fs.rmSync).toHaveBeenCalledWith("/repos/test-project/.git/worktrees/bench-1", {
      recursive: true,
      force: true,
    });
    expect(fs.rmSync).toHaveBeenCalledWith("/home/.roubo/workspaces/test-project/bench-1", {
      recursive: true,
      force: true,
    });
    // Bench should end up idle despite the failed remove (worktree-only create)
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.status).toBe("idle");
  });

  it("continues after submodule failure with error phase", async () => {
    expectConsole("warn", "Submodule init warning");
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        },
      }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({ code: 0, stdout: "", stderr: "" }) // worktree add
      .mockResolvedValueOnce({ code: 0, stdout: "abc1234567890\n", stderr: "" }) // rev-parse HEAD
      .mockResolvedValueOnce({
        code: 1,
        stdout: "",
        stderr: "submodule error",
      }); // submodule update

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done"); // worktree
    expect(bench.provisioningSteps[0].phases).toContainEqual({
      label: "Initializing submodules",
      status: "error",
    });
    // Submodule init error is non-fatal: bench still reaches idle (worktree-only create)
    expect(bench.status).toBe("idle");
  });

  describe("submodule validation", () => {
    it("raises fatal provisioning error when .gitmodules file does not exist", async () => {
      const config = makeConfig({
        layout: { type: "meta-repo", submodules: { api: "services/api" } },
      });
      setupCreateBenchMocks({
        project: makeProject({
          config,
          settings: {
            worktreeSource: { branchFromDefault: false, pullLatest: false },
          },
        }),
      });
      // existsSync returns false (default from setupCreateBenchMocks): .gitmodules absent

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      expect(stateService.addBench).not.toHaveBeenCalled();
    });

    it("raises fatal provisioning error when declared submodule missing from .gitmodules", async () => {
      const config = makeConfig({
        layout: { type: "meta-repo", submodules: { api: "services/api" } },
      });
      setupCreateBenchMocks({
        project: makeProject({
          config,
          settings: {
            worktreeSource: { branchFromDefault: false, pullLatest: false },
          },
        }),
      });
      // .gitmodules exists but contains no matching entry for "api"
      vi.mocked(fs.existsSync).mockImplementation(
        (p: unknown) => typeof p === "string" && p.endsWith(".gitmodules"),
      );
      vi.mocked(fs.promises.readFile).mockResolvedValue("[submodule]");
      vi.mocked(gitHelpers.parseGitmodulesWithBranch).mockReturnValue({
        other: { path: "other/path" },
      });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      expect(stateService.addBench).not.toHaveBeenCalled();
    });

    it("raises fatal provisioning error when submodule path in .gitmodules mismatches roubo.yaml", async () => {
      const config = makeConfig({
        layout: { type: "meta-repo", submodules: { api: "services/api" } },
      });
      setupCreateBenchMocks({
        project: makeProject({
          config,
          settings: {
            worktreeSource: { branchFromDefault: false, pullLatest: false },
          },
        }),
      });
      vi.mocked(fs.existsSync).mockImplementation(
        (p: unknown) => typeof p === "string" && p.endsWith(".gitmodules"),
      );
      vi.mocked(fs.promises.readFile).mockResolvedValue("[submodule]");
      // "api" is present but has a different path than declared in roubo.yaml
      vi.mocked(gitHelpers.parseGitmodulesWithBranch).mockReturnValue({
        api: { path: "vendor/api" },
      });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      expect(stateService.addBench).not.toHaveBeenCalled();
    });
  });

  it("emits only the workspace step at create time even when components define setup", () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "apps/web",
          setup: "npm ci",
        },
      },
      ports: { frontend: { base: 3000 } },
    });
    setupCreateBenchMocks({
      project: makeProject({
        config,
        settings: {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        },
      }),
    });
    setupProcessMocks();
    vi.mocked(portAllocator.allocatePorts).mockReturnValue({ frontend: 3001 });

    const bench = benchManager.createBench("test-project");

    expect(bench.provisioningSteps).toHaveLength(1);
    expect(bench.provisioningSteps[0].id).toBe("workspace");
  });

  describe("permission injection during provisioning", () => {
    it("calls injectPermissions with workspace path and project permissions after bench is persisted", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();
      vi.mocked(stateService.getProjectPermissions).mockReturnValue({
        allow: ["Bash(*)", "Read(*)"],
        deny: [],
      });

      benchManager.createBench("test-project", "my-branch");

      await vi.waitFor(() => {
        expect(stateService.addBench).toHaveBeenCalled();
      });

      expect(vi.mocked(claudeSettingsLocal.injectPermissions)).toHaveBeenCalledWith(
        "/home/.roubo/workspaces/test-project/bench-1",
        {
          allow: ["Bash(*)", "Read(*)"],
          deny: [],
        },
      );
    });

    // AP-TC-081: a state file written before the guard existed, or edited by
    // hand, must not seed an escaping rule into a newly created bench.
    it("filters a path-escaping stored rule before injecting into a new bench", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();
      vi.mocked(stateService.getProjectPermissions).mockReturnValue({
        allow: ["Bash(*)", "Read(../../../../etc/**)"],
        deny: [],
        ask: ["Edit(/var/log/**)"],
      });

      benchManager.createBench("test-project", "my-branch");

      await vi.waitFor(() => {
        expect(stateService.addBench).toHaveBeenCalled();
      });

      expect(vi.mocked(claudeSettingsLocal.injectPermissions)).toHaveBeenCalledWith(
        "/home/.roubo/workspaces/test-project/bench-1",
        { allow: ["Bash(*)"], deny: [], ask: [] },
      );
    });

    it("calls injectPermissions with empty allow/deny when project has no permissions", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();
      vi.mocked(stateService.getProjectPermissions).mockReturnValue({
        allow: [],
        deny: [],
      });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        expect(stateService.addBench).toHaveBeenCalled();
      });

      expect(vi.mocked(claudeSettingsLocal.injectPermissions)).toHaveBeenCalledWith(
        "/home/.roubo/workspaces/test-project/bench-1",
        {
          allow: [],
          deny: [],
        },
      );
    });

    it("continues provisioning and logs a warning when injectPermissions throws", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();
      vi.mocked(stateService.getProjectPermissions).mockReturnValue({
        allow: ["Bash(*)"],
        deny: [],
      });
      vi.mocked(claudeSettingsLocal.injectPermissions).mockImplementationOnce(() => {
        throw new Error("ENOSPC");
      });
      expectConsole("warn", "Failed to inject permissions for bench 1: Error: ENOSPC");

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("idle");
      });
    });
  });

  describe("provisioning notifications", () => {
    it("does not emit bench-ready when worktree-only create succeeds (deferred to Start)", async () => {
      setupCreateBenchMocks();
      setupProcessMocks();

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        expect(stateService.addBench).toHaveBeenCalled();
      });

      const calls = vi.mocked(notificationService.createNotification).mock.calls;
      expect(calls.find((c) => c[1] === "bench-ready")).toBeUndefined();
    });

    it("emits bench-error notification when provisioning fails", async () => {
      setupCreateBenchMocks();
      vi.mocked(execModule.runCommand).mockResolvedValue({
        code: 1,
        stdout: "",
        stderr: "git error",
      });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        expect(vi.mocked(notificationService.createNotification)).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1, projectId: "test-project" }),
          "bench-error",
        );
      });
    });

    it("does not emit a notification when startAllComponents runs (non-provisioning)", async () => {
      setupExistingBench();
      setupProcessMocks();

      benchManager.startAllComponents("test-project", 1);

      await vi.waitFor(() => {
        expect(processManager.startProcess).toHaveBeenCalled();
      });

      expect(vi.mocked(notificationService.createNotification)).not.toHaveBeenCalled();
    });
  });

  describe("autoStartComponents global setting", () => {
    afterEach(() => {
      // Restore the default loadSettings mock so autoStartComponents=true does
      // not leak into later tests. vi.clearAllMocks in the global beforeEach
      // only clears call data, not mockReturnValue.
      vi.mocked(stateService.loadSettings).mockReturnValue({
        theme: "dark",
        benches: {
          enforceIssueDependencies: false,
          autoStartComponents: false,
        },
      });
    });

    function autoStartConfig() {
      return makeConfig({
        components: {
          backend: {
            type: "process",
            command: "node server.js",
            setup: "npm install",
          },
        },
        ports: { backend: { base: 5000 } },
        benches: { max: 5, setup: "npm ci" },
      });
    }

    function withAutoStart(value: boolean) {
      vi.mocked(stateService.loadSettings).mockReturnValue({
        theme: "dark",
        benches: {
          enforceIssueDependencies: false,
          autoStartComponents: value,
        },
      });
    }

    it("runs bench setup at init but not component setup or launch when setting is off (default)", async () => {
      // The bench-level setup command (`benches.setup`, e.g. `npm ci`) must run
      // once when a bench is first initialised even when components do not
      // auto-start (#995); component setup and launch stay deferred to Start.
      withAutoStart(false);
      setupCreateBenchMocks({
        project: makeProject({
          config: autoStartConfig(),
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("idle");
        const benchSetupCalls = vi.mocked(execModule.runCommand).mock.calls;
        expect(
          benchSetupCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS && c[1]?.[1] === "npm ci"),
        ).toBe(true);
      });

      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      // Bench setup ran once at init...
      const runCommandCalls = vi.mocked(execModule.runCommand).mock.calls;
      expect(
        runCommandCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS && c[1]?.[1] === "npm ci"),
      ).toBe(true);
      expect(
        bench.provisioningSteps.some((s) => s.id === "bench-setup" && s.status === "done"),
      ).toBe(true);
      // ...but component setup and launch did not (deferred to Start).
      expect(bench.components.backend.setupComplete).toBe(false);
      expect(processManager.startProcess).not.toHaveBeenCalled();
      const runProcessCalls = vi.mocked(processManager.runProcess).mock.calls;
      expect(runProcessCalls.some((c) => c[1] === "npm" && c[2]?.[0] === "install")).toBe(false);
      // workspace + bench-setup only; no component provisioning step.
      expect(bench.provisioningSteps).toHaveLength(2);
      expect(bench.provisioningSteps.some((s) => s.id.startsWith("component:"))).toBe(false);
    });

    it("returns early at init when no setup command and components do not auto-start", async () => {
      // No `benches.setup` and auto-start off: there is nothing to provision at
      // init, so the bench settles idle with only the workspace step and no
      // bench-setup command runs.
      withAutoStart(false);
      setupCreateBenchMocks({
        project: makeProject({
          config: makeConfig({
            components: {
              backend: { type: "process", command: "node server.js", setup: "npm install" },
            },
            ports: { backend: { base: 5000 } },
            benches: { max: 5 },
          }),
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("idle");
      });

      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      expect(processManager.startProcess).not.toHaveBeenCalled();
      const runCommandCalls = vi.mocked(execModule.runCommand).mock.calls;
      expect(runCommandCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS)).toBe(false);
      expect(bench.provisioningSteps).toHaveLength(1);
      expect(bench.provisioningSteps.some((s) => s.id === "bench-setup")).toBe(false);
    });

    it("marks the bench in error and notifies when bench setup fails at init", async () => {
      // A failing `benches.setup` command at init (components not auto-starting)
      // must surface as a bench error with the bench-error notification (#995).
      withAutoStart(false);
      setupCreateBenchMocks({
        project: makeProject({
          config: autoStartConfig(),
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });
      // Worktree provisioning git calls succeed; the bench-setup `npm ci` fails.
      // Bench setup is the only call routed through the login shell.
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        if (args?.[0] === LOGIN_SHELL_FLAGS) {
          return { code: 1, stdout: "", stderr: "npm ci failed" };
        }
        return { code: 0, stdout: "", stderr: "" };
      });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      expect(bench.error).toContain("Bench setup failed");
      expect(
        bench.provisioningSteps.some((s) => s.id === "bench-setup" && s.status === "error"),
      ).toBe(true);
      expect(processManager.startProcess).not.toHaveBeenCalled();
      expect(vi.mocked(notificationService.createNotification)).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        "bench-error",
      );
    });

    it("runs full provisioning and ends at active when setting is on", async () => {
      withAutoStart(true);
      setupCreateBenchMocks({
        project: makeProject({
          config: autoStartConfig(),
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });
      vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: true, exitCode: null });
      vi.mocked(processManager.getProcessPid).mockReturnValue(123);

      benchManager.createBench("test-project");

      // Wait for bench to reach "active" AND for both bench-setup ("npm ci") and
      // component-setup ("npm install") commands to have been issued. CI was
      // observed to occasionally see "active" before the for-loop's await
      // boundaries had settled: waiting on the runCommand mock directly is a
      // stronger sync point than just bench.status.
      // bench-setup ("npm ci") still runs via runCommand; component-setup
      // ("npm install") now runs through the engine's process-manager (#663).
      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("active");
        const benchSetupCalls = vi.mocked(execModule.runCommand).mock.calls;
        expect(
          benchSetupCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS && c[1]?.[1] === "npm ci"),
        ).toBe(true);
        const setupCalls = vi.mocked(processManager.runProcess).mock.calls;
        expect(setupCalls.some((c) => c[1] === "npm" && c[2]?.[0] === "install")).toBe(true);
      });

      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      expect(bench.components.backend.setupComplete).toBe(true);
      expect(processManager.startProcess).toHaveBeenCalled();
      const runCommandCalls = vi.mocked(execModule.runCommand).mock.calls;
      expect(
        runCommandCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS && c[1]?.[1] === "npm ci"),
      ).toBe(true);
      const runProcessCalls = vi.mocked(processManager.runProcess).mock.calls;
      expect(runProcessCalls.some((c) => c[1] === "npm" && c[2]?.[0] === "install")).toBe(true);
      expect(bench.provisioningSteps.length).toBeGreaterThan(1);
      expect(bench.provisioningSteps.some((s) => s.id.startsWith("component:"))).toBe(true);
    });

    it("does not chain into component startup when bench is torn down during worktree provisioning", async () => {
      withAutoStart(true);
      setupCreateBenchMocks({
        project: makeProject({
          config: autoStartConfig(),
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });
      // Make the very first runCommand hang so worktree provisioning sits on
      // its first await while we trigger teardown from the test.
      vi.mocked(execModule.runCommand).mockImplementation(() => new Promise(() => {}));

      benchManager.createBench("test-project");

      // Reset runCommand so teardown's git cleanup calls can complete.
      vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
      benchManager.teardownBench("test-project", 1);

      // Flush microtasks so runCreateBenchBackground sees the "clearing" status
      // and bails before chaining into runComponentsInOrder.
      await oneTurn();

      expect(processManager.startProcess).not.toHaveBeenCalled();
      const runCommandCalls = vi.mocked(execModule.runCommand).mock.calls;
      // The component-setup ("npm install") and bench-setup ("npm ci") commands
      // must not have run, even though autoStartComponents is on, because
      // teardown took precedence. Bench setup goes through the login shell, so
      // the absence of any login-shell call is what proves it never ran.
      expect(runCommandCalls.some((c) => c[1]?.[1] === "npm install")).toBe(false);
      expect(runCommandCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS)).toBe(false);
    });

    it("does not run component setup when worktree provisioning fails, even if setting is on", async () => {
      withAutoStart(true);
      setupCreateBenchMocks({
        project: makeProject({
          config: autoStartConfig(),
          settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
        }),
      });
      setupProcessMocks();
      vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5000 });
      vi.mocked(execModule.runCommand).mockResolvedValue({
        code: 1,
        stdout: "",
        stderr: "git error",
      });

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      expect(processManager.startProcess).not.toHaveBeenCalled();
      const runCommandCalls = vi.mocked(execModule.runCommand).mock.calls;
      expect(runCommandCalls.some((c) => c[1]?.[0] === LOGIN_SHELL_FLAGS)).toBe(false);
    });
  });
});

describe("createBench global cap", () => {
  // Test-case ids here belong to the `global-bench-limit` spec, whose frozen
  // `id_code` is `GBL` (#1143). Always tag titles with
  // the coded `GBL-` prefix: product-dev:verify's suite mapper matches ids by
  // lowercase-alphanumeric containment, so a bare id whose preceding word ends in
  // another spec's id_code (the "ap" of "cap" spells AP-) manufactures that prefix
  // and gets read as that spec's case. See #1099.

  // Seeds `count` benches into the in-memory Map via initialize() (synchronous, no
  // background provisioning), under a project whose per-Project cap is high enough
  // not to interfere with the global-cap assertions.
  function seed(count: number, opts?: { max?: number }) {
    const project = setupCreateBenchMocks({
      project: makeProject({
        config: makeConfig({ benches: { max: opts?.max ?? 200 } }),
        settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
      }),
    });
    setupProcessMocks();
    setupDockerServiceMocks();
    vi.mocked(stateService.getWorkspacePath).mockImplementation(
      (_appName: string, benchNum: number) =>
        `/home/.roubo/workspaces/test-project/bench-${benchNum}`,
    );
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: Array.from({ length: count }, (_unused, i) =>
        makePersistedBench({
          id: i + 1,
          projectId: "test-project",
          branch: `bench-${i + 1}`,
          workspacePath: `/home/.roubo/workspaces/test-project/bench-${i + 1}`,
        }),
      ),
    });
    benchManager.initialize();
    return project;
  }

  it("creates a bench when the global count is below the cap (GBL-TC-006)", () => {
    seed(2);
    setCap(5);

    const bench = benchManager.createBench("test-project");

    expect(bench.status).toBe("preparing");
    expect(benchManager.getBenches()).toHaveLength(3);
  });

  it("rejects with GLOBAL_CAP_REACHED when the count equals the cap (GBL-TC-007)", () => {
    seed(3);
    setCap(3);

    let thrown: any;
    try {
      benchManager.createBench("test-project");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");
    expect(thrown.message).toMatch(/3 of 3/);
    // No leaked reservation.
    expect(benchManager.getBenches()).toHaveLength(3);
  });

  it("rejects when the cap is lowered exactly to the current count (GBL-TC-029)", () => {
    seed(5);
    setCap(5);

    let thrown: any;
    try {
      benchManager.createBench("test-project");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");
    expect(benchManager.getBenches()).toHaveLength(5);
  });

  it("counts error-state benches toward the cap (GBL-TC-017)", () => {
    seed(2);
    setCap(2);
    // Force one seeded bench into the error state; it must still count.
    const errored = benchManager.getBench("test-project", 1);
    expect(errored).toBeDefined();
    if (errored) errored.status = "error";

    let thrown: any;
    try {
      benchManager.createBench("test-project");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");
  });

  it("does not enforce a cap when maxGlobal is absent, regardless of count (GBL-TC-018)", () => {
    seed(50);
    setCap(undefined);

    const bench = benchManager.createBench("test-project");

    expect(bench.status).toBe("preparing");
    expect(benchManager.getBenches()).toHaveLength(51);
  });

  it("reserves the slot synchronously so a parallel create sees the cap (GBL-TC-008)", () => {
    seed(3);
    setCap(4);

    const first = benchManager.createBench("test-project");
    expect(first.status).toBe("preparing");
    expect(benchManager.getBenches()).toHaveLength(4);

    let thrown: any;
    try {
      benchManager.createBench("test-project");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");
    expect(benchManager.getBenches()).toHaveLength(4);
  });

  it("yields exactly one success and one rejection at the boundary (GBL-TC-032/GBL-TC-023)", async () => {
    seed(3);
    setCap(4);

    const results = await Promise.allSettled([
      Promise.resolve().then(() => benchManager.createBench("test-project")),
      Promise.resolve().then(() => benchManager.createBench("test-project")),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.code).toBe("GLOBAL_CAP_REACHED");
    expect(benchManager.getBenches()).toHaveLength(4);
  });

  it("never blocks clearing, and a cleared slot can be re-created (GBL-TC-009)", async () => {
    seed(3);
    setCap(3);

    // At cap: create is blocked.
    expect(() => benchManager.createBench("test-project")).toThrow();

    // Clearing is never gated by the cap.
    const clearing = benchManager.teardownBench("test-project", 1);
    expect(clearing.status).toBe("clearing");
    await oneTurn();
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    expect(benchManager.getBenches()).toHaveLength(2);

    // Slot freed: create now succeeds.
    const bench = benchManager.createBench("test-project");
    expect(bench.status).toBe("preparing");
    expect(benchManager.getBenches()).toHaveLength(3);
  });

  it("fails open and warns exactly once when settings.json is corrupt (GBL-TC-016)", () => {
    const warned = expectConsole(
      "warn",
      "settings.json unreadable; using the global bench limit of the last good settings",
    );
    setupCreateBenchMocks();
    setupProcessMocks();
    setupDockerServiceMocks();
    // throwOnCorrupt path throws; the no-arg background read still returns defaults.
    vi.mocked(stateService.loadSettings).mockImplementation(
      (opts?: { throwOnCorrupt?: boolean }) => {
        if (opts?.throwOnCorrupt) {
          throw new SyntaxError("Unexpected token in JSON");
        }
        return {
          theme: "dark",
          benches: {
            enforceIssueDependencies: false,
            autoStartComponents: false,
          },
        } as any;
      },
    );

    const first = benchManager.createBench("test-project");
    expect(first.status).toBe("preparing");
    expect(warned).toHaveLength(1);

    // Second create in the same process must not warn again.
    benchManager.createBench("test-project");
    expect(warned).toHaveLength(1);
  });

  it("HR-TC-034 keeps the cap of the last good settings when settings.json no longer parses", () => {
    expectConsole(
      "warn",
      "settings.json unreadable; using the global bench limit of the last good settings",
    );
    seed(2);
    // settings.json held benches.maxGlobal 2, then was hand-edited to '{': the
    // throwing read fails, and the fail-open read serves the last good settings.
    vi.mocked(stateService.loadSettings).mockImplementation(
      (opts?: { throwOnCorrupt?: boolean }) => {
        if (opts?.throwOnCorrupt) {
          throw new SyntaxError("Expected property name or '}' in JSON at position 1");
        }
        return {
          theme: "dark",
          benches: {
            enforceIssueDependencies: false,
            autoStartComponents: false,
            maxGlobal: 2,
          },
        } as any;
      },
    );

    let thrown: any;
    try {
      benchManager.createBench("test-project");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");
    expect(benchManager.getBenches()).toHaveLength(2);
  });

  it("treats a missing settings.json as unlimited and does not warn (GBL-TC-030)", () => {
    setupCreateBenchMocks();
    setupProcessMocks();
    setupDockerServiceMocks();
    // A missing file never throws (absence is not corruption); loadSettings returns
    // defaults with no maxGlobal.
    setCap(undefined);

    const bench = benchManager.createBench("test-project");
    expect(bench.status).toBe("preparing");
    expect(unexpectedConsole()).toEqual([]);
  });

  it("reads the cap via a single loadSettings call and no extra fs reads (GBL-TC-019)", () => {
    seed(1);
    setCap(5);
    vi.mocked(stateService.loadSettings).mockClear();
    vi.mocked(fs.readFileSync).mockClear();

    benchManager.createBench("test-project");

    const capReads = vi
      .mocked(stateService.loadSettings)
      .mock.calls.filter((args) => args[0]?.throwOnCorrupt === true);
    expect(capReads).toHaveLength(1);
    expect(fs.readFileSync).not.toHaveBeenCalled();
  });

  it("lets the per-Project cap take precedence when tighter than the global cap (GBL-TC-025)", () => {
    const projA = makeProject({
      id: "proj-a",
      config: makeConfig({ benches: { max: 2 } }),
      settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
    });
    const projB = makeProject({
      id: "proj-b",
      config: makeConfig({ benches: { max: 5 } }),
      settings: { worktreeSource: { branchFromDefault: false, pullLatest: false } },
    });
    setupCreateBenchMocks();
    setupProcessMocks();
    setupDockerServiceMocks();
    vi.mocked(projectRegistry.getProject).mockImplementation((id: string) =>
      id === "proj-a" ? projA : id === "proj-b" ? projB : (undefined as any),
    );
    vi.mocked(stateService.getWorkspacePath).mockImplementation(
      (appName: string, benchNum: number) => `/home/.roubo/workspaces/${appName}/bench-${benchNum}`,
    );
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [
        makePersistedBench({
          id: 1,
          projectId: "proj-a",
          workspacePath: "/home/.roubo/workspaces/test-project/bench-1",
        }),
        makePersistedBench({
          id: 2,
          projectId: "proj-a",
          workspacePath: "/home/.roubo/workspaces/test-project/bench-2",
        }),
      ],
    });
    benchManager.initialize();
    setCap(10);

    // proj-a is at its per-Project cap of 2: the per-Project error wins, not the global one.
    let thrown: any;
    try {
      benchManager.createBench("proj-a");
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.code).toBe("NO_BENCHES");
    expect(benchManager.getBenches()).toHaveLength(2);

    // proj-b still has global headroom.
    const bench = benchManager.createBench("proj-b");
    expect(bench.status).toBe("preparing");
    expect(benchManager.getBenches()).toHaveLength(3);
  });

  it.each([1, 2, 3, 5, 10, 100])(
    "never exceeds the cap at the boundary for cap=%i (GBL-TC-036)",
    (cap) => {
      seed(cap - 1);
      setCap(cap);

      // One create fills the last slot exactly.
      const bench = benchManager.createBench("test-project");
      expect(bench.status).toBe("preparing");
      expect(benchManager.getBenches()).toHaveLength(cap);

      // Every further create at size >= cap is rejected; size never exceeds cap.
      let thrown: any;
      try {
        benchManager.createBench("test-project");
      } catch (err) {
        thrown = err;
      }
      expect(thrown?.code).toBe("GLOBAL_CAP_REACHED");
      expect(benchManager.getBenches()).toHaveLength(cap);
    },
  );

  it("does not leak Map entries across many create+clear cycles at the boundary (GBL-TC-037)", async () => {
    seed(5);
    setCap(5);

    for (let i = 0; i < 100; i++) {
      benchManager.teardownBench("test-project", 1);
      await oneTurn();
      const bench = benchManager.createBench("test-project");
      expect(bench.status).toBe("preparing");
      await oneTurn();
    }

    const all = benchManager.getBenches();
    expect(all).toHaveLength(5);
    expect(all.some((b) => b.status === "error")).toBe(false);
  });
});
