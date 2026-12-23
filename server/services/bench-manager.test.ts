import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type {
  BenchNotification,
  PersistedBench,
  PersistedState,
  RouboConfig,
  ComponentConfig,
  ResourceOwnershipEntry,
} from "@roubo/shared";
import { COMPONENT_STEP_PREFIX, FIRST_PARTY_SOURCE_ID } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { DEFAULT_BRANCH_RESOLUTION_ERROR } from "./git-helpers.js";
import type { RunCommandResult } from "./exec.js";
import { getLoginShell, loginShellScriptArgs } from "./env.js";
import { RESOLVE_DEFAULT_BRANCH_PHASE } from "./bench-manager.js";
import { benchRefusedNotice } from "./state-dir-watch.js";
import type { ResolvedTemplateContext } from "./config-parser.js";
import { hashDefinitions, takeComponentSnapshot } from "../lib/bench-config.js";
import { thrownBy } from "../test/thrown.js";

// Bench setup is the only runCommand call routed through a login shell, so the
// shell flag is what identifies it in the mock call list. Resolve it the same
// way production does rather than hardcoding, since it varies by $SHELL (#996).
const [LOGIN_SHELL_FLAGS] = loginShellScriptArgs("");

// The trailing runCommand arguments of a bench-scoped provisioning git command:
// the no-prompt env, no timeout or stdin, and the bench's provisioning abort
// signal (#1433).
const ABORTABLE = [
  { GIT_TERMINAL_PROMPT: "0" },
  undefined,
  undefined,
  { signal: expect.any(AbortSignal) },
] as const;

vi.mock("./project-registry.js", () => ({
  getProject: vi.fn(),
  getProjects: vi.fn(() => []),
}));

vi.mock("./state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./state.js")>();
  return {
    loadState: vi.fn(() => ({ benches: [] })),
    addBench: vi.fn(),
    removeBench: vi.fn(),
    getWorkspacePath: vi.fn(),
    getProjectWorkspacesDir: vi.fn((name: string) => `/home/.roubo/workspaces/${name}`),
    updateBench: vi.fn(),
    saveState: vi.fn(),
    rememberState: vi.fn(),
    getKnownState: vi.fn(() => null),
    getProjectPermissions: vi.fn(() => ({ allow: [], deny: [] })),
    setProjectPermissions: vi.fn(),
    loadSettings: vi.fn(() => ({
      theme: "dark",
      benches: {
        enforceIssueDependencies: false,
        autoStartComponents: false,
      },
    })),
    toPersistedBench: actual.toPersistedBench,
  };
});

vi.mock("./docker.js", () => ({
  composeUp: vi.fn(async () => ({ success: true, stdout: "", stderr: "" })),
  composeRunInit: vi.fn(async () => ({ success: true, stdout: "", stderr: "" })),
  composeStop: vi.fn(),
  composeDown: vi.fn(),
  composeDownByProject: vi.fn(),
  waitForHealthy: vi.fn(async () => true),
  getContainerStatus: vi.fn(),
  getContainerStatuses: vi.fn(),
  getComposeProjectName: vi.fn(),
  getContainerId: vi.fn(async () => "container-abc"),
  getContainerStatusById: vi.fn(async () => "running"),
  getContainerInfoById: vi.fn(),
  listDatabaseContainers: vi.fn(),
  isComposeProjectRunning: vi.fn(async () => true),
}));

vi.mock("./resource-ownership-ledger.js", () => ({
  getAllEntries: vi.fn(() => []),
  getEntry: vi.fn(),
  clearEntry: vi.fn(),
  recordProcess: vi.fn(),
  recordComposeProject: vi.fn(),
  removeProcess: vi.fn(),
  removeComposeProject: vi.fn(),
}));

vi.mock("./process-manager.js", () => ({
  MAX_LOG_LINES: 5000,
  startProcess: vi.fn(async () => ({ pid: 12345 })),
  runProcess: vi.fn(async () => ({ exitCode: 0 })),
  stopProcess: vi.fn(),
  getProcessStatus: vi.fn(() => ({ alive: false, exitCode: null })),
  getProcessLogs: vi.fn(() => []),
  getProcessLogLines: vi.fn(() => []),
  getProcessPid: vi.fn(),
  stopAllProcesses: vi.fn(),
  storeCommandLogs: vi.fn(),
  clearProcessLogs: vi.fn(),
}));

vi.mock("./port-allocator.js", () => ({
  allocatePorts: vi.fn(),
}));

vi.mock("./config-parser.js", () => ({
  buildTemplateContext: vi.fn(),
  resolveTemplate: vi.fn((s: string) => s),
  resolveServiceEnv: vi.fn((env: Record<string, string>) => env),
  stripSurroundingQuotes: vi.fn((s: string) => {
    if (
      s.length >= 2 &&
      ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
    ) {
      return s.slice(1, -1);
    }
    return s;
  }),
  parseConfig: vi.fn(),
  validateConfigObject: vi.fn(),
}));

vi.mock("./exec.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./exec.js")>()),
  runCommand: vi.fn(),
}));

vi.mock("./terminal.js", () => ({
  destroyBenchSessions: vi.fn(),
  createSession: vi.fn(),
  destroySession: vi.fn(),
  getSession: vi.fn(),
  getSessions: vi.fn(() => []),
}));

vi.mock("./notification.js", () => ({
  createNotification: vi.fn(),
  dismissBenchLevelForBench: vi.fn(),
  dismissOne: vi.fn(),
  dismissBySession: vi.fn(),
  getNotifications: vi.fn(() => []),
}));

vi.mock("./sse.js", () => ({
  broadcast: vi.fn(),
  broadcastBenchStatus: vi.fn(),
  broadcastComponentStatusChange: vi.fn(),
  clearComponentStatusForBench: vi.fn(),
}));

vi.mock("node:fs", () => ({
  default: {
    mkdirSync: vi.fn(),
    existsSync: vi.fn(() => false),
    // Identity by default: no symlinks unless a test models one (#1433).
    realpathSync: vi.fn((p: string) => p),
    readdirSync: vi.fn(() => []),
    rmSync: vi.fn(),
    writeFileSync: vi.fn(),
    readFileSync: vi.fn(),
    promises: {
      writeFile: vi.fn(async () => {}),
      readFile: vi.fn(async () => ""),
    },
  },
  promises: {
    writeFile: vi.fn(async () => {}),
    readFile: vi.fn(async () => ""),
  },
}));

vi.mock("./claude-settings-local.js", () => ({
  injectPermissions: vi.fn(),
}));

vi.mock("./git-helpers.js", () => ({
  resolveHeadBranch: vi.fn(),
  resolveDefaultBranch: vi.fn(),
  parseGitmodulesWithBranch: vi.fn(),
  resolveSubmoduleBranch: vi.fn(),
  fastForwardLocalBranch: vi.fn(),
  DefaultBranchResolutionError: class DefaultBranchResolutionError extends Error {},
  DEFAULT_BRANCH_RESOLUTION_ERROR: "Could not determine the default branch",
}));

// #663: bench-manager delegates each component to its bound plugin. The
// registry resolves the binding (plugin id + a stub live connection) and
// plugin-manager.invoke("translate", ...) synthesizes the ProvisionDescriptor
// from the component's legacy shim fields (type/docker/command/...), so the REAL
// LifecycleEngine (not mocked) then drives the mocked process-manager / docker
// exactly as the built-in path did. The default test fixtures bind `process`
// components to plugin id "process" and `database` components to "database".
vi.mock("./component-plugin-registry.js", () => ({
  resolveBinding: vi.fn((_projectId: string, componentName: string) => {
    const pluginId =
      componentName === "db" || componentName === "database" ? "database" : "process";
    return { pluginId, connection: {} };
  }),
  isNotBound: (value: unknown) =>
    !!value && typeof value === "object" && "reason" in (value as Record<string, unknown>),
}));

vi.mock("./plugin-manager.js", () => ({
  invoke: vi.fn(),
  getConnection: vi.fn(() => ({})),
  getRecord: vi.fn(() => undefined),
  registerComponentPluginHooks: vi.fn(),
  registerBrokerContext: vi.fn(),
  unregisterBrokerContext: vi.fn(),
}));

// The missing-plugin enrichment (#978) resolves which marketplace sources
// serve an uninstalled bound plugin. Mocked to serve nothing by default: the real
// resolver fans out across every registered source over the network, and only the
// not-installed tests below care about the answer.
vi.mock("./marketplace.js", () => ({
  resolveServingSources: vi.fn(async () => []),
}));

let benchManager: typeof import("./bench-manager.js");
let projectRegistry: typeof import("./project-registry.js");
let stateService: typeof import("./state.js");
let dockerService: typeof import("./docker.js");
let processManager: typeof import("./process-manager.js");
let ledgerService: typeof import("./resource-ownership-ledger.js");
let componentLogStore: typeof import("./component-log-store.js");
let portAllocator: typeof import("./port-allocator.js");
let configParser: typeof import("./config-parser.js");
let execModule: typeof import("./exec.js");
let terminalService: typeof import("./terminal.js");
let notificationService: typeof import("./notification.js");
let sseService: typeof import("./sse.js");
let claudeSettingsLocal: typeof import("./claude-settings-local.js");
let gitHelpers: typeof import("./git-helpers.js");
let fs: typeof import("node:fs");
let pluginManager: typeof import("./plugin-manager.js");
let componentRegistry: typeof import("./component-plugin-registry.js");
let marketplace: typeof import("./marketplace.js");

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  // bench-manager logs intentional warn/error for failed git ops, worktree
  // removes, permission injection, etc. All paths these tests deliberately
  // exercise via mocks. Tests assert on the resulting bench state / retry
  // behavior; the log text itself is not the contract.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "debug").mockImplementation(() => {});
  // pre-restart cleanup now logs a normal-level composeDown success (#894).
  vi.spyOn(console, "info").mockImplementation(() => {});

  benchManager = await import("./bench-manager.js");
  projectRegistry = await import("./project-registry.js");
  stateService = await import("./state.js");
  dockerService = await import("./docker.js");
  processManager = await import("./process-manager.js");
  ledgerService = await import("./resource-ownership-ledger.js");
  componentLogStore = await import("./component-log-store.js");
  portAllocator = await import("./port-allocator.js");
  configParser = await import("./config-parser.js");
  execModule = await import("./exec.js");
  terminalService = await import("./terminal.js");
  notificationService = await import("./notification.js");
  sseService = await import("./sse.js");
  claudeSettingsLocal = await import("./claude-settings-local.js");
  gitHelpers = await import("./git-helpers.js");
  fs = await import("node:fs");
  // clearAllMocks keeps implementations, so restore the ones the worktree
  // removal tests (#1433) override: no files to read, no admin dirs to list.
  vi.mocked(fs.default.readFileSync).mockReset();
  vi.mocked(fs.default.readdirSync).mockImplementation((() => []) as never);
  pluginManager = await import("./plugin-manager.js");
  componentRegistry = await import("./component-plugin-registry.js");
  marketplace = await import("./marketplace.js");

  // Re-establish default success impls for the engine-driven host calls, so a
  // prior test's failure override (e.g. setup exitCode 1, or a not-bound
  // resolveBinding) never leaks across the shared module instance.
  vi.mocked(componentRegistry.resolveBinding).mockImplementation(
    (_projectId: string, componentName: string) => {
      const pluginId =
        componentName === "db" || componentName === "database" ? "database" : "process";
      return { pluginId, connection: {} as never };
    },
  );
  // No source serves anything unless a test says otherwise, so a stray
  // not-installed binding degrades to the plain dead end rather than inheriting a
  // previous test's serving sources.
  vi.mocked(marketplace.resolveServingSources).mockResolvedValue([]);
  vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 0, timedOut: false });
  vi.mocked(processManager.startProcess).mockResolvedValue({ pid: 12345 });
  vi.mocked(dockerService.composeUp).mockResolvedValue({
    success: true,
    stdout: "",
    stderr: "",
  });
  vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);
  vi.mocked(dockerService.composeRunInit).mockResolvedValue({
    success: true,
    stdout: "",
    stderr: "",
  });

  // No record means a declarative plugin. `clearAllMocks` keeps a return value,
  // so an imperative record of one test would otherwise reach the next.
  vi.mocked(pluginManager.getRecord).mockReturnValue(undefined);

  // Default translate: synthesize a ProvisionDescriptor from the component's
  // legacy shim fields on the registered project config, so the real
  // LifecycleEngine drives the mocked process-manager / docker. Tests that need
  // a specific descriptor (or a translate failure) override this per-case.
  vi.mocked(pluginManager.invoke).mockImplementation((async (
    _pluginId: string,
    _method: string,
    params: unknown,
  ) => {
    const p = (params ?? {}) as {
      context?: { projectId?: string; componentName?: string };
      config?: Record<string, unknown>;
    };
    const projectId = p.context?.projectId ?? "";
    const componentName = p.context?.componentName ?? "";
    const project = vi.mocked(projectRegistry.getProject)(projectId);
    const cc = (project?.config?.components?.[componentName] as ComponentConfig | undefined) ?? {};
    return synthesizeDescriptor(cc, p.config ?? {});
  }) as typeof pluginManager.invoke);
});

// Build a ProvisionDescriptor from a component's legacy inline fields (the test
// fixtures still carry them as the #652 transition shim). Mirrors what the
// bundled process / database plugin `translate` functions produce, so the real
// LifecycleEngine exercises the mocked host services identically to the old
// built-in dispatch.
function synthesizeDescriptor(
  cc: ComponentConfig,
  translateConfig: Record<string, unknown>,
): Record<string, unknown> {
  if (cc.docker) {
    const d: Record<string, unknown> = {
      schemaVersion: 1,
      kind: "docker",
      composeFile: cc.docker.composeFile,
      service: cc.docker.service,
    };
    if (cc.docker.initService) d.initService = cc.docker.initService;
    if (cc.docker.portEnvVar) d.portEnvVar = cc.docker.portEnvVar;
    if (cc.migration) d.migration = cc.migration;
    if (cc.connection) d.connection = cc.connection;
    if (cc.env) d.env = cc.env;
    if (translateConfig.assignedContainerId)
      d.assignedContainerId = translateConfig.assignedContainerId;
    return d;
  }
  // provisionComponent resolves templates in the config block before translate;
  // the legacy fixtures carry `command` at the top level, so apply the same
  // resolveTemplate the host would to keep command-templating parity.
  const rawCommand = translateConfig.command ?? cc.command ?? "";
  const command =
    typeof rawCommand === "string"
      ? configParser.resolveTemplate(rawCommand, {} as ResolvedTemplateContext)
      : "";
  const p: Record<string, unknown> = {
    schemaVersion: 1,
    kind: "process",
    command,
  };
  const env = translateConfig?.env ?? cc.env;
  if (env) p.env = env;
  const envFile = translateConfig?.envFile ?? cc.envFile;
  if (envFile) p.envFile = envFile;
  const directory = translateConfig?.directory ?? cc.directory;
  if (directory) p.cwd = directory;
  const setup = translateConfig?.setup ?? cc.setup;
  if (setup) p.setup = setup;
  return p;
}

function setupCreateBenchMocks(overrides?: { project?: ReturnType<typeof makeProject> }) {
  const project =
    overrides?.project ??
    makeProject({
      settings: {
        worktreeSource: { branchFromDefault: false, pullLatest: false },
      },
    });
  vi.mocked(projectRegistry.getProject).mockReturnValue(project);
  vi.mocked(portAllocator.allocatePorts).mockReturnValue({ backend: 5001 });
  vi.mocked(stateService.getWorkspacePath).mockReturnValue(
    "/home/.roubo/workspaces/test-project/bench-1",
  );
  vi.mocked(execModule.runCommand).mockResolvedValue({
    code: 0,
    stdout: "",
    stderr: "",
  });
  // resolveHeadBranch and resolveDefaultBranch are mocked at module level (git-helpers.js);
  // provide sensible defaults so tests that don't care about the base branch just work.
  vi.mocked(gitHelpers.resolveHeadBranch).mockResolvedValue("main");
  vi.mocked(gitHelpers.resolveDefaultBranch).mockResolvedValue("main");
  vi.mocked(fs.default.mkdirSync).mockReturnValue(undefined);
  vi.mocked(fs.default.existsSync).mockReturnValue(false);
  vi.mocked(stateService.addBench).mockReturnValue(undefined);
  vi.mocked(configParser.buildTemplateContext).mockReturnValue({
    ports: { backend: 5001 },
    portHttps: {},
    workspace: "/home/.roubo/workspaces/test-project/bench-1",
    components: {},
  });
  vi.mocked(configParser.resolveTemplate).mockImplementation((s) => s);
  vi.mocked(configParser.resolveServiceEnv).mockImplementation((env) => env);
  return project;
}

function setupDockerServiceMocks() {
  vi.mocked(dockerService.composeUp).mockResolvedValue({
    success: true,
    stdout: "",
    stderr: "",
  });
  vi.mocked(dockerService.composeRunInit).mockResolvedValue({
    success: true,
    stdout: "",
    stderr: "",
  });
  vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);
  vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
}

function setupProcessMocks() {
  vi.mocked(processManager.startProcess).mockReturnValue({ pid: 123 });
  vi.mocked(processManager.stopProcess).mockResolvedValue(undefined);
  vi.mocked(processManager.getProcessStatus).mockReturnValue({
    alive: false,
    exitCode: null,
  });
  vi.mocked(processManager.getProcessLogs).mockReturnValue([]);
  vi.mocked(processManager.getProcessPid).mockReturnValue(undefined);
}

/**
 * Configures fs and git-helper mocks so that meta-repo provisioning can pass
 * the .gitmodules validation and resolve submodule branches.
 *
 * Call after setupCreateBenchMocks() for any test that exercises a meta-repo
 * bench through background provisioning.
 *
 * @param submodules - the same Record<name, relativePath> used in the config's
 *   layout.submodules, so the parser mock returns a matching map.
 */
function setupMetaRepoGitmodulesMocks(submodules: Record<string, string>) {
  // Make existsSync return true for .gitmodules paths, false for everything else
  vi.mocked(fs.default.existsSync).mockImplementation(
    (p: unknown) => typeof p === "string" && p.endsWith(".gitmodules"),
  );
  vi.mocked(fs.default.promises.readFile).mockResolvedValue("[submodule]" as any);
  const gitmodulesMap = Object.fromEntries(
    Object.entries(submodules).map(([name, relativePath]) => [name, { path: relativePath }]),
  );
  vi.mocked(gitHelpers.parseGitmodulesWithBranch).mockReturnValue(gitmodulesMap);
  vi.mocked(gitHelpers.resolveSubmoduleBranch).mockResolvedValue("feature/sub-branch");
}

/** `git ls-files --stage -z` output whose gitlinks are `paths`, as the main checkout's index lists them. */
function gitlinks(...paths: string[]) {
  return {
    code: 0,
    stdout:
      paths.map((p) => `160000 ${"a".repeat(40)} 0\t${p}\0`).join("") +
      `100644 ${"b".repeat(40)} 0\t.gitmodules\0`,
    stderr: "",
  };
}

/** Set up a pre-existing bench via initialize() for tests that don't need to test creation */
function setupExistingBench(overrides?: {
  config?: ReturnType<typeof makeConfig>;
  ports?: Record<string, number>;
}) {
  // bench-manager still dispatches component start/stop off the legacy inline
  // fields (`type` / `command` / `docker`); moving that onto the plugin contract
  // is #663 (F1.11). Until then these behavioural tests need a backend that
  // carries those fields, so the default carries them via the #652
  // `ComponentBinding` transition shim alongside the canonical plugin binding.
  const config =
    overrides?.config ??
    makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "dotnet run --project src/Api/Api.csproj" },
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
      },
    });
  const project = makeProject({ config });
  const ports = overrides?.ports ?? { backend: 5001 };
  vi.mocked(stateService.loadState).mockReturnValue({
    benches: [makePersistedBench({ ports })],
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
  return project;
}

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
    await new Promise((r) => setTimeout(r, 0));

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
      vi.mocked(fs.default.existsSync).mockImplementation(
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
      vi.mocked(fs.default.existsSync).mockImplementation(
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
      vi.mocked(fs.default.existsSync).mockImplementation(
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
      await new Promise((r) => setTimeout(r, 0));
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
    setupCreateBenchMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 1,
      stdout: "",
      stderr: "fail",
    });
    vi.mocked(fs.default.existsSync).mockReturnValue(true);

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
    vi.mocked(fs.default.existsSync).mockReturnValueOnce(true).mockReturnValueOnce(true);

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
    expect(fs.default.rmSync).toHaveBeenCalledWith("/home/.roubo/workspaces/test-project/bench-1", {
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
    vi.mocked(fs.default.existsSync).mockReturnValueOnce(true);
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
    expect(fs.default.rmSync).not.toHaveBeenCalled();
  });

  it("pre-flight removes the admin dir by hand when git refuses both removes (#1433)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    setupCreateBenchMocks();
    setupProcessMocks();
    vi.mocked(fs.default.existsSync).mockReturnValueOnce(true).mockReturnValueOnce(true);
    // The worktree's .git file names its admin dir, whose gitdir records it back.
    const files: Record<string, string> = {
      "/home/.roubo/workspaces/test-project/bench-1/.git":
        "gitdir: /repos/test-project/.git/worktrees/bench-1\n",
      "/repos/test-project/.git/worktrees/bench-1/gitdir":
        "/home/.roubo/workspaces/test-project/bench-1/.git\n",
    };
    vi.mocked(fs.default.readFileSync).mockImplementation(((p: string) => {
      if (p in files) return files[p];
      throw new Error("ENOENT");
    }) as typeof fs.default.readFileSync);
    vi.mocked(fs.default.readdirSync).mockReturnValue(["bench-1"] as never);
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
    expect(fs.default.rmSync).toHaveBeenCalledWith("/repos/test-project/.git/worktrees/bench-1", {
      recursive: true,
      force: true,
    });
    expect(fs.default.rmSync).toHaveBeenCalledWith("/home/.roubo/workspaces/test-project/bench-1", {
      recursive: true,
      force: true,
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Pre-flight worktree remove failed"),
    );
    // Bench should end up idle despite the failed remove (worktree-only create)
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.status).toBe("idle");
    warnSpy.mockRestore();
  });

  it("continues after submodule failure with error phase", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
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
      vi.spyOn(console, "error").mockImplementation(() => {});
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
      vi.spyOn(console, "error").mockImplementation(() => {});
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
      vi.mocked(fs.default.existsSync).mockImplementation(
        (p: unknown) => typeof p === "string" && p.endsWith(".gitmodules"),
      );
      vi.mocked(fs.default.promises.readFile).mockResolvedValue("[submodule]" as any);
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
      vi.spyOn(console, "error").mockImplementation(() => {});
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
      vi.mocked(fs.default.existsSync).mockImplementation(
        (p: unknown) => typeof p === "string" && p.endsWith(".gitmodules"),
      );
      vi.mocked(fs.default.promises.readFile).mockResolvedValue("[submodule]" as any);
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
      vi.mocked(claudeSettingsLocal.injectPermissions).mockImplementation(() => {
        throw new Error("ENOSPC");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      benchManager.createBench("test-project");

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("idle");
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Failed to inject permissions"),
        expect.any(Error),
      );
      warnSpy.mockRestore();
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
    beforeEach(() => {
      // Defensively reset injectPermissions in case the
      // "continues provisioning and logs a warning when injectPermissions throws"
      // test (in another describe) leaked a throwing implementation. CI has been
      // observed to run these tests in an order where the leak surfaces, even
      // though restoreMocks/clearAllMocks should otherwise prevent it.
      vi.mocked(claudeSettingsLocal.injectPermissions).mockReset();
    });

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
      await new Promise((r) => setTimeout(r, 0));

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
    expect(vi.mocked(fs.default.mkdirSync)).not.toHaveBeenCalled();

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
    expect(vi.mocked(fs.default.mkdirSync)).not.toHaveBeenCalled();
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
    expect(vi.mocked(fs.default.mkdirSync)).not.toHaveBeenCalled();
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
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(gitHelpers.resolveHeadBranch).mockRejectedValue(new Error("HEAD is detached"));

    benchManager.createBench("test-project");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.baseBranch).toBeUndefined();
    expect(bench.provisioningSteps[0].status).toBe("done");
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Could not resolve base branch for bench 1"),
    );

    warnSpy.mockRestore();
  });

  it("leaves baseCommit undefined and warns when rev-parse fails", async () => {
    setupCreateBenchMocks({
      project: makeProject({ settings: SETTINGS_R1_OFF_R2_OFF }),
    });
    setupProcessMocks();
    vi.mocked(claudeSettingsLocal.injectPermissions).mockReturnValue(undefined);
    vi.mocked(gitHelpers.resolveHeadBranch).mockResolvedValue("main");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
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
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Could not resolve base commit for bench 1"),
    );

    warnSpy.mockRestore();
  });
});

describe("teardownBench", () => {
  // Helper to flush the background teardown promise chain
  const flushBackground = () => new Promise((r) => setTimeout(r, 0));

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
    await flushBackground();

    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.isBenchLive("test-project", 1)).toBe(false);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
  });

  it("stops all processes and docker services", async () => {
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

    // Start the components first so the engine caches their descriptors, which
    // teardown consults (the plugin's output) instead of config docker-fields.
    await benchManager.startComponent("test-project", 1, "db");
    await benchManager.startComponent("test-project", 1, "backend");

    benchManager.teardownBench("test-project", 1);
    await flushBackground();

    expect(processManager.stopProcess).not.toHaveBeenCalledWith("database:1:db");
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
    expect(dockerService.composeDown).toHaveBeenCalled();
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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
  });

  it("marks all teardown steps as done after successful teardown", async () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.teardownBench("test-project", 1);
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

    // notificationService.createNotification persists a repeat bench-error only
    // when its metadata changed, so teardown persists and broadcasts itself to
    // make every retry reach the client.
    vi.mocked(stateService.updateBench).mockClear();
    vi.mocked(sseService.broadcastBenchStatus).mockClear();

    const bench = benchManager.teardownBench("test-project", 1, true);
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
  const flushBackground = () => new Promise((r) => setTimeout(r, 0));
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
    await flushBackground();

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
      await flushBackground();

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
      await removal;
      await flushBackground();

      expect(worktreeAdds()).toHaveLength(0);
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
      vi.mocked(ledgerService.getAllEntries).mockReturnValueOnce([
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
          processIds: ["process:1:backend"],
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
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
      expect(processManager.stopProcess).not.toHaveBeenCalledWith("database:1:db");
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
      expect(pluginManager.unregisterBrokerContext).toHaveBeenCalledWith(
        "process",
        "test-project",
        1,
      );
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
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:7:backend");
    });

    it("stops every bench when the repo is missing", async () => {
      await liveBenchWithComponents();
      vi.mocked(fs.default.existsSync).mockImplementation((p) => p === workspacePath);

      await benchManager.removeProjectBenchWorkspaces("test-project", "/repos/test-project", [
        { id: 1, workspacePath },
      ]);

      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 1);
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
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
      vi.mocked(ledgerService.getAllEntries).mockReturnValueOnce([row]).mockReturnValueOnce([row]);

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
      vi.mocked(componentRegistry.resolveBinding).mockImplementationOnce(() => {
        throw new Error("binding boom");
      });
      vi.mocked(processManager.stopProcess).mockRejectedValueOnce(new Error("kill boom"));
      vi.mocked(dockerService.composeDown).mockRejectedValueOnce(new Error("down boom"));
      vi.mocked(ledgerService.getAllEntries).mockReturnValueOnce([
        {
          pluginId: "database",
          projectId: "test-project",
          benchId: 1,
          processIds: ["database:1:db:migration"],
          composeProjects: ["roubo-test-project-bench-1"],
        },
      ]);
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
      for (const boom of ["pty boom", "binding boom", "kill boom", "down boom"]) {
        expect(warnings.some((w) => w.includes("Force unregister") && w.includes(boom))).toBe(true);
      }
      // The failures on bench 1 stop neither bench 1's other steps nor bench 7.
      expect(dockerService.composeDown).toHaveBeenCalled();
      expect(pluginManager.unregisterBrokerContext).toHaveBeenCalledWith(
        "process",
        "test-project",
        1,
      );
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
        "database:1:db:migration",
      );
      expect(warnings.some((w) => w.includes("stays in the ledger"))).toBe(true);
      expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 7);
      expect(processManager.stopProcess).toHaveBeenCalledWith("process:7:backend");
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
    await flushBackground();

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
  const flushBackground = () => new Promise((r) => setTimeout(r, 0));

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

    expect(stateService.setProjectPermissions).not.toHaveBeenCalled();
  });

  it("does not call setProjectPermissions when file is malformed JSON", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.readFileSync).mockReturnValue("not valid json{{");

    benchManager.teardownBench("test-project", 1);
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

    expect(warnSpy).toHaveBeenCalledWith(
      "[bench-manager] extractWorkspacePermissions failed:",
      expect.any(Error),
    );
    expect(bench.error).toBeUndefined();
    expect(stateService.removeBench).toHaveBeenCalledWith("test-project", 1);
    warnSpy.mockRestore();
  });
});

describe("startComponent", () => {
  it("throws INVALID_STATE for a blank-workspace-path bench (allowlist-rejected)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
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

    await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    expect(benchManager.getBench("test-project", 1)?.error).toBeTruthy();

    warnSpy.mockRestore();
  });

  it("starts docker service via composeUp + waitForHealthy", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        composeFile: "docker-compose.yml",
        service: "db",
        projectName: "roubo-test-project-bench-1",
      }),
    );
    expect(dockerService.waitForHealthy).toHaveBeenCalledWith("roubo-test-project-bench-1", "db");
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
  });

  it("starts process service via process-manager", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.status).toBe("running");
  });

  it("delegates to the bound plugin's translate then the LifecycleEngine (#663)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    // The component is launched by asking its bound plugin to translate, never
    // by a core type/docker dispatch.
    expect(pluginManager.invoke).toHaveBeenCalledWith(
      "process",
      "translate",
      expect.objectContaining({
        context: expect.objectContaining({ componentName: "backend", benchId: 1 }),
      }),
    );
  });

  it("drives the component to error when translate throws after it reported a status (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.invoke).mockImplementation(async () => {
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "starting" } as ComponentStatus);
      throw new Error("no such command");
    });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(vi.mocked(pluginManager.invoke).mock.calls.map((call) => call[1])).toEqual([
      "translate",
    ]);
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend).toMatchObject({ status: "error", error: "no such command" });
    expect(bench?.components.backend.startedAt).toBeUndefined();
    expect(bench?.status).toBe("error");
  });

  it("stops a declarative component whose plugin reports a status during the stop (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    await benchManager.startComponent("test-project", 1, "backend");
    vi.mocked(processManager.stopProcess).mockImplementation(async () => {
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "stopping", error: "exited" } as ComponentStatus);
    });

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(processManager.stopProcess).toHaveBeenCalled();
    const component = benchManager.getBench("test-project", 1)?.components.backend;
    expect(component?.status).toBe("stopped");
    expect(component?.error).toBeUndefined();
  });

  it("surfaces a clear error when a component has no plugin binding (#663)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // A component that resolves to not-bound (config migration #664 is out of
    // scope) is reported as an actionable error, not silently skipped.
    vi.mocked(componentRegistry.resolveBinding).mockReturnValue({ reason: "not-bound" });

    await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject({
      code: "COMPONENT_NOT_BOUND",
    });
  });

  // #978 (CPHMTP-FR-008 / CPHMTP-US-002): a bound-but-uninstalled plugin id
  // is resolved against the merged catalog so the missing-plugin error can be
  // actionable. The three states are the three honest outcomes of the FR-005
  // no-precedence rule, and each fixes what the error may offer.
  describe("missing-plugin install-from-source resolution (#978)", () => {
    const ACME_ID = "marketplace-acme-example-1a2b3c4d";

    function source(id: string, label: string) {
      return {
        id,
        label,
        url: `https://${label}/catalog.json`,
        source: "network" as const,
        fetchedAt: "2026-07-02T00:00:00.000Z",
        unavailable: false,
      };
    }

    /** The bound plugin for `backend` is not installed. */
    function bindUninstalled(pluginId = "google-clasp") {
      vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
        reason: "not-installed",
        pluginId,
      });
    }

    // CPHMTP-TC-077 S001-O01 (AC1): the error names the id, the component, and the
    // one source it can be installed from, marked as registered.
    it("names the single serving source in the error and payload", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled();
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([
        source(ACME_ID, "marketplace.acme.example"),
      ]);

      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        {
          code: "COMPONENT_NOT_BOUND",
          message: expect.stringContaining(
            "'google-clasp' for component 'backend' is not installed; it is available from marketplace.acme.example (registered)",
          ),
          resolution: {
            pluginId: "google-clasp",
            state: "single-source",
            source: { sourceId: ACME_ID, label: "marketplace.acme.example", registered: true },
          },
        },
      );
    });

    // The first-party catalog is built in, not registered, so it carries no
    // "(registered)" marker: `registered` is derived from the source id.
    it("does not mark the first-party catalog as registered", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("process");
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([
        source(FIRST_PARTY_SOURCE_ID, "Roubo first-party"),
      ]);

      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        {
          resolution: {
            state: "single-source",
            source: { sourceId: FIRST_PARTY_SOURCE_ID, registered: false },
          },
        },
      );
      const err = await benchManager
        .startComponent("test-project", 1, "backend")
        .catch((e: Error) => e);
      expect(err.message).toContain("available from Roubo first-party.");
      expect(err.message).not.toContain("(registered)");
    });

    // CPHMTP-TC-081 S001-O01 (AC2): two sources means NO single install action. The
    // error marks the ambiguity and names every source instead of picking one.
    it("reports an id served by two sources as ambiguous, naming both", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("process");
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([
        source(FIRST_PARTY_SOURCE_ID, "Roubo first-party"),
        source(ACME_ID, "marketplace.acme.example"),
      ]);

      const err = await benchManager
        .startComponent("test-project", 1, "backend")
        .catch((e: Error & { resolution?: unknown }) => e);
      expect(err.message).toContain("is served by 2 sources");
      expect(err.message).toContain("Roubo first-party, marketplace.acme.example (registered)");
      expect(err.resolution).toMatchObject({
        pluginId: "process",
        state: "ambiguous",
        sources: [
          { sourceId: FIRST_PARTY_SOURCE_ID, registered: false },
          { sourceId: ACME_ID, registered: true },
        ],
      });
    });

    // CPHMTP-TC-082 S001-O01 (AC3): an id no source serves keeps the plain dead-end
    // message, and the payload offers nothing to install.
    it("keeps the plain dead-end message when no source serves the id", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("nowhere");
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([]);

      const err = await benchManager
        .startComponent("test-project", 1, "backend")
        .catch((e: Error & { resolution?: { state?: string } }) => e);
      expect(err.message).toBe(
        "Component plugin 'nowhere' for component 'backend' is not installed; install it before starting 'backend'",
      );
      expect(err.message).not.toContain("available from");
      expect(err.resolution?.state).toBe("unresolvable");
    });

    // The error surface must not depend on a reachable catalog: a resolution
    // failure degrades to the dead end the consumer would have seen anyway, rather
    // than replacing the real blocker with a marketplace error.
    it("degrades to the plain dead end when source resolution itself fails", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("google-clasp");
      vi.mocked(marketplace.resolveServingSources).mockRejectedValue(
        new Error("catalog signature verification failed"),
      );

      const err = await benchManager
        .startComponent("test-project", 1, "backend")
        .catch((e: Error & { resolution?: { state?: string } }) => e);
      expect(err.message).toContain("is not installed; install it before starting");
      expect(err.message).not.toContain("signature");
      expect(err.resolution?.state).toBe("unresolvable");
    });

    // Only not-installed is enrichable: a consent or compatibility blocker is not
    // something a marketplace install fixes, so those carry no install affordance.
    // The consent blocker still carries its own `consent.pluginId` payload so the
    // bench page can open an actionable consent prompt (#991, AC3).
    it("does not resolve sources for a reason an install cannot fix", async () => {
      setupExistingBench();
      setupProcessMocks();
      vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
        reason: "not-consented",
        pluginId: "process",
      });

      const err = await benchManager
        .startComponent("test-project", 1, "backend")
        .catch((e: Error & { resolution?: unknown; consent?: unknown }) => e);
      expect(err.message).toContain("has not been consented");
      expect(err.resolution).toBeUndefined();
      expect(err.consent).toEqual({ pluginId: "process" });
      expect(marketplace.resolveServingSources).not.toHaveBeenCalled();
    });

    // #991 (AC4): a per-component Start rejected at the consent gate must not
    // strand the bench in the busy `preparing` state with the component's
    // provisioning step stuck `running` (which disables the bench page Start
    // controls). The step is marked `error`, the bench settles back to a non-busy
    // state, and the component stays in its non-busy `stopped` state so Start stays
    // usable after the 400.
    it("leaves the bench non-busy and the step not running after a consent-gate rejection (#991, AC4)", async () => {
      setupExistingBench();
      setupProcessMocks();
      vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
        reason: "not-consented",
        pluginId: "process",
      });

      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        {
          code: "COMPONENT_NOT_BOUND",
          consent: { pluginId: "process" },
        },
      );

      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      // Not stuck `preparing`: the busy state that disables Start is cleared.
      expect(bench.status).not.toBe("preparing");
      expect(bench.status).toBe("idle");
      // The provisioning step is `error`, never left stuck `running`.
      const step = bench.provisioningSteps.find((s) => s.id === `${COMPONENT_STEP_PREFIX}backend`);
      expect(step?.status).toBe("error");
      // The component never launched (the gate rejects before `starting`), so it
      // stays in its non-busy `stopped` state: the Start control is usable again.
      expect(bench.components.backend.status).toBe("stopped");
    });
  });

  it("starts process service with directory as cwd", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
      },
      ports: { frontend: { base: 3000 } },
    });
    setupExistingBench({ config, ports: { frontend: 3000 } });
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "frontend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:frontend",
      "npm",
      ["run", "dev"],
      {},
      expect.stringContaining("client"),
    );
  });

  it("injects env into the spawned process (plugin env model, #663)", async () => {
    // #663: env reaches the process via direct injection (the engine's process
    // descriptor env), not by core writing a .env file. The user-visible parity
    // is the variable landing in the spawned process environment.
    const config = makeConfig({
      components: {
        frontend: {
          plugin: { id: "process" },
          config: { command: "npm run dev", directory: "client" },
          type: "process",
          command: "npm run dev",
          directory: "client",
          env: { VITE_API_URL: "http://localhost:5000" },
        },
      },
      ports: { frontend: { base: 3000 } },
    });
    setupExistingBench({ config, ports: { frontend: 3000 } });
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "frontend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:frontend",
      "npm",
      ["run", "dev"],
      expect.objectContaining({ VITE_API_URL: "http://localhost:5000" }),
      expect.stringContaining("client"),
    );
  });

  it("resolves template variables in process command", async () => {
    const config = makeConfig({
      components: {
        backend: {
          type: "process",
          command: "dotnet run --urls={{urls.backend}}",
        },
      },
      ports: { backend: { base: 5000 } },
    });
    setupExistingBench({ config, ports: { backend: 5000 } });
    setupProcessMocks();
    vi.mocked(configParser.resolveTemplate).mockImplementation((s: string) =>
      s.replace("{{urls.backend}}", "http://localhost:5000"),
    );

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "dotnet",
      ["run", "--urls=http://localhost:5000"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("runs migrations after docker service starts", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(processManager.runProcess).toHaveBeenCalledWith(
      "database:1:db:migration",
      "dotnet",
      ["ef", "database", "update"],
      expect.objectContaining({ HOST_PORT: "5432" }),
      "/home/.roubo/workspaces/test-project/bench-1",
      300_000,
    );
  });

  it("splits multi-word migration command into executable and args", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: {
            command: "dotnet run --project responda-service/Seeder",
            args: ["connection-string"],
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(processManager.runProcess).toHaveBeenCalledWith(
      "database:1:db:migration",
      "dotnet",
      ["run", "--project", "responda-service/Seeder", "connection-string"],
      expect.objectContaining({ HOST_PORT: "5432" }),
      "/home/.roubo/workspaces/test-project/bench-1",
      300_000,
    );
  });

  it("passes service env to docker compose and migration commands", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: { command: "dotnet ef", args: ["database", "update"] },
          env: { GITHUB_PAT: "my-pat", DB_NAME: "mydb" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        portOverrides: expect.objectContaining({
          GITHUB_PAT: "my-pat",
          DB_NAME: "mydb",
        }),
      }),
    );
    expect(processManager.runProcess).toHaveBeenCalledWith(
      "database:1:db:migration",
      "dotnet",
      ["ef", "database", "update"],
      expect.objectContaining({ GITHUB_PAT: "my-pat", DB_NAME: "mydb" }),
      "/home/.roubo/workspaces/test-project/bench-1",
      300_000,
    );
  });

  it("sets service status to error on failure", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: false,
      error: "compose failed",
      stdout: "",
      stderr: "compose failed",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
  });

  it("sets error status when waitForHealthy returns false", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(false);
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toContain("did not become healthy");
  });

  it("runs init service after health check passes", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeRunInit).toHaveBeenCalledWith(
      expect.objectContaining({
        composeFile: "docker-compose.yml",
        initService: "db-init",
        projectName: "roubo-test-project-bench-1",
        timeoutMs: 120_000,
      }),
    );
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
  });

  it("does not call composeRunInit when no initService configured", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeRunInit).not.toHaveBeenCalled();
  });

  it("sets error status when init service fails", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);
    vi.mocked(dockerService.composeRunInit).mockResolvedValue({
      success: false,
      error: "Init service failed: seed error",
      stdout: "",
      stderr: "seed error",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toContain("Init service failed");
  });

  it("throws NOT_FOUND for unknown bench", async () => {
    await expect(benchManager.startComponent("test-project", 99, "backend")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("throws COMPONENT_NOT_FOUND for unknown component", async () => {
    setupExistingBench();

    await expect(
      benchManager.startComponent("test-project", 1, "nonexistent"),
    ).rejects.toMatchObject({
      code: "COMPONENT_NOT_FOUND",
    });
  });

  it("sets statusDetail phases during docker service startup", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    const phases: (string | undefined)[] = [];
    const getPhase = () => {
      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      return bench.components.db.statusDetail;
    };
    vi.mocked(dockerService.composeUp).mockImplementation(async () => {
      phases.push(getPhase());
      return { success: true };
    });
    vi.mocked(dockerService.waitForHealthy).mockImplementation(async () => {
      phases.push(getPhase());
      return true;
    });
    vi.mocked(dockerService.composeRunInit).mockImplementation(async () => {
      phases.push(getPhase());
      return { success: true };
    });
    vi.mocked(processManager.runProcess).mockImplementation(async () => {
      phases.push(getPhase());
      return { exitCode: 0, timedOut: false };
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(phases).toEqual([
      "Starting container",
      "Waiting for healthy",
      "Running init component",
      "Running migrations",
    ]);
  });

  it("surfaces compose and init output on a plugin-backed docker component's logs (AC1, #886)", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "Creating postgres ... done",
      stderr: "",
    });
    vi.mocked(dockerService.composeRunInit).mockResolvedValue({
      success: true,
      stdout: "db-init: schema bootstrap complete",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);

    await benchManager.startComponent("test-project", 1, "db");

    // The declarative database plugin never calls reportLog; the host forwards
    // the compose/init output it drove, so the logs route is no longer empty.
    const texts = benchManager.getComponentLogs("test-project", 1, "db").map((l) => l.text);
    expect(texts).toContain("Creating postgres ... done");
    expect(texts).toContain("db-init: schema bootstrap complete");
  });

  it("sets startedAt when entering starting state", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });

    let capturedStartedAt: string | undefined;
    vi.mocked(dockerService.composeUp).mockImplementation(async () => {
      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      capturedStartedAt = bench.components.db.startedAt;
      return { success: true };
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    expect(capturedStartedAt).toBeDefined();
    expect(new Date(capturedStartedAt as string).getTime()).not.toBeNaN();
  });

  it("clears statusDetail and timestamps on successful start", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
    expect(bench.components.db.statusDetail).toBeUndefined();
    expect(bench.components.db.statusDetailStartedAt).toBeUndefined();
    expect(bench.components.db.startedAt).toBeUndefined();
  });

  it("clears statusDetail and timestamps on error", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: false,
      error: "compose failed",
      stdout: "",
      stderr: "compose failed",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.statusDetail).toBeUndefined();
    expect(bench.components.db.statusDetailStartedAt).toBeUndefined();
    expect(bench.components.db.startedAt).toBeUndefined();
  });

  it("uses custom portEnvVar from docker config", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            portEnvVar: "DB_HOST_PORT",
          },
        },
      },
      ports: { db: { base: 1433 } },
    });
    setupExistingBench({ config, ports: { db: 1433 } });
    vi.mocked(configParser.buildTemplateContext).mockReturnValue({
      ports: { db: 1433 },
      workspace: "/home/.roubo/workspaces/test-project/bench-1",
      components: {},
      portHttps: {},
    });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        portOverrides: { DB_HOST_PORT: "1433" },
      }),
    );
  });

  it("defaults to HOST_PORT when portEnvVar not specified", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(configParser.buildTemplateContext).mockReturnValue({
      ports: { db: 5432 },
      workspace: "/home/.roubo/workspaces/test-project/bench-1",
      components: {},
      portHttps: {},
    });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        portOverrides: { HOST_PORT: "5432" },
      }),
    );
  });

  it("builds phases for docker service with all lifecycle steps", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.phases).toEqual([
      { label: "Starting container", status: "done" },
      { label: "Waiting for healthy", status: "done" },
      { label: "Running init component", status: "done" },
      { label: "Running migrations", status: "done" },
    ]);
  });

  it("builds phases for docker service without optional steps", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.phases).toEqual([
      { label: "Starting container", status: "done" },
      { label: "Waiting for healthy", status: "done" },
    ]);
  });

  it("marks current phase as error on failure", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(false);
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    // The LifecycleEngine drives phases now (#663); a docker failure surfaces as
    // an error status with the failing-phase message, the user-visible contract.
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toContain("healthy");
  });

  it("creates a single process phase for a non-docker component (#663)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    // The engine's process phase machine emits one "Starting process" phase,
    // marked done on success.
    expect(bench.components.backend.phases).toEqual([
      { label: "Starting process", status: "done" },
    ]);
  });

  it("creates a component-error notification when a process component fails to start", async () => {
    setupExistingBench();
    setupProcessMocks();

    vi.mocked(processManager.startProcess).mockImplementation(() => {
      throw new Error("process failed to start");
    });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, projectId: "test-project" }),
      "component-error",
    );
  });

  it("creates a component-error notification when a docker component fails to start", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    vi.mocked(dockerService.composeUp).mockRejectedValue(new Error("docker failed"));

    await benchManager.startComponent("test-project", 1, "db");

    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, projectId: "test-project" }),
      "component-error",
    );
  });

  it("does not create a component-error notification when component starts successfully", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    expect(notificationService.createNotification).not.toHaveBeenCalled();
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
        setupExistingBench();

        await expect(
          benchManager.startComponent("test-project", 1, componentName),
        ).rejects.toMatchObject({ code: "INVALID_COMPONENT" });

        expect(({} as Record<string, unknown>).status).toBeUndefined();
      },
    );
  });
});

describe("runComponentsInOrder prototype-polluting component names", () => {
  // Guard against CodeQL js/prototype-polluting-assignment (alert #4): the
  // component loop indexes bench.components[name] and assigns componentStatus.*.
  // startComponent guards its single user-supplied name before wrapping it in an
  // array, but the loop re-asserts the guard so a polluting name reaching it via
  // any path (here: a config-sourced bench-level Start) can't mutate
  // Object.prototype.
  afterEach(() => {
    delete (Object.prototype as Record<string, unknown>).phases;
    delete (Object.prototype as Record<string, unknown>).status;
  });

  it.each(["__proto__", "constructor", "prototype"])(
    "aborts bench-level start for a '%s' component without polluting Object.prototype",
    async (name) => {
      // Build the config with a genuine own (polluting) key. An object literal
      // can't create an own '__proto__' key, so define it explicitly; the same
      // form works uniformly for constructor/prototype.
      const components: Record<string, unknown> = {};
      const ports: Record<string, unknown> = {};
      Object.defineProperty(components, name, {
        value: { type: "process", command: "echo hi" },
        enumerable: true,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(ports, name, {
        value: { base: 5000 },
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const config = makeConfig({
        components: components as RouboConfig["components"],
        ports: ports as RouboConfig["ports"],
      });
      setupExistingBench({ config });

      benchManager.startAllComponents("test-project", 1);

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      expect(({} as Record<string, unknown>).phases).toBeUndefined();
      expect(({} as Record<string, unknown>).status).toBeUndefined();
    },
  );
});

describe("stopComponent", () => {
  it("stops docker service via composeStop", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "db");

    expect(dockerService.composeStop).toHaveBeenCalledWith(
      "roubo-test-project-bench-1",
      "docker-compose.yml",
      "/home/.roubo/workspaces/test-project/bench-1",
      "db",
    );
  });

  it("stops process via processManager", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
  });

  it("updates status to stopped", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.status).toBe("stopped");
  });

  it("clears statusDetail and timestamps on stop", async () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.statusDetail = "Starting container";
    bench.components.backend.statusDetailStartedAt = new Date().toISOString();
    bench.components.backend.startedAt = new Date().toISOString();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(bench.components.backend.statusDetail).toBeUndefined();
    expect(bench.components.backend.statusDetailStartedAt).toBeUndefined();
    expect(bench.components.backend.startedAt).toBeUndefined();
  });

  it("broadcasts the stopping and stopped component-status-change events (#886, CP-TC-074)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "stopping",
    );
    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "stopped",
    );
  });

  it("throws COMPONENT_NOT_FOUND for unknown component", async () => {
    setupExistingBench();

    await expect(
      benchManager.stopComponent("test-project", 1, "nonexistent"),
    ).rejects.toMatchObject({
      code: "COMPONENT_NOT_FOUND",
    });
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
        setupExistingBench();

        await expect(
          benchManager.stopComponent("test-project", 1, componentName),
        ).rejects.toMatchObject({ code: "INVALID_COMPONENT" });

        expect(({} as Record<string, unknown>).status).toBeUndefined();
      },
    );
  });
});

describe("startAllComponents / stopAllComponents", () => {
  it("throws INVALID_STATE for a blank-workspace-path bench (allowlist-rejected)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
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

    warnSpy.mockRestore();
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
      return { success: true };
    });
    vi.mocked(processManager.startProcess).mockImplementation((...args) => {
      // Extract component name from the engine process id: "<pluginId>:<benchId>:<component>"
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
  // (`<pluginId>:<benchId>:<name>`) and once for the legacy host id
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
    // engine-recorded id (`<pluginId>:<benchId>:<name>`, the binding the
    // resolver returns: database for db, process for the rest) and once for the
    // legacy host id (`<projectId>-bench-<benchId>-<name>`) of each component.
    for (const [pluginId, name] of [
      ["process", "frontend"],
      ["process", "backend"],
      ["database", "db"],
    ] as const) {
      expect(processManager.stopProcess).toHaveBeenCalledWith(`${pluginId}:1:${name}`);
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
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:a");
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:b");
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
      "process:1:backend",
    );
    expect(ledgerService.removeProcess).toHaveBeenCalledWith(
      "process",
      "test-project",
      1,
      "process:1:backend:migration",
    );
    expect(ledgerService.removeProcess).toHaveBeenCalledWith(
      "process",
      "test-project",
      1,
      "process:1:backend:setup",
    );
  });

  it("clears any residual ledger entries for the bench on a full stop (CP-TC-033 S008-O03)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // A residual bench-scoped row (e.g. a shared compose project) still recorded.
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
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

    expect(ledgerService.clearEntry).toHaveBeenCalledTimes(1);
    expect(ledgerService.clearEntry).not.toHaveBeenCalledWith(
      "database",
      "other-project",
      expect.anything(),
    );
  });

  // #888 review follow-ups: finding #2's switch to trusting the descriptor
  // cache on start surfaced two cache-staleness paths. Teardown must drop the cache
  // (bench ids are reused), and the shared reconcile/stop resolver must merge an
  // assigned container so it cannot re-cache an assignment-omitting descriptor that
  // the next start would then trust.
  it("drops the descriptor cache on teardown so a reused bench id re-translates (CP-TC-002)", async () => {
    const flushBackground = () => new Promise((r) => setTimeout(r, 0));
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");
    benchManager.teardownBench("test-project", 1, false);
    await flushBackground();

    // A new bench reusing id 1 (findNextBenchNumber returns the lowest free id) must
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
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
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

describe("buildReportStatus / buildReportLog (plugin-backed parity sinks)", () => {
  afterEach(() => {
    componentLogStore._resetForTest();
  });

  function seedBench() {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { backend: 5000 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();
  }

  it("merges a pushed ComponentStatus into the bench and broadcasts via the built-in SSE path", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "running",
      pid: 4242,
      startedAt: "2026-06-21T00:00:00.000Z",
      statusDetail: "Starting process",
      phases: [{ label: "Starting process", status: "done" }],
      setupComplete: true,
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend).toMatchObject({
      name: "backend",
      status: "running",
      pid: 4242,
      startedAt: "2026-06-21T00:00:00.000Z",
      statusDetail: "Starting process",
      setupComplete: true,
    });
    expect(bench?.components.backend.phases).toEqual([
      { label: "Starting process", status: "done" },
    ]);
    // Same broadcast path the built-in Start flow uses (FR-014, NFR-004): one
    // event per push, same shape, no separate plugin SSE channel.
    expect(sseService.broadcastBenchStatus).toHaveBeenCalledWith(bench);
  });

  it("merges partial pushes without dropping previously-set fields", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "running", pid: 99, setupComplete: true });
    report({ name: "backend", status: "stopping", setupComplete: true });

    const bench = benchManager.getBench("test-project", 1);
    // pid from the first push survives the second partial push.
    expect(bench?.components.backend).toMatchObject({ status: "stopping", pid: 99 });
  });

  it("emits exactly one broadcast per status push (no duplicates)", () => {
    seedBench();
    vi.mocked(sseService.broadcastBenchStatus).mockClear();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "starting", setupComplete: true });
    report({ name: "backend", status: "running", setupComplete: true });

    expect(sseService.broadcastBenchStatus).toHaveBeenCalledTimes(2);
  });

  it("also emits the per-component status-change event with the merged status (#886)", () => {
    seedBench();
    vi.mocked(sseService.broadcastComponentStatusChange).mockClear();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "starting", setupComplete: true });
    report({ name: "backend", status: "running", setupComplete: true });

    expect(sseService.broadcastComponentStatusChange).toHaveBeenNthCalledWith(
      1,
      "test-project",
      1,
      "backend",
      "starting",
    );
    expect(sseService.broadcastComponentStatusChange).toHaveBeenNthCalledWith(
      2,
      "test-project",
      1,
      "backend",
      "running",
    );
  });

  // Runtime-reported URLs (#1206).
  it("keeps a reported http(s) url and persists it so it survives a restart", () => {
    seedBench();
    vi.mocked(stateService.updateBench).mockClear();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://docs.google.com/spreadsheets/d/abc123/edit",
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.url).toBe(
      "https://docs.google.com/spreadsheets/d/abc123/edit",
    );
    expect(vi.mocked(stateService.updateBench)).toHaveBeenCalled();
  });

  it("keeps a previously reported url across a later push that omits one", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://example.test/sheet",
    });
    report({ name: "backend", status: "stopped", setupComplete: true });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBe(
      "https://example.test/sheet",
    );
  });

  it("drops a reported url whose scheme is not http or https", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "file:///etc/passwd",
    });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBeUndefined();
  });

  it("drops a malformed reported url without dropping the rest of the push", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "completed", setupComplete: true, url: "not a url" });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.url).toBeUndefined();
    expect(bench?.components.backend.status).toBe("completed");
  });

  // The resolved value can be substituted into a shell tool's command, which
  // tool-launcher hands to /bin/sh, so a plugin must not be able to reach a
  // shell by reporting a URL (it may never have declared permissions.processes).
  it.each([
    ["a newline", "https://example.test/x\ntouch /tmp/pwned"],
    ["a carriage return", "https://example.test/x\r\nid"],
    ["a tab", "https://example.test/x\tid"],
    ["a command separator", "https://example.test/x;id"],
    ["a background operator", "https://example.test/?a=1&id"],
    ["a pipe", "https://example.test/x|id"],
    ["command substitution", "https://example.test/$(id)"],
    ["backtick substitution", "https://example.test/`id`"],
    ["a redirect", "https://example.test/x>out"],
    ["a quote", "https://example.test/x'id'"],
  ])("drops a reported url carrying %s", (_label, url) => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "completed", setupComplete: true, url });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.url).toBeUndefined();
    expect(bench?.components.backend.status).toBe("completed");
  });

  it("keeps the previously reported url when a later push is rejected", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://example.test/sheet",
    });
    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://example.test/x;id",
    });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBe(
      "https://example.test/sheet",
    );
  });

  it("stores the normalised href rather than the raw reported string", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "HTTPS://Example.test/sheet",
    });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBe(
      "https://example.test/sheet",
    );
  });

  it("ignores a status push for a bench that no longer exists", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 999);
    expect(() => report({ name: "backend", status: "running", setupComplete: true })).not.toThrow();
  });

  it("appends pushed logs into the structured store read by getComponentLogs", () => {
    seedBench();
    const log = benchManager.buildReportLog("test-project", 1);

    log("backend", { source: "stdout", text: "listening on 5000", ts: "2026-06-21T00:00:00.000Z" });
    log("backend", { source: "stderr", text: "warn: slow", ts: "2026-06-21T00:00:01.000Z" });

    expect(benchManager.getComponentLogs("test-project", 1, "backend")).toEqual([
      { source: "stdout", text: "listening on 5000", ts: "2026-06-21T00:00:00.000Z" },
      { source: "stderr", text: "warn: slow", ts: "2026-06-21T00:00:01.000Z" },
    ]);
  });

  it("routes each component's logs to its own store when two components share a bench (#687)", () => {
    seedBench();
    // One sink for the whole bench (as registerBrokerContextForBench builds it),
    // driven by two components that share the bench's plugin connection.
    const log = benchManager.buildReportLog("test-project", 1);

    log("backend", { source: "stdout", text: "backend up", ts: "2026-06-21T00:00:00.000Z" });
    log("frontend", { source: "stdout", text: "frontend up", ts: "2026-06-21T00:00:01.000Z" });

    expect(benchManager.getComponentLogs("test-project", 1, "backend")).toEqual([
      { source: "stdout", text: "backend up", ts: "2026-06-21T00:00:00.000Z" },
    ]);
    expect(benchManager.getComponentLogs("test-project", 1, "frontend")).toEqual([
      { source: "stdout", text: "frontend up", ts: "2026-06-21T00:00:01.000Z" },
    ]);
  });

  // Closes the CP-TC-033 S005-O03 gap (#892) that the hermetic responda e2e
  // guard could not assert through the integrated surface: in the real journey
  // the broker resolves a database component's containerId via
  // dockerService.getContainerId(projectName, service) and the plugin surfaces
  // it on a host.component.reportStatus push. This asserts that a containerId on
  // a pushed ComponentStatus lands on the merged bench.components[db] entry,
  // which needs buildReportStatus + a registered bench (out of scope for the
  // hermetic guard).
  it("populates containerId on the merged ComponentStatus from a broker-resolved push", async () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    // Resolve the containerId through the same docker seam the broker uses, then
    // surface it on the running status push (component-broker.ts resolves via
    // dockerService.getContainerId(projectName, service)).
    const resolvedContainerId = await dockerService.getContainerId(
      "roubo-test-project-bench-1",
      "db",
    );
    expect(dockerService.getContainerId).toHaveBeenCalledWith("roubo-test-project-bench-1", "db");
    expect(resolvedContainerId).toBeTruthy();

    report({
      name: "db",
      status: "running",
      startedAt: "2026-06-21T00:00:00.000Z",
      containerId: resolvedContainerId ?? undefined,
      setupComplete: true,
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.db).toMatchObject({
      name: "db",
      status: "running",
      containerId: resolvedContainerId,
    });
  });
});

describe("refreshComponentStatuses", () => {
  it("updates docker service status from container status", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );
    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
    // The live refresh carries the container id from the same batched call while
    // the container runs (#892).
    expect(bench.components.db.containerId).toBe("db-container-xyz");
  });

  it("updates process service status when process dies", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.status = "running";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: 1,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.components.backend.status).toBe("stopped");
    expect(bench.components.backend.error).toBe("Exited with code 1");
  });

  it("respects stopping status (does not override to running)", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "stopping";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );
    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("stopping");
  });

  it("does not override error status with running for docker services", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "error";
    bench.components.db.error = "Container did not become healthy within timeout";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toBe("Container did not become healthy within timeout");
  });

  it("does not override status while startService is actively managing it", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "starting";
    bench.components.db.startedAt = new Date().toISOString();

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("starting");
  });

  it("does not override error status for process services", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.status = "error";
    bench.components.backend.error = "process failed";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: true,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.components.backend.status).toBe("error");
    expect(bench.components.backend.error).toBe("process failed");
  });

  it("sets stopped with error when container is unhealthy", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "running";
    bench.components.db.containerId = "db-container-xyz";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "unhealthy", id: "db-container-xyz" }]]),
    );

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("stopped");
    expect(bench.components.db.error).toBe("Container health check failed");
    // An unhealthy container is no longer running, so the stale id is dropped
    // (#892).
    expect(bench.components.db.containerId).toBeUndefined();
  });

  it("does not override provisioning status", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "preparing";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.status).toBe("preparing");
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
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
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

    warnSpy.mockRestore();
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
    vi.mocked(fs.default.existsSync).mockReturnValue(false);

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

    const result = await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(result.error).toBeUndefined();
    expect(result.id).toBe(1);
    expect(result.branch).toBe("bench-1");
    // Provisioning runs in the background; with mocked runCommand resolving
    // immediately, the bench may already be past 'provisioning' by now.
    // The key assertion is that it's no longer in 'error' state.
    expect(result.status).not.toBe("error");

    // Verify cleanup was performed
    expect(terminalService.destroyBenchSessions).toHaveBeenCalledWith("test-project", 1);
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
    vi.mocked(fs.default.existsSync).mockReturnValue(false);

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
    await new Promise((r) => setTimeout(r, 0));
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
    vi.mocked(fs.default.existsSync).mockReturnValue(false);

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "error";
    bench.error = "workspace error";
    bench.assignedIssue = { number: 42, title: "Fix the bug" };

    const result = await benchManager.cleanupAndRetryBench("test-project", 1);

    expect(result.assignedIssue).toEqual({ number: 42, title: "Fix the bug" });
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
    vi.mocked(fs.default.readFileSync).mockReturnValue(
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
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fs.default.existsSync).mockReturnValue(false);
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

    expect(errorSpy.mock.calls[0][0]).toContain("bench 1");
    expect(errorSpy.mock.calls[0][0]).toContain("/home/.roubo/workspaces/test-project/bench-1");
    expect(errorSpy.mock.calls[0][0]).toContain("worktree remove");
    expect(stateService.removeBench).not.toHaveBeenCalled();
    expect(bench.status).toBe("error");
    expect(bench.provisioningSteps).toEqual([]);
    errorSpy.mockRestore();
  });

  it("succeeds when workspace was never created (fast-forward failure scenario)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(fs.default.existsSync).mockReturnValue(false);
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
    vi.mocked(fs.default.existsSync).mockReturnValue(true);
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
    expect(fs.default.rmSync).toHaveBeenCalledWith(workspacePath, {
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

/**
 * Set up an existing bench whose persisted componentSetupState we control.
 *
 * `benchSetupComplete` controls the persisted bench-level setup flag (#997).
 * It defaults to `false`, the state of a bench whose `benches.setup` has not
 * yet run to completion, so a bench-level Start still seeds and runs it.
 */
function setupBenchWithSetupState(
  config: ReturnType<typeof makeConfig>,
  componentSetupState: Record<string, boolean>,
  ports: Record<string, number> = { backend: 5001 },
  benchSetupComplete = false,
) {
  const project = makeProject({ config });
  vi.mocked(stateService.loadState).mockReturnValue({
    benches: [makePersistedBench({ componentSetupState, ports, benchSetupComplete })],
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
  return project;
}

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
      "process:1:backend:setup",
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

  it("does not persist bench setup completion when the bench was cleared mid-run (#997)", async () => {
    // `benches.setup` can run for up to ten minutes, so Clear can land while it
    // is still going. Persisting unguarded would re-add the removed record, and
    // because updateBench filters then pushes on (projectId, id) it could also
    // overwrite a new bench that had since reused this id.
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

    // Clear while setup is still in flight, then let the command succeed.
    benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    });
    vi.mocked(stateService.updateBench).mockClear();
    finishSetup({ code: 0, stdout: "", stderr: "" });
    await setupRunning;

    expect(stateService.updateBench).not.toHaveBeenCalled();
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
    vi.mocked(processManager.startProcess).mockImplementation((...args) => {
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

describe("startComponent (per-component Start setup gating)", () => {
  it("first per-component Start runs setup then launches and persists setupComplete", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: false });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.runProcess).toHaveBeenCalledWith(
      "process:1:backend:setup",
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
    expect(bench?.components.backend.status).toBe("running");
  });

  it("second per-component Start skips setup", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(processManager.startProcess).toHaveBeenCalled();
  });

  it("does not run bench-level setup even when configured", async () => {
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(processManager.startProcess).toHaveBeenCalled();
  });

  it("setup failure leaves setupComplete: false and bench in error", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: false });
    setupProcessMocks();
    // Setup runs through the engine's process-manager now (#663); a non-zero
    // setup exit drives the component to error before the process starts.
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 1, timedOut: false });

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.status).toBe("error");
    expect(bench?.components.backend.setupComplete).toBe(false);
    expect(processManager.startProcess).not.toHaveBeenCalled();
  });

  it("seeds a single-component provisioning step", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start" },
        worker: { type: "process", command: "npm run worker" },
      },
      ports: { backend: { base: 5000 }, worker: { base: 5001 } },
    });
    setupBenchWithSetupState(
      config,
      { backend: true, worker: true },
      { backend: 5001, worker: 5002 },
    );
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.provisioningSteps).toHaveLength(1);
    expect(bench?.provisioningSteps[0].id).toBe(`${COMPONENT_STEP_PREFIX}backend`);
    expect(bench?.provisioningSteps[0].status).toBe("done");
  });
});

describe("createBench global cap", () => {
  // Test-case ids here belong to the `global-bench-limit` spec, whose frozen
  // `id_code` is `GBL` (#1143). Always tag titles with
  // the coded `GBL-` prefix: product-dev:verify's suite mapper matches ids by
  // lowercase-alphanumeric containment, so a bare id whose preceding word ends in
  // another spec's id_code (the "ap" of "cap" spells AP-) manufactures that prefix
  // and gets read as that spec's case. See #1099.

  // Flushes the void create/teardown background promise chains so seeded benches
  // settle and torn-down benches leave the Map before the next assertion.
  const flushBackground = () => new Promise((r) => setTimeout(r, 0));

  // Builds a settings object with the given global cap. Pass undefined for unlimited.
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

  // Counts only the warnings emitted by the cap's fail-open path, ignoring the
  // unrelated git/worktree warnings the background flow may also log.
  const capWarnCount = () =>
    vi
      .mocked(console.warn)
      .mock.calls.filter(
        (args) =>
          typeof args[0] === "string" &&
          args[0].includes("[bench-manager]") &&
          args[0].includes("settings.json"),
      ).length;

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
    await flushBackground();
    expect(benchManager.getBench("test-project", 1)).toBeUndefined();
    expect(benchManager.getBenches()).toHaveLength(2);

    // Slot freed: create now succeeds.
    const bench = benchManager.createBench("test-project");
    expect(bench.status).toBe("preparing");
    expect(benchManager.getBenches()).toHaveLength(3);
  });

  it("fails open and warns exactly once when settings.json is corrupt (GBL-TC-016)", () => {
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
    expect(capWarnCount()).toBe(1);

    // Second create in the same process must not warn again.
    benchManager.createBench("test-project");
    expect(capWarnCount()).toBe(1);
  });

  it("HR-TC-034 keeps the cap of the last good settings when settings.json no longer parses", () => {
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
    expect(capWarnCount()).toBe(0);
  });

  it("reads the cap via a single loadSettings call and no extra fs reads (GBL-TC-019)", () => {
    seed(1);
    setCap(5);
    vi.mocked(stateService.loadSettings).mockClear();
    vi.mocked(fs.default.readFileSync).mockClear();

    benchManager.createBench("test-project");

    const capReads = vi
      .mocked(stateService.loadSettings)
      .mock.calls.filter((args) => args[0]?.throwOnCorrupt === true);
    expect(capReads).toHaveLength(1);
    expect(fs.default.readFileSync).not.toHaveBeenCalled();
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
      await flushBackground();
      const bench = benchManager.createBench("test-project");
      expect(bench.status).toBe("preparing");
      await flushBackground();
    }

    const all = benchManager.getBenches();
    expect(all).toHaveLength(5);
    expect(all.some((b) => b.status === "error")).toBe(false);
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

// Crash cleanup, graceful degradation, auto-recovery, startup sweep (#657,
// FR-015 / FR-016 / NFR-003). These exercise the ledger-driven hooks the
// supervisor fires when a component plugin crashes, the ledger clearing on
// teardown, and the boot-time orphan sweep.
describe("handleComponentPluginPreRestart", () => {
  it("stops every owned process and compose project, then clears the ledger entry (AC1, AC2)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.stopProcess).mockResolvedValue(undefined);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.handleComponentPluginPreRestart("process");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });

  it("logs a normal-level composeDown success naming the project (CP-TC-073, #894)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);
    const infoSpy = vi.mocked(console.info);

    await benchManager.handleComponentPluginPreRestart("process");

    // A successful pre-restart teardown is now observable at a normal level.
    expect(infoSpy).toHaveBeenCalledWith(
      "[bench-manager] pre-restart cleanup: composeDown(roubo-test-project-bench-1) succeeded for " +
        "plugin 'process' project 'test-project' bench 1",
    );
  });

  it("still warns (and does not log success) when composeDown fails (CP-TC-073, #894)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockRejectedValue(new Error("down boom"));
    const warnSpy = vi.mocked(console.warn);
    const infoSpy = vi.mocked(console.info);

    await benchManager.handleComponentPluginPreRestart("process");

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "[bench-manager] pre-restart cleanup: composeDown(roubo-test-project-bench-1) failed for",
      ),
    );
    // No success log on the failure path.
    expect(infoSpy).not.toHaveBeenCalledWith(expect.stringContaining("succeeded for"));
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });

  it("touches only the crashed plugin's entries, leaving a sibling plugin's resources alone (AC3)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend"],
        composeProjects: [],
      },
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 1,
        processIds: ["database:1:db"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.stopProcess).mockResolvedValue(undefined);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.handleComponentPluginPreRestart("process");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:1:backend");
    expect(processManager.stopProcess).not.toHaveBeenCalledWith("database:1:db");
    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(ledgerService.clearEntry).not.toHaveBeenCalledWith("database", "test-project", 1);
  });

  it("clears the ledger entry even when a stop fails (best-effort)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend"],
        composeProjects: [],
      },
    ]);
    vi.mocked(processManager.stopProcess).mockRejectedValue(new Error("already dead"));

    await benchManager.handleComponentPluginPreRestart("process");

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });

  it("pushes the crashing component to error and broadcasts it (AC2, #886)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginPreRestart("process");

    // The crash is observable as a pushed error transition, not lost to the poll.
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("error");
    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "error",
    );
  });

  it("captures the crashed component so recovery still re-provisions it despite the error push (AC2, #886)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginPreRestart("process");
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("error");

    // Even though the pre-restart hook moved the status off `running`, the
    // recovery hook still brings the component back (the pre-restart hook
    // captured it as pending), so auto-recovery is preserved.
    await benchManager.handleComponentPluginRestarted("process");
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("leaves a stopped component untouched (no spurious error push)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = { name: "backend", status: "stopped", setupComplete: true };

    await benchManager.handleComponentPluginPreRestart("process");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
  });
});

describe("handleComponentPluginBudgetExhausted (#886)", () => {
  it("marks a live bound component error with a budget statusDetail, notifies, and broadcasts (AC4)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginBudgetExhausted("process");

    const updated = benchManager.getBench("test-project", 1)?.components.backend;
    expect(updated?.status).toBe("error");
    expect(updated?.statusDetail).toMatch(/restart budget/i);
    expect(notificationService.createNotification).toHaveBeenCalledWith(bench, "component-error");
    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "error",
    );
  });

  it("surfaces exhaustion on an already-errored component (adds the statusDetail)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = {
      name: "backend",
      status: "error",
      error: "plugin crashed",
      setupComplete: true,
    };

    await benchManager.handleComponentPluginBudgetExhausted("process");

    const updated = benchManager.getBench("test-project", 1)?.components.backend;
    expect(updated?.status).toBe("error");
    expect(updated?.statusDetail).toMatch(/restart budget/i);
  });

  it("leaves a user-stopped component alone (AC4 scope)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = { name: "backend", status: "stopped", setupComplete: true };

    await benchManager.handleComponentPluginBudgetExhausted("process");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("does not touch components bound to a different plugin", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginBudgetExhausted("some-other-plugin");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("running");
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });
});

describe("handleComponentPluginRestarted", () => {
  it("re-provisions a running component bound to the restarted plugin (AC4)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Recovery is scoped to components that were actually up: an active bench
    // whose backend was running when the plugin crashed.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running" };

    await benchManager.handleComponentPluginRestarted("process");

    // The default fixture binds `backend` to plugin `process`, so re-provision
    // drives the process launch path.
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("does not re-launch a stopped component the user never started (AC4 scope)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Active bench, but the backend was stopped (or never started): recovery
    // must not spin it up on an unrelated plugin restart.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "stopped" };

    await benchManager.handleComponentPluginRestarted("process");

    expect(processManager.startProcess).not.toHaveBeenCalled();
  });

  it("re-launches a running component in a degraded (non-active) bench (AC3/AC4)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Degraded bench: the crashed plugin's backend was running, but a sibling is
    // stopped, so the bench is `idle` (active requires every component running).
    // The running backend must still auto-recover; recovery is per-component, not
    // gated on the whole bench being active.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "idle";
    bench.components.backend = { name: "backend", status: "running" };
    bench.components.worker = { name: "worker", status: "stopped" };

    await benchManager.handleComponentPluginRestarted("process");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("skips components bound to a different plugin (graceful degradation, AC3)", async () => {
    const config = makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "dotnet run --project src/Api/Api.csproj" },
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
      },
    });
    setupExistingBench({ config });
    setupProcessMocks();
    // Active bench with a running backend: the only reason not to re-launch is
    // that the restarted plugin does not own this component.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running" };

    // A different plugin restarted: this bench's process component must not be
    // re-launched.
    await benchManager.handleComponentPluginRestarted("some-other-plugin");

    expect(processManager.startProcess).not.toHaveBeenCalled();
  });
});

// A plugin swap (HR-FR-009) re-binds the bench resources to the new process by
// their deterministic handles and never stops one.
describe("handleComponentPluginSwapped", () => {
  beforeEach(async () => {
    const swapState = await import("./plugin-swap-state.js");
    swapState.resetForTests();
  });

  afterEach(async () => {
    const swapState = await import("./plugin-swap-state.js");
    swapState.resetForTests();
  });

  function useLedger(entries: ResourceOwnershipEntry[]) {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue(entries);
    vi.mocked(ledgerService.getEntry).mockImplementation((pluginId, projectId, benchId) =>
      entries.find(
        (e) => e.pluginId === pluginId && e.projectId === projectId && e.benchId === benchId,
      ),
    );
    vi.mocked(dockerService.getComposeProjectName).mockImplementation(
      (projectId, benchNumber) => `roubo-${projectId}-bench-${benchNumber}`,
    );
  }

  function setupSwappedBench() {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running" };
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: true, exitCode: null });
    vi.mocked(dockerService.isComposeProjectRunning).mockResolvedValue(true);
    return bench;
  }

  // Projects 'lantern' and 'harbour' each hold a bench 2; only lantern's binds
  // its 'backend' to the 'process' plugin, and the one ledger entry of a bench
  // 2 under 'process' is lantern's.
  function setupTwoProjectsWithBenchTwo() {
    setupProcessMocks();
    const bound = makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "run" },
          type: "process",
          command: "run",
        },
      },
    });
    const unbound = makeConfig({
      components: {
        backend: {
          plugin: { id: "other" },
          config: { command: "run" },
          type: "process",
          command: "run",
        },
      },
    });
    const projects: Record<string, ReturnType<typeof makeProject>> = {
      lantern: makeProject({ id: "lantern", config: bound }),
      harbour: makeProject({ id: "harbour", config: unbound }),
    };
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [
        makePersistedBench({
          id: 2,
          projectId: "lantern",
          branch: "bench-2",
          workspacePath: "/home/.roubo/workspaces/lantern/bench-2",
        }),
        makePersistedBench({
          id: 2,
          projectId: "harbour",
          branch: "bench-2",
          workspacePath: "/home/.roubo/workspaces/harbour/bench-2",
        }),
      ],
    });
    vi.mocked(projectRegistry.getProject).mockImplementation((id: string) => projects[id]);
    benchManager.initialize();
    const lantern = benchManager.getBench("lantern", 2);
    const harbour = benchManager.getBench("harbour", 2);
    if (!lantern || !harbour) throw new Error("expected both benches");
    useLedger([
      {
        pluginId: "process",
        projectId: "lantern",
        benchId: 2,
        processIds: ["process:2:backend"],
        composeProjects: ["roubo-lantern-bench-2"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: true, exitCode: null });
    return { lantern, harbour };
  }

  it("HR-TC-056 marks only the project's own bench when two projects each hold a bench 2", async () => {
    const { lantern, harbour } = setupTwoProjectsWithBenchTwo();
    vi.mocked(dockerService.isComposeProjectRunning).mockResolvedValue(false);
    const swapState = await import("./plugin-swap-state.js");
    const { serializeBench } = await import("./bench-serializer.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(dockerService.isComposeProjectRunning).toHaveBeenCalledWith("roubo-lantern-bench-2");
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);
    expect(swapState.isBenchStaleFromSwap("harbour", 2)).toBe(false);
    expect(serializeBench(lantern)).toMatchObject({ stale: true, staleFromSwap: true });
    expect(serializeBench(harbour).stale).toBe(false);
    expect(serializeBench(harbour).staleFromSwap).toBeUndefined();
  });

  it("names only the project's own bench as using the plugin", () => {
    setupTwoProjectsWithBenchTwo();
    expect(benchManager.findBenchesUsingPlugin("process")).toEqual([
      { projectId: "lantern", benchId: 2 },
    ]);
    expect(benchManager.findBenchesUsingPlugin("other")).toEqual([]);
  });

  it("HR-TC-056 drops a bench from the swap stale marks when it is restarted with new config", async () => {
    const bench = setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.markPluginStale("process", [{ projectId: "test-project", benchId: 1 }]);
    vi.mocked(pluginManager.invoke).mockResolvedValue({ kind: "process", command: "run" });

    await benchManager.restartBenchWithConfig("test-project", 1);

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
    // The plugin keeps its own mark until it is up and re-bound again.
    expect(swapState.isPluginStale("process")).toBe(true);
    const { serializeBench } = await import("./bench-serializer.js");
    expect(serializeBench(bench).staleFromSwap).toBeUndefined();
  });

  it("HR-TC-056 drops a bench from the swap stale marks when all its components stop", async () => {
    setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.markPluginStale("process", [{ projectId: "test-project", benchId: 1 }]);

    await benchManager.stopAllComponents("test-project", 1);

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
  });

  it("HR-TC-056 drops a cleared bench from the swap stale marks, so a new bench with its number is not stale", async () => {
    setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.markPluginStale("process", [{ projectId: "test-project", benchId: 1 }]);

    benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => expect(benchManager.isBenchLive("test-project", 1)).toBe(false));

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
  });

  function translateCalls(): unknown[] {
    return vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter(([, method]) => method === "translate");
  }

  it("HR-TC-021 keeps the ledger, re-binds each resource by handle and translates on the new process", async () => {
    const bench = setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");
    expect(translateCalls()).toHaveLength(1);
    // The cached descriptor is dropped on the next swap, so the new process is
    // asked again rather than the old process's answer reused.
    await benchManager.handleComponentPluginSwapped("process");
    expect(translateCalls()).toHaveLength(2);

    expect(processManager.getProcessStatus).toHaveBeenCalledWith("process:1:backend");
    expect(dockerService.isComposeProjectRunning).toHaveBeenCalledWith(
      "roubo-test-project-bench-1",
    );
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
    expect(processManager.stopProcess).not.toHaveBeenCalled();
    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(swapState.isPluginStale("process")).toBe(false);
    expect(bench.status).toBe("active");
    expect(bench.components.backend.status).toBe("running");
  });

  it("HR-TC-056 marks the plugin and the bench stale when a resource does not re-bind, and leaves it running", async () => {
    const bench = setupSwappedBench();
    vi.mocked(dockerService.isComposeProjectRunning).mockResolvedValue(false);
    const swapState = await import("./plugin-swap-state.js");
    const { serializeBench } = await import("./bench-serializer.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isPluginStale("process")).toBe(true);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(true);
    expect(serializeBench(bench)).toMatchObject({ stale: true, staleFromSwap: true });
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
    expect(processManager.stopProcess).not.toHaveBeenCalled();
    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(bench.status).toBe("active");
  });

  it("HR-TC-021 does not mark the bench stale for a setup phase process that has exited", async () => {
    const bench = setupSwappedBench();
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend:setup", "process:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockImplementation((id: string) =>
      id === "process:1:backend:setup"
        ? { alive: false, exitCode: 0 }
        : { alive: true, exitCode: null },
    );
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(processManager.getProcessStatus).not.toHaveBeenCalledWith("process:1:backend:setup");
    expect(processManager.getProcessStatus).toHaveBeenCalledWith("process:1:backend");
    expect(swapState.isPluginStale("process")).toBe(false);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
    expect(bench.status).toBe("active");
  });

  it("HR-TC-021 does not mark the bench stale for a migration phase process or a completed one-shot", async () => {
    const bench = setupSwappedBench();
    bench.components.backend = { name: "backend", status: "completed" };
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend:migration", "process:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: false, exitCode: 0 });
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isPluginStale("process")).toBe(false);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
  });

  it("HR-TC-056 still marks the bench stale when its long-running process has exited", async () => {
    setupSwappedBench();
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:1:backend:setup", "process:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: false, exitCode: 1 });
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isPluginStale("process")).toBe(true);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(true);
  });

  it("marks the bench stale when the new process does not translate a bound component", async () => {
    setupSwappedBench();
    vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("translate failed"));
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(true);
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });

  it("names a bound component whose config the next manifest no longer accepts", () => {
    setupSwappedBench();
    const base = {
      id: "process",
      name: "Process",
      version: "2.0.0",
      description: "Runs a host process",
      kind: "component" as const,
      roubo: "^1.3.0",
      entry: "index.js",
      permissions: {
        network: { hosts: [] },
        credentials: { slots: [] },
        filesystem: { paths: [] },
        processes: true,
      },
    };

    expect(
      benchManager.findBindingsBrokenBySwap("process", {
        ...base,
        configSchema: { type: "object", required: ["image"] },
      }),
    ).toEqual(["component 'backend' of bench 1 in project 'test-project'"]);
    expect(
      benchManager.findBindingsBrokenBySwap("process", {
        ...base,
        configSchema: { type: "object" },
      }),
    ).toEqual([]);
  });

  it("queues a component stop that lands in the swap gap until the gap closes", async () => {
    setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.openSwapGap("process");
    try {
      let settled = false;
      const stop = benchManager.stopComponent("test-project", 1, "backend").finally(() => {
        settled = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(settled).toBe(false);
      expect(componentRegistry.resolveBinding).not.toHaveBeenCalled();

      swapState.closeSwapGap("process");
      await stop;
      expect(componentRegistry.resolveBinding).toHaveBeenCalled();
    } finally {
      swapState.closeSwapGap("process");
    }
  });
});

describe("sweepOrphanedComposeProjects", () => {
  it("downs every ledger-recorded roubo-* project and clears the entries (AC5)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 2,
        processIds: ["test-project-bench-2-db"],
        composeProjects: ["roubo-test-project-bench-2"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-2");
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", "test-project", 2);
  });

  it("leaves a non-roubo compose project untouched (AC5)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "rogue",
        projectId: "test-project",
        benchId: 3,
        processIds: [],
        composeProjects: ["someone-elses-stack"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    // The entry is still cleared so the corrupt record does not persist.
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("rogue", "test-project", 3);
  });

  // #1499: a state.json written before the project id existed has rows with no
  // projectId. The sweep still downs their compose projects and clears each row
  // by its own key, so the rows do not outlive the first boot.
  it("reaps and clears a row written before #1499, which has no projectId", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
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
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-other-project-bench-1");
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", undefined, 1);
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("database", "other-project", 1);
  });

  it("is a no-op when the ledger is empty", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });
});

describe("teardown clears the ledger (#657)", () => {
  const flushBackground = () => new Promise((r) => setTimeout(r, 0));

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
    await flushBackground();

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
    await flushBackground();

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
    await flushBackground();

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
  const flushBackground = () => new Promise((r) => setTimeout(r, 0));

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
    await flushBackground();

    expect(pluginManager.unregisterBrokerContext).toHaveBeenCalledWith(
      "process",
      "test-project",
      1,
    );
  });
});

// The host must dispatch a translate-less (imperative) component plugin's
// start/stop/health/cleanup hooks, not just translate (#887).
describe("imperative component dispatch (#887)", () => {
  // A record whose manifest declares componentMode: imperative (plus a schema-
  // shaped permissions block so the BrokerContext's hasPermission derives cleanly).
  const imperativeRecord = (id = "process") =>
    ({
      id,
      manifest: {
        componentMode: "imperative",
        permissions: {
          network: { hosts: [] },
          credentials: { slots: [] },
          filesystem: { paths: [] },
          processes: { executables: ["echo"] },
        },
      },
    }) as unknown as ReturnType<typeof pluginManager.getRecord>;

  it("drives the plugin start hook with a BenchContext instead of translate (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");

    expect(pluginManager.invoke).toHaveBeenCalledWith(
      "process",
      "start",
      expect.objectContaining({
        projectId: "test-project",
        benchId: 1,
        componentName: "backend",
        workspacePath: expect.any(String),
        ports: expect.any(Object),
        env: expect.any(Object),
      }),
    );
    // The declarative translate path is never taken for an imperative plugin.
    expect(pluginManager.invoke).not.toHaveBeenCalledWith(
      "process",
      "translate",
      expect.anything(),
    );
  });

  it("registers the per-bench BrokerContext with the componentName before start (AC3)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");

    expect(pluginManager.registerBrokerContext).toHaveBeenCalledWith(
      "process",
      expect.objectContaining({
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        componentName: "backend",
      }),
    );
  });

  it("drives the component to error when the start hook throws", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("boom"));

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.status).toBe("error");
    expect(bench?.components.backend.error).toBe("boom");
    expect(notificationService.createNotification).toHaveBeenCalled();
  });

  // Each pushed status replaces the component's entry, so the failure has to
  // land on the entry that is live when the hook throws.
  it("drives the component to error when the start hook throws after it reported a status (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation(async () => {
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "starting" } as ComponentStatus);
      throw new Error("spawn echo ENOENT");
    });

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend).toMatchObject({
      status: "error",
      error: "spawn echo ENOENT",
    });
    expect(bench?.components.backend.startedAt).toBeUndefined();
    expect(bench?.status).toBe("error");
    expect(bench?.provisioningSteps).toMatchObject([
      { id: "component:backend", status: "error", error: "spawn echo ENOENT" },
    ]);
  });

  it("stops the component when the stop hook throws after it reported a status (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method !== "stop") return undefined;
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "stopping", error: "stop failed" } as ComponentStatus);
      throw new Error("stop failed");
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.stopComponent("test-project", 1, "backend");

    const component = benchManager.getBench("test-project", 1)?.components.backend;
    expect(component?.status).toBe("stopped");
    expect(component?.error).toBeUndefined();
  });

  it("keeps an error that the plugin reports while the health query runs (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method !== "health") return undefined;
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "error", error: "Exited with code 1" } as ComponentStatus);
      return { status: "running" };
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.refreshComponentStatuses();

    expect(benchManager.getBench("test-project", 1)?.components.backend).toMatchObject({
      status: "error",
      error: "Exited with code 1",
    });
  });

  it("preserves an imperative plugin's error statusDetail rather than clearing it (#898, CP-TC-068 S004-O01)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    // Simulate the plugin's start hook pushing a terminal error with a timeout
    // statusDetail via host.component.reportStatus (which replaces/mutates the
    // live component). The tail marker-clear must NOT wipe that detail on error.
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method === "start") {
        const live = benchManager.getBench("test-project", 1)?.components.backend;
        if (live) {
          live.status = "error";
          live.error = "deploy command timed out after 5000ms";
          live.statusDetail = "Timed out after 5000ms";
        }
      }
      return undefined;
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.status).toBe("error");
    expect(bench?.components.backend.statusDetail).toBe("Timed out after 5000ms");
    expect(notificationService.createNotification).toHaveBeenCalled();
  });

  it("drives stop then cleanup and clears the ledger on stop (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");
    vi.mocked(pluginManager.invoke).mockClear();

    await benchManager.stopComponent("test-project", 1, "backend");

    const methods = vi.mocked(pluginManager.invoke).mock.calls.map((c) => c[1]);
    expect(methods).toEqual(["stop", "cleanup"]);
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
  });

  it("completes stop even when the stop hook throws (best-effort teardown)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method === "stop") throw new Error("stop failed");
      return undefined;
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.stopComponent("test-project", 1, "backend");

    // cleanup still runs and the ledger is still cleared despite the stop failure.
    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "cleanup", expect.anything());
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
  });

  it("pulls status from the plugin health hook on refresh (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method === "health") return { status: "completed" };
      return undefined;
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.refreshComponentStatuses();

    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "health", expect.anything());
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("completed");
  });

  it("bench-level Start launches a sibling when another component's plugin is unavailable", async () => {
    // Mirror the CP-TC-028 fixture shape: `app` bound to an unavailable plugin,
    // `deploy` bound to an available imperative plugin. Bench Start must launch
    // `deploy` even though `app` cannot be dispatched (graceful degradation, #887).
    const config = makeConfig({
      components: {
        app: { plugin: { id: "process" }, config: {} },
        deploy: { plugin: { id: "clasp-deploy-stub" }, config: {} },
      },
      ports: { app: { base: 5000 } },
    });
    setupExistingBench({ config, ports: { app: 5000 } });
    setupProcessMocks();
    vi.mocked(componentRegistry.resolveBinding).mockImplementation((_p: string, name: string) =>
      name === "app"
        ? { reason: "plugin-unavailable", pluginId: "process" }
        : { pluginId: "clasp-deploy-stub", connection: {} as never },
    );
    vi.mocked(pluginManager.getRecord).mockImplementation((id: string) =>
      id === "clasp-deploy-stub" ? imperativeRecord("clasp-deploy-stub") : undefined,
    );
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    benchManager.startAllComponents("test-project", 1);
    // Let the background launch loop run (app throws-and-continues, deploy starts).
    await new Promise((r) => setTimeout(r, 20));

    expect(pluginManager.invoke).toHaveBeenCalledWith(
      "clasp-deploy-stub",
      "start",
      expect.objectContaining({ componentName: "deploy" }),
    );
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.app.status).toBe("error");
  });

  it("per-component Start still throws when the plugin is unavailable (contract preserved)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
      reason: "plugin-unavailable",
      pluginId: "process",
    });

    await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject({
      code: "COMPONENT_NOT_BOUND",
    });
  });

  // The ResourceOwnershipLedger keys entries on (pluginId, projectId, benchId) with no
  // per-component attribution, so a per-component stop must NOT clear the shared
  // entry while a sibling bound to the same imperative plugin is still live, or
  // the sibling's tracked processes would be orphaned from crash cleanup (#887,
  // AC4).
  const twoProcessComponents = () =>
    makeConfig({
      components: {
        backend: { plugin: { id: "process" }, config: {} },
        worker: { plugin: { id: "process" }, config: {} },
      },
    });

  it("keeps the shared ledger entry when a sibling on the same plugin is still live (AC4)", async () => {
    setupExistingBench({ config: twoProcessComponents(), ports: { backend: 5001, worker: 5002 } });
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");
    // `worker` is still running (its broker-spawned processes are tracked under
    // the shared (process, bench) ledger entry) when we stop `backend`.
    const bench = benchManager.getBench("test-project", 1);
    if (bench) bench.components.worker.status = "running";

    await benchManager.stopComponent("test-project", 1, "backend");

    // backend's stop + cleanup still ran, but the shared entry must survive.
    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "cleanup", expect.anything());
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });

  it("clears the shared ledger entry once the last sibling on the plugin is stopped (AC4)", async () => {
    setupExistingBench({ config: twoProcessComponents(), ports: { backend: 5001, worker: 5002 } });
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");
    // `worker` is already stopped, so no sibling relies on the shared entry.
    const bench = benchManager.getBench("test-project", 1);
    if (bench) bench.components.worker.status = "stopped";

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });
});

// ── Component snapshot, stale marker and Restart with new config ──

function snapshotProcessConfig(
  command: string,
  extra: Partial<ReturnType<typeof makeConfig>> = {},
): ReturnType<typeof makeConfig> {
  return makeConfig({
    components: {
      backend: {
        plugin: { id: "process" },
        config: { command },
        type: "process",
        command,
      },
    },
    ports: { backend: { base: 5000 } },
    ...extra,
  });
}

/**
 * Set up an existing bench through initialize() whose persisted record holds a
 * snapshot of `snapshotOf` while the project's live config is `live`. Without
 * `snapshotOf` the record is a legacy one, with no snapshot.
 */
function benchOne() {
  const bench = benchManager.getBench("test-project", 1);
  if (!bench) throw new Error("expected bench 1");
  return bench;
}

function setupSnapshotBench(
  live: ReturnType<typeof makeConfig>,
  snapshotOf?: ReturnType<typeof makeConfig>,
  benchSetupComplete = true,
) {
  const project = makeProject({ config: live });
  const ports = { backend: 5001 };
  vi.mocked(stateService.loadState).mockReturnValue({
    benches: [
      makePersistedBench({
        ports,
        componentSetupState: { backend: true },
        benchSetupComplete,
        ...(snapshotOf && { componentSnapshot: takeComponentSnapshot(snapshotOf) }),
      }),
    ],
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
  return project;
}

// The bench serialiser, imported after the module reset of each test so it
// reads the same project-registry mock the test configures.
let serializeBench: typeof import("./bench-serializer.js").serializeBench;

async function resetSnapshotTestState() {
  serializeBench = (await import("./bench-serializer.js")).serializeBench;
}

describe("component snapshot (HR-FR-003, HR-FR-004)", () => {
  beforeEach(resetSnapshotTestState);

  it("HR-TC-007: a bench set up now stores componentSnapshot on its persisted record, with no stale key", async () => {
    const project = setupCreateBenchMocks();
    project.config = makeConfig({ benches: { max: 5, setup: "npm ci", shell: "bash -lc" } });
    setupProcessMocks();

    const bench = benchManager.createBench("test-project", "feature-branch");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });
    const persisted = vi.mocked(stateService.addBench).mock.calls[0][0];
    expect(persisted.componentSnapshot).toEqual({
      components: project.config.components,
      ports: project.config.ports,
      benches: { setup: "npm ci", shell: "bash -lc" },
      configHash: hashDefinitions(project.config),
      takenAt: expect.any(String),
    });
    expect(persisted).not.toHaveProperty("stale");
    expect(bench.componentSnapshot?.configHash).toBe(hashDefinitions(project.config));
    expect(serializeBench(bench).stale).toBe(false);
  });

  it("HR-TC-007: a roubo.yaml change marks the bench stale, a revert clears it, and a tools-only change does not mark it", async () => {
    const project = setupCreateBenchMocks();
    setupProcessMocks();
    const original = project.config;
    if (!original) throw new Error("expected a config");
    const bench = benchManager.createBench("test-project", "feature-branch");
    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    // 1. Change and save roubo.yaml: the bench reports stale=true.
    project.config = {
      ...original,
      components: {
        backend: { plugin: { id: "process" }, config: { command: "npm run start:new" } },
      },
    };
    expect(serializeBench(bench).stale).toBe(true);

    // 2. The record that would be written has the snapshot and no 'stale' key.
    const record = stateService.toPersistedBench(serializeBench(bench));
    expect(record.componentSnapshot?.components).toEqual(original.components);
    expect(record).not.toHaveProperty("stale");
    // The in-memory bench never holds the flag either: only the serialiser adds it.
    expect(benchManager.getBench("test-project", 1)).not.toHaveProperty("stale");

    // 3. Revert roubo.yaml to the snapshotted content: stale=false.
    project.config = structuredClone(original);
    expect(serializeBench(bench).stale).toBe(false);

    // 4. Change only the tools section: stale=false.
    project.config = {
      ...structuredClone(original),
      tools: [{ type: "browser", name: "App", icon: "globe", url: "http://localhost" }],
    };
    expect(serializeBench(bench).stale).toBe(false);
  });

  it("HR-TC-007: a setup-command change marks a bench stale even after its setup completed", () => {
    const set = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "npm ci" } });
    const live = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "pnpm i" } });
    setupSnapshotBench(live, set, true);

    const bench = benchOne();
    expect(bench.benchSetupComplete).toBe(true);
    expect(serializeBench(bench).stale).toBe(true);
  });

  it("HR-TC-006: a legacy bench record without a snapshot loads, reads the live config, and is never marked stale", async () => {
    const live = snapshotProcessConfig("npm start");
    const project = setupSnapshotBench(live);
    setupProcessMocks();

    // 1. The bench loads without error.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("idle");
    expect(bench.error).toBeUndefined();
    expect(bench.componentSnapshot).toBeUndefined();

    // 2. A roubo.yaml save for the project: the bench is not marked stale, and
    // its next start reads the live definition.
    project.config = snapshotProcessConfig("npm run start:new");
    expect(serializeBench(bench).stale).toBe(false);

    await benchManager.startComponent("test-project", 1, "backend");
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "npm",
      ["run", "start:new"],
      expect.any(Object),
      expect.any(String),
    );
    // Its record gains no snapshot key until it takes one.
    expect(stateService.toPersistedBench(bench)).not.toHaveProperty("componentSnapshot");
  });

  it("a single-component start after a roubo.yaml change keeps the snapshotted definition", async () => {
    setupSnapshotBench(
      snapshotProcessConfig("npm run start:new"),
      snapshotProcessConfig("npm start"),
    );
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "npm",
      ["start"],
      expect.any(Object),
      expect.any(String),
    );
    const bench = benchOne();
    // The start read the snapshot and took no new one.
    expect(bench.componentSnapshot?.components.backend.config).toEqual({ command: "npm start" });
    expect(serializeBench(bench).stale).toBe(true);
  });

  it("a bench reloaded at boot keeps the component definitions of its snapshot", () => {
    const set = snapshotProcessConfig("npm start");
    const live = makeConfig({
      components: {
        backend: { plugin: { id: "process" }, config: { command: "npm start" } },
        worker: { plugin: { id: "process" }, config: { command: "npm run worker" } },
      },
    });
    setupSnapshotBench(live, set);

    const bench = benchOne();
    expect(Object.keys(bench.components)).toEqual(["backend"]);
  });
});

describe("restartBenchWithConfig (HR-FR-005)", () => {
  beforeEach(resetSnapshotTestState);

  it("re-snapshots from the live config, starts the components under it, and clears the stale marker", async () => {
    const live = snapshotProcessConfig("npm run start:new");
    setupSnapshotBench(live, snapshotProcessConfig("npm start"));
    setupProcessMocks();
    const before = benchOne();
    expect(serializeBench(before).stale).toBe(true);

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    expect(bench.componentSnapshot?.configHash).toBe(hashDefinitions(live));
    expect(serializeBench(bench).stale).toBe(false);
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({
        componentSnapshot: expect.objectContaining({ configHash: hashDefinitions(live) }),
      }),
    );
    // The setup command did not change, so bench setup does not run again.
    expect(bench.benchSetupComplete).toBe(true);
    expect(bench.provisioningSteps.some((s) => s.id === "bench-setup")).toBe(false);

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:1:backend",
      "npm",
      ["run", "start:new"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("resets benchSetupComplete when the setup command changed, so the new setup runs on the restart", async () => {
    const set = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "npm ci" } });
    const live = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "pnpm i" } });
    setupSnapshotBench(live, set, true);
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    // The returned bench is the live record and the setup step starts at once, so
    // only its presence is asserted here; the run itself is checked below.
    expect(bench.provisioningSteps[0]).toMatchObject({ id: "bench-setup" });
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(execModule.runCommand).toHaveBeenCalledWith(
      getLoginShell(),
      loginShellScriptArgs("pnpm i"),
      "/home/.roubo/workspaces/test-project/bench-1",
      undefined,
      600_000,
    );
    expect(benchManager.getBench("test-project", 1)?.benchSetupComplete).toBe(true);
  });

  it("runs a component setup command that the live config adds, on the restart", async () => {
    const set = snapshotProcessConfig("npm start");
    const live = makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "npm start", setup: "npm ci" },
          type: "process",
          command: "npm start",
          setup: "npm ci",
        },
      },
      ports: { backend: { base: 5000 } },
    });
    // The bench was set up with no component setup, so its flag reads complete.
    setupSnapshotBench(live, set);
    setupProcessMocks();
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 0, timedOut: false });
    expect(benchOne().components.backend.setupComplete).toBe(true);

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    expect(bench.components.backend.setupComplete).toBe(false);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(processManager.runProcess).toHaveBeenCalledWith(
      "process:1:backend:setup",
      "npm",
      ["ci"],
      expect.any(Object),
      "/home/.roubo/workspaces/test-project/bench-1",
      0,
    );
    expect(benchManager.getBench("test-project", 1)?.components.backend.setupComplete).toBe(true);
  });

  it("keeps a component's setup flag when its setup command did not change", async () => {
    const withSetup = (command: string) =>
      makeConfig({
        components: {
          backend: {
            plugin: { id: "process" },
            config: { command, setup: "npm ci" },
            type: "process",
            command,
            setup: "npm ci",
          },
        },
        ports: { backend: { base: 5000 } },
      });
    setupSnapshotBench(withSetup("npm run start:new"), withSetup("npm start"));
    setupProcessMocks();
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 0, timedOut: false });

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    expect(bench.components.backend.setupComplete).toBe(true);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(processManager.runProcess).not.toHaveBeenCalledWith(
      "process:1:backend:setup",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("rejects a bench that is clearing", async () => {
    setupSnapshotBench(snapshotProcessConfig("npm start"), snapshotProcessConfig("npm start"));
    benchOne().status = "clearing";

    await expect(benchManager.restartBenchWithConfig("test-project", 1)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
  });

  it("rejects an unknown bench", async () => {
    setupSnapshotBench(snapshotProcessConfig("npm start"));

    await expect(benchManager.restartBenchWithConfig("test-project", 9)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("applyStateFileEdit (HR-FR-013)", () => {
  // state.json as these tests hold it: the boot read, then each hand edit and
  // each write the app makes. The state service's read and write of the file
  // are backed by it, and the content the app last knew follows its writes.
  let stateFile = "";
  let known: PersistedState | null = null;

  beforeEach(() => {
    stateFile = "";
    known = null;
    vi.mocked(stateService.rememberState).mockImplementation((data) => {
      known = structuredClone(data);
    });
    vi.mocked(stateService.getKnownState).mockImplementation(() =>
      known === null ? null : structuredClone(known),
    );
    vi.mocked(stateService.saveState).mockImplementation((data) => {
      stateFile = JSON.stringify(data, null, 2);
      known = structuredClone(data);
    });
  });

  function readStateFile(): PersistedState {
    return JSON.parse(stateFile) as PersistedState;
  }

  // The benches of a state.json written before the setup-state fields existed:
  // the records carry no benchSetupComplete and no componentSetupState, which
  // initialize() fills in memory with defaults it never writes.
  function bootRecords(): PersistedBench[] {
    return [
      makePersistedBench({ id: 2, branch: "bench-2", ports: { backend: 5002 } }),
      makePersistedBench({ id: 3, branch: "bench-3", ports: { backend: 5003 } }),
    ];
  }

  function loadBenches() {
    const project = makeProject({ config: makeConfig() });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    const boot = { benches: bootRecords() };
    stateFile = JSON.stringify(boot, null, 2);
    vi.mocked(stateService.loadState).mockReturnValue(boot);
    benchManager.initialize();
    const two = benchManager.getBench("test-project", 2);
    if (!two) throw new Error("expected bench 2");
    two.status = "active";
  }

  // The record that state.json holds for a bench now, with the fields a hand
  // edit changed.
  function record(id: number, edits: Partial<PersistedBench>): PersistedBench {
    const current = readStateFile().benches.find((b) => b.id === id);
    if (!current) throw new Error(`expected a record of bench ${id}`);
    return { ...current, ...edits };
  }

  // Save the records to state.json by hand, and hand what was saved to the reconcile.
  function handEdit(benches: PersistedBench[]) {
    stateFile = JSON.stringify({ benches }, null, 2);
    return benchManager.applyStateFileEdit(readStateFile());
  }

  const none = { applied: [], refused: [], reverted: [], unmatched: [], removed: [] };

  it("HR-TC-029 merges an edited branch into an idle bench", () => {
    loadBenches();

    const edit = handEdit([record(2, {}), record(3, { branch: "feature/new" })]);

    expect(edit).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
    expect(benchManager.getBench("test-project", 3)?.branch).toBe("feature/new");
    expect(stateService.saveState).not.toHaveBeenCalled();
    expect(readStateFile().benches.find((b) => b.id === 3)?.branch).toBe("feature/new");
  });

  it("HR-TC-029 applies a hand edit of one bench after boot with legacy records and reports nothing of untouched fields", () => {
    loadBenches();
    // The legacy records lack the setup-state fields that memory holds.
    const three = benchManager.getBench("test-project", 3);
    expect(three?.benchSetupComplete).toBe(true);
    expect(readStateFile().benches[1]).not.toHaveProperty("benchSetupComplete");
    expect(readStateFile().benches[1]).not.toHaveProperty("componentSetupState");

    const edit = handEdit([record(2, {}), record(3, { branch: "feature/legacy" })]);

    expect(edit).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
    expect(three?.branch).toBe("feature/legacy");
    expect(stateService.saveState).not.toHaveBeenCalled();

    // A second edit is diffed against the first, not against memory.
    const again = handEdit([record(2, {}), record(3, { ports: { backend: 7003 } })]);
    expect(again).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
    expect(three?.ports).toEqual({ backend: 7003 });
    expect(three?.branch).toBe("feature/legacy");
  });

  it("HR-TC-029 refuses an edit of an active bench, which keeps its ports and stays active", () => {
    loadBenches();

    const edit = handEdit([record(2, { ports: { backend: 6002 } }), record(3, {})]);

    expect(edit).toEqual({
      ...none,
      refused: [{ projectId: "test-project", benchId: 2, status: "active" }],
    });
    const two = benchManager.getBench("test-project", 2);
    expect(two?.ports).toEqual({ backend: 5002 });
    expect(two?.status).toBe("active");
  });

  it("HR-TC-029 writes a refused bench back to state.json, so the refused ports never load at the next launch", () => {
    loadBenches();

    handEdit([record(2, { ports: { backend: 6002 } }), record(3, {})]);

    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    const after = readStateFile().benches;
    expect(after.map((b) => b.id)).toEqual([2, 3]);
    expect(after[0]).toMatchObject({ projectId: "test-project", id: 2, ports: { backend: 5002 } });
    // The untouched legacy record is kept as the file held it.
    expect(after[1]).toEqual(bootRecords()[1]);
  });

  it("HR-TC-029 writes an applied bench back when the edit also changed a field that is not hand-editable", () => {
    loadBenches();

    const edit = handEdit([
      record(2, {}),
      record(3, { branch: "feature/new", workspacePath: "/somewhere/else" }),
    ]);

    expect(edit).toEqual({
      ...none,
      applied: [{ projectId: "test-project", benchId: 3 }],
      reverted: [{ projectId: "test-project", benchId: 3, fields: ["workspacePath"] }],
    });
    const three = benchManager.getBench("test-project", 3);
    expect(three?.branch).toBe("feature/new");
    expect(three?.workspacePath).not.toBe("/somewhere/else");
    expect(readStateFile().benches.find((b) => b.id === 3)).toMatchObject({
      branch: "feature/new",
      workspacePath: three?.workspacePath,
    });
  });

  it("HR-TC-029 writes a bench back when the edit changed only its setup state, which is not hand-editable", () => {
    loadBenches();

    const edit = handEdit([record(2, {}), record(3, { benchSetupComplete: false })]);

    expect(edit).toEqual({
      ...none,
      reverted: [{ projectId: "test-project", benchId: 3, fields: ["benchSetupComplete"] }],
    });
    expect(readStateFile().benches.find((b) => b.id === 3)?.benchSetupComplete).toBe(true);
  });

  it.each(["idle", "error"] as const)(
    "HR-TC-029 refuses an edit of an %s bench with one running component, which keeps its ports",
    (status) => {
      loadBenches();
      const three = benchManager.getBench("test-project", 3);
      if (!three) throw new Error("expected bench 3");
      three.status = status;
      three.components = {
        web: { name: "web", status: "running", setupComplete: true },
        worker: {
          name: "worker",
          status: status === "error" ? "error" : "stopped",
          setupComplete: true,
        },
      };

      const edit = handEdit([record(2, {}), record(3, { ports: { backend: 6003 } })]);

      expect(edit).toEqual({
        ...none,
        refused: [{ projectId: "test-project", benchId: 3, status: "active" }],
      });
      expect(benchManager.getBench("test-project", 3)?.ports).toEqual({ backend: 5003 });
      expect(readStateFile().benches.find((b) => b.id === 3)?.ports).toEqual({ backend: 5003 });
      expect(benchRefusedNotice(edit.refused).summary).toBe(
        "Bench state not applied: bench 3 on test-project is active. Stop it first.",
      );
    },
  );

  it("leaves benches whose records did not change as they are and reports nothing", () => {
    loadBenches();

    const edit = handEdit([record(2, {}), record(3, {})]);

    expect(edit).toEqual(none);
    expect(stateService.saveState).not.toHaveBeenCalled();
  });

  it("reports a record with no bench in memory as unmatched, creates no bench, and drops the record from state.json", () => {
    loadBenches();

    const edit = handEdit([
      record(2, {}),
      record(3, {}),
      makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } }),
    ]);

    expect(edit).toEqual({ ...none, unmatched: [{ projectId: "test-project", benchId: 9 }] });
    expect(benchManager.getBench("test-project", 9)).toBeUndefined();
    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    // The file matches memory again, so the next launch loads no bench 9.
    expect(readStateFile()).toEqual({ benches: bootRecords() });
  });

  it("reports a bench whose record the edit removed, keeps the bench, and puts its record back in state.json", () => {
    loadBenches();

    const edit = handEdit([record(2, {})]);

    expect(edit).toEqual({ ...none, removed: [{ projectId: "test-project", benchId: 3 }] });
    expect(benchManager.getBench("test-project", 3)).toBeDefined();
    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    expect(readStateFile()).toEqual({ benches: bootRecords() });

    // The restored record is there for the next edit, which applies cleanly.
    const again = handEdit([record(2, {}), record(3, { branch: "feature/back" })]);
    expect(again).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
  });

  it("restores a removed record and drops an added one in the same write, and reports both", () => {
    loadBenches();

    const edit = handEdit([
      record(2, {}),
      makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } }),
    ]);

    expect(edit).toEqual({
      ...none,
      unmatched: [{ projectId: "test-project", benchId: 9 }],
      removed: [{ projectId: "test-project", benchId: 3 }],
    });
    expect(readStateFile()).toEqual({ benches: bootRecords() });
  });

  it.each(["preparing", "clearing"] as const)(
    "does not report a %s bench with no record as removed, since the app writes or removes it",
    (status) => {
      loadBenches();
      const three = benchManager.getBench("test-project", 3);
      if (!three) throw new Error("expected bench 3");
      three.status = status;

      const edit = handEdit([record(2, {})]);

      expect(edit).toEqual(none);
      expect(stateService.saveState).not.toHaveBeenCalled();
    },
  );

  it("does not report a bench that state.json never held as removed, and never writes a record of it", () => {
    loadBenches();
    // Bench 3 failed before its record was written: it is in memory with
    // status error, and neither the file nor the known content holds it.
    const three = benchManager.getBench("test-project", 3);
    if (!three) throw new Error("expected bench 3");
    three.status = "error";
    const onlyTwo = { benches: [bootRecords()[0]] };
    stateFile = JSON.stringify(onlyTwo, null, 2);
    known = structuredClone(onlyTwo);

    // An edit that changes no bench reports nothing and writes nothing.
    const edit = handEdit([record(2, {})]);
    expect(edit).toEqual(none);
    expect(stateService.saveState).not.toHaveBeenCalled();

    // An unrelated edit that is written back writes no record of bench 3.
    const added = handEdit([
      record(2, {}),
      makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } }),
    ]);
    expect(added).toEqual({ ...none, unmatched: [{ projectId: "test-project", benchId: 9 }] });
    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    expect(readStateFile()).toEqual(onlyTwo);
    expect(benchManager.getBench("test-project", 3)).toBeDefined();
  });
});
