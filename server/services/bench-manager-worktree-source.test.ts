import { describe, it, expect, vi } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  execModule,
  terminalService,
  claudeSettingsLocal,
  gitHelpers,
  fs,
  ABORTABLE,
  setupCreateBenchMocks,
  setupProcessMocks,
  setupMetaRepoGitmodulesMocks,
  gitlinks,
  setupExistingBench,
  processManager,
} from "../test/bench-manager.js";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { DEFAULT_BRANCH_RESOLUTION_ERROR } from "./git-helpers.js";
import type { RunCommandResult } from "./exec.js";
import { RESOLVE_DEFAULT_BRANCH_PHASE } from "./bench-manager.js";
import { thrownBy } from "../test/thrown.js";
import { oneTurn } from "../test/waits.js";
import { expectConsole } from "../../shared/test/console.js";

useBenchManager();

describe("background provisioning: worktreeSource R3 combinations", () => {
  const SETTINGS_R1_OFF_R2_OFF = {
    worktreeSource: { branchFromDefault: false, pullLatest: false },
  };
  const SETTINGS_R1_ON_R2_OFF = {
    worktreeSource: { branchFromDefault: true, pullLatest: false },
  };
  const SETTINGS_R1_OFF_R2_ON = {
    worktreeSource: { branchFromDefault: false, pullLatest: true },
  };
  const SETTINGS_R1_ON_R2_ON = {
    worktreeSource: { branchFromDefault: true, pullLatest: true },
  };

  it("R1=off R2=off: branches from current HEAD with no fetch/ff sub-phases", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_OFF_R2_OFF }),
    });
    setupProcessMocks();

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done");
    // No sub-phases at all when both R1 and R2 are off
    const phases = bench.provisioningSteps[0].phases;
    expect(phases).toBeFalsy();

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const fetchCall = calls.find((c) => Array.isArray(c[1]) && c[1][0] === "fetch");
    const mergeCall = calls.find((c) => Array.isArray(c[1]) && c[1][0] === "merge");
    expect(fetchCall).toBeUndefined();
    expect(mergeCall).toBeUndefined();

    // Worktree add must NOT pass a base branch arg
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toEqual([
      "git",
      ["worktree", "add", "/home/.roubo/workspaces/test-project/bench-1", "-b", "bench-1"],
      "/repos/test-project",
      ...ABORTABLE,
    ]);
  });

  it("R1=on R2=off: branches from resolved default with no fetch/ff sub-phases", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_OFF }),
    });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (
        Array.isArray(args) &&
        args[0] === "symbolic-ref" &&
        args[1] === "refs/remotes/origin/HEAD"
      ) {
        return Promise.resolve({
          code: 0,
          stdout: "refs/remotes/origin/main\n",
          stderr: "",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done");

    // "Resolving default branch" sub-phase is present and done; no fetch/ff phases
    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");
    expect(phases).toContainEqual({
      label: RESOLVE_DEFAULT_BRANCH_PHASE,
      status: "done",
    });
    const fetchPhase = phases.find((p) => p.label.startsWith("Fetching"));
    expect(fetchPhase).toBeUndefined();

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const fetchCall = calls.find((c) => Array.isArray(c[1]) && c[1][0] === "fetch");
    const mergeCall = calls.find((c) => Array.isArray(c[1]) && c[1][0] === "merge");
    expect(fetchCall).toBeUndefined();
    expect(mergeCall).toBeUndefined();

    // Worktree add must pass the resolved default branch as the base arg
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toEqual([
      "git",
      ["worktree", "add", "/home/.roubo/workspaces/test-project/bench-1", "-b", "bench-1", "main"],
      "/repos/test-project",
      ...ABORTABLE,
    ]);
  });

  it("R1=off R2=on: fetches and fast-forwards current HEAD branch", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_OFF_R2_ON }),
    });
    setupProcessMocks();
    // Ensure no ENOSPC throw leaks in from the "injectPermissions throws" test in another describe.
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    vi.mocked(gitHelpers.resolveHeadBranch).mockResolvedValue("feature/x");

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done");

    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");
    expect(phases).toContainEqual({
      label: "Fetching origin/feature/x",
      status: "done",
    });
    expect(phases).toContainEqual({
      label: "Fast-forwarding feature/x",
      status: "done",
    });
    // Fetch phase comes before ff phase
    const fetchIdx = phases.findIndex((p) => p.label === "Fetching origin/feature/x");
    const ffIdx = phases.findIndex((p) => p.label === "Fast-forwarding feature/x");
    expect(fetchIdx).toBeLessThan(ffIdx);

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const fetchCall = calls.find((c) => Array.isArray(c[1]) && c[1][0] === "fetch");
    expect(fetchCall).toEqual([
      "git",
      ["fetch", "--progress", "origin", "feature/x"],
      "/repos/test-project",
      { GIT_TERMINAL_PROMPT: "0" },
      undefined,
      undefined,
      { signal: expect.any(AbortSignal), idleTimeoutMs: 60_000 },
    ]);
    expect(gitHelpers.fastForwardLocalBranch).toHaveBeenCalledWith(
      "/repos/test-project",
      "feature/x",
    );
  });

  it("R1=on R2=on: fetches and fast-forwards resolved default branch", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }),
    });
    setupProcessMocks();
    // Ensure no ENOSPC throw leaks in from the "injectPermissions throws" test in another describe.
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done");

    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");
    expect(phases).toContainEqual({
      label: RESOLVE_DEFAULT_BRANCH_PHASE,
      status: "done",
    });
    expect(phases).toContainEqual({
      label: "Fetching origin/main",
      status: "done",
    });
    expect(phases).toContainEqual({
      label: "Fast-forwarding main",
      status: "done",
    });
    // Phase order: resolve → fetch → ff
    const resolveIdx = phases.findIndex((p) => p.label === RESOLVE_DEFAULT_BRANCH_PHASE);
    const fetchIdx = phases.findIndex((p) => p.label === "Fetching origin/main");
    const ffIdx = phases.findIndex((p) => p.label === "Fast-forwarding main");
    expect(resolveIdx).toBeLessThan(fetchIdx);
    expect(fetchIdx).toBeLessThan(ffIdx);

    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const fetchCall = calls.find((c) => Array.isArray(c[1]) && c[1][0] === "fetch");
    expect(fetchCall).toEqual([
      "git",
      ["fetch", "--progress", "origin", "main"],
      "/repos/test-project",
      { GIT_TERMINAL_PROMPT: "0" },
      undefined,
      undefined,
      { signal: expect.any(AbortSignal), idleTimeoutMs: 60_000 },
    ]);
    // The local default branch is fast-forwarded, not whatever branch the main
    // checkout is on, and only after the fetch has finished.
    expect(gitHelpers.fastForwardLocalBranch).toHaveBeenCalledWith("/repos/test-project", "main");
    const fetchOrder = vi.mocked(execModule.runCommand).mock.invocationCallOrder[
      calls.findIndex((c) => Array.isArray(c[1]) && c[1][0] === "fetch")
    ];
    expect(
      vi.mocked(gitHelpers.fastForwardLocalBranch).mock.invocationCallOrder[0],
    ).toBeGreaterThan(fetchOrder);
    expect(calls.find((c) => Array.isArray(c[1]) && c[1][0] === "merge")).toBeUndefined();

    // Worktree add must pass the resolved default branch as the base arg
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toEqual([
      "git",
      ["worktree", "add", "/home/.roubo/workspaces/test-project/bench-1", "-b", "bench-1", "main"],
      "/repos/test-project",
      ...ABORTABLE,
    ]);
  });

  it("fetch failure: sets bench error naming the branch, no worktree created", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }),
    });
    vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (Array.isArray(args) && args[0] === "fetch") {
        return Promise.resolve({ code: 1, stdout: "", stderr: "network down" });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("error");
    expect(bench.error).toContain("main");
    expect(bench.error).toContain("network down");

    // Fetch phase is error; ff phase still pending
    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");
    expect(phases).toContainEqual({
      label: "Fetching origin/main",
      status: "error",
    });
    expect(phases).toContainEqual({
      label: "Fast-forwarding main",
      status: "pending",
    });

    // No worktree created and no merge attempted
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toBeUndefined();
    expect(gitHelpers.fastForwardLocalBranch).not.toHaveBeenCalled();

    // workspace was never persisted
    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  it("non-ff merge: sets exact PRD error message naming the branch", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }),
    });
    vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    // The message itself is fastForwardLocalBranch's; provisioning must surface it unchanged.
    vi.mocked(gitHelpers.fastForwardLocalBranch).mockRejectedValueOnce(
      new Error(
        "Could not fast-forward 'main': your local branch has diverged from origin/main. " +
          "Resolve manually in the source repo, or disable 'Pull latest' in project settings.",
      ),
    );

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("error");
    expect(bench.error).toBe(
      "Could not fast-forward 'main': your local branch has diverged from origin/main. " +
        "Resolve manually in the source repo, or disable 'Pull latest' in project settings.",
    );

    // Fetch phase done, ff phase error
    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");
    expect(phases).toContainEqual({
      label: "Fetching origin/main",
      status: "done",
    });
    expect(phases).toContainEqual({
      label: "Fast-forwarding main",
      status: "error",
    });

    // No worktree created
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toBeUndefined();
    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  it("fetch failure before worktree add: no workspace directory created", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }),
    });
    vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (Array.isArray(args) && args[0] === "fetch") {
        return Promise.resolve({
          code: 1,
          stdout: "",
          stderr: "fatal: remote not found",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    // mkdirSync was never called: workspace parent was never created
    expect(vi.mocked(fs.mkdirSync)).not.toHaveBeenCalled();

    // worktree add was never called
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toBeUndefined();
  });

  it("meta-repo + R2=on: fetch/ff phases appear before submodules phase", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({ config, settings: SETTINGS_R1_ON_R2_ON }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });
    vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done");

    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");

    const resolveIdx = phases.findIndex((p) => p.label === RESOLVE_DEFAULT_BRANCH_PHASE);
    const fetchIdx = phases.findIndex((p) => p.label === "Fetching origin/main");
    const ffIdx = phases.findIndex((p) => p.label === "Fast-forwarding main");
    const subIdx = phases.findIndex((p) => p.label === "Initializing submodules");

    expect(resolveIdx).toBeGreaterThanOrEqual(0);
    expect(fetchIdx).toBeGreaterThanOrEqual(0);
    expect(ffIdx).toBeGreaterThanOrEqual(0);
    expect(subIdx).toBeGreaterThanOrEqual(0);

    // Phase order: resolve → fetch → ff → submodules
    expect(resolveIdx).toBeLessThan(fetchIdx);
    expect(fetchIdx).toBeLessThan(ffIdx);
    expect(ffIdx).toBeLessThan(subIdx);
  });

  it("meta-repo + R2=on: runs git submodule update --init --remote --recursive in source repo", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({ config, settings: SETTINGS_R1_ON_R2_ON }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (
        Array.isArray(args) &&
        args[0] === "symbolic-ref" &&
        args[1] === "refs/remotes/origin/HEAD"
      ) {
        return Promise.resolve({
          code: 0,
          stdout: "refs/remotes/origin/main\n",
          stderr: "",
        });
      }
      if (args[0] === "ls-files") return Promise.resolve(gitlinks("path/to/sub1"));
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    // The --remote submodule update runs in the source repo, one submodule at a
    // time with progress on, and is stopped only when it goes quiet (#1438).
    expect(vi.mocked(execModule.runCommand)).toHaveBeenCalledWith(
      "git",
      [
        "submodule",
        "update",
        "--init",
        "--remote",
        "--recursive",
        "--progress",
        "--",
        "path/to/sub1",
      ],
      "/repos/test-project",
      { GIT_TERMINAL_PROMPT: "0" },
      undefined,
      undefined,
      { idleTimeoutMs: 300_000 },
    );

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.provisioningSteps[0].status).toBe("done");

    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");

    // New phase is present and done
    expect(phases).toContainEqual({
      label: "Updating submodules to latest",
      status: "done",
    });

    // Phase ordering: ff < new remote phase < existing in-worktree init
    const ffIdx = phases.findIndex((p) => p.label === "Fast-forwarding main");
    const newRemoteIdx = phases.findIndex((p) => p.label === "Updating submodules to latest");
    const subInitIdx = phases.findIndex((p) => p.label === "Initializing submodules");

    expect(ffIdx).toBeGreaterThanOrEqual(0);
    expect(newRemoteIdx).toBeGreaterThanOrEqual(0);
    expect(subInitIdx).toBeGreaterThanOrEqual(0);
    expect(ffIdx).toBeLessThan(newRemoteIdx);
    expect(newRemoteIdx).toBeLessThan(subInitIdx);

    // Ordering of actual calls: fast-forward before submodule update --remote before worktree add
    const run = vi.mocked(execModule.runCommand).mock;
    const orderOf = (match: (args: string[]) => boolean) => {
      const idx = run.calls.findIndex((c) => Array.isArray(c[1]) && match(c[1]));
      expect(idx).toBeGreaterThanOrEqual(0);
      return run.invocationCallOrder[idx];
    };
    const ffOrder = vi.mocked(gitHelpers.fastForwardLocalBranch).mock.invocationCallOrder[0];
    const subRemoteOrder = orderOf((a) => a.includes("--remote"));
    const worktreeOrder = orderOf((a) => a[0] === "worktree" && a[1] === "add");

    expect(ffOrder).toBeLessThan(subRemoteOrder);
    expect(subRemoteOrder).toBeLessThan(worktreeOrder);
  });

  it("meta-repo + R2=off: skips submodule remote update even for meta-repo", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({ config, settings: SETTINGS_R1_OFF_R2_OFF }),
    });
    setupProcessMocks();
    setupMetaRepoGitmodulesMocks({ sub1: "path/to/sub1" });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const calls = vi.mocked(execModule.runCommand).mock.calls;

    // --remote flag must NOT appear in any call
    const subRemoteCall = calls.find((c) => Array.isArray(c[1]) && c[1].includes("--remote"));
    expect(subRemoteCall).toBeUndefined();

    // The in-worktree submodule init (no --remote) should still run
    const subInitCall = calls.find(
      (c) =>
        Array.isArray(c[1]) &&
        c[1][0] === "submodule" &&
        c[1].includes("--init") &&
        !c[1].includes("--remote"),
    );
    expect(subInitCall).toBeDefined();
  });

  it("non-meta-repo + R2=on: skips submodule remote update", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }),
    });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (
        Array.isArray(args) &&
        args[0] === "symbolic-ref" &&
        args[1] === "refs/remotes/origin/HEAD"
      ) {
        return Promise.resolve({
          code: 0,
          stdout: "refs/remotes/origin/main\n",
          stderr: "",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    // Fetch and ff did run
    expect(vi.mocked(execModule.runCommand)).toHaveBeenCalledWith(
      "git",
      expect.arrayContaining(["fetch"]),
      "/repos/test-project",
      { GIT_TERMINAL_PROMPT: "0" },
      undefined,
      undefined,
      { signal: expect.any(AbortSignal), idleTimeoutMs: 60_000 },
    );

    // --remote flag must NOT appear in any call
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const subRemoteCall = calls.find((c) => Array.isArray(c[1]) && c[1].includes("--remote"));
    expect(subRemoteCall).toBeUndefined();
  });

  it("meta-repo + R2=on: submodule remote update failure is fatal, no worktree created", async () => {
    const config = makeConfig({
      layout: { type: "meta-repo", submodules: { sub1: "path/to/sub1" } },
    });
    setupCreateBenchMocks({
      project: makeProject({ config, settings: SETTINGS_R1_ON_R2_ON }),
    });
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (args[0] === "ls-files") return Promise.resolve(gitlinks("path/to/sub1"));
      if (
        Array.isArray(args) &&
        args[0] === "symbolic-ref" &&
        args[1] === "refs/remotes/origin/HEAD"
      ) {
        return Promise.resolve({
          code: 0,
          stdout: "refs/remotes/origin/main\n",
          stderr: "",
        });
      }
      if (Array.isArray(args) && args.includes("--remote")) {
        return Promise.resolve({
          code: 1,
          stdout: "",
          // A nested submodule's failure names the nested path, which beats the
          // top-level one the update was run for.
          stderr:
            "fatal: Unable to fetch in submodule path 'path/to/sub1/libs/foo'\nfatal: could not fetch",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      const bench = benchManager.getBench("test-project", 1);
      expect(bench?.status).toBe("error");
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");

    // bench.error names the failing submodule and is actionable
    expect(bench.error).toContain("submodule 'path/to/sub1/libs/foo'");
    expect(bench.error).toContain("Pull latest");

    // workspace step is error
    expect(bench.provisioningSteps[0].status).toBe("error");

    const phases = bench.provisioningSteps[0].phases;
    if (!phases) throw new Error("expected phases");

    // New phase is error; fetch/ff are done
    expect(phases).toContainEqual({
      label: "Updating submodules to latest",
      status: "error",
    });
    expect(phases).toContainEqual({
      label: "Fetching origin/main",
      status: "done",
    });
    expect(phases).toContainEqual({
      label: "Fast-forwarding main",
      status: "done",
    });

    // In-worktree init phase never ran: still pending
    expect(phases).toContainEqual({
      label: "Initializing submodules",
      status: "pending",
    });

    // No worktree created and bench never persisted
    const calls = vi.mocked(execModule.runCommand).mock.calls;
    const worktreeCall = calls.find(
      (c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add",
    );
    expect(worktreeCall).toBeUndefined();
    expect(stateService.addBench).not.toHaveBeenCalled();

    // Workspace directory was never created
    expect(vi.mocked(fs.mkdirSync)).not.toHaveBeenCalled();
  });

  describe("main-checkout submodule update stalls (#1438)", () => {
    /**
     * Mocks a resolved `main`, an index whose gitlinks are `indexed`, and the
     * given result for each --remote update, by path.
     */
    function mockRemoteUpdates(
      results: Record<string, RunCommandResult>,
      indexed = ["vendor/big", "libs/small"],
    ) {
      vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
        if (args[0] === "ls-files") return Promise.resolve(gitlinks(...indexed));
        if (args[0] === "symbolic-ref" && args[1] === "refs/remotes/origin/HEAD") {
          return Promise.resolve({ code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" });
        }
        if (args[0] === "submodule" && args.includes("--remote")) {
          const result = results[args[args.length - 1]];
          if (result) return Promise.resolve(result);
        }
        return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      });
    }

    function setupTwoSubmodules() {
      const submodules = { big: "vendor/big", small: "libs/small" };
      setupCreateBenchMocks({
        project: makeProject({
          config: makeConfig({ layout: { type: "meta-repo", submodules } }),
          settings: SETTINGS_R1_ON_R2_ON,
        }),
      });
      setupProcessMocks();
      setupMetaRepoGitmodulesMocks(submodules);
    }

    async function benchError(): Promise<string | undefined> {
      benchManager.createBench("test-project");
      await vi.waitFor(() =>
        expect(benchManager.getBench("test-project", 1)?.status).toBe("error"),
      );
      return benchManager.getBench("test-project", 1)?.error;
    }

    it("updates each submodule on its own, in index order", async () => {
      setupTwoSubmodules();
      mockRemoteUpdates({});

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      const remotePaths = vi
        .mocked(execModule.runCommand)
        .mock.calls.filter((c) => c[1][0] === "submodule" && c[1].includes("--remote"))
        .map((c) => c[1][c[1].length - 1]);
      expect(remotePaths).toEqual(["vendor/big", "libs/small"]);
    });

    it("skips a .gitmodules section with no submodule in the index", async () => {
      // A section left behind for a removed submodule: a bare update ignores
      // it, and naming it as a pathspec would fail the bench.
      setupTwoSubmodules();
      mockRemoteUpdates({}, ["vendor/big"]);

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(stateService.addBench).toHaveBeenCalled());

      const calls = vi.mocked(execModule.runCommand).mock.calls;
      expect(calls.some((c) => c[1].includes("--remote") && c[1].includes("libs/small"))).toBe(
        false,
      );
      expect(calls.some((c) => c[1].includes("--remote") && c[1].includes("vendor/big"))).toBe(
        true,
      );
    });

    it("a clear during one update starts no further update", async () => {
      setupTwoSubmodules();
      vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
      const ok = { code: 0, stdout: "", stderr: "" };
      let releaseFirst: (() => void) | undefined;
      vi.mocked(execModule.runCommand).mockImplementation(async (_cmd: string, args: string[]) => {
        if (args[0] === "ls-files") return gitlinks("vendor/big", "libs/small");
        if (args[0] === "submodule" && args.includes("--remote") && args.includes("vendor/big")) {
          return new Promise((resolve) => (releaseFirst = () => resolve(ok)));
        }
        return ok;
      });

      benchManager.createBench("test-project");
      await vi.waitFor(() => expect(releaseFirst).toBeDefined());
      benchManager.teardownBench("test-project", 1, true);
      releaseFirst?.();
      await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

      const calls = vi.mocked(execModule.runCommand).mock.calls;
      expect(calls.some((c) => c[1].includes("--remote") && c[1].includes("libs/small"))).toBe(
        false,
      );
      expect(calls.some((c) => c[1][0] === "worktree" && c[1][1] === "add")).toBe(false);
    });

    it("a stalled update fails the bench, names the submodule, and stops there", async () => {
      setupTwoSubmodules();
      mockRemoteUpdates({
        "vendor/big": {
          code: 1,
          stdout: "",
          stderr: "Receiving objects:  41%\nProcess produced no output for 300000ms",
          idleTimedOut: true,
        },
      });

      const error = await benchError();

      expect(error).toContain("Submodule 'vendor/big' made no progress for 5 minutes");
      expect(error).toContain("Pull latest");
      const calls = vi.mocked(execModule.runCommand).mock.calls;
      expect(calls.some((c) => c[1].includes("libs/small") && c[1].includes("--remote"))).toBe(
        false,
      );
      expect(calls.some((c) => c[1][0] === "worktree" && c[1][1] === "add")).toBe(false);
    });

    it("a failed update names the submodule and reports git's fatal line", async () => {
      setupTwoSubmodules();
      mockRemoteUpdates({
        "libs/small": {
          code: 128,
          stdout: "",
          // git 2.54's output for a submodule whose remote is missing.
          stderr:
            "Cloning into '/repos/test-project/libs/small'...\n" +
            "fatal: repository 'https://example.test/small.git/' not found\n" +
            "fatal: clone of 'https://example.test/small.git' into submodule path " +
            "'/repos/test-project/libs/small' failed\n" +
            "Failed to clone 'libs/small'. Retry scheduled\n" +
            "Cloning into '/repos/test-project/libs/small'...\n" +
            "fatal: repository 'https://example.test/small.git/' not found\n" +
            "fatal: clone of 'https://example.test/small.git' into submodule path " +
            "'/repos/test-project/libs/small' failed\n" +
            "Failed to clone 'libs/small' a second time, aborting\n",
        },
      });

      const error = await benchError();

      expect(error).toContain("Failed to update submodule 'libs/small' to latest");
      expect(error).toContain("fatal: repository 'https://example.test/small.git/' not found");
      expect(error).not.toContain("Cloning into");
      expect(error).not.toContain("clone of");
    });

    it("a failed pull-latest fetch reports git's fatal line, not its progress", async () => {
      setupCreateBenchMocks({ project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }) });
      setupProcessMocks();
      vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
      vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) =>
        Promise.resolve(
          args[0] === "fetch"
            ? {
                code: 128,
                stdout: "",
                stderr:
                  "remote: Counting objects:  50% (1/2)\rremote: Counting objects: 100% (2/2), done.\n" +
                  "fatal: unable to access 'https://example.test/repo.git/': Could not resolve host\n",
              }
            : { code: 0, stdout: "", stderr: "" },
        ),
      );

      const error = await benchError();

      expect(error).toContain(
        "Failed to fetch 'origin/main': fatal: unable to access 'https://example.test/repo.git/': Could not resolve host.",
      );
      expect(error).not.toContain("Counting objects");
    });

    it("a stalled pull-latest fetch fails the bench and says it stalled", async () => {
      setupCreateBenchMocks({ project: makeProject({ settings: SETTINGS_R1_ON_R2_ON }) });
      setupProcessMocks();
      vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
      vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) =>
        Promise.resolve(
          args[0] === "fetch"
            ? { code: 1, stdout: "", stderr: "", idleTimedOut: true }
            : { code: 0, stdout: "", stderr: "" },
        ),
      );

      const error = await benchError();

      expect(error).toContain("Fetching 'origin/main' made no progress for 60 seconds");
    });
  });

  it("symbolic-ref failure when R1=on: marks sub-phase + workspace step error, no worktree left behind", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_OFF }),
    });
    vi.mocked(gitHelpers.resolveDefaultBranch).mockRejectedValue(
      new Error(DEFAULT_BRANCH_RESOLUTION_ERROR),
    );

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("error");
    });

    const bench2 = benchManager.getBench("test-project", 1);
    if (!bench2) throw new Error("expected bench");
    expect(bench2.provisioningSteps[0].status).toBe("error");
    expect(bench2.error).toBe(DEFAULT_BRANCH_RESOLUTION_ERROR);

    // "Resolving default branch" sub-phase is marked error
    const phases2 = bench2.provisioningSteps[0].phases;
    if (!phases2) throw new Error("expected phases");
    expect(phases2).toContainEqual({
      label: RESOLVE_DEFAULT_BRANCH_PHASE,
      status: "error",
    });

    // No workspace directory created, no worktree add, no persist
    expect(vi.mocked(fs.mkdirSync)).not.toHaveBeenCalled();
    const calls2 = vi.mocked(execModule.runCommand).mock.calls;
    expect(
      calls2.find((c) => Array.isArray(c[1]) && c[1][0] === "worktree" && c[1][1] === "add"),
    ).toBeUndefined();
    expect(stateService.addBench).not.toHaveBeenCalled();
  });

  it("R1=on: sets baseBranch to the resolved default branch and captures baseCommit", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_ON_R2_OFF }),
    });
    setupProcessMocks();
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "abc1234567890\n",
      stderr: "",
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBe("main");
    expect(bench.baseCommit).toBe("abc1234");
  });

  it("captures baseBranch and baseCommit on bench after worktree creation (R1=off R2=off)", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_OFF_R2_OFF }),
    });
    setupProcessMocks();
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    vi.mocked(gitHelpers.resolveHeadBranch).mockResolvedValue("main");
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (Array.isArray(args) && args[0] === "rev-parse" && args[1] === "HEAD") {
        return Promise.resolve({
          code: 0,
          stdout: "abc1234567890\n",
          stderr: "",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBe("main");
    expect(bench.baseCommit).toBe("abc1234");

    expect(stateService.addBench).toHaveBeenCalledWith(
      expect.objectContaining({ baseBranch: "main", baseCommit: "abc1234" }),
    );
  });

  it("R1=off: leaves baseBranch undefined and warns when resolveHeadBranch throws (detached HEAD)", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_OFF_R2_OFF }),
    });
    setupProcessMocks();
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    expectConsole("warn", "Could not resolve base branch for bench 1");
    vi.mocked(gitHelpers.resolveHeadBranch).mockRejectedValue(new Error("HEAD is detached"));

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBeUndefined();
    expect(bench.provisioningSteps[0].status).toBe("done");
  });

  it("leaves baseCommit undefined and warns when rev-parse fails", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_OFF_R2_OFF }),
    });
    setupProcessMocks();
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    vi.mocked(gitHelpers.resolveHeadBranch).mockResolvedValue("main");
    expectConsole("warn", "Could not resolve base commit for bench 1");
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (Array.isArray(args) && args[0] === "rev-parse" && args[1] === "HEAD") {
        return Promise.resolve({
          code: 1,
          stdout: "",
          stderr: "not a git repo",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBe("main");
    expect(bench.baseCommit).toBeUndefined();
    expect(bench.provisioningSteps[0].status).toBe("done");
  });
});

describe("cleanupAndRetryBench", () => {
  it("throws NOT_FOUND for non-existent bench", async () => {
    const err = await thrownBy(() => benchManager.cleanupAndRetryBench("test-project", 99));
    expect((err as { code: string }).code).toBe("NOT_FOUND");
  });

  it("throws INVALID_STATE when bench has no error", async () => {
    setupExistingBench();
    setupProcessMocks();

    const err = await thrownBy(() => benchManager.cleanupAndRetryBench("test-project", 1));
    expect((err as { code: string }).code).toBe("INVALID_STATE");
  });

  it("throws INVALID_STATE for a bench with a blank workspace path (allowlist-rejected)", async () => {
    expectConsole(
      "warn",
      "Bench test-project:1 loaded in error state: unsafe persisted workspace path",
    );
    const config = makeConfig();
    const project = makeProject({ config });
    const unsafe = makePersistedBench({
      id: 1,
      workspacePath: "/home/.roubo/workspaces/test-project/bench-1; rm -rf x",
    });
    vi.mocked(stateService.loadState).mockReturnValue({ benches: [unsafe] });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    // Sanity: the bench loaded errored with a blanked path, so retry must be refused
    // rather than running provisioning against an empty path.
    expect(benchManager.getBench("test-project", 1)?.workspacePath).toBe("");

    const err = await thrownBy(() => benchManager.cleanupAndRetryBench("test-project", 1));
    expect((err as { code: string }).code).toBe("INVALID_STATE");
  });

  it("makes the workspace from the path that the project moved to during the cleanup", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const before = projectRegistry.getProject("test-project");
    if (!before) throw new Error("expected project");
    vi.mocked(execModule.runCommand).mockImplementation((_cmd, args) => {
      if (args[1] === "list") {
        vi.mocked(projectRegistry.getProject).mockReturnValue({
          ...before,
          repoPath: "/repos/new",
        });
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "Setup failed";

    await benchManager.cleanupAndRetryBench("test-project", 1);

    await vi.waitFor(() => {
      const add = vi
        .mocked(execModule.runCommand)
        .mock.calls.find(([, args]) => args[0] === "worktree" && args[1] === "add");
      expect(add?.[2]).toBe("/repos/new");
    });
  });

  it("cleans up resources and re-provisions an error bench", async () => {
    setupExistingBench();
    setupProcessMocks();
    const workspacePath = "/home/.roubo/workspaces/test-project/bench-1";
    // First call returns the workspace in the listing (registered worktree); subsequent calls succeed.
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({
        code: 0,
        stdout: `worktree ${workspacePath}\nHEAD abc123\nbranch refs/heads/bench-1\n`,
        stderr: "",
      })
      .mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    vi.mocked(fs.existsSync).mockReturnValue(false);

    // Force bench into error state
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "Failed to create workspace: directory already exists";
    bench.provisioningSteps = [
      {
        id: "workspace",
        label: "Creating workspace",
        status: "error",
        error: "directory already exists",
      },
    ];

    // The project moved since the bench was set up (HR-FR-014).
    const repathState = await import("./project-repath-state.js");
    repathState.markBenchesRepathed("test-project", [1], {
      from: "/repos/old",
      to: "/repos/test-project",
    });

    const result = await benchManager.cleanupAndRetryBench("test-project", 1);

    // The new workspace is made from the current path, so the bench is not stale.
    expect(repathState.isBenchStaleFromRepath("test-project", 1)).toBe(false);
    expect(result.error).toBeUndefined();
    expect(result.id).toBe(1);
    expect(result.branch).toBe("bench-1");
    // Provisioning runs in the background; with mocked runCommand resolving
    // immediately, the bench may already be past 'provisioning' by now.
    // The key assertion is that it's no longer in 'error' state.
    expect(result.status).not.toBe("error");

    // Verify cleanup was performed
    expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 1);
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "list", "--porcelain"],
      "/repos/test-project",
    );
    expect(execModule.runCommand).toHaveBeenCalledWith(
      "git",
      ["worktree", "remove", "--force", workspacePath],
      "/repos/test-project",
    );
    // Never project-wide (#1433): prune would also drop worktrees Roubo does not own.
    expect(execModule.runCommand).not.toHaveBeenCalledWith(
      "git",
      ["worktree", "prune"],
      "/repos/test-project",
    );
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
  });

  it("registers a new whenWorkspaceProvisioned wait for the retry round, not the original failed one", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.existsSync).mockReturnValue(false);

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";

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

    void benchManager.cleanupAndRetryBench("test-project", 1);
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

  it("preserves assignedIssue through cleanup", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });
    vi.mocked(fs.existsSync).mockReturnValue(false);

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";
    const assignedIssue = {
      number: 42,
      integrationId: "github-com",
      externalId: "42",
      title: "Fix the bug",
    };
    bench.assignedIssue = { ...assignedIssue };

    const result = await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(result.assignedIssue).toEqual(assignedIssue);
    expect(result.status).toBe("preparing");
  });

  it("extracts and merges permissions from workspace settings.local.json", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });
    vi.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({ permissions: { allow: ["Bash(git:*)"] } }),
    );
    vi.mocked(stateService.getProjectPermissions).mockReturnValue({
      allow: ["Read"],
      deny: [],
      ask: [],
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";

    await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(stateService.setProjectPermissions).toHaveBeenCalledWith("test-project", {
      allow: ["Read", "Bash(git:*)"],
      deny: [],
      ask: [],
    });
  });

  it("throws and logs when worktree remove fails during retry", async () => {
    setupExistingBench();
    setupProcessMocks();
    const logged = expectConsole("error", "Git command failed for bench 1 at");
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 128,
      stdout: "",
      stderr: "fatal: not a worktree",
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";

    await expect(benchManager.cleanupAndRetryBench("test-project", 1)).rejects.toThrow(
      /worktree remove/,
    );

    expect(logged[0]).toContain("/home/.roubo/workspaces/test-project/bench-1");
    expect(logged[0]).toContain("worktree remove");
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(bench.status).toBe("error");
    expect(bench.provisioningSteps).toEqual([]);
  });

  it("succeeds when workspace was never created (fast-forward failure scenario)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    // Workspace path is absent from the worktree listing
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({
        // worktree list: only the main worktree appears
        code: 0,
        stdout: "worktree /repos/test-project\nHEAD abc123\nbranch refs/heads/main\n",
        stderr: "",
      })
      .mockResolvedValue({ code: 0, stdout: "", stderr: "" }); // provisioning

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error =
      "Could not fast-forward 'main': your local branch has diverged from origin/main. " +
      "Resolve manually in the source repo, or disable 'Pull latest' in project settings.";

    const result = await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe("error");
    // worktree remove should NOT be called when workspace was never registered
    expect(execModule.runCommand).not.toHaveBeenCalledWith(
      "git",
      expect.arrayContaining(["worktree", "remove"]),
      expect.any(String),
    );
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
  });

  it("removes orphaned workspace directory via rmSync when path exists on disk but is not a registered worktree", async () => {
    setupExistingBench();
    setupProcessMocks();
    const workspacePath = "/home/.roubo/workspaces/test-project/bench-1";
    // existsSync returns true: directory is on disk but not in git's worktree list
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(execModule.runCommand)
      .mockResolvedValueOnce({
        // worktree list: only main worktree, workspace absent
        code: 0,
        stdout: "worktree /repos/test-project\nHEAD abc123\nbranch refs/heads/main\n",
        stderr: "",
      })
      .mockResolvedValue({ code: 0, stdout: "", stderr: "" }); // provisioning

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";

    const result = await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(result.status).not.toBe("error");
    expect(fs.rmSync).toHaveBeenCalledWith(workspacePath, {
      recursive: true,
      force: true,
    });
    expect(execModule.runCommand).not.toHaveBeenCalledWith(
      "git",
      expect.arrayContaining(["worktree", "remove"]),
      expect.any(String),
    );
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
  });
});
