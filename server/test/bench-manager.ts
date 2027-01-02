import { expect, vi, beforeEach } from "vitest";
import type { ComponentConfig } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "./fixtures.js";
import { loginShellScriptArgs } from "../services/env.js";
import type { ResolvedTemplateContext } from "../services/config-parser.js";

/**
 * The bench manager over stand-ins of the services that it calls: the state files, git, Docker,
 * the processes, the terminals and the plugins.
 *
 * Import this module before any server module, so that each one loads over the stand-ins, and call
 * `useBenchManager()` once at the top of the test file. Each test then gets a new bench manager.
 * The tests of a file share the stand-ins, and only the results that `useBenchManager()` sets come
 * back for each test, so a test sets every other result that it needs.
 */

vi.mock("../services/project-registry.js", () => ({
  getProject: vi.fn(),
  getProjects: vi.fn(() => []),
}));

vi.mock("../services/state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/state.js")>();
  return {
    loadState: vi.fn(() => ({ benches: [] })),
    addBench: vi.fn(),
    removeBench: vi.fn(),
    getWorkspacePath: vi.fn(),
    getWorkspacesDir: vi.fn(() => "/home/.roubo/workspaces"),
    getProjectWorkspacesDir: vi.fn((name: string) => `/home/.roubo/workspaces/${name}`),
    updateBench: vi.fn(),
    saveState: vi.fn(),
    rememberState: vi.fn(),
    isLeftOutBench: vi.fn(() => false),
    getLeftOutWorkspaces: vi.fn(() => []),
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

vi.mock("../services/docker.js", () => ({
  readComposeProjectState: vi.fn(async () => "none"),
  composeUp: vi.fn(async () => ({ success: true, stdout: "", stderr: "" })),
  composeRunInit: vi.fn(async () => ({ success: true, stdout: "", stderr: "" })),
  composeStop: vi.fn(),
  composeDown: vi.fn(),
  composeDownByProject: vi.fn(),
  stopRunningContainers: vi.fn(),
  endStartingCommands: vi.fn(),
  readComposeProjectFolders: vi.fn(async () => []),
  hasUnmountedVolumes: vi.fn(async () => false),
  readComposeProjectVolumes: vi.fn(async () => []),
  isStartingContainers: vi.fn(() => false),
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

vi.mock("../services/resource-ownership-ledger.js", () => ({
  getAllEntries: vi.fn(() => []),
  getEntry: vi.fn(),
  clearEntry: vi.fn(),
  recordProcess: vi.fn(),
  recordComposeProject: vi.fn(),
  removeProcess: vi.fn(),
  removeComposeProject: vi.fn(),
  releaseComposeProject: vi.fn(),
  stopComposeProject: vi.fn(),
  stopComposeProjectForAll: vi.fn(),
  isComposeProjectUpForAnother: vi.fn(() => false),
  keepComposeProjects: vi.fn(),
}));

vi.mock("../services/process-manager.js", () => ({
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

vi.mock("../services/port-allocator.js", () => ({
  allocatePorts: vi.fn(),
}));

vi.mock("../services/config-parser.js", () => ({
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

vi.mock("../services/exec.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/exec.js")>()),
  runCommand: vi.fn(),
}));

vi.mock("../services/terminal.js", () => ({
  destroyBenchSessions: vi.fn(),
  createSession: vi.fn(),
  destroySession: vi.fn(),
  getSession: vi.fn(),
  getSessions: vi.fn(() => []),
}));

vi.mock("../services/notification.js", () => ({
  createNotification: vi.fn(),
  dismissBenchLevelForBench: vi.fn(),
  dismissStoppedSetup: vi.fn(),
  noteStoppedSetup: vi.fn(),
  stoppedSetup: vi.fn(() => null),
  dismissOne: vi.fn(),
  dismissBySession: vi.fn(),
  getNotifications: vi.fn(() => []),
}));

vi.mock("../services/sse.js", () => ({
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

vi.mock("../services/claude-settings-local.js", () => ({
  injectPermissions: vi.fn(),
}));

vi.mock("../services/git-helpers.js", () => ({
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
const pluginOf = vi.hoisted(
  () => (componentName: string) =>
    componentName === "db" || componentName === "database" ? "database" : "process",
);
vi.mock("../services/component-plugin-registry.js", () => ({
  boundPluginId: (_projectId: string, componentName: string) => pluginOf(componentName),
  resolveBinding: vi.fn((_projectId: string, componentName: string) => ({
    pluginId: pluginOf(componentName),
    connection: {},
  })),
  isNotBound: (value: unknown) =>
    !!value && typeof value === "object" && "reason" in (value as Record<string, unknown>),
}));

vi.mock("../services/plugin-manager.js", () => ({
  invoke: vi.fn(),
  getConnection: vi.fn(() => ({})),
  getRecord: vi.fn(() => undefined),
  registerComponentPluginHooks: vi.fn(),
  registerBrokerContext: vi.fn(),
  unregisterBrokerContextsOfBench: vi.fn(),
}));

// The missing-plugin enrichment (#978) resolves which marketplace sources
// serve an uninstalled bound plugin. Mocked to serve nothing by default: the real
// resolver fans out across every registered source over the network, and only the
// not-installed tests care about the answer.
vi.mock("../services/marketplace.js", () => ({
  resolveServingSources: vi.fn(async () => []),
}));

export let benchManager: typeof import("../services/bench-manager.js");
export let projectRegistry: typeof import("../services/project-registry.js");
export let stateService: typeof import("../services/state.js");
export let dockerService: typeof import("../services/docker.js");
export let processManager: typeof import("../services/process-manager.js");
export let ledgerService: typeof import("../services/resource-ownership-ledger.js");
export let componentLogStore: typeof import("../services/component-log-store.js");
export let portAllocator: typeof import("../services/port-allocator.js");
export let configParser: typeof import("../services/config-parser.js");
export let execModule: typeof import("../services/exec.js");
export let terminalService: typeof import("../services/terminal.js");
export let notificationService: typeof import("../services/notification.js");
export let sseService: typeof import("../services/sse.js");
export let claudeSettingsLocal: typeof import("../services/claude-settings-local.js");
export let gitHelpers: typeof import("../services/git-helpers.js");
export let fs: typeof import("node:fs");
export let pluginManager: typeof import("../services/plugin-manager.js");
export let componentRegistry: typeof import("../services/component-plugin-registry.js");
export let marketplace: typeof import("../services/marketplace.js");

export function useBenchManager() {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    benchManager = await import("../services/bench-manager.js");
    projectRegistry = await import("../services/project-registry.js");
    stateService = await import("../services/state.js");
    dockerService = await import("../services/docker.js");
    processManager = await import("../services/process-manager.js");
    ledgerService = await import("../services/resource-ownership-ledger.js");
    componentLogStore = await import("../services/component-log-store.js");
    portAllocator = await import("../services/port-allocator.js");
    configParser = await import("../services/config-parser.js");
    execModule = await import("../services/exec.js");
    terminalService = await import("../services/terminal.js");
    notificationService = await import("../services/notification.js");
    sseService = await import("../services/sse.js");
    claudeSettingsLocal = await import("../services/claude-settings-local.js");
    gitHelpers = await import("../services/git-helpers.js");
    fs = (await import("node:fs")).default;
    // clearAllMocks keeps implementations, so restore the ones the worktree
    // removal tests (#1433) override: no files to read, no admin dirs to list.
    vi.mocked(fs.readFileSync).mockReset();
    vi.mocked(fs.readdirSync).mockImplementation((() => []) as never);
    pluginManager = await import("../services/plugin-manager.js");
    componentRegistry = await import("../services/component-plugin-registry.js");
    marketplace = await import("../services/marketplace.js");

    // Re-establish default success impls for the engine-driven host calls, so a
    // prior test's failure override (e.g. setup exitCode 1, or a not-bound
    // resolveBinding) never leaks across the shared module instance.
    vi.mocked(componentRegistry.resolveBinding).mockImplementation(
      (_projectId: string, componentName: string) => ({
        pluginId: pluginOf(componentName),
        connection: {} as never,
      }),
    );
    // The ledger lists nothing unless a test says otherwise.
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    vi.mocked(ledgerService.getEntry).mockReturnValue(undefined);
    // No source serves anything unless a test says otherwise, so a stray
    // not-installed binding degrades to the plain dead end rather than inheriting a
    // previous test's serving sources.
    vi.mocked(marketplace.resolveServingSources).mockResolvedValue([]);
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });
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
      const cc =
        (project?.config?.components?.[componentName] as ComponentConfig | undefined) ?? {};
      return synthesizeDescriptor(cc, p.config ?? {});
    }) as typeof pluginManager.invoke);
  });
}

// Bench setup is the only runCommand call routed through a login shell, so the
// shell flag is what identifies it in the mock call list. Resolve it the same
// way production does rather than hardcoding, since it varies by $SHELL (#996).
export const [LOGIN_SHELL_FLAGS] = loginShellScriptArgs("");

// The trailing runCommand arguments of a bench-scoped provisioning git command:
// the no-prompt env, no timeout or stdin, and the bench's provisioning abort
// signal (#1433).
export const ABORTABLE = [
  { GIT_TERMINAL_PROMPT: "0" },
  undefined,
  undefined,
  { signal: expect.any(AbortSignal) },
] as const;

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

export function setupCreateBenchMocks(overrides?: { project?: ReturnType<typeof makeProject> }) {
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
  vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
  vi.mocked(fs.existsSync).mockReturnValue(false);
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

/** Set the cap on the benches of all projects. No number is no cap. */
export function setCap(maxGlobal?: number): void {
  vi.mocked(stateService.loadSettings).mockReturnValue({
    theme: "dark",
    benches: {
      enforceIssueDependencies: false,
      autoStartComponents: false,
      ...(maxGlobal === undefined ? {} : { maxGlobal }),
    },
  });
}

export function setupDockerServiceMocks() {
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

export function setupProcessMocks() {
  vi.mocked(processManager.startProcess).mockResolvedValue({ pid: 123 });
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
export function setupMetaRepoGitmodulesMocks(submodules: Record<string, string>) {
  // Make existsSync return true for .gitmodules paths, false for everything else
  vi.mocked(fs.existsSync).mockImplementation(
    (p: unknown) => typeof p === "string" && p.endsWith(".gitmodules"),
  );
  vi.mocked(fs.promises.readFile).mockResolvedValue("[submodule]");
  const gitmodulesMap = Object.fromEntries(
    Object.entries(submodules).map(([name, relativePath]) => [name, { path: relativePath }]),
  );
  vi.mocked(gitHelpers.parseGitmodulesWithBranch).mockReturnValue(gitmodulesMap);
  vi.mocked(gitHelpers.resolveSubmoduleBranch).mockResolvedValue("feature/sub-branch");
}

/** `git ls-files --stage -z` output whose gitlinks are `paths`, as the main checkout's index lists them. */
export function gitlinks(...paths: string[]) {
  return {
    code: 0,
    stdout:
      paths.map((p) => `160000 ${"a".repeat(40)} 0\t${p}\0`).join("") +
      `100644 ${"b".repeat(40)} 0\t.gitmodules\0`,
    stderr: "",
  };
}

/** Set up a pre-existing bench via initialize() for tests that don't need to test creation */
export function setupExistingBench(overrides?: {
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

/**
 * Set up an existing bench whose persisted componentSetupState we control.
 *
 * `benchSetupComplete` controls the persisted bench-level setup flag (#997).
 * It defaults to `false`, the state of a bench whose `benches.setup` has not
 * yet run to completion, so a bench-level Start still seeds and runs it.
 */
export function setupBenchWithSetupState(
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

/** The record of a plugin with lifecycle hooks of its own, which can start processes and containers. */
export const imperativeRecord = (id = "process") =>
  ({
    id,
    pluginDir: `/home/.roubo/plugins/${id}`,
    manifest: {
      componentMode: "imperative",
      permissions: {
        network: { hosts: [] },
        credentials: { slots: [] },
        filesystem: { paths: [] },
        processes: { executables: ["echo"] },
        docker: true,
      },
    },
  }) as unknown as ReturnType<typeof pluginManager.getRecord>;
