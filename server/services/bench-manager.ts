import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  AuditEntry,
  Bench,
  BenchStatus,
  BrokerContext,
  BrokerPermissionCategory,
  ComponentLogLine,
  ComponentStatus,
  ComponentStatusValue,
  ComponentConfig,
  ComponentPhase,
  ComposeProjectOrigin,
  MissingPluginResolution,
  MissingPluginSourceOffer,
  PersistedBench,
  PersistedState,
  PluginManifest,
  ProvisioningStep,
  ProvisioningStepStatus,
  RegisteredProject,
  ResourceOwnershipEntry,
  RouboConfig,
  BenchVariant,
  SpecBenchDeliveryRequest,
} from "@roubo/shared";
import {
  COMPONENT_STEP_PREFIX,
  DEFAULT_SPEC_BENCH_DECISION_MODE,
  FIRST_PARTY_SOURCE_ID,
  SPEC_BENCH_DECISION_MODES,
  declaredCategories,
  isSpecBenchDecisionMode,
} from "@roubo/shared";
import type { PermissionCategory } from "@roubo/shared";
import * as projectRegistry from "./project-registry.js";
import * as stateService from "./state.js";
import * as dockerService from "./docker.js";
import type { ContainerStatusResult } from "./docker.js";
import * as processManager from "./process-manager.js";
import * as ledger from "./resource-ownership-ledger.js";
import {
  ROUBO_PROJECT_PREFIX,
  benchOfProject,
  hasOnlyVolumesOfStart,
  listsComposeProject,
} from "./compose-claims.js";
import * as pluginManager from "./plugin-manager.js";
import * as pluginSwapState from "./plugin-swap-state.js";
import { clearBenchRepathed, setUpPathOfBench } from "./project-repath-state.js";
import { validateComponentBindings } from "./component-binding-validator.js";
import * as marketplace from "./marketplace.js";
import {
  boundPluginId,
  resolveBinding,
  isNotBound,
  type NotBound,
} from "./component-plugin-registry.js";
import { runDescriptor, type LifecycleContext } from "./lifecycle-engine.js";
import type { ProvisionDescriptor } from "@roubo/shared/provision-descriptor-schema";
import * as componentLogStore from "./component-log-store.js";
import { AuditLog } from "./audit-log.js";
import * as terminalService from "./terminal.js";
import * as notificationService from "./notification.js";
import * as sseService from "./sse.js";
import { allocatePorts } from "./port-allocator.js";
import {
  buildTemplateContext,
  resolveTemplate,
  resolveServiceEnv,
  type ResolvedTemplateContext,
} from "./config-parser.js";
import { resolveSpawn, runCommand, type RunCommandResult } from "./exec.js";
import {
  canonicalPath,
  findAdminDir,
  findWorktreeEntry,
  listAdminDirs,
  parseWorktreeList,
  linkedAdminDir,
} from "./worktree-registry.js";
import { getLoginShell, loginShellScriptArgs } from "./env.js";
import { assertSafeWorkspacePath, isInside, UnsafePathError } from "../lib/safe-path.js";
import { benchConfig, isBenchStale, takeComponentSnapshot } from "../lib/bench-config.js";
import { pluginProcessId } from "../lib/plugin-process-id.js";
import { resolveFocusedSpec } from "../lib/testbench-spec-discovery.js";
import { resolveTestbenchHost } from "./testbench-host-resolver.js";
import { resolveSpecFolder } from "../lib/spec-folder.js";
import * as variantHosts from "./variant-host-registry.js";
import { isBenchOperable, benchNotOperableMessage } from "./bench-operability.js";
import { injectPermissions } from "./claude-settings-local.js";
import { filterSafeRules } from "./permission-rule-guard.js";
import {
  resolveDefaultBranch,
  resolveHeadBranch,
  parseGitmodulesWithBranch,
  fastForwardLocalBranch,
} from "./git-helpers.js";

export const RESOLVE_DEFAULT_BRANCH_PHASE = "Resolving default branch";
const benches = new Map<string, Bench>();

// Worktree-provisioning promise per in-flight bench, so a caller that needs the
// workspace directory to exist (e.g. issue-assignment launching an agent, or
// checking out a branch) can await readiness instead of racing it. Populated in
// createBench, consumed by whenWorkspaceProvisioned, and removed once the
// promise settles (runWorktreeProvisioning never rejects, see below) or the
// bench is torn down. Absent entry means "nothing to wait for": either the
// bench predates this map (persisted/hydrated) or was never tracked.
const workspaceReady = new Map<string, Promise<void>>();

// Abort handle for each in-flight worktree provisioning (#1433). Teardown aborts
// it, which kills the bench-scoped git commands (`worktree add`, `submodule
// update`) and stops provisioning at its next checkpoint, then waits on
// workspaceReady before it removes anything. That makes teardown the only remover
// of a bench's worktree: without it, a clear during a long submodule clone removed
// the worktree while the clone went on writing into git's admin dir for it.
const provisioningAborts = new Map<string, AbortController>();

// How long teardown waits for aborted provisioning to stop. It covers the kill
// grace in runCommand. The pull-latest fast-forward and submodule update run in
// the main checkout and a clear does not kill them (the update is stopped only
// when it makes no progress), so they can outlast this; provisioning still stops
// before `worktree add` once they return, so nothing is created behind teardown.
const PROVISIONING_STOP_WAIT_MS = 15_000;

// How long a teardown waits for the start hooks of a bench before it calls the stop
// hooks (#2047). A start hook that outlasts it can start nothing (BrokerContext.canStart).
const START_HOOK_STOP_WAIT_MS = 15_000;

// Projects whose benches a forced unregister is removing (#1435). Every path that
// starts worktree provisioning (createBench, Cleanup & Retry) refuses them: a
// worktree added during the wait would be missed by the removal, then dropped with
// the project, and left on disk with no record.
const unregisteringProjects = new Set<string>();

// Set from the shutdown of the server to its next start. Nothing is set up or started
// in between: its records could not be written any more.
let isStopping = false;

function assertNotStopping(): void {
  if (isStopping) throw new BenchError("Roubo is quitting", "INVALID_STATE");
}

function assertNotUnregistering(projectId: string): void {
  if (unregisteringProjects.has(projectId)) {
    throw new BenchError(`Project '${projectId}' is being unregistered`, "PROJECT_NOT_FOUND");
  }
}

// Guards the one-warning-per-process-load contract for a corrupt settings.json
// when the global bench cap is evaluated (GBL-NFR-004). Reset only on process restart.
let corruptedSettingsWarned = false;

// Reads the application-wide bench cap from settings.json. Returns null (unlimited)
// when the cap is absent, null or malformed. On a corrupt settings.json it warns at
// most once per process load and takes the cap of the last settings that parsed in
// this process, as every other settings read does (HR-TC-034), so a hand edit that
// breaks the file does not lift the cap; with no last good settings it fails open
// to unlimited. A readable file costs exactly one loadSettings call (a single fs
// read), so the cap adds no extra I/O to the create path.
function readGlobalBenchCap(): number | null {
  let settings;
  try {
    settings = stateService.loadSettings({ throwOnCorrupt: true });
  } catch {
    if (!corruptedSettingsWarned) {
      console.warn(
        "[bench-manager] settings.json unreadable; using the global bench limit of the last good settings, or unlimited when there are none.",
      );
      corruptedSettingsWarned = true;
    }
    // The fail-open read: the last good settings, or the built-in defaults,
    // which set no cap, when none has parsed yet.
    settings = stateService.loadSettings();
  }
  const max = settings.benches?.maxGlobal;
  return typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : null;
}

/**
 * Whether a component declares a one-time `setup` step, read from the opaque
 * plugin-config block (where the bundled process plugin carries it) rather than
 * a legacy top-level field. This is the only field core consults to seed the
 * initial `setupComplete` flag; it is not a component-type literal or a
 * docker-field branch (#663, NFR-006). The engine owns actually running setup.
 */
export function componentHasSetup(componentConfig: ComponentConfig | undefined): boolean {
  // Prefer the opaque plugin config (the post-migration home of `setup`); fall
  // back to the legacy top-level field still present on pre-migration configs
  // (#652 transition shim, migrated by #664). Either being a non-empty string
  // means the component declares a one-time setup the engine will run once.
  const setup = componentConfig?.config?.setup ?? componentConfig?.setup;
  return typeof setup === "string" && setup.trim().length > 0;
}

/**
 * The one-time setup command a component declares, read from the same fields
 * as `componentHasSetup`, or an empty string when it declares none. Restart
 * with new config compares it across definitions to tell a changed setup.
 */
function componentSetupCommand(componentConfig: ComponentConfig | undefined): string {
  const setup = componentConfig?.config?.setup ?? componentConfig?.setup;
  return typeof setup === "string" ? setup.trim() : "";
}

function resolveComponentOrder(components: Record<string, ComponentConfig>): string[] {
  const names = Object.keys(components);
  const visited = new Set<string>();
  const order: string[] = [];

  function visit(name: string, ancestors: Set<string>) {
    if (visited.has(name)) return;
    if (ancestors.has(name)) {
      // A dependsOn cycle has no valid start order, so reject the whole plan
      // rather than silently break the cycle and start components in an
      // arbitrary order (CP-TC-050). startAllComponents throws before anything
      // launches, so nothing partially starts; callers that must tear a cyclic
      // config down (stopAllComponents) catch this and fall back to an unordered
      // stop, matching the parity matrix ("a cycle is rejected at bench start").
      throw new BenchError(
        `Circular dependency detected in dependsOn: component '${name}' depends on itself through a cycle`,
        "DEPENDENCY_CYCLE",
      );
    }
    ancestors.add(name);
    for (const dep of components[name]?.dependsOn ?? []) {
      if (names.includes(dep)) visit(dep, ancestors);
    }
    ancestors.delete(name);
    visited.add(name);
    order.push(name);
  }

  for (const name of names) visit(name, new Set());
  return order;
}

function getComponentOrder(components: Record<string, ComponentConfig>): string[] {
  const hasDependsOn = Object.values(components).some((s) => s.dependsOn?.length);
  if (hasDependsOn) return resolveComponentOrder(components);

  // Fallback: hardcoded order for configs without dependsOn
  const defaultOrder = ["app", "backend", "frontend"];
  const componentNames = Object.keys(components);
  const known = defaultOrder.filter((n) => componentNames.includes(n));
  const remaining = componentNames.filter((n) => !known.includes(n));
  return [...known, ...remaining];
}

function benchKey(projectId: string, benchId: number): string {
  return `${projectId}:${benchId}`;
}

/** The id of the process that the engine runs for a component of `bench`. */
function componentProcessId(
  pluginId: string,
  bench: Bench,
  componentName: string,
  phase?: "setup" | "migration",
): string {
  const owner = { pluginId, projectId: bench.projectId, benchId: bench.id };
  return pluginProcessId(owner, componentName, phase);
}

function processId(projectId: string, benchId: number, component: string): string {
  return `${projectId}-bench-${benchId}-${component}`;
}

/**
 * Resolves a component of a bench to its bound plugin from the definitions the
 * bench was set up with (HR-FR-003), not from the live roubo.yaml. A bench with
 * no snapshot, or one no longer in the map, resolves against the live config.
 */
function resolveBenchBinding(projectId: string, benchId: number, componentName: string) {
  const snapshot = benches.get(benchKey(projectId, benchId))?.componentSnapshot;
  return resolveBinding(projectId, componentName, snapshot?.components);
}

/**
 * The plugin of a component of a bench, whether that plugin runs or not. What
 * looks for the process of a component asks here, and not `resolveBenchBinding`:
 * the process runs on when its plugin is disabled, or when the project has no
 * valid config (#2030). With no definition left, the ledger names the plugin
 * whose process it lists for the component.
 */
function benchPluginId(
  projectId: string,
  benchId: number,
  componentName: string,
): string | undefined {
  const snapshot = benches.get(benchKey(projectId, benchId))?.componentSnapshot;
  return (
    boundPluginId(projectId, componentName, snapshot?.components) ??
    ledgerRowsOf(projectId, benchId).find(({ pluginId, processIds }) =>
      processIds.includes(pluginProcessId({ pluginId, projectId, benchId }, componentName)),
    )?.pluginId
  );
}

/**
 * The config a bench runs under: the live project config with the bench's
 * snapshot laid over its components, ports and setup command (benchConfig).
 * Undefined when the project is gone or has no valid config.
 */
function configOfBench(bench: Bench | undefined): RouboConfig | undefined {
  if (!bench) return undefined;
  const config = projectRegistry.getProject(bench.projectId)?.config;
  return config ? benchConfig(bench, config) : undefined;
}

/** The components of a bench of state.json, each stopped, as a launch loads them. */
function componentsOfRecord(
  ps: PersistedBench,
  config: RouboConfig,
): Record<string, ComponentStatus> {
  const components: Record<string, ComponentStatus> = {};
  // Legacy benches (from before this field) have no componentSetupState at all: those
  // were created under the old full-provisioning flow, so setup ran.
  // Coerce every component to setupComplete: true for that whole bench.
  // When componentSetupState is present but lacks an entry for a specific
  // component, the component was added to roubo.yaml after the bench was
  // created, so fall back to the same default createBench applies: !setup.
  const isLegacy = ps.componentSetupState === undefined;
  // A bench reads the component definitions it was set up with (HR-FR-003):
  // a legacy record with no snapshot reads the live config.
  const definitions = benchConfig(ps, config);
  for (const [name, componentConfig] of Object.entries(definitions.components)) {
    const persistedFlag = ps.componentSetupState?.[name];
    const setupComplete = isLegacy
      ? true
      : (persistedFlag ?? (componentHasSetup(componentConfig) ? false : true));
    // A runtime-reported URL is durable, so it comes back with the bench
    // (#1206): the one-shot step that minted it usually will not run again.
    // Re-vet it on the way in, exactly as the workspace path is: this
    // is the second admission route for a value that reaches `open` and
    // /bin/sh, and state.json is untrusted on disk, so a persisted URL gets
    // the same gate a freshly reported one does rather than riding in.
    components[name] = {
      name,
      status: "stopped",
      setupComplete,
      url: normalizeReportedUrl(ps.componentUrls?.[name]),
    };
  }
  return components;
}

/**
 * Give each bench of the project that has no components the ones of its record.
 * A bench has none when the server started while the project had no valid
 * config, such as after its folder moved. The registry calls this when a config
 * of the project loads.
 */
export function loadMissingComponents(projectId: string): void {
  const config = projectRegistry.getProject(projectId)?.config;
  if (!config) return;
  const bare = [...benches.values()].filter(
    (bench) => bench.projectId === projectId && Object.keys(bench.components).length === 0,
  );
  if (bare.length === 0) return;
  const records = stateService.loadState().benches;
  for (const bench of bare) {
    const record = records.find((ps) => ps.projectId === projectId && ps.id === bench.id);
    if (record) bench.components = componentsOfRecord(record, config);
  }
}

export function initialize() {
  isStopping = false;
  const persisted = stateService.loadState();
  // The boot read is what a later hand edit of state.json is diffed against
  // until the app next writes the file (HR-FR-013).
  stateService.rememberState(persisted);
  for (const ps of persisted.benches) {
    // workspacePath is read back from ~/.roubo/state.json (untrusted on disk) and
    // later flows into the executable position of spawn() via {{workspace}} command
    // substitution, so it must clear the allowlist barrier before it enters the live
    // bench model (CodeQL #68, js/command-line-injection). A value that fails the
    // allowlist is tampered, corrupt, or rooted at a home directory containing a
    // character outside the allowlist. We cannot safely manage such a bench, but
    // silently dropping it would orphan its worktree with no trace in the UI. Instead
    // load it in an error state with a blank workspacePath: the bench stays visible
    // and clearable, and the tainted value never reaches a spawn/git/fs sink.
    let safeWorkspacePath = "";
    let workspacePathError: string | undefined;
    try {
      safeWorkspacePath = assertSafeWorkspacePath(ps.workspacePath);
    } catch (err) {
      if (!(err instanceof UnsafePathError)) throw err;
      workspacePathError =
        "Persisted workspace path failed the safe-path allowlist; clear this bench to remove it.";
      console.warn(
        `Bench ${ps.projectId}:${ps.id} loaded in error state: unsafe persisted workspace path (${err.message})`,
      );
    }

    const project = projectRegistry.getProject(ps.projectId);
    const components = project?.config ? componentsOfRecord(ps, project.config) : {};

    const bench: Bench = {
      id: ps.id,
      projectId: ps.projectId,
      branch: ps.branch,
      workspacePath: safeWorkspacePath,
      status: workspacePathError ? "error" : "idle",
      error: workspacePathError,
      ports: ps.ports,
      components,
      createdAt: ps.createdAt,
      provisioningSteps: [],
      teardownSteps: [],
      notifications: ps.notifications ?? [],
      assignedContainers: ps.assignedContainers,
      assignedIssue: ps.assignedIssue,
      baseBranch: ps.baseBranch,
      baseCommit: ps.baseCommit,
      injectedJigId: ps.injectedJigId,
      injectedJigSource: ps.injectedJigSource,
      variant: ps.variant,
      focusedSpecPath: ps.focusedSpecPath,
      // The Spec Bench fields come back only when the record carries them, so a
      // bench of any other variant gains no delivery key (SB-TC-008).
      ...(ps.deliveryBindMode !== undefined && { deliveryBindMode: ps.deliveryBindMode }),
      ...(ps.deliveryDecisionMode !== undefined && {
        deliveryDecisionMode: ps.deliveryDecisionMode,
      }),
      ...(ps.deliveryAgentPluginId !== undefined && {
        deliveryAgentPluginId: ps.deliveryAgentPluginId,
      }),
      ...(ps.deliveryAgentParams !== undefined && {
        deliveryAgentParams: { ...ps.deliveryAgentParams },
      }),
      ...(ps.deliveryTokenHash !== undefined && { deliveryTokenHash: ps.deliveryTokenHash }),
      ...(ps.deliveryV3Controls !== undefined && {
        deliveryV3Controls: ps.deliveryV3Controls,
      }),
      ...(ps.deliveryLastViewedSeq !== undefined && {
        deliveryLastViewedSeq: ps.deliveryLastViewedSeq,
      }),
      ...(ps.deliveryLastViewedDeliveryId !== undefined && {
        deliveryLastViewedDeliveryId: ps.deliveryLastViewedDeliveryId,
      }),
      // Benches persisted before this field existed (pre-#997) were provisioned
      // under the old flow, which always ran `benches.setup`, so treat a missing
      // flag as complete rather than re-running setup on their next Start.
      benchSetupComplete: ps.benchSetupComplete ?? true,
      ...(ps.componentSnapshot !== undefined && { componentSnapshot: ps.componentSnapshot }),
    };

    if (!workspacePathError) showStoppedSetup(bench);
    benches.set(benchKey(ps.projectId, ps.id), bench);
  }
}

// Each text names the action that loses no work: Cleanup & Retry deletes the workspace, and
// a workspace whose setup command was stopped can hold changes of the user.
const SETUP_STOPPED_ERRORS: Record<notificationService.StoppedSetup, string> = {
  workspace:
    "Roubo quit before the workspace of this bench was ready. " +
    "Use Cleanup & Retry to prepare it again, or clear the bench.",
  command:
    "Roubo quit before the setup command of this bench ended. " +
    "Start the bench to run the command again, or clear the bench.",
};

/** Show on a bench which part of its setup a quit stopped. Does nothing for each other bench. */
function showStoppedSetup(bench: Bench): void {
  const part = notificationService.stoppedSetup(bench);
  if (!part) return;
  bench.status = "error";
  bench.error = SETUP_STOPPED_ERRORS[part];
}

interface ComponentContainer extends ContainerStatusResult {
  /** The id of the container, when the user assigned it. */
  assignedId?: string;
}

/**
 * The state of the container of each component that has one, by
 * `descriptorKindKey`. The compose containers of all benches take one call to
 * Docker. The descriptor that the engine pushed (the plugin's output) tells core
 * which host resource backs each component; core reads no config docker-field
 * (#663, NFR-006) and never polls the plugin over IPC (NFR-002).
 */
async function readContainerStatuses(
  list: Iterable<Bench>,
): Promise<Map<string, ComponentContainer>> {
  const statuses = new Map<string, ComponentContainer>();
  const composeQueries = new Map<string, { projectName: string; service: string }>();
  for (const bench of list) {
    for (const name of Object.keys(configOfBench(bench)?.components ?? {})) {
      const key = descriptorKindKey(bench.projectId, bench.id, name);
      // An imperative plugin has no ProvisionDescriptor to resolve (there is no
      // translate), so skip the resolve entirely rather than round-trip a
      // translate that would only fail with MethodNotFound (#887).
      const binding = resolveBenchBinding(bench.projectId, bench.id, name);
      if (!isNotBound(binding) && getComponentMode(binding.pluginId) === "imperative") continue;
      const descriptor = await getOrResolveDescriptor(bench.projectId, bench.id, name);
      if (descriptor && descriptor.kind !== "docker") continue;
      const assigned = bench.assignedContainers?.[name];
      if (assigned) {
        // The user owns this container, so no compose project of the bench has
        // it (#2041).
        const assignedId = assigned.containerId;
        const status = await dockerService.getContainerStatusById(assignedId);
        statuses.set(key, { status, id: assignedId, assignedId });
      } else if (descriptor) {
        composeQueries.set(key, {
          projectName: dockerService.getComposeProjectName(bench.projectId, bench.id),
          service: descriptor.service,
        });
      }
    }
  }
  if (composeQueries.size > 0) {
    const found = await dockerService.getContainerStatuses([...composeQueries.values()]);
    for (const [key, { projectName, service }] of composeQueries) {
      statuses.set(
        key,
        found.get(`${projectName}/${service}`) ?? { status: "not_found", id: null },
      );
    }
  }
  return statuses;
}

/** The user can assign or remove a container while Docker answers. */
function isOldAnswer(container: ComponentContainer, bench: Bench, componentName: string): boolean {
  return container.assignedId !== bench.assignedContainers?.[componentName]?.containerId;
}

export async function reconcile() {
  const validBenches: Bench[] = [];
  const workspaceCache = new Map<string, string>();

  for (const bench of benches.values()) {
    // Non-operable benches (blank workspacePath, see bench-operability.ts) already
    // carry their own error state and have no workspace to reconcile: leave them
    // untouched.
    if (!isBenchOperable(bench)) {
      continue;
    }
    // Its workspace can be missing or not complete, and the quit is the cause.
    if (notificationService.stoppedSetup(bench) === "workspace") {
      showStoppedSetup(bench);
      continue;
    }
    if (!fs.existsSync(bench.workspacePath)) {
      bench.status = "error";
      bench.error = "Workspace directory not found";
      continue;
    }

    const project = projectRegistry.getProject(bench.projectId);
    if (!project?.config) continue;

    // The variant's own state (a Spec Bench's spec folder) is its
    // domain's to judge, through the VariantHostRegistry. A bench with no
    // variant host is always sound here.
    const variantState = await variantHosts.verifyVariantState(bench);
    if (!variantState.ok) {
      bench.status = "error";
      bench.error = variantState.error;
      continue;
    }

    // Verify git actually tracks this worktree (directory may exist but be orphaned)
    if (!workspaceCache.has(project.repoPath)) {
      const wtCheck = await execGit(["worktree", "list", "--porcelain"], project.repoPath);
      workspaceCache.set(project.repoPath, wtCheck.code === 0 ? wtCheck.stdout : "");
    }
    const wtOutput = workspaceCache.get(project.repoPath) ?? "";
    // Compared by canonical path: git records the real path, so a symlink above
    // the workspace made a tracked worktree look untracked (#1433).
    if (wtOutput && !findWorktreeEntry(parseWorktreeList(wtOutput), bench.workspacePath)) {
      bench.status = "error";
      bench.error =
        "Worktree directory exists but is not tracked by git: use Cleanup & Retry to fix";
      continue;
    }

    validBenches.push(bench);
  }

  const containerStatuses = await readContainerStatuses(validBenches);

  for (const bench of validBenches) {
    const project = projectRegistry.getProject(bench.projectId);
    if (!project?.config) continue;

    // Reconcile from live HOST state (container / process), never by polling the
    // plugin over IPC (NFR-002). The cached descriptor tells core which host
    // resource backs each component, with no config docker-field read.
    for (const name of Object.keys(benchConfig(bench, project.config).components)) {
      const container = containerStatuses.get(descriptorKindKey(bench.projectId, bench.id, name));
      if (container && isOldAnswer(container, bench, name)) continue;
      const binding = resolveBenchBinding(bench.projectId, bench.id, name);
      const pluginId = isNotBound(binding) ? undefined : binding.pluginId;
      if (container) {
        const newStatus =
          container.status === "running" || container.status === "starting"
            ? container.status
            : "stopped";
        // Populate the container id while the container runs, and clear it
        // otherwise, so a crash-recovery reconcile surfaces the live id (and
        // drops a stale one) the same way the sibling process branch tracks the
        // pid (#892).
        const containerId = newStatus === "running" ? (container.id ?? undefined) : undefined;
        if (bench.components[name]) {
          bench.components[name].status = newStatus;
          bench.components[name].containerId = containerId;
        } else {
          bench.components[name] = { name, status: newStatus, containerId, setupComplete: true };
        }
      } else if (pluginId) {
        const pid = componentProcessId(pluginId, bench, name);
        const procStatus = processManager.getProcessStatus(pid);
        if (procStatus.alive) {
          if (bench.components[name]) {
            bench.components[name].status = "running";
            bench.components[name].pid = processManager.getProcessPid(pid);
          } else {
            bench.components[name] = {
              name,
              status: "running",
              pid: processManager.getProcessPid(pid),
              setupComplete: true,
            };
          }
        }
      }
    }

    updateBenchStatus(bench);
    showStoppedSetup(bench);
  }

  await sweepLeakedWorktrees();
}

/**
 * Removes worktrees that an earlier clear left behind (#1433): git still lists
 * them as `prunable` because their admin dir under `.git/worktrees/` survived
 * the directory. For a meta-repo bench that admin dir holds every submodule
 * clone, so each one can cost gigabytes.
 *
 * Only worktrees Roubo provably owns are removed: prunable (the directory is
 * gone), recorded under the project's workspaces dir, and claimed by no bench.
 * A bench that still claims its path keeps it, since reconcile reports that
 * bench's missing workspace on its own. A bench whose record the start left
 * out also keeps its path. Removal goes through `git worktree remove` one entry
 * at a time, never `git worktree prune`, which would also remove prunable
 * worktrees the user made outside Roubo.
 */
async function sweepLeakedWorktrees(): Promise<void> {
  for (const project of projectRegistry.getProjects()) {
    if (!project.config) continue;
    const wtList = await execGit(["worktree", "list", "--porcelain"], project.repoPath);
    if (wtList.code !== 0) continue;
    const root = canonicalPath(stateService.getProjectWorkspacesDir(project.config.project.name));
    const claimed = new Set<string>();
    for (const bench of benches.values()) {
      if (bench.projectId === project.id && bench.workspacePath) {
        claimed.add(canonicalPath(bench.workspacePath));
      }
    }
    for (const workspacePath of stateService.getLeftOutWorkspaces()) {
      claimed.add(canonicalPath(workspacePath));
    }
    // `git worktree list` omits an admin dir whose `gitdir` file is unreadable,
    // so nothing proves who owns one. Report it rather than remove it.
    const commonDir = await resolveGitCommonDir(project.repoPath);
    if (commonDir) {
      for (const admin of listAdminDirs(commonDir)) {
        if (admin.worktreePath === undefined) {
          console.warn(
            `[bench-manager] Skipped worktree admin dir ${admin.dir} (${project.id}): ` +
              `its gitdir file is unreadable, so its owner is unknown`,
          );
        }
      }
    }
    for (const entry of parseWorktreeList(wtList.stdout)) {
      const entryPath = canonicalPath(entry.path);
      if (!entry.prunable || !entryPath.startsWith(root + path.sep)) continue;
      if (claimed.has(entryPath)) continue;
      const result = await execGit(["worktree", "remove", "--force", entry.path], project.repoPath);
      if (result.code === 0) {
        console.info(`[bench-manager] Removed leaked worktree ${entry.path} (${project.id})`);
      } else {
        console.warn(
          `[bench-manager] Could not remove leaked worktree ${entry.path} (${project.id}): ` +
            `${result.stderr.trim() || `exit code ${result.code}`}`,
        );
      }
    }
  }
}

/**
 * The bench numbers in the names of the workspaces that left-out records have in the folder of
 * this project. Such a record can have no usable `projectId`. The setup of a new bench removes
 * what is in its folder first, so a new bench must not get the folder of such a record.
 */
function leftOutWorkspaceNumbers(projectName: string): Set<number> {
  const folder = canonicalPath(stateService.getProjectWorkspacesDir(projectName));
  return new Set(
    stateService
      .getLeftOutWorkspaces()
      .map(canonicalPath)
      .filter((workspace) => path.dirname(workspace) === folder)
      .map((workspace) => Number(/^bench-(\d+)/.exec(path.basename(workspace))?.[1])),
  );
}

function findNextBenchNumber(
  projectId: string,
  projectName: string,
  maxBenches: number,
): number | null {
  const usedIds = new Set<number>();
  for (const bench of benches.values()) {
    if (bench.projectId === projectId) {
      usedIds.add(bench.id);
    }
  }
  const leftOut = leftOutWorkspaceNumbers(projectName);
  const free = Array.from({ length: maxBenches }, (_, i) => i + 1).filter(
    // state.json still has the record of a bench that the start left out.
    (n) => !usedIds.has(n) && !leftOut.has(n) && !stateService.isLeftOutBench({ projectId, id: n }),
  );
  // The containers of a bench that was removed by force can wait for the startup
  // sweep. A new bench of the same number would get their data, so take another
  // number when there is one (#2065). By name: a row written before #1499 names no
  // project.
  const inLedger = ledger
    .getAllEntries()
    .flatMap((row) => [...row.composeProjects, ...(row.stoppedComposeProjects ?? [])]);
  const isClean = (n: number) =>
    !inLedger.includes(dockerService.getComposeProjectName(projectId, n));
  return free.find(isClean) ?? free[0] ?? null;
}

/**
 * Env for a git command run with an abort signal or an idle timeout. runCommand
 * starts such a command in its own process group, which is a background group
 * when the server has a terminal, so a credential prompt there would stop on
 * SIGTTIN and hang provisioning. This makes git fail instead of showing its own credential
 * prompt. It does not reach ssh: a passphrase or host-key prompt from ssh can
 * still stop, until the command's timeout or an abort kills its group.
 */
const ABORTABLE_GIT_ENV = { GIT_TERMINAL_PROMPT: "0" };

function execGit(args: string[], cwd: string, signal?: AbortSignal) {
  return signal
    ? runCommand("git", args, cwd, ABORTABLE_GIT_ENV, undefined, undefined, { signal })
    : runCommand("git", args, cwd);
}

/**
 * The git dir that holds the main checkout's clone of the submodule at
 * `submodulePath`, or undefined when the main checkout has none (#1434). Asked of
 * the submodule itself, so the answer is right however its git dir is laid out:
 * absorbed under `.git/modules/`, embedded in the submodule, or under a linked
 * worktree's own git dir when `repoPath` is one.
 */
async function findMainCheckoutSubmoduleStore(
  repoPath: string,
  submodulePath: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const checkout = path.join(repoPath, submodulePath);
  if (!fs.existsSync(path.join(checkout, ".git"))) return undefined;
  const result = await execGit(
    ["rev-parse", "--show-toplevel", "--absolute-git-dir"],
    checkout,
    signal,
  );
  const [toplevel, gitDir] = result.stdout.trim().split("\n");
  // A submodule dir that is not a working tree of its own resolves to the
  // superproject, whose git dir is not the submodule's store.
  if (result.code !== 0 || !toplevel || !gitDir) return undefined;
  if (canonicalPath(toplevel) !== canonicalPath(checkout)) return undefined;
  return gitDir;
}

/**
 * Checks a meta-repo workspace's submodules out at the commits its HEAD pins,
 * cloning any that are missing. Runs at provisioning and again when issue
 * assignment switches a bench to a branch that already exists (#1437), whose
 * gitlinks can differ from the ones checked out. `submodulePaths` are the
 * workspace's `.gitmodules` paths. Returns undefined when `signal` aborted the
 * update part way, or `stopped` reported the bench gone; a failed update is
 * reported, not thrown. Git's own credential prompt is always off, with or
 * without a signal: a prompt from a server process would wait for input
 * nobody can give.
 */
export async function updateWorkspaceSubmodules(
  repoPath: string,
  workspacePath: string,
  submodulePaths: string[],
  submoduleInit: RouboConfig["layout"]["submoduleInit"],
  ctx: { benchId: number; signal?: AbortSignal; stopped?: () => boolean },
): Promise<{ ok: boolean; stderr: string } | undefined> {
  const { signal } = ctx;
  const halted = () => signal?.aborted === true || ctx.stopped?.() === true;
  const git = (args: string[]) =>
    runCommand(
      "git",
      args,
      workspacePath,
      ABORTABLE_GIT_ENV,
      undefined,
      undefined,
      signal ? { signal } : {},
    );
  const { reuseMainCheckout, jobs } = submoduleInit ?? {};
  if (reuseMainCheckout) {
    // Borrow objects from the main checkout's store for each submodule, so the
    // bench checks out locally instead of downloading it again (#1434). One at
    // a time: each call writes the shared .git/config. A failure is not fatal:
    // the recursive update below clones that submodule normally.
    for (const submodulePath of submodulePaths) {
      const store = await findMainCheckoutSubmoduleStore(repoPath, submodulePath, signal);
      if (halted()) return undefined;
      if (!store) continue;
      const refResult = await git([
        "submodule",
        "update",
        "--init",
        "--reference",
        store,
        "--",
        submodulePath,
      ]);
      if (halted()) return undefined;
      if (refResult.code !== 0) {
        console.warn(
          `[bench-manager] Could not borrow objects for submodule '${submodulePath}' ` +
            `for bench ${ctx.benchId}, cloning it instead: ${refResult.stderr.trim()}`,
        );
      }
    }
  }

  // Checks out what the loop above initialised, and clones the rest and any
  // nested submodules.
  const subResult = await git([
    "submodule",
    "update",
    "--init",
    "--recursive",
    // Passed whenever set, 1 included: unset, git uses submodule.fetchJobs.
    ...(jobs !== undefined ? ["--jobs", String(jobs)] : []),
  ]);
  if (halted()) return undefined;
  return { ok: subResult.code === 0, stderr: subResult.stderr };
}

/** The repository's common git dir as an absolute path, or undefined. */
async function resolveGitCommonDir(repoPath: string): Promise<string | undefined> {
  const result = await execGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    repoPath,
  );
  const dir = result.stdout.trim();
  return result.code === 0 && dir ? dir : undefined;
}

async function execGitChecked(
  args: string[],
  cwd: string,
  ctx: { benchId: number; workspacePath: string },
): Promise<void> {
  const result = await runCommand("git", args, cwd);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || `exit code ${result.code}`;
    console.error(
      `[bench-manager] Git command failed for bench ${ctx.benchId} ` +
        `at ${ctx.workspacePath}: git ${args.join(" ")}: ${detail}`,
    );
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
}

/**
 * Removes a bench's worktree so that nothing of it is left: neither the
 * workspace directory nor git's admin dir for it under `.git/worktrees/` (#1433).
 *
 * The worktree is looked up in `git worktree list` by canonical path and removed
 * through git at the path git recorded. Git records the real path, so with a
 * symlink above the workspace an exact string match missed a registered
 * worktree, and the directory was then removed with rmSync alone, which leaves
 * the admin dir (and, for a meta-repo, every submodule clone in it) behind.
 *
 * `strict` (teardown, Cleanup & Retry) throws when git fails to remove a
 * registered worktree, so the caller can keep the bench and report the leftover.
 * Otherwise (pre-flight, the provisioning failure path) the bench is being
 * created again at this path, so a git failure does not stop the removal: a
 * locked worktree (a killed `worktree add` leaves one) is removed with a second
 * `--force`, and if git still refuses, the admin dir and the directory are
 * removed by hand. It never runs `git worktree prune`, which is project-wide and
 * would also remove worktrees Roubo does not own.
 *
 * The project can have moved since the workspace was made (HR-FR-014), so the
 * repository is the one that owns the workspace, and not always `projectPath`:
 * see owningRepository.
 *
 * Returns the reason when the workspace directory could not be removed, and the
 * owning repository, or undefined for it when that repository is gone.
 */
async function removeBenchWorktree(
  projectPath: string,
  workspacePath: string,
  ctx: { benchId: number; strict: boolean; label: string },
): Promise<{ leftoverReason?: string; owner: string | undefined }> {
  const owner = await owningRepository(projectPath, workspacePath);
  const repoPath = owner ?? projectPath;
  let removedByGit = false;
  const removeThroughGit = async (target: string) => {
    const args = ["worktree", "remove", "--force", target];
    if (ctx.strict) {
      await execGitChecked(args, repoPath, { benchId: ctx.benchId, workspacePath });
      removedByGit = true;
      return;
    }
    let result = await execGit(args, repoPath);
    if (result.code !== 0) {
      result = await execGit(["worktree", "remove", "--force", "--force", target], repoPath);
    }
    if (result.code === 0) {
      removedByGit = true;
      return;
    }
    const detail = result.stderr.trim() || `exit code ${result.code}`;
    console.warn(
      `[bench-manager] ${ctx.label} worktree remove failed for bench ${ctx.benchId} ` +
        `at ${workspacePath}: ${detail}, removing it by hand instead`,
    );
    const commonDir = await resolveGitCommonDir(repoPath);
    const adminDir = commonDir ? findAdminDir(commonDir, workspacePath) : undefined;
    if (adminDir) {
      try {
        fs.rmSync(adminDir, { recursive: true, force: true });
      } catch (err) {
        console.warn(`[bench-manager] Could not remove worktree admin dir ${adminDir}: ${err}`);
      }
    }
  };

  const wtList = await execGit(["worktree", "list", "--porcelain"], repoPath);
  if (wtList.code !== 0) {
    // Can't determine worktree state: fall back to the forceful path so we
    // don't risk leaving a registered worktree behind.
    await removeThroughGit(workspacePath);
  } else {
    const entry = findWorktreeEntry(parseWorktreeList(wtList.stdout), workspacePath);
    // Registered: 'remove --force' whether or not the directory is present. Git
    // >= 2.39 handles the missing-directory case and touches only this entry.
    if (entry) await removeThroughGit(entry.path);
  }

  // An orphaned directory git does not track, or one a best-effort git remove
  // could not clear.
  if (!removedByGit && fs.existsSync(workspacePath)) {
    try {
      fs.rmSync(workspacePath, { recursive: true, force: true });
    } catch (err) {
      console.warn(
        `[bench-manager] Could not remove workspace directory ` +
          `${workspacePath} for bench ${ctx.benchId}: ${err}`,
      );
      return { leftoverReason: (err as Error).message, owner };
    }
  }
  return { owner };
}

/**
 * The repository that owns the workspace, for the git commands that remove it
 * after the project moved to another path (HR-FR-014):
 *
 * - The repository that the workspace names is still there, so the project was
 *   moved to another clone: that repository, and not the clone of the project.
 * - It is gone, but `projectPath` has the workspace: its folder was moved. Git
 *   refuses to remove the workspace until its link is repaired, so repair it.
 * - It is gone, and `projectPath` does not know the workspace: undefined. A
 *   branch of that name in the clone of the project is not one of the bench.
 *
 * Without a readable link in the workspace, it is `projectPath`.
 */
async function owningRepository(
  projectPath: string,
  workspacePath: string,
): Promise<string | undefined> {
  const admin = linkedAdminDir(workspacePath);
  if (!admin) return projectPath;
  const commonDir = path.dirname(path.dirname(admin.dir));
  // Also when the admin dir is gone: a removal by git that failed part-way
  // deletes it and leaves the workspace.
  if (commonDir === canonicalPath(path.join(projectPath, ".git"))) return projectPath;
  if (admin.exists) {
    // The link names an admin dir of another workspace: git decides, as before.
    if (findAdminDir(commonDir, workspacePath) !== admin.dir) return projectPath;
    return path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir;
  }
  const list = await execGit(["worktree", "list", "--porcelain"], projectPath);
  if (list.code !== 0) return projectPath;
  const entry = findWorktreeEntry(parseWorktreeList(list.stdout), workspacePath);
  if (!entry) return undefined;
  await execGit(["worktree", "repair", entry.path], projectPath);
  return projectPath;
}

/**
 * The path that the workspace of the bench was made from, when the project
 * moved since and that repository is still there. Else the path of the project.
 */
function repositoryOfBench(project: RegisteredProject, benchId: number): string {
  const setUpFrom = setUpPathOfBench(project.id, benchId);
  return setUpFrom !== undefined && fs.existsSync(setUpFrom) ? setUpFrom : project.repoPath;
}

/** Resolves when `promise` settles or after `ms`, whichever is first. */
async function settleWithin(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([promise, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
  if (timer) clearTimeout(timer);
}

/**
 * Starts worktree provisioning for `bench` with its own abort handle and
 * registers it in workspaceReady, so a caller awaiting whenWorkspaceProvisioned
 * and a teardown that aborts it both see this round.
 */
function startWorktreeProvisioning(bench: Bench, project: RegisteredProject): Promise<void> {
  const key = benchKey(bench.projectId, bench.id);
  const controller = new AbortController();
  provisioningAborts.set(key, controller);
  const provisioningPromise = runWorktreeProvisioning(bench, project, controller.signal);
  workspaceReady.set(key, provisioningPromise);
  void provisioningPromise.then(() => {
    if (provisioningAborts.get(key) === controller) provisioningAborts.delete(key);
  });
  return provisioningPromise;
}

function extractFailingSubmodulePath(stderr: string): string | null {
  // An absolute path comes from git's `fatal: clone of '<url>' into submodule
  // path '<abs>' failed` summary, which names the directory rather than the
  // submodule.
  for (const match of stderr.matchAll(/submodule path '([^']+)'/g)) {
    if (!path.isAbsolute(match[1])) return match[1];
  }
  return null;
}

/**
 * The submodule paths recorded in `repoPath`'s index (gitlinks), which is the
 * set a bare `git submodule update` works through. Not `.gitmodules`: a section
 * left behind for a removed submodule would fail as a pathspec git does not know
 * (#1438).
 */
async function listSubmodulePaths(repoPath: string): Promise<string[]> {
  const result = await runCommand("git", ["ls-files", "--stage", "-z"], repoPath);
  if (result.code !== 0) {
    throw new Error(
      `Could not list the submodules in ${repoPath}: ${result.stderr.trim() || "git ls-files exited non-zero"}`,
    );
  }
  const paths = new Set<string>();
  for (const record of result.stdout.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab > 0 && record.startsWith("160000 ")) paths.add(record.slice(tab + 1));
  }
  return [...paths];
}

/** git's own summary lines for a failed submodule clone, printed after the cause. */
const GIT_CLONE_SUMMARY_RE =
  /^(fatal: clone of '.*' into submodule path '.*' failed|Failed to clone )/;

/**
 * The line of git's stderr that explains a failure: the first `fatal:` or
 * `error:` line that is not one of git's clone summaries, else the last
 * non-empty line. With `--progress` the output is mostly `\r`-separated
 * progress updates and a leading `Cloning into`, neither of which says what
 * went wrong, and a failed submodule clone ends with summaries that repeat the
 * URL but drop the cause.
 */
function gitFailureDetail(stderr: string): string | undefined {
  const lines = stderr
    .split(/[\r\n]/)
    .map((l) => l.trim())
    .filter(Boolean);
  return (
    lines.find((l) => /^(fatal|error):/.test(l) && !GIT_CLONE_SUMMARY_RE.test(l)) ?? lines.at(-1)
  );
}

/**
 * How long the pull-latest fetch, and each main-checkout submodule update, may
 * write nothing before Roubo stops it (#1438). They run with `--progress`, so a
 * transfer that is moving writes at least once a second and runs for as long
 * as it needs; a fixed limit killed a large first clone that was still making
 * progress. A step git runs silently, such as the `--remote` fetch inside an
 * already-cloned submodule, still gets the whole window.
 */
const FETCH_IDLE_TIMEOUT_MS = 60_000;
const SUBMODULE_UPDATE_IDLE_TIMEOUT_MS = 300_000;

function makeComponentOnlyProvisioningSteps(componentOrder: string[]): ProvisioningStep[] {
  return componentOrder.map((name) => ({
    id: `${COMPONENT_STEP_PREFIX}${name}`,
    label: `Starting ${name}`,
    status: "pending" as ProvisioningStepStatus,
  }));
}

/**
 * Steps for a bench-level Start (or the auto-start that follows create).
 *
 * The `bench-setup` step is only seeded while the bench's setup command has not
 * yet run to completion. `benches.setup` is documented as running once, after
 * worktree creation, so re-seeding it on every Start would re-run a command such
 * as `npm ci` (which blows away node_modules) on each press of Start, and would
 * re-apply anything non-idempotent in it (#997).
 */
function makeStartProvisioningSteps(
  bench: Bench,
  config: RouboConfig,
  componentOrder: string[],
): ProvisioningStep[] {
  const steps: ProvisioningStep[] = [];
  if (isSetupCommandDue(bench, config)) {
    steps.push({ id: "bench-setup", label: "Running bench setup", status: "pending" });
  }
  steps.push(...makeComponentOnlyProvisioningSteps(componentOrder));
  return steps;
}

function isSetupCommandDue(bench: Bench, config: RouboConfig): boolean {
  return Boolean(config.benches.setup) && bench.benchSetupComplete !== true;
}

function hasStep(steps: ProvisioningStep[], id: string): boolean {
  return steps.some((s) => s.id === id);
}

function makeWorktreeProvisioningSteps(
  isMetaRepo: boolean,
  branchFromDefault: boolean,
): ProvisioningStep[] {
  const workspaceStep: ProvisioningStep = {
    id: "workspace",
    label: "Creating workspace",
    status: "pending",
  };
  const phases: ComponentPhase[] = [];
  if (branchFromDefault) {
    phases.push({ label: RESOLVE_DEFAULT_BRANCH_PHASE, status: "pending" });
  }
  if (isMetaRepo) {
    phases.push({ label: "Initializing submodules", status: "pending" });
  }
  if (phases.length > 0) {
    workspaceStep.phases = phases;
  }
  return [workspaceStep];
}

function updateStep(
  steps: ProvisioningStep[],
  id: string,
  status: ProvisioningStepStatus,
  error?: string,
): void {
  const step = steps.find((s) => s.id === id);
  if (step) {
    step.status = status;
    if (error !== undefined) step.error = error;
  }
}

function extractWorkspacePermissions(projectId: string, workspacePath: string): void {
  try {
    const filePath = path.join(workspacePath, ".claude", "settings.local.json");
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const permissions = (parsed as Record<string, unknown>).permissions;
    if (permissions === null || typeof permissions !== "object" || Array.isArray(permissions))
      return;
    const permsRecord = permissions as Record<string, unknown>;

    const extractStrings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((e): e is string => typeof e === "string") : [];
    const extractedAllow = extractStrings(permsRecord.allow);
    const extractedDeny = extractStrings(permsRecord.deny);
    const extractedAsk = extractStrings(permsRecord.ask);
    if (extractedAllow.length === 0 && extractedDeny.length === 0 && extractedAsk.length === 0)
      return;

    const existing = stateService.getProjectPermissions(projectId);
    // Spread `existing` first: `setProjectPermissions` writes the object
    // verbatim with no read-merge, so any key not restated here (the project's
    // `posture`, for one) would be erased by the harvest.
    //
    // Filter afterwards (AP-TC-081, AP-NFR-001). These rules come out of the
    // bench's own settings file, so they include anything the agent persisted
    // when the user approved it mid-session, and they have never passed the
    // API boundary's guard. Guarding here keeps a path-escaping grant from
    // entering project state and being injected into every later bench.
    stateService.setProjectPermissions(
      projectId,
      filterSafeRules({
        ...existing,
        allow: [...new Set([...existing.allow, ...extractedAllow])],
        deny: [...new Set([...existing.deny, ...extractedDeny])],
        ask: [...new Set([...(existing.ask ?? []), ...extractedAsk])],
      }),
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && !(err instanceof SyntaxError)) {
      console.warn("[bench-manager] extractWorkspacePermissions failed:", err);
    }
  }
}

function makeTeardownSteps(
  componentNames: string[],
  hasDockerComponents: boolean,
  removeWorkspace: boolean,
): ProvisioningStep[] {
  const steps: ProvisioningStep[] = [
    { id: "terminals", label: "Closing terminals", status: "pending" },
  ];
  // Core no longer knows which components are docker-backed (#663), so the
  // process-stop step is shown whenever the bench has any components: stopping a
  // component's engine-spawned process is a no-op when none exists, and a
  // docker-backed component is additionally torn down by the docker-down step.
  if (componentNames.length > 0) {
    steps.push({
      id: "stop-components",
      label: "Stopping components",
      status: "pending",
    });
  }
  if (hasDockerComponents) {
    steps.push({
      id: "docker-down",
      label: "Stopping containers",
      status: "pending",
    });
  }
  steps.push({
    id: "save-permissions",
    label: "Saving permissions",
    status: "pending",
  });
  if (removeWorkspace) {
    steps.push({
      id: "remove-workspace",
      label: "Removing workspace",
      status: "pending",
    });
  }
  steps.push({ id: "cleanup", label: "Cleaning up", status: "pending" });
  return steps;
}

/**
 * True while a bench is still tracked in the in-memory map. Goes false the moment
 * teardown calls `benches.delete` (right after it removes the bench from state.json),
 * so background writers can gate their persists on it: a write for a bench that was
 * cleared mid-flight could overwrite a new bench that has taken its id since. See
 * issue-assignment guarded writes.
 */
export function isBenchLive(projectId: string, benchId: number): boolean {
  return benches.has(benchKey(projectId, benchId));
}

/**
 * Calls off what each bench starts (#2030). Clear, a forced unregister of the
 * project and Cleanup & Retry stop what runs, and a start that waits for one of
 * those, such as for a setup, would start its next process after that. So they
 * abort the signal first. A start that sees it launches nothing more, and writes
 * no status and no record of the bench.
 */
const startAborts = new WeakMap<Bench, AbortController>();

function startAbort(bench: Bench): AbortController {
  const existing = startAborts.get(bench);
  if (existing) return existing;
  const controller = new AbortController();
  startAborts.set(bench, controller);
  return controller;
}

/** How many operations stop a bench now: a removal of the project can overlap a retry. */
const startHolds = new WeakMap<Bench, number>();

/** Calls off the starts of a bench, and refuses a new one until `allowStarts`. */
function callOffStarts(bench: Bench): void {
  startHolds.set(bench, (startHolds.get(bench) ?? 0) + 1);
  startAbort(bench).abort();
  // An imperative plugin starts its processes itself, through the broker.
  pluginManager.unregisterBrokerContextsOfBench(bench.projectId, bench.id);
}

/**
 * Ends one `callOffStarts`, for a bench that stays. When the last one ends, the
 * bench can start again, and shows that nothing starts now: a start that was
 * called off writes nothing.
 */
function allowStarts(bench: Bench): void {
  const holds = (startHolds.get(bench) ?? 1) - 1;
  if (holds > 0) {
    startHolds.set(bench, holds);
    return;
  }
  startHolds.delete(bench);
  startAborts.delete(bench);
  for (const component of Object.values(bench.components)) {
    if (component.startedAt && component.status !== "error") markComponentStopped(component);
  }
  cancelOpenSteps(bench.provisioningSteps);
  if (bench.status === "preparing") {
    bench.status = "error";
    bench.error ??= "The start of the bench was stopped.";
  }
}

function cancelOpenSteps(steps: ProvisioningStep[]): void {
  for (const step of steps) {
    if (step.status === "running" || step.status === "pending") step.status = "cancelled";
  }
}

function startsAreCalledOff(bench: Bench): boolean {
  return startAborts.get(bench)?.signal.aborted === true;
}

/** The `start` hooks of imperative plugins that run now, for each bench. */
const startHooks = new WeakMap<Bench, Set<Promise<unknown>>>();

/** Calls the `start` hook of an imperative plugin, and notes that it runs. */
async function invokeStartHook(
  bench: Bench,
  pluginId: string,
  context: HostBenchContext,
): Promise<void> {
  const running = startHooks.get(bench) ?? new Set();
  startHooks.set(bench, running);
  const hook = pluginManager.invoke(pluginId, "start", context);
  running.add(hook);
  try {
    await hook;
  } finally {
    running.delete(hook);
  }
}

/**
 * Calls the `stop` and the `cleanup` hook of each imperative component, for a teardown
 * of the bench (#2047). Call it after `callOffStarts`, and before what stops the
 * processes and the containers of the bench: that then takes what the hooks left. It
 * never throws, and it ends: a start hook has START_HOOK_STOP_WAIT_MS to end, and each
 * call of a hook has the time limit of `pluginManager.invoke`.
 *
 * The hooks need the broker, which `callOffStarts` took from the plugin. They get one
 * that starts nothing (`BrokerContext.canStart`), so a start hook that hangs cannot
 * start something after the stop (#2030). It goes again at the end.
 */
async function runTeardownHooks(bench: Bench): Promise<void> {
  const { projectId, id: benchId } = bench;
  if (!isBenchOperable(bench)) return;
  await endStartHooks(bench);
  let names = Object.keys(bench.components);
  try {
    names = componentStopOrder(bench).filter((name) => bench.components[name]);
  } catch {
    // A config that gives no order does not keep the hooks from their call.
  }
  for (const name of names) {
    try {
      const pluginId = benchPluginId(projectId, benchId, name);
      if (!pluginId || getComponentMode(pluginId) !== "imperative") continue;
      await runStopHooks(projectId, benchId, name, pluginId, bench);
    } catch (err) {
      console.warn(
        `[bench-manager] teardown of bench ${benchId} could not call the hooks of ` +
          `'${name}': ${(err as Error).message}`,
      );
    }
  }
  pluginManager.unregisterBrokerContextsOfBench(projectId, benchId);
}

/**
 * Waits for the start hooks of a bench to end, for a while. A hook often waits for the
 * process or the containers that it started, so those stop first. When no start hook
 * runs, the stop hooks get to stop them in their own way.
 */
async function endStartHooks(bench: Bench): Promise<void> {
  const hooks = [...(startHooks.get(bench) ?? [])];
  if (hooks.length === 0) return;
  const { projectId, id: benchId } = bench;
  const stopWhatStarts = async () => {
    const own = dockerService.getComposeProjectName(projectId, benchId);
    await Promise.allSettled([
      ...ledgerProcessIds(projectId, benchId).map((id) => processManager.stopProcess(id)),
      ...[own, ...pluginComposeProjects(projectId, benchId)].map((name) =>
        dockerService.endStartingCommands(name),
      ),
    ]);
  };
  const ended = stopWhatStarts()
    // The teardown stops the same things again, and reports what fails.
    .catch(() => {})
    .then(() => Promise.allSettled(hooks))
    .then(() => {});
  await settleWithin(ended, START_HOOK_STOP_WAIT_MS);
}

/**
 * Resolves once a bench's worktree has finished provisioning (`git worktree
 * add` has run, so `workspacePath` exists on disk), whether provisioning
 * succeeded or failed. Callers that spawn a process or run a git command with
 * `cwd: bench.workspacePath` must await this first: nothing here checks
 * `bench.status`, so a bench that ended in "error" still resolves and the
 * caller must check status itself before touching the directory. A bench
 * cleared mid-provisioning resolves early with status "clearing", and its
 * directory may never have been created (#1433).
 *
 * Resolves immediately for a bench this map has no entry for: one whose
 * worktree provisioning already finished and was cleaned up, or one hydrated
 * from persisted state (already provisioned in a prior process).
 */
export function whenWorkspaceProvisioned(projectId: string, benchId: number): Promise<void> {
  return workspaceReady.get(benchKey(projectId, benchId)) ?? Promise.resolve();
}

/**
 * Bench ids currently tracked in the in-memory map for a project, i.e. exactly what
 * the Benches view renders via {@link getBenches}. `unregisterProject`'s active-bench
 * guard reads persisted state, which lags memory during the reservation window
 * (a bench is in the map from `createBench` but has no record until the workspace
 * exists) and forever for a bench whose provisioning failed. Exposing the live ids
 * lets the guard union the two so the two surfaces cannot disagree (#1204).
 */
export function getLiveBenchIds(projectId: string): number[] {
  const ids: number[] = [];
  for (const bench of benches.values()) {
    if (bench.projectId === projectId) ids.push(bench.id);
  }
  return ids;
}

/**
 * Bench ids of a project whose component snapshot no longer matches the live
 * project config (HR-FR-004), sorted. A roubo.yaml apply names them in its
 * notice, so the count reads the same as the stale markers on the bench cards.
 */
export function getStaleBenchIds(projectId: string): number[] {
  const config = projectRegistry.getProject(projectId)?.config;
  const ids: number[] = [];
  for (const bench of benches.values()) {
    if (bench.projectId === projectId && isBenchStale(bench, config)) ids.push(bench.id);
  }
  return ids.sort((a, b) => a - b);
}

/**
 * Drop every in-memory bench entry for a project and return how many were removed.
 * Called on `unregisterProject`'s force path: the map is what `readGlobalBenchCap`
 * measures (`benches.size`), so entries left behind keep consuming global-cap slots
 * until the app restarts (#1204). Map-entry removal only: the force path stops
 * each bench and removes its workspace first, through removeProjectBenchWorkspaces.
 */
export function dropProjectBenches(projectId: string): number {
  let removed = 0;
  for (const [key, bench] of benches) {
    if (bench.projectId === projectId) {
      benches.delete(key);
      workspaceReady.delete(key);
      removed++;
    }
  }
  return removed;
}

/**
 * Removes the workspace and git's admin dir of every bench of a project that is
 * being force-unregistered (#1435). Called before the bench records are dropped,
 * because afterwards Roubo no longer knows the project and nothing would remove
 * them. The targets are the union of the in-memory benches and `persisted`, by id.
 *
 * In-flight provisioning is aborted and awaited first, as in teardown, so a
 * `worktree add` or `submodule update` cannot recreate what is removed. Then each
 * bench is stopped as Clear stops it (#1441): terminals, component processes,
 * compose projects, and the per-bench in-memory state. Its compose project leaves
 * the ledger only when it was taken down. Each of those steps is best effort, and
 * a failure is logged. Removal is
 * not strict: the project is going away, so a worktree git refuses to remove is
 * removed by hand. A dirty workspace is removed too. Bench branches are kept, so
 * committed work survives.
 *
 * When `repoPath` is missing, the benches are still stopped, but nothing is
 * removed: without the repo the worktrees cannot be removed through git. Each
 * workspace path is logged instead.
 *
 * createBench refuses the project until this returns. The caller drops the
 * records in the same tick, so no bench can be reserved in between.
 *
 * Returns the workspace paths that are still on disk.
 */
export async function removeProjectBenchWorkspaces(
  projectId: string,
  repoPath: string,
  persisted: { id: number; workspacePath: string }[],
): Promise<{ leftovers: string[] }> {
  unregisteringProjects.add(projectId);
  const own = [...benches.values()].filter((bench) => bench.projectId === projectId);
  own.forEach(callOffStarts);
  try {
    return await removeWorkspacesOf(projectId, repoPath, persisted);
  } finally {
    own.forEach(allowStarts);
    unregisteringProjects.delete(projectId);
  }
}

async function removeWorkspacesOf(
  projectId: string,
  repoPath: string,
  persisted: { id: number; workspacePath: string }[],
): Promise<{ leftovers: string[] }> {
  const targets = new Map<number, string>();
  for (const record of persisted) targets.set(record.id, record.workspacePath);
  const provisioning: Promise<void>[] = [];
  for (const [key, bench] of benches) {
    if (bench.projectId !== projectId) continue;
    targets.set(bench.id, bench.workspacePath);
    provisioningAborts.get(key)?.abort();
    const ready = workspaceReady.get(key);
    if (ready) provisioning.push(settleWithin(ready, PROVISIONING_STOP_WAIT_MS));
  }
  await Promise.all(provisioning);

  // Stop what runs in each bench while its workspace, which holds the compose
  // file, is still there (#1441). Once the records are dropped nothing stops it.
  // A bench with only a persisted record has no component map, so the project's
  // configured component names cover it.
  const configured = Object.keys(projectRegistry.getProject(projectId)?.config?.components ?? {});
  for (const [benchId, workspacePath] of targets) {
    const live = benches.get(benchKey(projectId, benchId));
    const names = new Set([...configured, ...Object.keys(live?.components ?? {})]);
    await stopBenchForUnregister(projectId, benchId, workspacePath, [...names]);
  }

  const leftovers: string[] = [];
  if (!fs.existsSync(repoPath)) {
    for (const [benchId, workspacePath] of targets) {
      console.warn(
        `[bench-manager] Force unregister of '${projectId}': repository ${repoPath} is ` +
          `missing, so bench ${benchId}'s workspace ${workspacePath} and its git admin ` +
          `dir stay on disk`,
      );
      leftovers.push(workspacePath);
    }
    return { leftovers };
  }

  // One at a time: every removal takes the same repository's git lock.
  for (const [benchId, workspacePath] of targets) {
    const { leftoverReason } = await removeBenchWorktree(repoPath, workspacePath, {
      benchId,
      strict: false,
      label: "Force unregister",
    });
    if (leftoverReason !== undefined) {
      console.warn(
        `[bench-manager] Force unregister of '${projectId}': bench ${benchId}'s ` +
          `workspace ${workspacePath} stays on disk: ${leftoverReason}`,
      );
      leftovers.push(workspacePath);
    }
  }
  return { leftovers };
}

/**
 * Clear's stop steps and cleanup, for a bench a forced unregister drops (#1441):
 * close terminals, stop component processes, take compose projects down, clear
 * the bench's ledger rows, then clearBenchRuntimeState.
 * Unlike Clear, each step is best effort: a failure is logged and the rest still
 * run, because the unregister goes ahead regardless.
 */
async function stopBenchForUnregister(
  projectId: string,
  benchId: number,
  workspacePath: string,
  componentNames: string[],
): Promise<void> {
  const attempt = async (what: string, step: () => unknown): Promise<boolean> => {
    try {
      await step();
      return true;
    } catch (err) {
      console.warn(
        `[bench-manager] Force unregister of '${projectId}': ${what} failed for ` +
          `bench ${benchId}: ${(err as Error).message}`,
      );
      return false;
    }
  };

  await attempt("closing terminals", () =>
    terminalService.destroyBenchSessions(projectId, benchId),
  );

  const live = benches.get(benchKey(projectId, benchId));
  if (live) await runTeardownHooks(live);

  // A docker-backed component is left for compose down, as in Clear (#663).
  const processIds = new Set<string>();
  for (const name of componentNames) {
    if (isDockerComponent(projectId, benchId, name)) continue;
    processIds.add(processId(projectId, benchId, name));
    await attempt(`finding the plugin of component ${name}`, () => {
      const pluginId = benchPluginId(projectId, benchId, name);
      if (pluginId) processIds.add(pluginProcessId({ pluginId, projectId, benchId }, name));
    });
  }
  await attempt("reading the ledger", () => {
    for (const id of ledgerProcessIds(projectId, benchId)) processIds.add(id);
  });
  for (const id of processIds) {
    await attempt(`stopProcess(${id})`, () => processManager.stopProcess(id));
  }

  const composeProject = dockerService.getComposeProjectName(projectId, benchId);
  let composeDownFailed = false;
  let hasContainers = false;
  await attempt("reading the ledger", () => {
    hasContainers = hasContainersToTakeDown(projectId, benchId, componentNames);
  });
  if (hasContainers) {
    composeDownFailed = !(await attempt(`composeDown(${composeProject})`, () =>
      takeContainersDown(projectId, benchId, componentNames, workspacePath),
    ));
  }

  // The ledger is the only record of the compose projects once the bench is
  // dropped, so they stay when compose down failed: the startup sweep then takes
  // down the one of the bench, and names each other one in the log. Its process rows
  // go either way, since the processes were stopped above. Rows key on the project, so
  // another project's bench with the same id keeps its rows (#1499).
  if (composeDownFailed) {
    console.warn(
      `[bench-manager] Force unregister of '${projectId}': bench ${benchId}'s compose ` +
        `project stays in the ledger for the startup sweep`,
    );
    await attempt("leaving its containers to the startup sweep", () =>
      leaveContainersToSweep(projectId, benchId),
    );
  } else {
    await attempt("clearing its ledger rows", () => clearLedgerForBench(projectId, benchId));
  }

  await attempt("clearing its state", () => clearBenchRuntimeState(projectId, benchId));
}

/**
 * Leaves the containers of `projectId`'s bench `benchId`, running or stopped, to
 * the startup sweep, and takes its processes from the ledger. An entry with nothing
 * left is dropped.
 */
function leaveContainersToSweep(projectId: string, benchId: number): void {
  for (const entry of ledgerRowsOf(projectId, benchId)) {
    const { pluginId, composeProjects, stoppedComposeProjects = [] } = entry;
    ledger.keepComposeProjects(pluginId, projectId, benchId, [
      ...composeProjects,
      ...stoppedComposeProjects,
    ]);
  }
}

export interface CreateBenchOptions {
  // Variant discriminator. For "testbench" and "specbench", focusedSpecPath is
  // required and validated for containment before the bench is reserved.
  variant?: BenchVariant;
  // Absolute (or repo-relative) path to the focused spec: the test-cases.json a
  // TestBench focuses on (resolveFocusedSpec), or the `.specifications/<slug>`
  // folder a Spec Bench delivers (resolveSpecFolder). An out-of-repo, malformed
  // or missing path throws BenchError("INVALID_FOCUS").
  focusedSpecPath?: string;
  // Spec Bench only, and required for it: how the bench binds to its delivery.
  delivery?: SpecBenchDeliveryRequest;
}

export function createBench(
  projectId: string,
  branch?: string,
  options: CreateBenchOptions = {},
): Bench {
  const project = projectRegistry.getProject(projectId);
  if (!project || !project.configValid || !project.config) {
    throw new BenchError(
      `Project '${projectId}' not found or has invalid config`,
      "PROJECT_NOT_FOUND",
    );
  }
  assertNotUnregistering(projectId);
  assertNotStopping();

  // TestBench variant: require + validate the focused spec path before any bench
  // slot is reserved, so a bad path fails fast with no side effects. The resolved
  // absolute path is what we persist (laundered through the containment barrier).
  let resolvedFocusedSpecPath: string | undefined;
  if (options.variant === "testbench") {
    if (options.focusedSpecPath === undefined) {
      throw new BenchError("focusedSpecPath is required for a testbench variant", "INVALID_FOCUS");
    }
    try {
      resolvedFocusedSpecPath = resolveFocusedSpec(
        project.repoPath,
        options.focusedSpecPath,
      ).resolvedPath;
    } catch (err) {
      throw new BenchError(`Invalid focusedSpecPath: ${(err as Error).message}`, "INVALID_FOCUS");
    }
  } else if (options.variant === "specbench") {
    // A Spec Bench needs its domain's host: without it the bench manager could
    // not root its components or release its delivery session, so refuse it up front.
    if (variantHosts.getVariantHost("specbench") === undefined) {
      throw new BenchError("variant specbench has no registered host", "INVALID_VARIANT");
    }
    if (options.delivery?.mode !== "launch" && options.delivery?.mode !== "attach") {
      throw new BenchError(
        "delivery.mode must be launch or attach for a specbench variant",
        "INVALID_DELIVERY",
      );
    }
    if (
      options.delivery.mode === "launch" &&
      options.delivery.decisionMode !== undefined &&
      !isSpecBenchDecisionMode(options.delivery.decisionMode)
    ) {
      throw new BenchError(
        `delivery.decisionMode must be one of ${SPEC_BENCH_DECISION_MODES.join(", ")}`,
        "INVALID_DECISION_MODE",
      );
    }
    if (options.focusedSpecPath === undefined) {
      throw new BenchError("focusedSpecPath is required for a specbench variant", "INVALID_FOCUS");
    }
    try {
      resolvedFocusedSpecPath = resolveSpecFolder(
        project.repoPath,
        options.focusedSpecPath,
      ).resolvedPath;
    } catch (err) {
      throw new BenchError(`Invalid focusedSpecPath: ${(err as Error).message}`, "INVALID_FOCUS");
    }
  } else if (options.variant !== undefined) {
    throw new BenchError(`Unknown variant '${String(options.variant)}'`, "INVALID_VARIANT");
  }

  // The bench keeps the component definitions it is set up with (HR-FR-003):
  // components, ports and the setup command come from this snapshot from now
  // on, and only 'Restart with new config' replaces it.
  const componentSnapshot = takeComponentSnapshot(project.config);
  const config = benchConfig({ componentSnapshot }, project.config);
  // No `await` between findNextBenchNumber and benches.set: this guarantees atomic
  // bench reservation in Node.js single-threaded event loop. Do not add async
  // operations between here and the benches.set() call below.
  const benchNumber = findNextBenchNumber(projectId, config.project.name, config.benches.max);
  if (benchNumber === null) {
    throw new BenchError(
      `No available benches for '${projectId}' (max: ${config.benches.max})`,
      "NO_BENCHES",
    );
  }

  // Application-wide cap, on top of the per-Project cap above (which takes
  // precedence when tighter). Every Map entry counts, including in-flight
  // `preparing` and failed `error` benches, because the cap governs host load,
  // not just healthy benches. This stays inside the synchronous reservation
  // block so a parallel create observes an already-reserved slot.
  const maxGlobal = readGlobalBenchCap();
  if (maxGlobal !== null && benches.size >= maxGlobal) {
    throw new BenchError(
      `Global bench limit reached: ${benches.size} of ${maxGlobal} benches in use.`,
      "GLOBAL_CAP_REACHED",
    );
  }

  const ports = allocatePorts(config, benchNumber);
  const workspacePath = stateService.getWorkspacePath(config.project.name, benchNumber, branch);
  const branchName = branch ?? `bench-${benchNumber}`;
  const isMetaRepo = config.layout.type === "meta-repo" && !!config.layout.submodules;

  const components: Record<string, ComponentStatus> = {};
  for (const [name, componentConfig] of Object.entries(config.components)) {
    components[name] = {
      name,
      status: "stopped",
      setupComplete: !componentHasSetup(componentConfig),
    };
  }

  const bench: Bench = {
    id: benchNumber,
    projectId,
    branch: branchName,
    workspacePath: workspacePath,
    status: "preparing",
    ports,
    components,
    createdAt: new Date().toISOString(),
    provisioningSteps: makeWorktreeProvisioningSteps(
      isMetaRepo,
      project.settings.worktreeSource.branchFromDefault,
    ),
    teardownSteps: [],
    notifications: [],
    variant: options.variant,
    focusedSpecPath: resolvedFocusedSpecPath,
    ...(options.variant === "specbench" &&
      options.delivery && { deliveryBindMode: options.delivery.mode }),
    // Only a launch-mode bench starts with a decision mode: it hands the mode to
    // the session it launches (SB-FR-031). An attached bench starts with none,
    // and takes the mode of its delivery once its record or a mode.changed
    // event states one (SB-FR-032).
    ...(options.variant === "specbench" &&
      options.delivery?.mode === "launch" && {
        deliveryDecisionMode: options.delivery.decisionMode ?? DEFAULT_SPEC_BENCH_DECISION_MODE,
      }),
    // Only a launch-mode bench holds a chosen agent plugin, and only when the
    // set-up named one: absent means each launch resolves the default (#1616).
    ...(options.variant === "specbench" &&
      options.delivery?.mode === "launch" &&
      options.delivery.agentPluginId !== undefined && {
        deliveryAgentPluginId: options.delivery.agentPluginId,
      }),
    // The model and the effort of the main session, chosen at set-up for a
    // launch-mode bench. An attached bench launches nothing at set-up, so it
    // holds neither.
    ...(options.variant === "specbench" &&
      options.delivery?.mode === "launch" &&
      options.delivery.agentParams !== undefined && {
        deliveryAgentParams: { ...options.delivery.agentParams },
      }),
    // Seeded false even when the project defines no `benches.setup`, so that a
    // setup command added to roubo.yaml later still runs once on this bench
    // (#997). Recording `true` here would be indistinguishable from a genuine
    // completion after hydration, and the command would never run. The flag is
    // inert without a setup command: both the step seeding and the run block
    // gate on `config.benches.setup` as well.
    benchSetupComplete: false,
    componentSnapshot,
  };

  const key = benchKey(projectId, benchNumber);
  benches.set(key, bench);
  // Started here (not inside runCreateBenchBackground) so the promise is in
  // workspaceReady before createBench returns: a caller synchronously
  // following up with whenWorkspaceProvisioned must never observe a gap where
  // the bench is tracked but nothing to await yet.
  const provisioningPromise = startWorktreeProvisioning(bench, project);
  trackSetup(runCreateBenchBackground(bench, project, provisioningPromise));
  return bench;
}

/**
 * What sets benches up and starts them in the background, for `stopSetups`. Also the Clear
 * of a bench whose workspace is not ready: with no record yet, nothing else would show what
 * that Clear leaves on disk.
 */
const runningSetups = new Set<Promise<void>>();

function trackSetup(run: Promise<void>): void {
  runningSetups.add(run);
  void run.finally(() => runningSetups.delete(run));
}

// How long a quit waits for the setups that it stopped. It covers the kill grace of
// runCommand, and leaves the rest of the shutdown enough of the 20 seconds that the
// desktop app gives the server.
const QUIT_STOP_WAIT_MS = 8_000;

/**
 * Stop each setup of a bench for the shutdown of the server (#2355), and wait for its
 * end. The record of such a bench notes it, so the next start shows it, also for a
 * bench that had no record yet because its workspace was not ready. A pull in the main
 * checkout is not killed, as in Clear: when it outlasts the wait, it goes on without
 * Roubo, and nothing is created after it.
 */
export async function stopSetups(): Promise<void> {
  isStopping = true;
  const stopped = new Map<Bench, notificationService.StoppedSetup>();
  const provisionings: Promise<void>[] = [];
  for (const [key, bench] of benches) {
    if (bench.status !== "preparing") continue;
    const provisioning = provisioningAborts.get(key);
    const setup = bench.provisioningSteps.find((step) => step.id === "bench-setup");
    const isSetupOpen = setup?.status === "pending" || setup?.status === "running";
    const part = provisioning ? "workspace" : isSetupOpen ? "command" : null;
    if (part) {
      // First, so that what waits for the workspace sees that there is none.
      bench.status = "error";
      bench.error = SETUP_STOPPED_ERRORS[part];
      stopped.set(bench, part);
      // Steps that are there below are then of a Clear during this stop.
      bench.teardownSteps = [];
    }
    provisioning?.abort();
    callOffStarts(bench);
    cancelOpenSteps(bench.provisioningSteps);
    provisionings.push(whenWorkspaceProvisioned(bench.projectId, bench.id));
  }
  await settleWithin(
    Promise.all([...runningSetups, ...provisionings]).then(() => undefined),
    QUIT_STOP_WAIT_MS,
  );
  const recorded = new Set(
    stateService.loadState().benches.map((b) => benchKey(b.projectId, b.id)),
  );
  for (const [key, bench] of benches) {
    // A Clear that did not end, or failed, keeps the record that the bench has. A bench with no
    // record gets one.
    if (bench.teardownSteps.length > 0) {
      if (recorded.has(key)) stopped.delete(bench);
      else stopped.set(bench, "workspace");
    }
    const part = stopped.get(bench);
    if (!part) continue;
    notificationService.noteStoppedSetup(bench, part);
    stateService.addBench(stateService.toPersistedBench(bench));
  }
}

function markBackgroundError(bench: Bench, err: Error): void {
  bench.status = "error";
  bench.error = err.message;
  const failedStep = bench.provisioningSteps.find((s) => s.status === "running");
  if (failedStep) {
    failedStep.status = "error";
    failedStep.error = err.message;
  }
}

/**
 * Runs the project's `benches.setup` command line in the bench workspace, and
 * keeps its output as the bench's `bench-setup` command logs. Resolves with exit
 * code 0 when the project declares no setup command. `signal` stops the command.
 */
async function runBenchSetupCommand(
  bench: Bench,
  config: RouboConfig,
  signal: AbortSignal,
): Promise<RunCommandResult> {
  const setup = config.benches.setup;
  if (!setup) return { code: 0, stdout: "", stderr: "" };
  // Run through the user's login shell instead of spawning parsed argv
  // directly (#996). `benches.setup` is a shell command line, not a bare
  // binary invocation: `&&` chaining, redirection, and shell functions such
  // as `nvm` only work when a shell interprets the string. Splitting it into
  // argv instead made a value like `cd roubo && nvm use && npm i` fail
  // SILENTLY: it spawned /usr/bin/cd (macOS ships one, a POSIX shell script)
  // with `&&`, `nvm`, and `npm` as literal arguments, which does nothing and
  // exits 0, so the step was marked done and nothing was ever installed.
  // loginShellScriptArgs picks the flags: see its doc comment for why zsh
  // additionally needs `-i` before rc-defined tools like nvm resolve.
  // getLoginShell() validates $SHELL down to an absolute path of safe
  // characters, the sanitizer CodeQL's js/command-line-injection suite
  // recognises (alert #106). Passing the setup string as the shell script
  // does not widen the trust boundary: this field already spawned an
  // arbitrary user-named binary with user-named arguments, and it comes
  // from the project's own checked-in roubo.yaml.
  //
  // `benches.shell` overrides that default for a project the login shell does
  // not suit (#1218), resolved through the same helper the component command
  // lines use, which validates a string shell down to an absolute path or a
  // bare command name of safe characters.
  const setupShell = config.benches.shell;
  const { file: setupFile, args: setupArgs } =
    setupShell === undefined
      ? { file: getLoginShell(), args: loginShellScriptArgs(setup) as string[] }
      : resolveSpawn(setup, setupShell);
  const result = await runCommand(
    setupFile,
    setupArgs,
    bench.workspacePath,
    undefined,
    600_000,
    undefined,
    { signal },
  );
  processManager.storeCommandLogs(
    `${bench.projectId}:${bench.id}:bench-setup`,
    result.stdout,
    result.stderr,
  );
  return result;
}

async function runComponentsInOrder(
  bench: Bench,
  componentOrder: string[],
  config?: RouboConfig,
  // Bench-level Start passes `resilient` so a component whose bound plugin cannot
  // be dispatched (e.g. its plugin is not installed/running, so provisionComponent
  // throws COMPONENT_NOT_BOUND) does not abort the whole bench: its error is
  // recorded and the remaining components still launch (graceful degradation,
  // #887). Per-component Start leaves it false so the throw still propagates to
  // the route as an actionable error. A genuine start failure (the component was
  // dispatched but its lifecycle reported `error`) still halts, resilient or not.
  resilient = false,
): Promise<void> {
  const { signal } = startAbort(bench);
  if (signal.aborted) return;
  // Bench-level setup (e.g. `npm ci` at the monorepo root). Gated on the
  // `bench-setup` step being seeded onto bench.provisioningSteps, which only
  // happens on bench-level Start, and only while the command has not yet run to
  // completion for this bench. Per-component Start never seeds it.
  if (config?.benches.setup && hasStep(bench.provisioningSteps, "bench-setup")) {
    updateStep(bench.provisioningSteps, "bench-setup", "running");
    const result = await runBenchSetupCommand(bench, config, signal);
    // A Clear or a quit stopped the command. A persist below for a bench that is
    // gone could overwrite a new bench that has taken its id since, with the branch,
    // ports and workspace of the cleared one.
    if (signal.aborted) return;
    if (result.code !== 0) {
      const errorMsg = result.stderr || `Bench setup failed with exit code ${result.code}`;
      updateStep(bench.provisioningSteps, "bench-setup", "error", errorMsg);
      bench.status = "error";
      bench.error = `Bench setup failed: ${errorMsg}`;
      return;
    }
    updateStep(bench.provisioningSteps, "bench-setup", "done");
    // Setup succeeded: record it so a later Start skips it (#997). A failure
    // returns above without setting the flag, so the next Start retries.
    bench.benchSetupComplete = true;
    stateService.updateBench(stateService.toPersistedBench(bench));
  }

  for (const name of componentOrder) {
    // Guard inline as the first loop statement, not just in the route-facing
    // callers. The user-controlled name reaches this loop via startComponent as
    // [name], and the bench.components[name] lookup plus the componentStatus.*
    // assignments below would mutate Object.prototype for a '__proto__'/
    // 'constructor'/'prototype' value. The check must be inline here so CodeQL
    // sees it dominate every sink in the loop body.
    if (PROTOTYPE_POLLUTING_KEYS.includes(name)) {
      throw new BenchError(`Invalid component name '${name}'`, "INVALID_COMPONENT");
    }

    const componentStatus = bench.components[name];
    updateStep(bench.provisioningSteps, `${COMPONENT_STEP_PREFIX}${name}`, "running");

    // The plugin's LifecycleEngine owns one-time setup and phase reporting now
    // (#663); core no longer reads legacy setup/docker fields here. The engine
    // pushes phases through reportStatus into componentStatus.
    componentStatus.phases = [];

    let failure: Error | undefined;
    try {
      await launchComponent(bench, name, signal);
    } catch (err) {
      failure = err as Error;
    }
    if (signal.aborted) return;
    if (failure) {
      // provisionComponent throws when the component's plugin cannot be
      // dispatched (unbound / unconsented / plugin not running) or a launch fails.
      // Record the failure on the provisioning step in every case so the stuck
      // `running` step never survives (#991, AC4).
      const message = failure.message;
      const cs = bench.components[name];
      updateStep(bench.provisioningSteps, `${COMPONENT_STEP_PREFIX}${name}`, "error", message);
      if (!resilient) {
        // Per-component Start rethrows so the route surfaces the 400. Before that,
        // drop the bench out of the busy `preparing` state startComponent set
        // (#991, AC4): `preparing` disables the bench page's Start controls
        // and updateBenchStatus early-returns while `preparing`, so it must be
        // cleared explicitly. The binding/consent gate rejects before the component
        // goes `starting`, so it stays in its non-busy `stopped` state and the
        // bench settles to `idle`, keeping Start usable: an expected, recoverable
        // rejection is deliberately NOT a hard bench `error`. Only a component
        // stranded mid-flight (`starting`/`stopping`) by a genuine launch failure
        // is forced to the terminal `error` state so nothing stays busy.
        if (cs && (cs.status === "starting" || cs.status === "stopping")) {
          cs.status = "error";
          cs.error = message;
        }
        bench.status = "idle";
        updateBenchStatus(bench);
        sseService.broadcastBenchStatus(bench);
        throw failure;
      }
      // Bench-level Start records the error and continues so a sibling whose plugin
      // IS available (e.g. a translate-less deploy component) still launches (#887).
      if (cs) {
        cs.status = "error";
        cs.error = message;
      }
      bench.error ??= `Component '${name}' failed to start: ${message}`;
      continue;
    }

    // Re-read the live status: the engine's reportStatus sink replaces the
    // bench.components[name] object, so the captured reference is now stale.
    const launched = bench.components[name];
    if (launched?.status === "error") {
      updateStep(
        bench.provisioningSteps,
        `${COMPONENT_STEP_PREFIX}${name}`,
        "error",
        launched.error,
      );
      // A genuine start failure (the component was dispatched but its lifecycle
      // reported `error`) halts the bench, resilient or not: the fault is the
      // component's own, not a missing sibling plugin.
      bench.status = "error";
      bench.error = `Component '${name}' failed to start: ${launched.error ?? "unknown error"}`;
      return;
    }
    updateStep(bench.provisioningSteps, `${COMPONENT_STEP_PREFIX}${name}`, "done");
  }

  bench.status = "idle";
  updateBenchStatus(bench);
}

async function runWorktreeProvisioning(
  bench: Bench,
  project: RegisteredProject,
  signal: AbortSignal,
): Promise<void> {
  const config = project.config;
  if (!config) return;
  const isMetaRepo = config.layout.type === "meta-repo" && !!config.layout.submodules;
  // Teardown aborts `signal` before it touches the bench (#1433), so every
  // checkpoint below reads it as well as liveness.
  const stopped = () => signal.aborted || !isBenchLive(bench.projectId, bench.id);

  try {
    if (stopped()) return;
    updateStep(bench.provisioningSteps, "workspace", "running");

    // workspace step is always present: makeWorktreeProvisioningSteps guarantees it as steps[0]
    const workspaceStep =
      bench.provisioningSteps.find((s) => s.id === "workspace") ?? bench.provisioningSteps[0];
    const { branchFromDefault, pullLatest } = project.settings.worktreeSource;

    // R1: resolve the default branch up front so both the worktree add and R2
    // (fetch/ff) can use it. When R1 is off, sourceBranch stays undefined.
    let sourceBranch: string | undefined;
    if (branchFromDefault) {
      // resolvePhase is guaranteed to exist here: makeWorktreeProvisioningSteps always seeds
      // the RESOLVE_DEFAULT_BRANCH_PHASE phase when branchFromDefault=true.
      const resolvePhase = workspaceStep.phases?.find(
        (p) => p.label === RESOLVE_DEFAULT_BRANCH_PHASE,
      );
      if (resolvePhase) resolvePhase.status = "running";
      try {
        sourceBranch = await resolveDefaultBranch(project.repoPath);
      } catch (err) {
        if (resolvePhase) resolvePhase.status = "error";
        throw err;
      }
      if (resolvePhase) resolvePhase.status = "done";
    }

    // Capture the source branch for display in the bench detail view. When R1 is
    // on, sourceBranch was already resolved above; when R1 is off, resolve the
    // current HEAD branch of the source repo. Failure (e.g. detached HEAD) is
    // non-fatal: baseBranch stays undefined rather than aborting provisioning.
    let headBranch: string | undefined = sourceBranch;
    if (!headBranch) {
      try {
        headBranch = await resolveHeadBranch(project.repoPath);
      } catch {
        console.warn(`[bench-manager] Could not resolve base branch for bench ${bench.id}`);
      }
    }
    bench.baseBranch = headBranch;
    if (stopped() || bench.status === "clearing") return;

    // R2: fetch + fast-forward before creating the worktree
    if (pullLatest) {
      // For R1=off R2=on, headBranch may be undefined if resolveHeadBranch failed
      // above; re-resolve so that a missing branch name correctly aborts the fetch.
      const pullBranch = headBranch ?? (await resolveHeadBranch(project.repoPath));
      const fetchPhase: ComponentPhase = {
        label: `Fetching origin/${pullBranch}`,
        status: "running",
      };
      const ffPhase: ComponentPhase = {
        label: `Fast-forwarding ${pullBranch}`,
        status: "pending",
      };
      const subRemotePhase: ComponentPhase | null = isMetaRepo
        ? { label: "Updating submodules to latest", status: "pending" }
        : null;
      // Insert fetch/ff (and submodule-remote for meta-repos) after "Resolving default branch"
      // (if present) and before any trailing phases like "Initializing submodules", matching
      // actual execution order.
      const existing = workspaceStep.phases ?? [];
      const insertAfter = existing.findIndex((p) => p.label === RESOLVE_DEFAULT_BRANCH_PHASE);
      const insertAt = insertAfter >= 0 ? insertAfter + 1 : 0;
      const newPhases: ComponentPhase[] = [
        fetchPhase,
        ffPhase,
        ...(subRemotePhase ? [subRemotePhase] : []),
      ];
      workspaceStep.phases = [
        ...existing.slice(0, insertAt),
        ...newPhases,
        ...existing.slice(insertAt),
      ];

      // The fetch is the one main-checkout command a clear kills: an interrupted
      // fetch leaves the checkout as it was. The fast-forward and the submodule
      // update below change the checkout, so a clear lets them finish. The update
      // is stopped only when it makes no progress, and a clear starts no further
      // submodule.
      const fetchResult = await runCommand(
        "git",
        ["fetch", "--progress", "origin", pullBranch],
        project.repoPath,
        ABORTABLE_GIT_ENV,
        undefined,
        undefined,
        { signal, idleTimeoutMs: FETCH_IDLE_TIMEOUT_MS },
      );
      if (fetchResult.code !== 0) {
        fetchPhase.status = "error";
        if (fetchResult.idleTimedOut) {
          throw new Error(
            `Fetching 'origin/${pullBranch}' made no progress for ${FETCH_IDLE_TIMEOUT_MS / 1000} seconds, so Roubo stopped it. ` +
              `Check your network connection and origin remote, or disable 'Pull latest' in project settings.`,
          );
        }
        throw new Error(
          `Failed to fetch 'origin/${pullBranch}': ${gitFailureDetail(fetchResult.stderr) ?? "git fetch exited non-zero"}. ` +
            `Check your network connection and origin remote, or disable 'Pull latest' in project settings.`,
        );
      }
      fetchPhase.status = "done";

      // Moves the local branch the bench is cut from, not whatever branch the
      // main checkout happens to be on.
      ffPhase.status = "running";
      try {
        await fastForwardLocalBranch(project.repoPath, pullBranch);
      } catch (err) {
        ffPhase.status = "error";
        throw err;
      }
      ffPhase.status = "done";

      if (subRemotePhase) {
        subRemotePhase.status = "running";
        // One submodule at a time, so a stall is pinned to the submodule that
        // stalled and each gets its own idle window (#1438).
        for (const submodulePath of await listSubmodulePaths(project.repoPath)) {
          // A clear does not kill the update, but it need not start the next one.
          if (stopped()) return;
          const subResult = await runCommand(
            "git",
            [
              "submodule",
              "update",
              "--init",
              "--remote",
              "--recursive",
              "--progress",
              "--",
              submodulePath,
            ],
            project.repoPath,
            ABORTABLE_GIT_ENV,
            undefined,
            undefined,
            { idleTimeoutMs: SUBMODULE_UPDATE_IDLE_TIMEOUT_MS },
          );
          if (subResult.code === 0) continue;
          subRemotePhase.status = "error";
          if (subResult.idleTimedOut) {
            throw new Error(
              `Submodule '${submodulePath}' made no progress for ${SUBMODULE_UPDATE_IDLE_TIMEOUT_MS / 60_000} minutes ` +
                `while updating to latest, so Roubo stopped it. Check your network connection and the ` +
                `submodule's remote, or disable 'Pull latest' in project settings.`,
            );
          }
          // A nested submodule's failure names the nested path, which is more
          // specific than the top-level one.
          const failingSubmodule = extractFailingSubmodulePath(subResult.stderr) ?? submodulePath;
          const detail = gitFailureDetail(subResult.stderr) ?? `exit code ${subResult.code}`;
          throw new Error(
            `Failed to update submodule '${failingSubmodule}' to latest: ${detail}. ` +
              `Resolve manually in the source repo, or disable 'Pull latest' in project settings.`,
          );
        }
        subRemotePhase.status = "done";
      }
    }

    // The pull-latest fast-forward and submodule update above run in the main
    // checkout and are not killed by an abort, so a clear can land while they run. Stop here, before anything
    // is created for the bench, or the worktree would appear after teardown has
    // already looked for it (#1433).
    if (stopped()) return;

    fs.mkdirSync(path.dirname(bench.workspacePath), { recursive: true });

    // Pre-flight: clean up any stale worktree directory left behind by a previous
    // failed or interrupted teardown. Without this, `git worktree add` fails with
    // "fatal: '<path>' already exists" even on a clean repo.
    if (fs.existsSync(bench.workspacePath)) {
      await removeBenchWorktree(project.repoPath, bench.workspacePath, {
        benchId: bench.id,
        strict: false,
        label: "Pre-flight",
      });
    }

    // R1: pass the resolved branch as the base for the new worktree branch so
    // the bench starts from the default branch rather than the current HEAD.
    // The retry path (branch already exists) uses `git worktree add <path> <branch>`
    // without -b, so it cannot take a base argument: it stays unchanged.
    const wtArgs = sourceBranch
      ? ["worktree", "add", bench.workspacePath, "-b", bench.branch, sourceBranch]
      : ["worktree", "add", bench.workspacePath, "-b", bench.branch];
    const wtResult = await execGit(wtArgs, project.repoPath, signal);
    if (stopped()) return;
    if (wtResult.code !== 0) {
      const wtRetry = await execGit(
        ["worktree", "add", bench.workspacePath, bench.branch],
        project.repoPath,
        signal,
      );
      if (stopped()) return;
      if (wtRetry.code !== 0) {
        throw new Error(`Failed to create workspace: ${wtRetry.stderr}`);
      }
    }
    // Capture the short SHA of the initial HEAD in the new worktree so it can be
    // displayed in the bench detail view ("Branched from <branch> @ <sha>").
    const revParseResult = await execGit(["rev-parse", "HEAD"], bench.workspacePath);
    if (revParseResult.code === 0) {
      bench.baseCommit = revParseResult.stdout.trim().slice(0, 7);
    } else {
      console.warn(
        `[bench-manager] Could not resolve base commit for bench ${bench.id}: ${revParseResult.stderr.trim()}`,
      );
    }

    // Validate and initialize submodules (meta-repo only)
    const declaredSubmodules = isMetaRepo ? (config.layout.submodules ?? {}) : {};
    if (isMetaRepo) {
      // Validate that all submodules declared in roubo.yaml exist in .gitmodules.
      // A missing entry is a fatal provisioning error: the bench must not half-initialize.
      const gitmodulesPath = path.join(bench.workspacePath, ".gitmodules");
      if (!fs.existsSync(gitmodulesPath)) {
        throw new Error(
          `Meta-repo workspace is missing .gitmodules at ${gitmodulesPath}. ` +
            `Ensure the source repository has a valid .gitmodules file.`,
        );
      }
      const gitmodulesContent = await fs.promises.readFile(gitmodulesPath, "utf-8");
      const parsedMap = parseGitmodulesWithBranch(gitmodulesContent);

      const missing = Object.keys(declaredSubmodules).filter((name) => !parsedMap[name]);
      if (missing.length > 0) {
        throw new Error(
          `Submodule(s) declared in roubo.yaml but missing from .gitmodules: ${missing.join(", ")}. ` +
            `Check that 'layout.submodules' in roubo.yaml matches the [submodule] entries in .gitmodules.`,
        );
      }

      // Validate that each submodule's path in .gitmodules matches the path declared in roubo.yaml.
      // The worktree paths for work units are derived from roubo.yaml: a mismatch would produce
      // paths that don't correspond to actual submodule checkouts.
      for (const [name, relativePath] of Object.entries(declaredSubmodules)) {
        const entry = parsedMap[name];
        if (entry && entry.path !== relativePath) {
          throw new Error(
            `Submodule '${name}': path in .gitmodules ('${entry.path}') does not match ` +
              `roubo.yaml declaration ('${relativePath}'). These must be consistent.`,
          );
        }
      }

      if (stopped()) return;
      const subPhase = workspaceStep.phases?.find((p) => p.label === "Initializing submodules");
      if (subPhase) subPhase.status = "running";

      const subResult = await updateWorkspaceSubmodules(
        project.repoPath,
        bench.workspacePath,
        Object.values(parsedMap).map((entry) => entry.path),
        config.layout.submoduleInit,
        { benchId: bench.id, signal, stopped },
      );
      if (!subResult || stopped()) return;
      if (!subResult.ok) {
        console.warn(`Submodule init warning: ${subResult.stderr}`);
        if (subPhase) subPhase.status = "error";
      } else {
        if (subPhase) subPhase.status = "done";
      }
    }

    updateStep(bench.provisioningSteps, "workspace", "done");

    // Persist bench to disk now that workspace exists. This is the record's
    // CREATE: `addBench` upserts, every later write is an `updateBench` that
    // no-ops if the record is gone (#1191).
    //
    // Serialise the whole live bench rather than a hand-picked subset. Creation
    // is deliberately deferred until the workspace exists, so a caller that
    // persisted earlier (issue assignment writes `assignedIssue` before its
    // session work) found no record to update and its write no-opped. Those
    // fields are still set on this same `bench` object, so taking the full
    // snapshot here is what carries them to disk; naming a subset instead
    // silently dropped `assignedIssue` on a bench whose assignment resolved
    // before provisioning did, losing it on the next launch.
    //
    // `benchSetupComplete` rides along even while false, so a crash between here
    // and a successful `benches.setup` run does not look like a legacy record on
    // reload, which would migrate to `true` and skip setup forever (#997).
    //
    // Guarded like every other persist: clearing a bench mid-provisioning is a
    // supported flow, and the preceding pull-latest and `worktree add` steps are
    // long enough to be interrupted. Teardown removes nothing (no record exists
    // yet) and drops the bench from the map, so an unguarded create here would
    // write a record with no bench behind it: invisible in the Benches view,
    // counted by the unregister guard, and hydrated back on the next launch.
    // That is the #1191 phantom, arriving through creation instead of update.
    // Returning leaves the worktree on disk: teardown waits for provisioning to
    // stop and then removes it (#1433).
    if (stopped()) return;
    stateService.addBench(stateService.toPersistedBench(bench));

    // Inject project-level permissions into the workspace before any sessions start.
    // Failure is non-fatal: each agent launch applies the permissions again, and
    // refuses to start while the permissions file of the project is not valid.
    // Filtered on the way out (AP-TC-081): a state file written before the guard
    // existed, or edited by hand, must not seed an escaping rule into a new bench.
    try {
      injectPermissions(
        bench.workspacePath,
        filterSafeRules(stateService.getProjectPermissions(bench.projectId)),
      );
    } catch (err) {
      console.warn(`[bench-manager] Failed to inject permissions for bench ${bench.id}:`, err);
    }

    // Worktree provisioning is done: transition out of "preparing" and let the
    // bench sit idle. runCreateBenchBackground resumes from here to run the
    // bench-level setup command (`benches.setup`) at init (#995), and, when
    // components auto-start, their setup and launch too. Component setup and
    // launch for a non-auto-start bench still run later via the Start path.
    bench.status = "idle";
    updateBenchStatus(bench);
    sseService.broadcastBenchStatus(bench);
  } catch (err) {
    // A bench being cleared is teardown's to remove and report, not ours.
    if (signal.aborted) return;
    markBackgroundError(bench, err as Error);

    if (fs.existsSync(bench.workspacePath)) {
      await removeBenchWorktree(project.repoPath, bench.workspacePath, {
        benchId: bench.id,
        strict: false,
        label: "Failed-provisioning",
      });
    }
  }

  if (bench.status === "error") {
    notificationService.createNotification(bench, "bench-error");
  }
}

async function runStartAllBackground(
  bench: Bench,
  componentOrder: string[],
  config: RouboConfig,
): Promise<void> {
  // Yield so the caller can return the bench with all steps still 'pending'
  await Promise.resolve();
  try {
    // Bench-level Start is resilient: a component whose plugin cannot be
    // dispatched does not abort the launch of the rest (#887).
    await runComponentsInOrder(bench, componentOrder, config, true);
  } catch (err) {
    markBackgroundError(bench, err as Error);
  }
}

async function runCreateBenchBackground(
  bench: Bench,
  project: RegisteredProject,
  provisioningPromise: Promise<void>,
): Promise<void> {
  await provisioningPromise;
  // Provisioning has settled (it never rejects, see workspaceReady above), so
  // nothing else needs to await it: drop the entry rather than let it dangle
  // for the rest of the bench's life. Only if it's still ours: cleanupAndRetryBench
  // may have already replaced it with a retry round's own promise.
  const settledKey = benchKey(bench.projectId, bench.id);
  if (workspaceReady.get(settledKey) === provisioningPromise) {
    workspaceReady.delete(settledKey);
  }
  // Bail if worktree provisioning failed or the bench is being torn down: the
  // status here may be "error" (provisioning failed) or "clearing" (teardown
  // started while we were awaiting). Either case means we must not chain into
  // component setup/launch.
  if ((bench.status as BenchStatus) === "error" || (bench.status as BenchStatus) === "clearing") {
    return;
  }

  if (!project.config) return;
  const config = benchConfig(bench, project.config);
  if (!isBenchLive(bench.projectId, bench.id)) return;

  const settings = stateService.loadSettings();
  const autoStart = settings.benches?.autoStartComponents ?? false;

  // Bench-level setup (`benches.setup`, e.g. `npm ci` at the workspace root)
  // must run once when the bench is first initialised, regardless of whether
  // components auto-start (#995). Component ordering is only needed when they
  // do: a setup-only init leaves `ordered` empty, so runComponentsInOrder runs
  // just the setup block and then settles the bench to idle.
  let ordered: string[] = [];
  if (autoStart) {
    try {
      ordered = getComponentOrder(config.components);
    } catch (err) {
      // A cyclic dependsOn config cannot be ordered (CP-TC-050). Surface it as a
      // bench error rather than let it escape this fire-and-forget task as an
      // unhandled rejection.
      markBackgroundError(bench, err as Error);
      notificationService.createNotification(bench, "bench-error");
      return;
    }
  }

  // Nothing to provision at init when components do not auto-start and there is
  // no bench-level setup command to run.
  if (!autoStart && !config.benches.setup) return;

  bench.provisioningSteps = [
    ...bench.provisioningSteps,
    ...makeStartProvisioningSteps(bench, config, ordered),
  ];
  bench.status = "preparing";
  updateBenchStatus(bench);

  try {
    // Auto-start after create is bench-level, so it is resilient too (#887).
    await runComponentsInOrder(bench, ordered, config, true);
  } catch (err) {
    markBackgroundError(bench, err as Error);
  }

  if ((bench.status as BenchStatus) === "error") {
    notificationService.createNotification(bench, "bench-error");
  }
}

export function teardownBench(projectId: string, benchId: number, removeWorkspace = true): Bench {
  const key = benchKey(projectId, benchId);
  const bench = benches.get(key);
  if (!bench) {
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");
  }

  // Guard against double teardown: return current state if already in progress
  const hasActiveTeardown =
    bench.teardownSteps.length > 0 && !bench.teardownSteps.some((s) => s.status === "error");
  if (bench.status === "clearing" && hasActiveTeardown) {
    return bench;
  }

  const project = projectRegistry.getProject(projectId);
  // The components that the bench has, and not the ones of the config: the
  // project may have none by now (#2030).
  const componentNames = Object.keys(bench.components);
  // Whether any component the engine provisioned this bench is docker-backed,
  // read from the cached descriptors (the plugin's output) rather than a config
  // docker-field (#663, NFR-006). A never-started bench has no descriptors, so
  // its teardown shows no docker-down step, matching prior behaviour for benches
  // that never brought a container up. Assigning a container drops the descriptor,
  // and so does a restart of Roubo, so the ledger counts too.
  const hasDockerComponents = hasContainersToTakeDown(projectId, benchId, componentNames);

  bench.status = "clearing";
  bench.teardownSteps = makeTeardownSteps(componentNames, hasDockerComponents, removeWorkspace);
  // A bench whose variant has a host shows that host's teardown as its first
  // step. Every other bench keeps exactly the steps it had before.
  const variantTeardownLabel = variantHosts.teardownLabel(bench);
  if (variantTeardownLabel !== undefined) {
    bench.teardownSteps.unshift({ id: "variant", label: variantTeardownLabel, status: "pending" });
  }
  // Stop in-flight worktree provisioning now; runTeardownBackground waits for it
  // to settle before removing anything (#1433).
  provisioningAborts.get(key)?.abort();
  callOffStarts(bench);

  // Mark any in-flight provisioning steps as cancelled for UI feedback
  cancelOpenSteps(bench.provisioningSteps);

  const teardown = runTeardownBackground(bench, project, removeWorkspace);
  if (workspaceReady.has(key)) trackSetup(teardown);
  return bench;
}

async function runTeardownBackground(
  bench: Bench,
  project: RegisteredProject | undefined,
  removeWorkspace: boolean,
): Promise<void> {
  // Yield so the caller can return the bench with all steps still 'pending'
  await Promise.resolve();

  const { projectId, id: benchId } = bench;
  const key = benchKey(projectId, benchId);

  // What Clear would have removed but may still be on disk if a later step
  // throws (#1205). Set when the remove-workspace step starts and cleared as each
  // target is confirmed gone, so the catch names only what genuinely remains
  // instead of leaving it orphaned without a word to the user.
  let leftoverWorkspacePath: string | undefined;
  let leftoverBranch: string | undefined;
  let leftoverWorkspaceReason: string | undefined;

  // teardownBench aborted any in-flight provisioning. Wait for it to stop, so
  // that a git command it started is not still writing into the worktree, or
  // creating it, while the steps below remove it (#1433).
  const provisioning = workspaceReady.get(key);
  if (provisioning) await settleWithin(provisioning, PROVISIONING_STOP_WAIT_MS);

  try {
    // Step 0: the variant's own teardown, through the VariantHostRegistry. For a
    // Spec Bench that revokes the delivery token, before the terminals, the
    // components and, last, the workspace below (SB-TC-005).
    if (bench.teardownSteps.some((s) => s.id === "variant")) {
      updateStep(bench.teardownSteps, "variant", "running");
      await variantHosts.beforeTeardown(bench);
      // Write down what the step released now, so a later step that fails keeps
      // a record that no longer names it.
      stateService.updateBench(stateService.toPersistedBench(bench));
      updateStep(bench.teardownSteps, "variant", "done");
    }

    // Step 1: Close terminals
    updateStep(bench.teardownSteps, "terminals", "running");
    terminalService.destroyBenchSessions(projectId, benchId);
    updateStep(bench.teardownSteps, "terminals", "done");

    // Step 2: Stop component processes. Core branches on the descriptor KIND the
    // plugin emitted (its output), not a config docker-field (#663): a
    // docker-backed component is left for the docker-down step, every other
    // component's engine-spawned process is stopped.
    if (bench.teardownSteps.some((s) => s.id === "stop-components")) {
      updateStep(bench.teardownSteps, "stop-components", "running");
      await runTeardownHooks(bench);
      for (const name of Object.keys(bench.components)) {
        if (isDockerComponent(projectId, benchId, name)) continue;
        const pluginId = benchPluginId(projectId, benchId, name);
        if (pluginId) {
          await processManager.stopProcess(componentProcessId(pluginId, bench, name));
        }
        await processManager.stopProcess(processId(projectId, benchId, name));
        bench.components[name].status = "stopped";
        bench.components[name].containerId = undefined;
      }
      // What the ledger still lists runs too: a process that a plugin started
      // under a name of its own, or a setup or a migration.
      for (const id of ledgerProcessIds(projectId, benchId)) {
        await processManager.stopProcess(id);
      }
      updateStep(bench.teardownSteps, "stop-components", "done");
    }

    // Step 3: Docker compose down. All components of a bench share one compose
    // project, and it goes once.
    if (bench.teardownSteps.some((s) => s.id === "docker-down")) {
      updateStep(bench.teardownSteps, "docker-down", "running");
      await takeContainersDown(
        projectId,
        benchId,
        Object.keys(bench.components),
        bench.workspacePath,
      );
      for (const [name, component] of Object.entries(bench.components)) {
        if (!isDockerComponent(projectId, benchId, name)) continue;
        component.status = "stopped";
        component.containerId = undefined;
      }
      updateStep(bench.teardownSteps, "docker-down", "done");
    }

    // After the bench's processes and compose projects are stopped, drop its
    // ledger entries (#657): the resources are gone, so the startup orphan
    // sweep must not later try to reap them. Scoped to this project's bench
    // across every owning plugin, so another project's bench with the same id
    // keeps its rows (#1499). A compose project that another bench uses stays on record
    // until this bench is removed (`takePluginProjectDown`).
    const shared = new Set(pluginComposeProjects(projectId, benchId));
    for (const entry of ledgerRowsOf(projectId, benchId)) {
      releaseLedgerRow(
        entry,
        entry.composeProjects.filter((name) => shared.has(name)),
      );
    }
    clearBenchRuntimeState(projectId, benchId);

    // Step 4: Save permissions from workspace before removal
    updateStep(bench.teardownSteps, "save-permissions", "running");
    extractWorkspacePermissions(bench.projectId, bench.workspacePath);
    updateStep(bench.teardownSteps, "save-permissions", "done");

    // Step 5: Remove workspace and branch
    if (removeWorkspace && project) {
      updateStep(bench.teardownSteps, "remove-workspace", "running");
      leftoverWorkspacePath = bench.workspacePath;
      leftoverBranch = bench.branch;

      const { leftoverReason, owner } = await removeBenchWorktree(
        repositoryOfBench(project, benchId),
        bench.workspacePath,
        { benchId, strict: true, label: "Teardown" },
      );
      if (leftoverReason === undefined) {
        leftoverWorkspacePath = undefined;
      } else {
        leftoverWorkspaceReason = leftoverReason;
      }

      // Best-effort branch delete: tolerate "branch not found" in case the
      // user already deleted it when they cleaned up the workspace. When the
      // repository of the bench is gone, its branch is gone too.
      const branchResult =
        owner === undefined ? undefined : await execGit(["branch", "-D", bench.branch], owner);
      if (branchResult !== undefined && branchResult.code !== 0) {
        const detail = branchResult.stderr.trim() || `exit code ${branchResult.code}`;
        if (!/not found|does not exist/i.test(detail)) {
          console.error(
            `[bench-manager] Git command failed for bench ${benchId} ` +
              `at ${bench.workspacePath}: git branch -D ${bench.branch}: ${detail}`,
          );
          throw new Error(`git branch -D ${bench.branch} failed: ${detail}`);
        }
      }
      // Deleted, or already gone: either way nothing is left behind.
      leftoverBranch = undefined;

      // An orphaned directory rmSync could not remove is the one leftover the
      // code already knows about, and swallowing it here would carry on to
      // step 6 and drop the bench from both representations, orphaning the
      // directory with nothing left to report it against (#1205, AC2). Fail the
      // step instead, so the catch names it and the bench stays retryable.
      if (leftoverWorkspacePath) {
        throw new Error(
          `could not remove workspace directory ${leftoverWorkspacePath}` +
            (leftoverWorkspaceReason ? `: ${leftoverWorkspaceReason}` : ""),
        );
      }

      updateStep(bench.teardownSteps, "remove-workspace", "done");
    }

    // Step 6: Clean up state
    updateStep(bench.teardownSteps, "cleanup", "running");
    stateService.removeBench(projectId, benchId);
    clearLedgerForBench(projectId, benchId);
    updateStep(bench.teardownSteps, "cleanup", "done");

    // Final removal from memory: after this, GET /bench returns 404
    benches.delete(key);
    workspaceReady.delete(key);
    // Not sooner: a Clear that fails keeps the bench and its old workspace, so
    // the bench stays stale from the re-path (HR-FR-014).
    clearBenchRepathed(projectId, benchId);
  } catch (err) {
    const failedStep = bench.teardownSteps.find((s) => s.status === "running");
    if (failedStep) {
      failedStep.status = "error";
      failedStep.error = (err as Error).message;
    }
    // Deliberately no `stateService.removeBench` / `benches.delete` here (#1205):
    // the persisted record and the in-memory bench have to end up agreeing, and
    // dropping both while a workspace directory or branch may still be on disk
    // would orphan them with no bench left to report them against (every
    // notification and SSE channel is bench-scoped). #1191 was the mirror image of
    // that divergence; do not reintroduce it from this side. The bench instead
    // stays as a clearable card so Clear can simply be run again.
    const leftovers: string[] = [];
    if (leftoverWorkspacePath) leftovers.push(`workspace directory ${leftoverWorkspacePath}`);
    if (leftoverBranch) leftovers.push(`branch ${leftoverBranch}`);
    const removal = bench.teardownSteps.find((s) => s.id === "remove-workspace");
    const onDisk =
      removal?.status === "done"
        ? "Nothing was left behind on disk."
        : "The workspace was not removed.";
    bench.error =
      `Teardown failed: ${(err as Error).message}\n` +
      (leftovers.length > 0 ? `Still on disk: ${leftovers.join(" and ")}.` : onDisk) +
      `\nThe bench was kept, so you can clear it again to retry.`;
    bench.status = "error";
    allowStarts(bench);
    notificationService.createNotification(bench, "bench-error", undefined, {
      leftoverWorkspacePath,
      leftoverBranch,
      retryable: true,
    });
    // createNotification persists and broadcasts a repeat bench-error only when
    // its metadata changed, and never broadcasts the bench status. Write and
    // broadcast explicitly so a retry always reaches state.json and the client.
    stateService.updateBench(stateService.toPersistedBench(bench));
    sseService.broadcastBenchStatus(bench);
  }
}

/**
 * Drops the in-memory state Roubo holds for a bench once its processes and
 * compose projects are stopped. Clear and a forced unregister (#1441) both call
 * it, after their stop steps, because the bench id can be reused by a later
 * bench. The ledger is persisted and each caller releases it separately.
 */
function clearBenchRuntimeState(projectId: string, benchId: number): void {
  // Drop this bench's in-memory audit log (#680) so a cleared bench's recorded
  // broker calls do not leak into a later bench that reuses the same id, and
  // drop the per-bench BrokerContext(s) the plugin connection resolved against
  // (#686) for the same reason.
  clearAuditLog(projectId, benchId);
  pluginManager.unregisterBrokerContextsOfBench(projectId, benchId);
  // Drop this bench's per-component SSE status records (#886) for the same
  // reason: bench ids are reused, and a stale last-status entry would make the
  // reused bench's first component-status-change look like a consecutive
  // duplicate and be suppressed.
  sseService.clearComponentStatusForBench(projectId, benchId);
  // Drop this bench's forwarded component logs (#886): this change populates the
  // component log store on every plugin-backed provision, so on bench-id reuse a
  // stale compose/init/migration tail would otherwise surface for the new bench.
  componentLogStore.clearComponentLogsForBench(projectId, benchId);
  // Drop the bench from any plugin swap's stale marks (HR-FR-009), so a bench
  // created later with the same number does not read stale.
  pluginSwapState.clearBenchStale(projectId, benchId);

  // Drop this bench's cached ProvisionDescriptors (#888, CP-TC-002). Now
  // that provisionComponent trusts the descriptor cache on start rather than
  // re-translating, a leftover entry keyed on this (projectId, benchId, component)
  // would be served to a DIFFERENT bench that reuses this id (see
  // findNextBenchNumber), launching it with a stale descriptor from the
  // cleared bench's config. This is the same id-reuse leak the audit-log and
  // broker-context clears above prevent. Runs after the docker-down step that
  // reads these descriptors to tear compose projects down.
  dropBenchDescriptors(projectId, benchId);
}

/**
 * Whether a ledger row belongs to `projectId`'s bench `benchId`. Bench ids
 * restart at 1 in each project, so the bench id alone is not enough (#1499). A
 * row written before #1499 has no project id and matches no bench; the startup
 * sweep reaps it at boot.
 */
function isLedgerRowOfBench(
  entry: ResourceOwnershipEntry,
  projectId: string,
  benchId: number,
): boolean {
  return entry.projectId === projectId && entry.benchId === benchId;
}

/**
 * Names a ledger row's bench for a log line: "project 'p' bench 1", or just
 * "bench 1" for a row written before #1499, which recorded no project.
 */
function ledgerRowBench(entry: ResourceOwnershipEntry): string {
  return entry.projectId === undefined
    ? `bench ${entry.benchId}`
    : `project '${entry.projectId}' bench ${entry.benchId}`;
}

/**
 * Drops a ledger row, but for the compose projects that can be up, and those that the
 * ledger lists as stopped (#2052).
 */
function releaseLedgerRow(
  entry: Pick<ResourceOwnershipEntry, "pluginId" | "projectId" | "benchId">,
  stillUp: string[],
): void {
  const { pluginId, projectId, benchId } = entry;
  const stopped = ledger.getEntry(pluginId, projectId, benchId)?.stoppedComposeProjects;
  if (stillUp.length === 0 && !stopped?.length) {
    ledger.clearEntry(pluginId, projectId, benchId);
  } else {
    ledger.keepComposeProjects(pluginId, projectId, benchId, stillUp);
  }
}

/**
 * Stops the containers of a compose project that the ledger lists as up. As after a
 * Stop, the next start of the bench finds their data, and a Clear takes them down
 * (#2065). One that the user assigned to a component of the bench runs on. When the
 * bench is gone, nothing needs them, and they go with their data. When the record of the
 * bench cannot be read, they stay as they are. When Docker does not do it, the ledger
 * lists the project as up again. Returns what it did, for the log.
 */
async function reapComposeProject(
  composeProject: string,
  entry: ResourceOwnershipEntry,
): Promise<string> {
  const bench = [...benches.values()].find(
    ({ projectId, id }) => dockerService.getComposeProjectName(projectId, id) === composeProject,
  );
  if (!bench) {
    const named = benchOfProject(composeProject);
    if (!named) return reapPluginProject(composeProject, entry);
    // The bench is not in memory, because its record cannot be read. The user can correct
    // that, so its data stays, and the ledger still lists the project.
    if (hasBenchOfRow(named)) return `left ${composeProject}`;
    await dockerService.composeDownByProject(composeProject);
    ledger.removeComposeProject(composeProject);
    return `took down ${composeProject} with its volumes`;
  }
  const rows = ledger.getAllEntries().filter((row) => row.composeProjects.includes(composeProject));
  const list = ({ pluginId }: ResourceOwnershipEntry) =>
    ledger.recordComposeProject(pluginId, bench.projectId, bench.id, composeProject);
  // A container can take seconds to stop, so the ledger changes before that: a
  // component that starts in that time lists the project as up again.
  for (const row of rows) {
    const others = row.composeProjects.filter((name) => name !== composeProject);
    list(row);
    ledger.stopComposeProject(row.pluginId, bench.projectId, bench.id, composeProject);
    // A row written before #1499 names no project, so the bench has a new one now.
    if (row.projectId === undefined) releaseLedgerRow(row, others);
  }
  try {
    await stopContainersOf(bench);
  } catch (err) {
    rows.forEach(list);
    throw err;
  }
  return `stopped the containers of ${composeProject}`;
}

/** Stops what runs of a compose project of a bench, but for what the user assigned. */
function stopContainersOf(
  bench: Bench,
  composeProject = dockerService.getComposeProjectName(bench.projectId, bench.id),
): Promise<void> {
  const assigned = Object.values(bench.assignedContainers ?? {}).map((c) => c.containerId);
  return dockerService.stopRunningContainers(composeProject, assigned);
}

/**
 * The compose projects, up or stopped, that the ledger lists for a bench under a name
 * that a plugin chose (#2047). Never the one of another bench.
 */
function pluginComposeProjects(projectId: string, benchId: number): string[] {
  const own = dockerService.getComposeProjectName(projectId, benchId);
  const listed = ledgerRowsOf(projectId, benchId).flatMap((entry) => [
    ...entry.composeProjects,
    ...(entry.stoppedComposeProjects ?? []),
  ]);
  return [...new Set(listed)].filter((name) => name !== own && !benchOfProject(name));
}

/** Whether Roubo still has the bench of a ledger row, also when the start left it out. */
function hasBenchOfRow({
  projectId,
  benchId,
}: Pick<ResourceOwnershipEntry, "projectId" | "benchId">): boolean {
  if (projectId === undefined) return false;
  if (benches.has(benchKey(projectId, benchId))) return true;
  if (stateService.isLeftOutBench({ projectId, id: benchId })) return true;
  // The record of a left-out bench can name no project that can be used.
  const projectName = projectRegistry.getProject(projectId)?.config?.project.name;
  return projectName !== undefined && leftOutWorkspaceNumbers(projectName).has(benchId);
}

/**
 * Whether the ledger lists a compose project for another bench too. Not for one that a
 * teardown runs for now, since that bench needs the containers no more.
 */
function isProjectOfAnotherBench(
  composeProject: string,
  projectId: string | undefined,
  benchId: number,
): boolean {
  return ledger
    .getAllEntries()
    .some(
      (entry) =>
        !(entry.projectId === projectId && entry.benchId === benchId) &&
        listsComposeProject(entry, composeProject) &&
        hasBenchOfRow(entry) &&
        !isTornDown(entry),
    );
}

/** Whether a teardown runs for the bench of a ledger row. */
function isTornDown({ projectId, benchId }: ResourceOwnershipEntry): boolean {
  const bench = projectId === undefined ? undefined : benches.get(benchKey(projectId, benchId));
  return bench !== undefined && startsAreCalledOff(bench);
}

/**
 * Says where the containers of a compose project with a name from a plugin come from.
 * The ledger lists such a project when Docker had nothing of it before the plugin started
 * it. But the user can remove it by hand, and give the name to a stack of their own. So
 * Roubo stops or takes down only what was started from a bench that has the project on
 * record, from a workspace that is gone, or from the folder of the plugin.
 */
async function readComposeProjectOrigin(composeProject: string): Promise<ComposeProjectOrigin> {
  const folders = await dockerService.readComposeProjectFolders(composeProject);
  if (folders.length === 0) {
    const isOfStart = await hasOnlyVolumesOfStart(composeProject, dockerService);
    return isOfStart ? "roubo" : "no-containers";
  }
  const rows = ledger.getAllEntries().filter((entry) => listsComposeProject(entry, composeProject));
  const isIn = (root: string | undefined, folder: string) =>
    !!root && isInside(canonicalPath(root), folder);
  const isOfRoubo = (folder: string) => {
    if (rows.some(({ pluginId }) => isIn(pluginManager.getRecord(pluginId)?.pluginDir, folder))) {
      return true;
    }
    const inBench = [...benches.values()].filter(
      (bench) =>
        isIn(bench.workspacePath, folder) || isIn(variantHosts.componentRoot(bench), folder),
    );
    return inBench.length > 0
      ? inBench.some((bench) =>
          rows.some((entry) => isLedgerRowOfBench(entry, bench.projectId, bench.id)),
        )
      : isIn(stateService.getWorkspacesDir(), folder);
  };
  const isAllOfRoubo = folders.every((folder) => folder !== "" && isOfRoubo(canonicalPath(folder)));
  return isAllOfRoubo ? "roubo" : "elsewhere";
}

/**
 * Whether a Stop may write to the ledger for a bench. Not after a teardown of it began: that
 * takes down what the ledger lists as stopped too, and then drops the rows for good.
 */
function hasLedgerRows(bench: Bench): boolean {
  return benches.get(benchKey(bench.projectId, bench.id)) === bench && !startsAreCalledOff(bench);
}

/** Says that a compose project stays in Docker, and how to remove it. */
function warnProjectStays(composeProject: string, row: string, reason: string): void {
  console.warn(
    `[bench-manager] the compose project '${composeProject}' of ${row} can stay in Docker, ` +
      `because ${reason}. To remove it with its volumes: ` +
      `docker compose -p ${composeProject} down -v`,
  );
}

const NOT_FROM_ROUBO = "Roubo cannot tell that all of it comes from a bench";

/** The `down` that runs now for each compose project with a name from a plugin. */
const pluginProjectDowns = new Map<string, Promise<void>>();

/**
 * Takes down a compose project that a plugin gave a name to, for the teardown of a
 * bench. While another bench has it on record, it stays, and the last Clear takes it down.
 * This bench then keeps its record too, as stopped, until the bench is removed: the teardown can still
 * fail, and the record tells that the containers can come from this bench. Throws what
 * Docker said when it did not do it, and then the ledger still lists the project.
 */
async function takePluginProjectDown(
  composeProject: string,
  projectId: string,
  benchId: number,
): Promise<void> {
  // Two benches that share the project can be torn down at one time, and Docker refuses to
  // remove a container two times at once.
  const before = pluginProjectDowns.get(composeProject);
  const down = (async () => {
    await before?.catch(() => {});
    await takeUnsharedProjectDown(composeProject, projectId, benchId);
  })();
  pluginProjectDowns.set(composeProject, down);
  try {
    await down;
  } finally {
    if (pluginProjectDowns.get(composeProject) === down) pluginProjectDowns.delete(composeProject);
  }
}

/**
 * Lists a compose project as stopped for a bench that is torn down, so a Stop of another
 * bench that uses it stops the containers. When no other one is up in it, they stop now.
 */
async function leaveProjectToAnotherBench(
  composeProject: string,
  projectId: string,
  benchId: number,
): Promise<void> {
  const bench = benches.get(benchKey(projectId, benchId));
  if (!bench) return;
  for (const { pluginId, composeProjects } of ledgerRowsOf(projectId, benchId)) {
    if (!composeProjects.includes(composeProject)) continue;
    try {
      await stopPluginProject(bench, pluginId, composeProject);
    } catch (err) {
      // The teardown fails, and the next one tries again.
      ledger.recordComposeProject(pluginId, projectId, benchId, composeProject);
      throw err;
    }
  }
}

async function takeUnsharedProjectDown(
  composeProject: string,
  projectId: string,
  benchId: number,
): Promise<void> {
  if (isProjectOfAnotherBench(composeProject, projectId, benchId)) {
    return leaveProjectToAnotherBench(composeProject, projectId, benchId);
  }
  await dockerService.endStartingCommands(composeProject);
  const origin = await readComposeProjectOrigin(composeProject);
  // Another bench can have started it while Docker answered.
  if (isProjectOfAnotherBench(composeProject, projectId, benchId)) {
    return leaveProjectToAnotherBench(composeProject, projectId, benchId);
  }
  if (origin === "roubo") {
    // The user can have added a stack to the project, and then removed its containers.
    const keepVolumes = await dockerService.hasUnmountedVolumes(composeProject);
    await dockerService.composeDownByProject(composeProject, { keepVolumes });
    if (keepVolumes) {
      warnProjectStays(
        composeProject,
        `bench ${benchId}`,
        "it has a volume that none of its containers used, so its volumes stay",
      );
    }
  } else {
    const state = await dockerService.readComposeProjectState(composeProject);
    if (state === undefined) throw new Error("Docker did not answer");
    if (state !== "none") {
      warnProjectStays(composeProject, `bench ${benchId}`, NOT_FROM_ROUBO);
    }
  }
  for (const { pluginId } of ledgerRowsOf(projectId, benchId)) {
    ledger.releaseComposeProject(pluginId, projectId, benchId, composeProject);
  }
}

/**
 * Stops the containers of a compose project that a plugin started, and keeps their data.
 * The ledger lists it as stopped then. It changes before the stop, which can take
 * seconds: a component that starts in that time lists the project as up again. The
 * containers run on while the ledger lists the project as up for another component, but not
 * for one of a bench that is gone. The log says so when a hook failed, since the one of the
 * plugin can then run on unseen. Throws what Docker said when it did not do it, and then
 * the ledger lists the project as up again. Returns what it did, for the log.
 */
async function stopPluginProject(
  bench: Bench,
  pluginId: string,
  composeProject: string,
  hasHookFailed = false,
): Promise<string> {
  const { projectId, id: benchId } = bench;
  ledger.stopComposeProject(pluginId, projectId, benchId, composeProject);
  const isUpForAnother = ledger
    .getAllEntries()
    .some((entry) => entry.composeProjects.includes(composeProject) && hasBenchOfRow(entry));
  if (isUpForAnother) {
    if (hasHookFailed) {
      console.warn(
        `[bench-manager] the containers of plugin '${pluginId}' in the compose project ` +
          `'${composeProject}' can run on after the stop in bench ${benchId}: a hook of the ` +
          `plugin failed, and another component still uses the project`,
      );
    }
    return `left ${composeProject} to another component`;
  }
  const own = dockerService.getComposeProjectName(projectId, benchId);
  try {
    if (composeProject !== own) {
      if ((await readComposeProjectOrigin(composeProject)) === "elsewhere") {
        ledger.releaseComposeProject(pluginId, projectId, benchId, composeProject);
        warnProjectStays(composeProject, `bench ${benchId}`, NOT_FROM_ROUBO);
        return `left ${composeProject}`;
      }
    }
    await stopContainersOf(bench, composeProject);
  } catch (err) {
    if (hasLedgerRows(bench)) {
      ledger.recordComposeProject(pluginId, projectId, benchId, composeProject);
    }
    throw err;
  }
  return `stopped the containers of ${composeProject}`;
}

/**
 * `reapComposeProject` for a project with a name from a plugin. Without the bench,
 * nothing says for sure that the project is not one of the user by now, so it stays.
 */
async function reapPluginProject(
  composeProject: string,
  entry: ResourceOwnershipEntry,
): Promise<string> {
  const { pluginId, projectId, benchId } = entry;
  const bench = projectId === undefined ? undefined : benches.get(benchKey(projectId, benchId));
  if (bench) return stopPluginProject(bench, pluginId, composeProject);
  if (!hasBenchOfRow(entry)) forgetPluginProject(composeProject, entry);
  return `left ${composeProject}`;
}

/** Takes a project with a name from a plugin from the row of a bench that is gone. */
function forgetPluginProject(composeProject: string, entry: ResourceOwnershipEntry): void {
  ledger.releaseComposeProject(entry.pluginId, entry.projectId, entry.benchId, composeProject);
  warnProjectStays(composeProject, ledgerRowBench(entry), "its bench is gone");
}

/** The ledger rows of a bench, one for each plugin that started something in it. */
function ledgerRowsOf(projectId: string, benchId: number): ResourceOwnershipEntry[] {
  return ledger.getAllEntries().filter((entry) => isLedgerRowOfBench(entry, projectId, benchId));
}

/** The processes that the ledger lists for a bench, of every plugin. */
function ledgerProcessIds(projectId: string, benchId: number): string[] {
  return ledgerRowsOf(projectId, benchId).flatMap((entry) => entry.processIds);
}

/**
 * Whether containers of a bench can run: the ledger lists its compose project as
 * up, or a command that is not in the ledger starts them now (#2043).
 */
function canComposeProjectBeUp(projectId: string, benchId: number): boolean {
  const composeProject = dockerService.getComposeProjectName(projectId, benchId);
  return (
    dockerService.isStartingContainers(composeProject) ||
    ledgerRowsOf(projectId, benchId).some((entry) => entry.composeProjects.includes(composeProject))
  );
}

/**
 * Whether the compose project of a bench can have containers, running or stopped.
 * A Stop leaves them, with their network and volumes, for a Clear (#2052).
 */
function canHaveContainers(projectId: string, benchId: number): boolean {
  const composeProject = dockerService.getComposeProjectName(projectId, benchId);
  return (
    canComposeProjectBeUp(projectId, benchId) ||
    ledgerRowsOf(projectId, benchId).some((entry) =>
      entry.stoppedComposeProjects?.includes(composeProject),
    )
  );
}

/** Whether a teardown of a bench has containers to take down. */
function hasContainersToTakeDown(
  projectId: string,
  benchId: number,
  componentNames: string[],
): boolean {
  return (
    hasOwnProjectToTakeDown(projectId, benchId, componentNames) ||
    pluginComposeProjects(projectId, benchId).length > 0
  );
}

/**
 * Whether the compose project that Roubo names for the bench can have containers. It can
 * without a cached descriptor: assigning a container drops the descriptor, and so does a
 * restart of Roubo.
 */
function hasOwnProjectToTakeDown(
  projectId: string,
  benchId: number,
  componentNames: string[],
): boolean {
  return (
    canHaveContainers(projectId, benchId) ||
    componentNames.some((name) => isDockerComponent(projectId, benchId, name))
  );
}

/**
 * Clears every resource-ownership ledger entry for `projectId`'s bench
 * `benchId`, across all owning plugins (#657). The ledger keys on
 * (pluginId, projectId, benchId), so a single bench may have entries under
 * several plugins; teardown removes them all once the bench's resources are
 * stopped, so the startup sweep never re-reaps them. Another project's bench
 * with the same id keeps its entries (#1499).
 */
function clearLedgerForBench(projectId: string, benchId: number): void {
  for (const entry of ledger.getAllEntries()) {
    if (isLedgerRowOfBench(entry, projectId, benchId)) {
      ledger.clearEntry(entry.pluginId, projectId, benchId);
    }
  }
}

/**
 * Pre-restart crash cleanup for a component plugin (#657, FR-015).
 *
 * Registered with plugin-manager via `registerComponentPluginHooks` and fired
 * the instant the supervisor sees a `component` plugin exit unexpectedly,
 * before it restarts the plugin (or errors out on an exhausted budget). Reads
 * the ledger for the crashed plugin and stops every process and compose project
 * it owned, so that nothing of it runs on. The containers keep their data, and
 * the restart starts the same ones again (#2065).
 *
 * Scoped strictly to the crashed plugin's own entries: sibling components,
 * supervised by other plugins, are never touched (graceful degradation). Every
 * stop is best-effort; a single failure is logged and the rest still run.
 */
/**
 * Components that were running/starting when their plugin crashed, captured by
 * the pre-restart hook (#886). Keyed by pluginId; each value is a set of
 * `projectId:benchId:componentName` handles.
 *
 * The pre-restart hook pushes the crashing component to `error` so the crash is
 * observable (AC2) rather than swallowed by the fast restart + re-provision
 * racing the 5s status poll. But moving the status off `running`/`starting`
 * would otherwise hide the component from the post-restart recovery hook, which
 * keys on that snapshot to decide what to re-provision. So the pre-restart hook
 * records the handles here, and the recovery hook unions this set with the live
 * status when choosing what to bring back, preserving auto-recovery (FR-016).
 */
const pendingComponentRecovery = new Map<string, Set<string>>();

function recoveryHandle(bench: Bench, componentName: string): string {
  return `${benchKey(bench.projectId, bench.id)}:${componentName}`;
}

export async function handleComponentPluginPreRestart(pluginId: string): Promise<void> {
  // AC2 (#886): push the observable crash transition before the ledger-driven
  // resource cleanup. Mark every component this plugin had running/starting as
  // `error` and broadcast it, so a client sees the crash instead of it being
  // hidden by the restart+re-provision beating the 5s status poll. Capture the
  // handles so the recovery hook still knows what to re-provision.
  const recoverySet = pendingComponentRecovery.get(pluginId) ?? new Set<string>();
  for (const bench of benches.values()) {
    if (bench.status === "clearing" || bench.status === "preparing") continue;
    const project = projectRegistry.getProject(bench.projectId);
    if (!project?.config) continue;
    for (const [name, componentConfig] of Object.entries(
      benchConfig(bench, project.config).components,
    )) {
      if (componentConfig.plugin?.id !== pluginId) continue;
      const current = bench.components[name];
      if (!current || (current.status !== "running" && current.status !== "starting")) continue;
      recoverySet.add(recoveryHandle(bench, name));
      buildReportStatus(
        bench.projectId,
        bench.id,
      )({
        name,
        status: "error",
        error: "Component plugin crashed",
        setupComplete: current.setupComplete ?? true,
      });
    }
  }
  if (recoverySet.size > 0) pendingComponentRecovery.set(pluginId, recoverySet);

  const entries = ledger.getAllEntries().filter((e) => e.pluginId === pluginId);
  for (const entry of entries) {
    for (const processId of entry.processIds) {
      await processManager.stopProcess(processId).catch((err) => {
        console.warn(
          `[bench-manager] pre-restart cleanup: stopProcess(${processId}) failed for ` +
            `plugin '${pluginId}' ${ledgerRowBench(entry)}: ${err}`,
        );
      });
    }
    const { composeProjects } = entry;
    releaseLedgerRow(entry, composeProjects);
    for (const composeProject of composeProjects) {
      try {
        const done = await reapComposeProject(composeProject, entry);
        // Log the success at a normal level (#894): a silent one left the cleanup
        // unobservable.
        console.info(
          `[bench-manager] pre-restart cleanup: ${done} for plugin '${pluginId}' ` +
            ledgerRowBench(entry),
        );
      } catch (err) {
        console.warn(
          `[bench-manager] pre-restart cleanup of ${composeProject} failed for ` +
            `plugin '${pluginId}' ${ledgerRowBench(entry)}: ${err}`,
        );
      }
    }
  }
}

/**
 * Post-restart re-provision for a component plugin (#657, FR-016).
 *
 * Registered with plugin-manager and fired once the crashed `component` plugin
 * has been respawned. Re-provisions every bench whose components the plugin was
 * supervising, so the crashed component auto-recovers to running while sibling
 * components keep their existing state. A bench that is no longer present (torn
 * down during the crash window) is skipped.
 */
export async function handleComponentPluginRestarted(pluginId: string): Promise<void> {
  // The pre-restart hook leaves nothing of the plugin in the ledger as up, so
  // re-provision is driven from the live bench model. Auto-recovery (AC4) is scoped per component: re-launch only
  // a component bound to this plugin whose last observed status was `running` or
  // `starting`, so components the user had stopped (or never started) are left
  // untouched. The scope is deliberately per-component, not per-bench: in a
  // degraded bench (a crashed component still `running` alongside a `stopped` or
  // one-shot `completed` sibling) the bench status is `idle`, not `active`, yet
  // the running component must still recover (AC3 graceful degradation). Only
  // `clearing` / `preparing` benches are skipped wholesale, since launching into
  // a teardown or a half-built bench is never right. The pre-restart cleanup
  // stops processes directly (not via the status-setting stop path), so a
  // crashed-but-running component still reads `running` here.
  const pending = pendingComponentRecovery.get(pluginId);
  for (const bench of benches.values()) {
    if (bench.status === "clearing" || bench.status === "preparing") continue;
    const project = projectRegistry.getProject(bench.projectId);
    if (!project?.config) continue;
    for (const [name, componentConfig] of Object.entries(
      benchConfig(bench, project.config).components,
    )) {
      if (componentConfig.plugin?.id !== pluginId) continue;
      const priorStatus = bench.components[name]?.status;
      // Re-provision a component that was up at crash time. The live status is
      // the fast path (a crash the pre-restart hook did not observe still reads
      // `running`); the pending set is the slow path (the pre-restart hook has
      // since pushed it to `error`, AC2). Either signal means "recover it".
      const wasPending = pending?.has(recoveryHandle(bench, name)) ?? false;
      if (priorStatus !== "running" && priorStatus !== "starting" && !wasPending) continue;
      await launchComponent(bench, name, startAbort(bench).signal).catch((err) => {
        console.warn(
          `[bench-manager] post-restart re-provision: launchComponent(${name}) failed for ` +
            `plugin '${pluginId}' bench ${bench.id}: ${err}`,
        );
      });
    }
  }
  pendingComponentRecovery.delete(pluginId);
}

/**
 * Restart-budget-exhaustion handler for a component plugin (AC4, #886).
 *
 * Registered with plugin-manager via `registerComponentPluginHooks` and fired
 * when the supervisor gives up restarting a crashed `component` plugin (it has
 * exceeded its restart budget within the window). The plugin-level state is
 * already `errored` with a `restart-budget-exhausted` lastError, but that never
 * surfaced at the component level. This drives every component the plugin binds
 * to `error` with a human-readable statusDetail, emits a component-error
 * notification, and broadcasts the transition over SSE (via buildReportStatus),
 * so an operator sees the terminal failure instead of a silently stuck bench.
 */
export async function handleComponentPluginBudgetExhausted(pluginId: string): Promise<void> {
  const detail =
    "Component plugin exceeded its restart budget; auto-restart disabled. Click Restart to retry.";
  for (const bench of benches.values()) {
    if (bench.status === "clearing" || bench.status === "preparing") continue;
    const project = projectRegistry.getProject(bench.projectId);
    if (!project?.config) continue;
    for (const [name, componentConfig] of Object.entries(
      benchConfig(bench, project.config).components,
    )) {
      if (componentConfig.plugin?.id !== pluginId) continue;
      const current = bench.components[name];
      // Only a component that was live (running/starting) or already crashed
      // (error) surfaces exhaustion; a user-stopped or one-shot-completed
      // component is left alone.
      if (
        !current ||
        (current.status !== "running" &&
          current.status !== "starting" &&
          current.status !== "error")
      ) {
        continue;
      }
      buildReportStatus(
        bench.projectId,
        bench.id,
      )({
        name,
        status: "error",
        error: current.error ?? "restart-budget-exhausted",
        statusDetail: detail,
        setupComplete: current.setupComplete ?? true,
      });
      notificationService.createNotification(bench, "component-error");
    }
  }
  // The plugin will not auto-recover these components; drop any pending-recovery
  // handles the pre-restart hook captured so a later manual restart's recovery
  // does not spuriously re-provision them.
  pendingComponentRecovery.delete(pluginId);
}

/** Each live bench with the names of its components bound to `pluginId`. */
function benchesBoundTo(pluginId: string): { bench: Bench; names: string[] }[] {
  const bound: { bench: Bench; names: string[] }[] = [];
  for (const bench of benches.values()) {
    const config = configOfBench(bench);
    if (!config) continue;
    const names = Object.entries(config.components)
      .filter(([, componentConfig]) => componentConfig.plugin?.id === pluginId)
      .map(([name]) => name);
    if (names.length > 0) bound.push({ bench, names });
  }
  return bound;
}

/**
 * The number of each bench with a component of `pluginId` that runs, starts or stops,
 * when the plugin is imperative, and none for another plugin. A component that failed
 * or completed does not count, since the user has no control that stops it. Registered with
 * plugin-manager as `findBenchesRunningImperativePlugin`: the state of such a
 * component is in the process of the plugin, and the ledger lists no container that
 * the plugin started in a compose project that was there already (#2047, #2156).
 */
export function findBenchesRunningImperativePlugin(pluginId: string): number[] {
  if (getComponentMode(pluginId) !== "imperative") return [];
  return benchesBoundTo(pluginId)
    .filter(({ bench, names }) =>
      names.some((name) => LIVE_COMPONENT_STATUSES.has(bench.components[name]?.status)),
    )
    .map(({ bench }) => bench.id);
}

/**
 * The components that benches bind to `pluginId` whose config `next` no longer
 * accepts, each named as `component '<name>' of bench <id>` (HR-FR-009).
 * Registered with plugin-manager as `findBindingsBrokenBySwap`: a swap that
 * would break one of them is refused before the old process is stopped.
 */
export function findBindingsBrokenBySwap(pluginId: string, next: PluginManifest): string[] {
  const broken: string[] = [];
  for (const { bench, names } of benchesBoundTo(pluginId)) {
    const config = configOfBench(bench);
    if (!config) continue;
    for (const name of names) {
      const errors = validateComponentBindings(
        { components: { [name]: config.components[name] } },
        [next],
      );
      if (errors.length > 0) {
        broken.push(`component '${name}' of bench ${bench.id} in project '${bench.projectId}'`);
      }
    }
  }
  return broken;
}

/**
 * The ledger rows of `pluginId` that belong to `bench`, whose components
 * `names` bind to the plugin: the rows of the bench's ledger entry, keyed on
 * (pluginId, projectId, benchId), whose handle names the bench or one of those
 * components: the compose project `roubo-<projectId>-bench-<N>`, or a process
 * id the engine gave one of `names` (pluginProcessId) and its phase ids.
 */
function ledgerRowsOfBench(
  pluginId: string,
  bench: Bench,
  names: string[],
): { processIds: string[]; composeProjects: string[] } {
  const entry = ledger.getEntry(pluginId, bench.projectId, bench.id);
  if (!entry) return { processIds: [], composeProjects: [] };
  const composeProject = dockerService.getComposeProjectName(bench.projectId, bench.id);
  const bases = names.map((name) => componentProcessId(pluginId, bench, name));
  return {
    processIds: entry.processIds.filter((id) =>
      bases.some((base) => id === base || id.startsWith(`${base}:`)),
    ),
    composeProjects: entry.composeProjects.filter((name) => name === composeProject),
  };
}

/**
 * Whether the ledger process id `processId` of `bench` names a handle that runs
 * for as long as its component does, so a swap can check that it is still up.
 * The `:setup` and `:migration` phase ids stay in the ledger until the
 * component stops, but their processes exit once the phase is done, and a
 * one-shot component's process exits once it has completed. Neither is a
 * handle the swap re-binds, so neither is checked for liveness.
 */
function isLongRunningHandle(
  pluginId: string,
  bench: Bench,
  names: string[],
  processId: string,
): boolean {
  for (const name of names) {
    const idOf = (phase?: "setup" | "migration") =>
      componentProcessId(pluginId, bench, name, phase);
    if (processId === idOf("setup") || processId === idOf("migration")) return false;
    if (processId === idOf() && bench.components[name]?.status === "completed") return false;
  }
  return true;
}

/**
 * Each live bench, by project and number, that holds a resource of `pluginId`
 * in the ownership ledger (HR-FR-009). Registered with plugin-manager as
 * `findBenchesUsingPlugin`: a swap whose new process does not start marks these
 * benches stale. It counts only the benches that bind the plugin in their
 * config, and only the ledger rows whose handles the engine gave them.
 */
export function findBenchesUsingPlugin(pluginId: string): pluginSwapState.SwapBenchRef[] {
  const using: pluginSwapState.SwapBenchRef[] = [];
  for (const { bench, names } of benchesBoundTo(pluginId)) {
    const rows = ledgerRowsOfBench(pluginId, bench, names);
    if (rows.processIds.length > 0 || rows.composeProjects.length > 0) {
      using.push({ projectId: bench.projectId, benchId: bench.id });
    }
  }
  return using;
}

/**
 * Re-binds a swapped component plugin's bench resources to its new process
 * (HR-FR-009). Registered with plugin-manager as `onComponentPluginSwapped` and
 * fired once the new process has started. It stops nothing and leaves the
 * ledger as it is: the Docker daemon owns the containers and the server owns
 * the host processes, so each ledger row is re-bound by its deterministic
 * handle, compose projects by name and host processes by process-manager id.
 *
 * It drops the plugin's cached descriptors, then, for each live bench bound to
 * the plugin that holds ledger rows of it, checks each of its rows (matched to
 * the bench by project and number, see ledgerRowsOfBench; a setup or migration
 * phase id and a completed one-shot are not checked, see isLongRunningHandle, nor
 * are containers that start now) and runs a `translate` round trip on the new
 * connection for each bound component, which caches the new process's descriptors.
 * A bench with a resource that is no
 * longer up, or a component the new process does not translate, is marked
 * stale with the plugin; its resources are left running.
 */
export async function handleComponentPluginSwapped(pluginId: string): Promise<void> {
  const bound = benchesBoundTo(pluginId);
  for (const { bench, names } of bound) {
    for (const name of names) {
      componentDescriptors.delete(descriptorKindKey(bench.projectId, bench.id, name));
    }
  }

  const stale: pluginSwapState.SwapBenchRef[] = [];
  for (const { bench, names } of bound) {
    const rows = ledgerRowsOfBench(pluginId, bench, names);
    if (rows.processIds.length === 0 && rows.composeProjects.length === 0) continue;
    let rebound = true;
    for (const processId of rows.processIds) {
      if (!isLongRunningHandle(pluginId, bench, names, processId)) continue;
      if (!processManager.getProcessStatus(processId).alive) rebound = false;
    }
    for (const composeProject of rows.composeProjects) {
      if (dockerService.isStartingContainers(composeProject)) continue;
      if (!(await dockerService.isComposeProjectRunning(composeProject))) rebound = false;
    }
    for (const name of names) {
      const descriptor = await getOrResolveDescriptor(bench.projectId, bench.id, name);
      if (!descriptor) rebound = false;
    }
    if (!rebound) stale.push({ projectId: bench.projectId, benchId: bench.id });
  }

  if (stale.length > 0) {
    const named = stale.map((b) => `bench ${b.benchId} of '${b.projectId}'`).join(", ");
    console.warn(
      `[bench-manager] plugin swap: '${pluginId}' did not re-bind ${named}; ` +
        `marked stale, resources left running`,
    );
    pluginSwapState.markPluginStale(pluginId, stale);
  }
}

/**
 * Startup orphan sweep (#657, FR-015 / NFR-003).
 *
 * Run once at boot, before reconcile. Replays the ledger and stops the containers
 * of every compose project that it lists as up under a name that starts with `roubo-`: a
 * quit of Roubo stops no container, and a hard kill cannot, so the ledger is the
 * authoritative list of what runs on. The data of a bench stays (#2065), also when the
 * start left the bench out because its record cannot be read. A project with another
 * name, from a plugin, is not touched. It stays on record, so that a Stop or a Clear of
 * its bench finds it (#2047), and goes from the ledger when the bench is gone.
 * Ledger-recorded processes are not swept here: their pids died with the host, and
 * process-manager rebuilds its map from a clean slate on restart.
 * The ledger then lists the project as stopped, so a second boot is a no-op. A
 * project that Docker did not stop stays as up for the next boot: Docker can start
 * after Roubo (#2052).
 */
export async function sweepOrphanedComposeProjects(): Promise<void> {
  for (const entry of ledger.getAllEntries()) {
    // Defence in depth: only ever touch a project that matches our own naming
    // convention, so a corrupt or hand-edited ledger entry can never reap an
    // unrelated compose project.
    const isNamedByRoubo = (name: string) => name.startsWith(ROUBO_PROJECT_PREFIX);
    const composeProjects = entry.composeProjects.filter(isNamedByRoubo);
    const hasBench = hasBenchOfRow(entry);
    if (!hasBench) {
      const listed = [...entry.composeProjects, ...(entry.stoppedComposeProjects ?? [])];
      for (const name of new Set(listed)) {
        if (!isNamedByRoubo(name)) forgetPluginProject(name, entry);
      }
    }
    releaseLedgerRow(entry, hasBench ? entry.composeProjects : composeProjects);
    for (const composeProject of composeProjects) {
      try {
        await reapComposeProject(composeProject, entry);
      } catch (err) {
        console.warn(
          `[bench-manager] startup sweep of ${composeProject} failed for ` +
            `plugin '${entry.pluginId}' ${ledgerRowBench(entry)}: ${err}`,
        );
      }
    }
  }
}

export async function cleanupAndRetryBench(projectId: string, benchId: number): Promise<Bench> {
  const key = benchKey(projectId, benchId);
  const bench = benches.get(key);
  if (!bench) {
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");
  }
  if (!bench.error) {
    throw new BenchError("Bench has no error to clean up", "INVALID_STATE");
  }
  if (!isBenchOperable(bench)) {
    // A non-operable bench (blank workspacePath, see bench-operability.ts) has no
    // usable path to re-provision from, and recomputing it would only regenerate the
    // same rejected path, so retry cannot succeed: the only safe action is to clear it.
    throw new BenchError(benchNotOperableMessage("be retried"), "INVALID_STATE");
  }

  const project = projectRegistry.getProject(projectId);
  if (!project?.config) {
    throw new BenchError(
      `Project '${projectId}' not found or has invalid config`,
      "PROJECT_NOT_FOUND",
    );
  }
  // The components still running were started from the old snapshot.
  const priorConfig = benchConfig(bench, project.config);
  assertNotUnregistering(projectId);
  assertNotStopping();

  callOffStarts(bench);
  try {
    // Clean up stale resources
    terminalService.destroyBenchSessions(projectId, benchId);
    await runTeardownHooks(bench);

    // Stop every component's engine-spawned process (a no-op for docker-backed
    // components); no component-type / docker-field branch in core (#663).
    for (const name of Object.keys(bench.components)) {
      const pluginId = benchPluginId(projectId, benchId, name);
      if (pluginId) {
        await processManager.stopProcess(componentProcessId(pluginId, bench, name)).catch(() => {});
      }
      await processManager.stopProcess(processId(projectId, benchId, name)).catch(() => {});
    }
    for (const id of ledgerProcessIds(projectId, benchId)) {
      await processManager.stopProcess(id).catch(() => {});
    }

    // As in Clear: a project can have containers with no descriptor that names it.
    const names = Object.keys(priorConfig.components);
    if (hasContainersToTakeDown(projectId, benchId, names)) {
      // The new workspace gets the same compose project, so its next `down` takes
      // what stays now.
      await takeContainersDown(projectId, benchId, names, bench.workspacePath).catch((err) => {
        console.warn(
          `[bench-manager] Cleanup & Retry of bench ${benchId} left its containers: ` +
            (err as Error).message,
        );
      });
    }

    extractWorkspacePermissions(projectId, bench.workspacePath);

    // A directory rmSync cannot remove is logged by the helper; the re-provision's
    // own pre-flight then retries it, so it is not fatal here.
    await removeBenchWorktree(repositoryOfBench(project, benchId), bench.workspacePath, {
      benchId,
      strict: true,
      label: "Cleanup & Retry",
    });
    // A forced unregister may have started during the awaits above. Its removal
    // would not see the worktree this retry is about to add (#1435). A quit would not
    // either. Before the record goes: the next start then still shows the bench.
    assertNotUnregistering(projectId);
    assertNotStopping();
    stateService.removeBench(projectId, benchId);
  } finally {
    allowStarts(bench);
  }

  // Reset bench state for re-provisioning. The workspace is set up again from
  // scratch, so the bench takes a new snapshot of the live definitions, as
  // createBench does (HR-FR-003), and drops the descriptors of the old one.
  dropBenchDescriptors(projectId, benchId);
  // The project can have moved, or its roubo.yaml changed, during the awaits
  // above, so read it again.
  const latest = projectRegistry.getProject(projectId);
  const current = latest?.config
    ? { ...latest, config: latest.config }
    : { ...project, config: project.config };
  bench.componentSnapshot = takeComponentSnapshot(current.config);
  // The new workspace is made from the project's current path (HR-FR-014).
  clearBenchRepathed(projectId, benchId);
  const config = benchConfig(bench, current.config);
  const isMetaRepo = config.layout.type === "meta-repo" && !!config.layout.submodules;

  bench.status = "preparing";
  bench.error = undefined;
  notificationService.dismissStoppedSetup(bench);
  bench.teardownSteps = [];
  bench.provisioningSteps = makeWorktreeProvisioningSteps(
    isMetaRepo,
    current.settings.worktreeSource.branchFromDefault,
  );
  // The workspace is re-created from scratch, so bench-level setup has to run
  // again against the new worktree (#997). Reset to false unconditionally, for
  // the same reason createBench does: a setup command added to roubo.yaml after
  // this point must still run.
  bench.benchSetupComplete = false;
  for (const [name, componentConfig] of Object.entries(config.components)) {
    bench.components[name] = {
      name,
      status: "stopped",
      setupComplete: !componentHasSetup(componentConfig),
    };
  }

  // Same registration as createBench's initial provisioning: a caller awaiting
  // whenWorkspaceProvisioned for this bench must see this retry round, not the
  // (already-settled) one from the original create.
  const retryKey = benchKey(projectId, benchId);
  const retryProvisioningPromise = startWorktreeProvisioning(bench, current);
  // Only drop the entry if it's still ours: a second retry started before this
  // one settles will have already overwritten it with its own promise.
  void retryProvisioningPromise.then(() => {
    if (workspaceReady.get(retryKey) === retryProvisioningPromise) {
      workspaceReady.delete(retryKey);
    }
  });
  return bench;
}

/**
 * 'Restart with new config' (HR-FR-005): stops every component of the bench,
 * replaces its snapshot with one of the live roubo.yaml, drops the cached
 * descriptors of its components, and starts every component again under the
 * new definitions. This is the only action that replaces the snapshot of a
 * bench that is set up: a single-component start, crash recovery and boot all
 * read the snapshot they find.
 *
 * When the setup command (`benches.setup`) changed, `benchSetupComplete` is
 * reset, so the new setup command runs on this restart before the components
 * start. Returns the bench as bench-level Start does: its components are
 * starting in the background.
 */
export async function restartBenchWithConfig(projectId: string, benchId: number): Promise<Bench> {
  const bench = getBench(projectId, benchId);
  if (!bench) {
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");
  }
  const project = projectRegistry.getProject(projectId);
  if (!project?.configValid || !project.config) {
    throw new BenchError(
      `Project '${projectId}' not found or has invalid config`,
      "PROJECT_NOT_FOUND",
    );
  }
  assertStartableWorkspace(bench);
  if (bench.status === "preparing" || bench.status === "clearing") {
    throw new BenchError(
      `Bench ${benchId} is ${bench.status} and cannot be restarted now`,
      "INVALID_STATE",
    );
  }
  assertNotUnregistering(projectId);

  // Stop under the old definitions: they name what is running now.
  const priorConfig = benchConfig(bench, project.config);
  await stopAllComponents(projectId, benchId);
  if (!isBenchLive(projectId, benchId)) {
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");
  }
  // A Clear pressed while the components stopped wins: start nothing.
  if ((bench.status as BenchStatus) === "clearing") {
    throw new BenchError(
      `Bench ${benchId} is clearing and cannot be restarted now`,
      "INVALID_STATE",
    );
  }
  dropBenchDescriptors(projectId, benchId);

  // Read the live config again: stopping awaited, and a save in that window is
  // the newest definition.
  const liveConfig = projectRegistry.getProject(projectId)?.config ?? project.config;
  bench.componentSnapshot = takeComponentSnapshot(liveConfig);
  const config = benchConfig(bench, liveConfig);
  if ((config.benches.setup ?? "") !== (priorConfig.benches.setup ?? "")) {
    bench.benchSetupComplete = false;
  }

  // A component the new definitions add starts as createBench seeds it; one they
  // drop leaves the bench. A component in both keeps its setup flag, unless its
  // setup command changed: it is then seeded again, so the new setup runs.
  const components: Record<string, ComponentStatus> = {};
  for (const [name, componentConfig] of Object.entries(config.components)) {
    const prior = bench.components[name];
    const setupChanged =
      componentSetupCommand(componentConfig) !==
      componentSetupCommand(priorConfig.components[name]);
    components[name] = {
      name,
      status: "stopped",
      setupComplete:
        prior && !setupChanged ? prior.setupComplete : !componentHasSetup(componentConfig),
      ...(prior?.url !== undefined && { url: prior.url }),
    };
  }
  bench.components = components;

  // The port ranges may have changed too. A port held by an assigned container
  // stays the container's.
  const ports = { ...(allocatePorts(config, benchId) ?? {}) };
  for (const [name, assigned] of Object.entries(bench.assignedContainers ?? {})) {
    ports[name] = assigned.port;
  }
  bench.ports = ports;

  stateService.updateBench(stateService.toPersistedBench(bench));
  return startAllComponents(projectId, benchId);
}

/**
 * Per-(bench, component) cache of the ProvisionDescriptor the plugin's
 * `translate` last emitted, keyed by `${projectId}:${benchId}:${componentName}`.
 *
 * The descriptor is the PLUGIN's output (the engine's domain), not a core
 * component-type literal or a docker-FIELD branch: NFR-006 forbids
 * `=== "database"` / `=== "process"` dispatch and `componentConfig.docker` field
 * reads, neither of which reading a cached descriptor is. Stop and reconcile
 * consult it to drive the right teardown / live-state check for a component
 * without re-deriving the shape from config, mirroring how the ledger (not
 * config) already drives crash cleanup. A component the engine has never
 * provisioned this process has no entry; stop then only stops its process id.
 */
const componentDescriptors = new Map<string, ProvisionDescriptor>();

/**
 * The component definition that each cached descriptor was translated from. A bench
 * with a snapshot has one definition of a component. A bench with none reads the live
 * roubo.yaml, where each save gives a new one, and then a start asks the plugin again
 * (#2168).
 */
const describedDefinitions = new WeakMap<ProvisionDescriptor, ComponentConfig>();

function descriptorKindKey(projectId: string, benchId: number, componentName: string): string {
  return `${projectId}:${benchId}:${componentName}`;
}

function cacheDescriptor(
  key: string,
  descriptor: ProvisionDescriptor,
  definition: ComponentConfig,
): void {
  componentDescriptors.set(key, descriptor);
  describedDefinitions.set(descriptor, definition);
}

/**
 * Drops each cached descriptor of a bench. It goes by the number of the bench and not by
 * the components that the bench lists: a bench with no snapshot reads the live
 * roubo.yaml, so a status refresh also caches a component that a save added (#2168).
 */
function dropBenchDescriptors(projectId: string, benchId: number): void {
  const prefix = descriptorKindKey(projectId, benchId, "");
  for (const key of componentDescriptors.keys()) {
    if (key.startsWith(prefix)) componentDescriptors.delete(key);
  }
}

/** Whether a component runs in a container, by the descriptor that its plugin gave. */
function isDockerComponent(projectId: string, benchId: number, name: string): boolean {
  return componentDescriptors.get(descriptorKindKey(projectId, benchId, name))?.kind === "docker";
}

/**
 * Takes down all that a bench started in Docker: its own compose project, and each one
 * that a plugin gave a name to (#2047). One that does not go holds up no other, and the
 * first failure is thrown at the end.
 */
async function takeContainersDown(
  projectId: string,
  benchId: number,
  componentNames: string[],
  workspacePath: string,
): Promise<void> {
  const failures: unknown[] = [];
  const note = (err: unknown) => void failures.push(err);
  if (hasOwnProjectToTakeDown(projectId, benchId, componentNames)) {
    await takeOwnProjectDown(projectId, benchId, componentNames, workspacePath).catch(note);
  }
  for (const name of pluginComposeProjects(projectId, benchId)) {
    await takePluginProjectDown(name, projectId, benchId).catch(note);
  }
  if (failures.length > 0) throw failures[0];
}

/**
 * Takes the compose project of a bench down. Each compose file goes first,
 * because Compose runs the `pre_stop` hooks of a file only when it has the file.
 * Then the project goes by its name, for what the files left: a file that asks for
 * a variable takes nothing down (#2049), and the file of a component with an
 * assigned container is not known here (#2048).
 *
 * Throws what Docker said when the containers can still be there (#2052). When the
 * bench started none, because Docker did not run then either, there is nothing to
 * take down: a user with no Docker can clear such a bench.
 */
async function takeOwnProjectDown(
  projectId: string,
  benchId: number,
  componentNames: string[],
  workspacePath: string,
): Promise<void> {
  const projectName = dockerService.getComposeProjectName(projectId, benchId);
  // The `down` ends a command that starts containers, so ask before it.
  const wereStarting = dockerService.isStartingContainers(projectName);
  const composeFiles = new Set<string>();
  for (const name of componentNames) {
    const descriptor = componentDescriptors.get(descriptorKindKey(projectId, benchId, name));
    if (descriptor?.kind === "docker") composeFiles.add(descriptor.composeFile);
  }
  if (fs.existsSync(workspacePath)) {
    for (const composeFile of composeFiles) {
      try {
        await dockerService.composeDown(projectName, composeFile, workspacePath);
      } catch {
        // The `down` by name tells what stays.
      }
    }
  }
  try {
    await dockerService.composeDownByProject(projectName);
    ledger.removeComposeProject(projectName);
  } catch (err) {
    if (wereStarting || canHaveContainers(projectId, benchId)) throw err;
    console.warn(
      `[bench-manager] composeDown(${projectName}) failed for a bench that started no container: ` +
        (err as Error).message,
    );
  }
}

/**
 * Recursively resolve template placeholders in the string values of an opaque
 * component config (e.g. a `command` carrying `{{urls.backend}}`), using the
 * bench template context. This is the host's job (it owns ports / the resolved
 * context), done before the plugin's pure translate, so command/value templating
 * matches the built-in path (FR-007). Non-string leaves pass through unchanged.
 */
function resolveConfigTemplates(value: unknown, ctx: ResolvedTemplateContext): unknown {
  if (typeof value === "string") return resolveTemplate(value, ctx);
  if (Array.isArray(value)) return value.map((v) => resolveConfigTemplates(v, ctx));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveConfigTemplates(v, ctx);
    }
    return out;
  }
  return value;
}

/**
 * Resolve a component's ProvisionDescriptor for reconcile, preferring the cache.
 * On a cold start (a bench provisioned in a previous process) the cache is empty,
 * so the descriptor is resolved once via the plugin's pure `translate` and cached.
 * This is a one-time provision-shape resolve, NOT status polling: reconcile reads
 * live status from host container/process state (and pushed reportStatus), never
 * by polling the plugin per cycle, so NFR-002 (no polling IPC) holds. Returns
 * undefined when the component is unbound or translate fails.
 */
async function getOrResolveDescriptor(
  projectId: string,
  benchId: number,
  componentName: string,
): Promise<ProvisionDescriptor | undefined> {
  const cached = componentDescriptors.get(descriptorKindKey(projectId, benchId, componentName));
  if (cached) return cached;

  const binding = resolveBenchBinding(projectId, benchId, componentName);
  if (isNotBound(binding)) return undefined;
  const bench = getBench(projectId, benchId);
  const config = configOfBench(bench);
  if (!config || !bench) return undefined;
  const componentConfig = config.components[componentName];
  if (!componentConfig) return undefined;
  const snapshot = bench.componentSnapshot;

  try {
    const root = variantHosts.componentRoot(bench);
    const tplCtx = buildTemplateContext(config, benchId, root);
    const ports = tplCtx?.ports ?? bench.ports;
    const resolvedEnv = resolveServiceEnv(
      (componentConfig.config?.env as Record<string, string> | undefined) ?? {},
      tplCtx,
    );

    // Build the translate config exactly as provisionComponent's cache-miss branch
    // does: resolve `{{...}}` template strings and merge any externally-assigned
    // container. provisionComponent now trusts this shared descriptor cache on start
    // (CP-TC-002), so a descriptor this reconcile path caches must match one a start
    // would build. Omitting the template resolution or the assignedContainerId merge
    // here would let the periodic reconcile poison the cache with a descriptor the
    // next start reuses, defeating the assignContainer / unassignContainer
    // invalidation (the assigned external container would not be adopted).
    const resolvedConfig = resolveConfigTemplates(componentConfig.config ?? {}, tplCtx) as Record<
      string,
      unknown
    >;
    const assigned = bench.assignedContainers?.[componentName];
    const translateConfig: Record<string, unknown> = {
      ...resolvedConfig,
      ...(assigned ? { assignedContainerId: assigned.containerId } : {}),
    };

    const raw = await pluginManager.invoke<unknown>(binding.pluginId, "translate", {
      config: translateConfig,
      context: {
        projectId,
        benchId,
        componentName,
        workspacePath: root,
        ports,
        env: resolvedEnv,
      },
    });
    if (raw && typeof raw === "object" && "kind" in raw) {
      const descriptor = raw as ProvisionDescriptor;
      // During the wait, a Clear can have dropped what the cache has of this bench, a
      // restart can have given the bench new definitions, or the user can have
      // assigned another container (#2168).
      if (
        getBench(projectId, benchId) === bench &&
        !startsAreCalledOff(bench) &&
        bench.componentSnapshot === snapshot &&
        bench.assignedContainers?.[componentName] === assigned
      ) {
        const key = descriptorKindKey(projectId, benchId, componentName);
        cacheDescriptor(key, descriptor, componentConfig);
      }
      return descriptor;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Human-readable reason a component could not be resolved to a running plugin.
 * A built-in component whose roubo.yaml entry carries no `plugin:` binding
 * resolves to `not-bound`: binding the bundled process/database plugins to the
 * live configs is the config migration of #664 (F1.13), out of scope here, so
 * core surfaces a clear, actionable error rather than silently doing nothing.
 */
function notBoundMessage(componentName: string, nb: NotBound): string {
  switch (nb.reason) {
    case "unknown-project":
      return `Component '${componentName}' could not be resolved: project not registered`;
    case "invalid-config":
      return `Component '${componentName}' could not be resolved: invalid roubo.yaml`;
    case "unknown-component":
      return `Component '${componentName}' is not defined in roubo.yaml`;
    case "not-bound":
      return `Component '${componentName}' has no plugin binding (bind it to a component plugin in roubo.yaml)`;
    case "not-installed":
      return `Component plugin '${nb.pluginId}' for component '${componentName}' is not installed; install it before starting '${componentName}'`;
    case "not-consented":
      return `Component plugin '${nb.pluginId}' has not been consented; acknowledge its permissions before starting '${componentName}'`;
    case "incompatible":
      return `Component plugin '${nb.pluginId}' is incompatible with this host (requires roubo '${nb.requiredRange}' but host is ${nb.hostVersion}); cannot start '${componentName}'`;
    case "plugin-unavailable":
      return `Component plugin '${nb.pluginId}' is not running; cannot start '${componentName}'`;
  }
}

/** Describe one serving source for the missing-plugin payload and its message. */
function toSourceOffer(status: { id: string; label: string }): MissingPluginSourceOffer {
  // `registered` is derived from WHICH source served the id, never from the entry:
  // only the first-party catalog is built in, so every other serving source is one
  // the consumer registered (mirrors marketplace `provenanceOf`).
  return {
    sourceId: status.id,
    label: status.label,
    registered: status.id !== FIRST_PARTY_SOURCE_ID,
  };
}

/** How an offered source reads in the error prose: "ACME (registered)". */
function describeOffer(offer: MissingPluginSourceOffer): string {
  return offer.registered ? `${offer.label} (registered)` : offer.label;
}

/**
 * Resolve which marketplace sources serve a bound-but-uninstalled plugin id
 * (CPHMTP-FR-008, #978). Enrichment lives HERE, in the async provision path,
 * rather than in `resolveBinding`: that resolver is synchronous and this is a
 * network fan-out across every registered source.
 *
 * Best-effort by construction. Resolution reaches the network, and this is the
 * error surface for a bench that is already failing to start, so a failure to
 * resolve must never replace the actionable "plugin not installed" error with an
 * unrelated marketplace error. Any failure (an unverified first-party catalog, an
 * unavailable keyring) degrades to `unresolvable`, which is exactly the plain
 * dead-end the consumer would have seen before this feature existed.
 */
async function resolveMissingPlugin(pluginId: string): Promise<MissingPluginResolution> {
  let serving: { id: string; label: string }[];
  try {
    serving = await marketplace.resolveServingSources(pluginId);
  } catch {
    return { pluginId, state: "unresolvable" };
  }
  if (serving.length === 1) {
    return { pluginId, state: "single-source", source: toSourceOffer(serving[0]) };
  }
  if (serving.length > 1) {
    return { pluginId, state: "ambiguous", sources: serving.map(toSourceOffer) };
  }
  return { pluginId, state: "unresolvable" };
}

/**
 * The not-installed message, enriched with where the id can be installed from.
 * Each state says only what is honestly actionable: name the one source, refuse to
 * pick between several, or fall back to the plain dead-end.
 */
function missingPluginMessage(
  componentName: string,
  resolution: MissingPluginResolution,
  fallback: string,
): string {
  const { pluginId } = resolution;
  switch (resolution.state) {
    case "single-source":
      return `Component plugin '${pluginId}' for component '${componentName}' is not installed; it is available from ${describeOffer(resolution.source)}. Install it from that source to start '${componentName}'.`;
    case "ambiguous": {
      const names = resolution.sources.map(describeOffer).join(", ");
      return `Component plugin '${pluginId}' for component '${componentName}' is not installed and is served by ${resolution.sources.length} sources (${names}); choose which source to install it from before starting '${componentName}'.`;
    }
    case "unresolvable":
      return fallback;
  }
}

/**
 * Build the `COMPONENT_NOT_BOUND` error for an unresolved binding. Only the
 * `not-installed` reason is enriched: it is the one reason a marketplace install
 * can actually fix, so every other reason (not-consented, incompatible, and the
 * rest) keeps its existing message and carries no install affordance.
 */
async function notBoundError(componentName: string, nb: NotBound): Promise<BenchError> {
  const fallback = notBoundMessage(componentName, nb);
  if (nb.reason === "not-installed") {
    const resolution = await resolveMissingPlugin(nb.pluginId);
    return new BenchError(
      missingPluginMessage(componentName, resolution, fallback),
      "COMPONENT_NOT_BOUND",
      resolution,
    );
  }
  // The bound plugin is installed but has no ConsentRecord: carry the plugin id so
  // the bench page can open an actionable consent prompt instead of stopping
  // silently (#991, AC3). Every other reason keeps its plain message and
  // carries no affordance.
  if (nb.reason === "not-consented") {
    return new BenchError(fallback, "COMPONENT_NOT_BOUND", undefined, { pluginId: nb.pluginId });
  }
  return new BenchError(fallback, "COMPONENT_NOT_BOUND");
}

/**
 * Which dispatch path a component's bound plugin uses. An `imperative` plugin
 * implements the start/stop/health/cleanup hooks and the host invokes them
 * directly; a `declarative` plugin implements `translate` and the host runs the
 * emitted ProvisionDescriptor through the LifecycleEngine. The manifest's
 * `componentMode` is the explicit host-read signal (#887); an absent value (the
 * common case) defaults to declarative.
 */
function getComponentMode(pluginId: string): "imperative" | "declarative" {
  return pluginManager.getRecord(pluginId)?.manifest?.componentMode === "imperative"
    ? "imperative"
    : "declarative";
}

/** The per-bench BenchContext the host passes to a component plugin's hooks. */
interface HostBenchContext {
  projectId: string;
  benchId: number;
  componentName: string;
  workspacePath: string;
  ports: Record<string, number>;
  env: Record<string, string>;
}

function buildBenchContext(
  projectId: string,
  benchId: number,
  componentName: string,
  workspacePath: string,
  ports: Record<string, number>,
  env: Record<string, string>,
): HostBenchContext {
  return { projectId, benchId, componentName, workspacePath, ports, env };
}

/**
 * Resolve the component's bound plugin, ask it to `translate` its opaque config
 * into a ProvisionDescriptor, and run that descriptor through the host
 * LifecycleEngine. This is the single delegation seam that replaces the four
 * built-in dispatch sites (#663, FR-006 / FR-009): core carries no component
 * type or docker-field knowledge; the plugin describes and the host owns the
 * lifecycle. Status is pushed through the engine's `reportStatus` sink into
 * `bench.components` (NFR-002, no polling).
 *
 * A translate-less (imperative) plugin takes the escape-hatch branch instead:
 * the host invokes its start hook directly (#887, AC1), the plugin driving the
 * broker for the whole lifecycle.
 */
async function provisionComponent(
  projectId: string,
  benchId: number,
  componentName: string,
  signal: AbortSignal,
): Promise<void> {
  const bench = getBench(projectId, benchId);
  if (!bench) throw new BenchError(`Bench not found`, "NOT_FOUND");

  const binding = resolveBenchBinding(projectId, benchId, componentName);
  if (isNotBound(binding)) {
    throw await notBoundError(componentName, binding);
  }

  const config = configOfBench(bench);
  if (!config) throw new BenchError(`Project config not found`, "PROJECT_NOT_FOUND");
  const componentConfig = config.components[componentName];
  if (!componentConfig)
    throw new BenchError(`Component '${componentName}' not defined`, "COMPONENT_NOT_FOUND");

  const componentStatus = bench.components[componentName];
  if (!componentStatus)
    throw new BenchError(`Component '${componentName}' not found in bench`, "COMPONENT_NOT_FOUND");

  // Mark the component in-flight: `startedAt` is the guard reconcile /
  // refreshComponentStatuses honour to avoid overriding a component while an
  // active start is managing its lifecycle (parity with the built-in path).
  componentStatus.status = "starting";
  componentStatus.startedAt = new Date().toISOString();

  // Resolve the per-bench env (templates filled, e.g. {{ports.x}}) the engine
  // needs in the BenchContext, preserving FR-005/FR-007 env injection parity.
  // Where the component runs is the variant's to say (SB-FR-004). A bench with
  // no variant host runs it in its workspace.
  const root = variantHosts.componentRoot(bench);
  const tplCtx = buildTemplateContext(config, benchId, root);
  const resolvedEnv = resolveServiceEnv(
    (componentConfig.config?.env as Record<string, string> | undefined) ?? {},
    tplCtx,
  );

  // Register the per-bench BrokerContext BEFORE the translate/imperative split so
  // the broker is live for the WHOLE lifecycle (#887, AC3): an imperative plugin's
  // start hook drives host.process.* / host.docker.* and pushes
  // host.component.reportStatus from the first instant, and a declarative
  // plugin's translate may reach the broker too. The context carries this
  // component's name so a reportStatus notification (which stamps no name) routes
  // here. Dropped on bench teardown via unregisterBrokerContextsOfBench.
  registerBrokerContextForBench(projectId, benchId, binding.pluginId, tplCtx.ports, componentName);

  // Imperative (escape-hatch) plugins implement start/stop/health/cleanup; the
  // host invokes the start hook directly rather than translating a
  // ProvisionDescriptor (#887, AC1). The manifest's componentMode is the signal.
  if (getComponentMode(binding.pluginId) === "imperative") {
    await provisionImperativeComponent(
      projectId,
      benchId,
      componentName,
      binding.pluginId,
      bench,
      buildBenchContext(projectId, benchId, componentName, root, tplCtx.ports, resolvedEnv),
      componentStatus,
      signal,
    );
    return;
  }

  // Reuse the descriptor cached from a prior start (or reconcile) for this bench
  // rather than re-invoking the plugin's translate every start (CP-TC-002 S002):
  // translate is a pure config->descriptor mapping, so the cached descriptor is
  // authoritative until teardown drops the cache or the config's inputs change
  // (assignContainer, unassignContainer and applyStateFileEdit invalidate it
  // explicitly, and a changed definition is compared here). Imperative components
  // returned above, so this is the declarative (translate) path only.
  const cached = componentDescriptors.get(descriptorKindKey(projectId, benchId, componentName));
  let rawDescriptor: unknown =
    cached && describedDefinitions.get(cached) === componentConfig ? cached : undefined;

  if (rawDescriptor === undefined) {
    // Cache miss: resolve `{{ports.x}}` / `{{urls.x}}` / `{{components.x}}` template
    // strings in the opaque config before the plugin's pure translate sees it,
    // preserving the built-in command/value templating parity (FR-007). Resolution
    // is a host concern (the host owns ports), keeping translate pure.
    const resolvedConfig = resolveConfigTemplates(componentConfig.config ?? {}, tplCtx) as Record<
      string,
      unknown
    >;

    // Merge an externally-assigned container into the opaque config so the
    // database plugin's translate emits a descriptor that adopts it (AC: container
    // assignment routes through the plugin path, not a core type === 'database').
    const assigned = bench.assignedContainers?.[componentName];
    const translateConfig: Record<string, unknown> = {
      ...resolvedConfig,
      ...(assigned ? { assignedContainerId: assigned.containerId } : {}),
    };

    try {
      rawDescriptor = await pluginManager.invoke(binding.pluginId, "translate", {
        config: translateConfig,
        context: {
          projectId,
          benchId,
          componentName,
          workspacePath: root,
          ports: tplCtx.ports,
          env: resolvedEnv,
        },
      });
    } catch (err) {
      if (signal.aborted) return;
      // `translate` can push a status before it throws, and a push REPLACES
      // bench.components[name], so the failure goes on the live entry (#1922).
      const failed = bench.components[componentName] ?? componentStatus;
      failed.status = "error";
      failed.error = (err as Error).message;
      failed.startedAt = undefined;
      notificationService.createNotification(bench, "component-error");
      updateBenchStatus(bench);
      return;
    }

    if (signal.aborted) return;
    // An answer for another container assignment is good for this start only.
    if (
      rawDescriptor &&
      typeof rawDescriptor === "object" &&
      "kind" in rawDescriptor &&
      bench.assignedContainers?.[componentName] === assigned
    ) {
      cacheDescriptor(
        descriptorKindKey(projectId, benchId, componentName),
        rawDescriptor as ProvisionDescriptor,
        componentConfig,
      );
    }
  }

  // The per-bench BrokerContext was registered before the translate/imperative
  // split above (#887), so the broker is already live for this launch: a
  // privileged call this component's plugin makes accumulates an AuditEntry into
  // THIS bench's AuditLog. Dropped on bench teardown alongside clearAuditLog.
  const report = buildReportStatus(projectId, benchId);
  const lifecycleCtx: LifecycleContext = {
    pluginId: binding.pluginId,
    projectId,
    benchId,
    componentName,
    workspacePath: root,
    ports: tplCtx.ports,
    reportStatus: (status) => {
      if (!signal.aborted) report(status);
    },
    // Forward the engine-driven compose / init / migration output into the
    // component log store so a plugin-backed docker component surfaces logs at
    // GET .../components/:name/logs; a declarative database plugin never calls
    // reportLog itself because the host, not the plugin, runs that execution
    // (AC1, #886).
    reportLog: buildReportLog(projectId, benchId),
    setupComplete: componentStatus.setupComplete,
    signal,
  };

  const result = await runDescriptor(rawDescriptor, lifecycleCtx, {
    processManager,
    docker: dockerService,
    ledger,
  });
  if (signal.aborted) return;

  // The engine's reportStatus sink REPLACES bench.components[name] with a fresh
  // object, so re-read the live status here rather than mutate the now-stale
  // local reference.
  const liveStatus = bench.components[componentName] ?? componentStatus;

  // The engine ran any one-time setup; persist setupComplete on first success so
  // a later Stop -> Start cycle skips it (FR-007 parity).
  if (result.status !== "error" && liveStatus.setupComplete !== true) {
    liveStatus.setupComplete = true;
    stateService.updateBench(stateService.toPersistedBench(bench));
  }
  if (result.status === "error") {
    notificationService.createNotification(bench, "component-error");
  }

  // Clear the in-flight markers (parity with the built-in launch path), so
  // reconcile resumes managing this component's live state. `url` is NOT an
  // in-flight marker: a URL the component reported is durable and must survive
  // here, or the Tools entry that opens it breaks the moment the launch settles
  // (#1206).
  liveStatus.statusDetail = undefined;
  liveStatus.statusDetailStartedAt = undefined;
  liveStatus.startedAt = undefined;

  updateBenchStatus(bench);
}

/**
 * Drive a translate-less (imperative) component plugin's `start` hook (#887,
 * AC1). Unlike the declarative path there is no ProvisionDescriptor and no
 * LifecycleEngine: the plugin owns the lifecycle and drives the host broker
 * (host.process.* / host.docker.* / host.ports.*) from inside `start`, pushing
 * ComponentStatus back through host.component.reportStatus. The BrokerContext was
 * registered before this call (AC3), so those broker calls and status pushes
 * route to this bench/component. The invoke resolves once the plugin's `start`
 * settles; the plugin has already pushed its terminal status by then, so this
 * just clears the in-flight markers and reconciles bench status.
 */
async function provisionImperativeComponent(
  projectId: string,
  benchId: number,
  componentName: string,
  pluginId: string,
  bench: Bench,
  benchContext: HostBenchContext,
  componentStatus: ComponentStatus,
  signal: AbortSignal,
): Promise<void> {
  try {
    await invokeStartHook(bench, pluginId, benchContext);
  } catch (err) {
    if (signal.aborted) return;
    // The hook can push a status before it throws, and a push REPLACES
    // bench.components[name], so the failure goes on the live entry: written to
    // the stale local, it left the component `starting` for good (#1922).
    const failed = bench.components[componentName] ?? componentStatus;
    failed.status = "error";
    failed.error = (err as Error).message;
    failed.startedAt = undefined;
    notificationService.createNotification(bench, "component-error");
    updateBenchStatus(bench);
    return;
  }

  if (signal.aborted) return;

  // The plugin pushed its status through reportStatus, which REPLACES
  // bench.components[name]; re-read the live status rather than the stale local.
  const liveStatus = bench.components[componentName] ?? componentStatus;

  // Imperative plugins have no host-run one-time setup, so mark setupComplete on
  // first success for parity with the declarative path (FR-007): a later Stop ->
  // Start cycle then behaves the same regardless of dispatch path.
  if (liveStatus.status !== "error" && liveStatus.setupComplete !== true) {
    liveStatus.setupComplete = true;
    stateService.updateBench(stateService.toPersistedBench(bench));
  }
  if (liveStatus.status === "error") {
    notificationService.createNotification(bench, "component-error");
  }

  // Clear the in-flight markers (parity with the declarative launch path) so
  // refreshComponentStatuses / health resume managing this component. On a
  // terminal error, preserve statusDetail: an imperative plugin uses it to name
  // why it failed (e.g. a host.process.run timeout, CP-TC-068 S004-O01), so that
  // detail must survive to the component surface rather than being wiped as a
  // transient progress marker. `url` is durable on every path and is never
  // cleared here (#1206).
  if (liveStatus.status !== "error") {
    liveStatus.statusDetail = undefined;
    liveStatus.statusDetailStartedAt = undefined;
  }
  liveStatus.startedAt = undefined;

  updateBenchStatus(bench);
}

/**
 * Pure launch: delegates a component's lifecycle to its bound plugin via the
 * LifecycleEngine. `runComponentsInOrder` orders the launches; `startComponent`
 * (the route-facing entry point) wraps it.
 */
async function launchComponent(
  { projectId, id: benchId }: Bench,
  componentName: string,
  signal: AbortSignal,
): Promise<void> {
  if (PROTOTYPE_POLLUTING_KEYS.includes(componentName)) {
    throw new BenchError(`Invalid component name '${componentName}'`, "INVALID_COMPONENT");
  }

  await waitForPluginSwap(projectId, benchId, componentName);
  if (signal.aborted) return;
  await provisionComponent(projectId, benchId, componentName, signal);
}

/**
 * Waits while the plugin a component binds to is in a swap gap (HR-FR-009),
 * so a start or stop that lands between the old process and the new one is
 * queued behind the swap rather than failed as "not running". Returns at once
 * when no swap runs or the component binds to no plugin.
 */
async function waitForPluginSwap(
  projectId: string,
  benchId: number,
  componentName: string,
): Promise<void> {
  const components = configOfBench(getBench(projectId, benchId))?.components;
  if (!components || !Object.prototype.hasOwnProperty.call(components, componentName)) return;
  const pluginId = components[componentName].plugin?.id;
  if (pluginId) await pluginSwapState.waitForSwapGap(pluginId);
}

/**
 * Route-facing per-component Start. Runs setup-if-needed → launch via the same
 * `runComponentsInOrder` chain that bench-level Start uses, just with a single
 * component. Does not seed the `bench-setup` step, so bench-level setup is
 * never run from a per-component Start.
 */
// A non-operable bench (blank workspacePath, see bench-operability.ts) cannot be
// provisioned or started: its only valid action is Clear. Guard the start entry points
// so they neither run setup/launch commands against the server's own cwd
// (path.resolve("", dir) / path.join("", envFile) both root there) nor clear the
// bench's error state.
//
// A bench whose workspace is still being created is refused too (#1922): a
// component starts in that directory, so its command fails with ENOENT until
// `git worktree add` has made it. The client offers no Start in that state.
function assertStartableWorkspace(bench: Bench): void {
  assertNotStopping();
  if (!isBenchOperable(bench)) {
    throw new BenchError(benchNotOperableMessage("be started"), "INVALID_STATE");
  }
  if (workspaceReady.has(benchKey(bench.projectId, bench.id))) {
    throw new BenchError(
      `Bench ${bench.id} cannot be started yet: its workspace is still being created`,
      "INVALID_STATE",
    );
  }
  if (startsAreCalledOff(bench)) {
    throw new BenchError(
      `Bench ${bench.id} cannot be started now: what runs in it is being stopped`,
      "INVALID_STATE",
    );
  }
}

export async function startComponent(
  projectId: string,
  benchId: number,
  componentName: string,
): Promise<void> {
  if (PROTOTYPE_POLLUTING_KEYS.includes(componentName)) {
    throw new BenchError(`Invalid component name '${componentName}'`, "INVALID_COMPONENT");
  }

  const bench = getBench(projectId, benchId);
  if (!bench) throw new BenchError(`Bench not found`, "NOT_FOUND");

  const project = projectRegistry.getProject(projectId);
  if (!project?.config) throw new BenchError(`Project config not found`, "PROJECT_NOT_FOUND");

  assertStartableWorkspace(bench);

  // A single-component start reads the bench's snapshot and never takes a new
  // one (HR-FR-003).
  const config = benchConfig(bench, project.config);
  const componentConfig = config.components[componentName];
  if (!componentConfig)
    throw new BenchError(`Component '${componentName}' not defined`, "COMPONENT_NOT_FOUND");

  if (!bench.components[componentName])
    throw new BenchError(`Component '${componentName}' not found in bench`, "COMPONENT_NOT_FOUND");

  bench.provisioningSteps = makeComponentOnlyProvisioningSteps([componentName]);
  bench.status = "preparing";
  bench.error = undefined;
  // The start of one component does not run the setup command.
  if (!isSetupCommandDue(bench, config)) notificationService.dismissStoppedSetup(bench);

  await runComponentsInOrder(bench, [componentName], config);
}

const LIVE_COMPONENT_STATUSES = new Set(["running", "starting", "stopping"]);

/**
 * Whether any component OTHER than `excludeName` in the bench is still live
 * (running / starting / stopping) and bound to `pluginId`. Such a sibling shares
 * both the (pluginId, projectId, benchId) ledger entry and the per-bench compose project
 * name, so stopping this component must not drop the shared compose-project row
 * out from under it (FR-015). Uses the resolved binding, matching how the ledger
 * keys its entries.
 */
function benchHasLiveComponentOnPlugin(
  bench: Bench,
  projectId: string,
  pluginId: string,
  excludeName: string,
): boolean {
  for (const [name, status] of Object.entries(bench.components)) {
    if (name === excludeName) continue;
    if (!LIVE_COMPONENT_STATUSES.has(status.status)) continue;
    if (benchPluginId(projectId, bench.id, name) === pluginId) return true;
  }
  return false;
}

/**
 * The components that Stop left beside an assigned container: the user owns that
 * container, so Stop does not touch it. Every other component with a container has
 * the status of the container (#2041). A start puts a new entry in
 * bench.components, so the component follows its container again, and so it does
 * after each change of its assignment.
 */
const stoppedBesideContainer = new WeakSet<ComponentStatus>();

/**
 * Write the stopped state to a component entry. A hook or a process that is
 * stopping can push a status, and a push REPLACES bench.components[name], so a
 * caller passes the entry that is live after the teardown (#1922).
 */
function markComponentStopped(component: ComponentStatus): void {
  component.status = "stopped";
  component.pid = undefined;
  component.containerId = undefined;
  component.error = undefined;
  component.statusDetail = undefined;
  component.statusDetailStartedAt = undefined;
  component.startedAt = undefined;
}

export async function stopComponent(
  projectId: string,
  benchId: number,
  componentName: string,
): Promise<void> {
  if (PROTOTYPE_POLLUTING_KEYS.includes(componentName)) {
    throw new BenchError(`Invalid component name '${componentName}'`, "INVALID_COMPONENT");
  }

  const bench = getBench(projectId, benchId);
  if (!bench) throw new BenchError(`Bench not found`, "NOT_FOUND");

  const componentStatus = bench.components[componentName];
  if (!componentStatus)
    throw new BenchError(`Component '${componentName}' not found`, "COMPONENT_NOT_FOUND");

  // A second Stop during the first finds it as stopping.
  const before = componentStatus.status === "stopping" ? "running" : componentStatus.status;
  componentStatus.status = "stopping";
  sseService.broadcastComponentStatusChange(projectId, benchId, componentName, "stopping");
  // For a stop that fails: the containers can run on, so the component gets its status
  // back (#2052).
  const restoreStatus = () => {
    const current = bench.components[componentName] ?? componentStatus;
    if (current.status === "stopping") current.status = before;
    sseService.broadcastComponentStatusChange(projectId, benchId, componentName, current.status);
  };

  await waitForPluginSwap(projectId, benchId, componentName);
  const pluginId = benchPluginId(projectId, benchId, componentName);

  // Imperative (escape-hatch) plugins own their processes/containers, so teardown
  // means driving their stop then cleanup hooks (#887, AC1) rather than the
  // descriptor path (which never ran: there is no translate). The host then stops what
  // the ledger still lists of it, and throws when Docker does not do that (#2047).
  if (pluginId && getComponentMode(pluginId) === "imperative") {
    try {
      await stopImperativeComponent(projectId, benchId, componentName, pluginId, bench);
    } catch (err) {
      restoreStatus();
      throw err;
    }
    // `url` is deliberately left alone: a reported URL outlives a stop (#1206),
    // so restarting a bench does not lose the access point it minted.
    markComponentStopped(bench.components[componentName] ?? componentStatus);
    updateBenchStatus(bench);
    return;
  }

  // Delegate teardown to the plugin path: stop whatever the LifecycleEngine
  // provisioned, driven by the descriptor the plugin emitted (the plugin's
  // output, not a core docker-field branch). A docker component's compose
  // service is stopped; every component's engine-spawned process id is stopped
  // (a no-op when none exists). No component-type literal, no `.docker` field.
  const descriptor = await getOrResolveDescriptor(projectId, benchId, componentName);
  if (descriptor?.kind === "docker" && !bench.assignedContainers?.[componentName]) {
    const projectName = dockerService.getComposeProjectName(projectId, benchId);
    try {
      await dockerService.composeStop(
        projectName,
        descriptor.composeFile,
        variantHosts.componentRoot(bench),
        descriptor.service,
      );
    } catch (err) {
      // The next refresh reads the component as stopped while Docker does not answer.
      // With nothing started there is nothing to stop.
      if (canComposeProjectBeUp(projectId, benchId)) {
        restoreStatus();
        throw err;
      }
    }
  }

  if (pluginId) {
    await processManager.stopProcess(componentProcessId(pluginId, bench, componentName));
  }
  // Also stop the legacy host-id process (idempotent) so a process started
  // before this refactor's id scheme is cleaned up.
  await processManager.stopProcess(processId(projectId, benchId, componentName));
  // As above, a reported `url` survives the stop (#1206).
  const stopped = bench.components[componentName] ?? componentStatus;
  markComponentStopped(stopped);
  if (bench.assignedContainers?.[componentName]) stoppedBesideContainer.add(stopped);

  // Drop this component's own process rows, and note its compose project as
  // stopped, so a normal stop leaves nothing for the orphan sweep to re-reap and
  // Clear still finds the containers (#2052). Per resource, never a whole entry: the
  // ledger keys on (pluginId, projectId, benchId), not per component, so a
  // sibling component bound to the same plugin keeps its rows. The rows of a
  // component are its process, its migration and its setup.
  if (pluginId) {
    for (const phase of [undefined, "migration", "setup"] as const) {
      const id = componentProcessId(pluginId, bench, componentName, phase);
      ledger.removeProcess(pluginId, projectId, benchId, id);
    }
    // The compose project name is per bench (one project, many services), so it is
    // stopped only when no other still-live component bound to this plugin shares it.
    if (
      descriptor?.kind === "docker" &&
      !bench.assignedContainers?.[componentName] &&
      !benchHasLiveComponentOnPlugin(bench, projectId, pluginId, componentName)
    ) {
      ledger.stopComposeProject(
        pluginId,
        projectId,
        benchId,
        dockerService.getComposeProjectName(projectId, benchId),
      );
    }
  }

  updateBenchStatus(bench);
  // Fire the per-component status-change event on the stop transition (#886):
  // the built-in Stop path mutates the status directly rather than pushing
  // through buildReportStatus, so broadcast it explicitly here (CP-TC-074).
  sseService.broadcastComponentStatusChange(projectId, benchId, componentName, "stopped");
}

/**
 * Calls the `stop` and then the `cleanup` hook of a translate-less (imperative)
 * component (#887, AC1). The BrokerContext is re-registered first so a broker call the
 * hooks make (and their reportStatus pushes) still routes to this bench/component even
 * after a host restart dropped the live context. Each hook is best-effort: a failing
 * hook is logged, so a misbehaving plugin can never wedge a bench in `stopping`. Returns
 * whether both hooks ended well.
 */
async function runStopHooks(
  projectId: string,
  benchId: number,
  componentName: string,
  pluginId: string,
  bench: Bench,
): Promise<boolean> {
  const config = configOfBench(bench);
  let ports = bench.ports;
  let resolvedEnv: Record<string, string> = {};
  if (config) {
    const componentConfig = config.components[componentName];
    const tplCtx = buildTemplateContext(config, benchId, variantHosts.componentRoot(bench));
    ports = tplCtx.ports;
    resolvedEnv = resolveServiceEnv(
      (componentConfig?.config?.env as Record<string, string> | undefined) ?? {},
      tplCtx,
    );
  }

  // Keep the broker live for the stop/cleanup hooks (AC3).
  registerBrokerContextForBench(projectId, benchId, pluginId, ports, componentName);
  const benchContext = buildBenchContext(
    projectId,
    benchId,
    componentName,
    variantHosts.componentRoot(bench),
    ports,
    resolvedEnv,
  );

  let isDone = true;
  try {
    await pluginManager.invoke(pluginId, "stop", benchContext);
  } catch (err) {
    isDone = false;
    console.warn(
      `[bench-manager] imperative stop hook failed for '${componentName}' ` +
        `(plugin '${pluginId}', bench ${benchId}): ${(err as Error).message}`,
    );
  }
  try {
    await pluginManager.invoke(pluginId, "cleanup", benchContext);
  } catch (err) {
    isDone = false;
    console.warn(
      `[bench-manager] imperative cleanup hook failed for '${componentName}' ` +
        `(plugin '${pluginId}', bench ${benchId}): ${(err as Error).message}`,
    );
  }
  return isDone;
}

/**
 * Stops an imperative component: calls its hooks, and then stops what the ledger still
 * lists of its plugin in this bench, since a hook can fail. Throws when Docker did not
 * stop the containers.
 */
async function stopImperativeComponent(
  projectId: string,
  benchId: number,
  componentName: string,
  pluginId: string,
  bench: Bench,
): Promise<void> {
  const isDone = await runStopHooks(projectId, benchId, componentName, pluginId, bench);

  // The ledger keys entries on (pluginId, projectId, benchId) with a flat processId array
  // and no per-component attribution, so clearing it here would drop a SIBLING
  // component's still-live broker-spawned process ids when two components of one
  // bench share this imperative plugin (a supported config, see
  // registerBrokerContextForBench). Only clear the shared entry when no other
  // component of this bench is still bound to pluginId and not yet stopped; while
  // a sibling is live its processes must stay tracked so pre-restart crash
  // cleanup can still reap them (#887, AC4). Full-bench teardown
  // (clearLedgerForBench) clears the entry once every component is down.
  const siblingStillLive = Object.keys(bench.components).some((name) => {
    if (name === componentName) return false;
    if (bench.components[name]?.status === "stopped") return false;
    return benchPluginId(projectId, benchId, name) === pluginId;
  });
  if (siblingStillLive) return;
  // The hooks stop what the plugin started, but not when the plugin does not
  // run (#2030). The entry is the only record of it, so stop it first.
  for (const id of ledger.getEntry(pluginId, projectId, benchId)?.processIds ?? []) {
    await processManager.stopProcess(id);
  }
  const composeProjects = ledger.getEntry(pluginId, projectId, benchId)?.composeProjects ?? [];
  releaseLedgerRow({ pluginId, projectId, benchId }, composeProjects);
  await stopPluginProjects(bench, pluginId, composeProjects, !isDone);
}

/** Stops each of these projects, and then throws the first failure. */
async function stopPluginProjects(
  bench: Bench,
  pluginId: string,
  composeProjects: string[],
  hasHookFailed = false,
): Promise<void> {
  const failures: unknown[] = [];
  for (const name of composeProjects) {
    await stopPluginProject(bench, pluginId, name, hasHookFailed).catch((err: unknown) =>
      failures.push(err),
    );
  }
  if (failures.length > 0) throw failures[0];
}

export function startAllComponents(projectId: string, benchId: number): Bench {
  const bench = getBench(projectId, benchId);
  if (!bench) throw new BenchError(`Bench not found`, "NOT_FOUND");

  const project = projectRegistry.getProject(projectId);
  if (!project?.config) throw new BenchError(`Project config not found`, "PROJECT_NOT_FOUND");

  assertStartableWorkspace(bench);

  const config = benchConfig(bench, project.config);
  const ordered = getComponentOrder(config.components);

  bench.provisioningSteps = makeStartProvisioningSteps(bench, config, ordered);
  bench.status = "preparing";
  bench.error = undefined;
  notificationService.dismissStoppedSetup(bench);

  trackSetup(runStartAllBackground(bench, ordered, config));

  return bench;
}

/** The components of a bench, each one before those that it depends on. */
function componentStopOrder(bench: Bench): string[] {
  const config = projectRegistry.getProject(bench.projectId)?.config;
  if (!config) return Object.keys(bench.components);
  try {
    return getComponentOrder(benchConfig(bench, config).components).reverse();
  } catch (err) {
    // A cyclic dependsOn config is rejected at start, but a bench holding
    // running components must still be tear-downable; order is irrelevant when
    // stopping everything, so fall back to the unordered component set.
    if (err instanceof BenchError && err.code === "DEPENDENCY_CYCLE") {
      return Object.keys(bench.components);
    }
    throw err;
  }
}

export async function stopAllComponents(projectId: string, benchId: number): Promise<void> {
  const bench = getBench(projectId, benchId);
  if (!bench) throw new BenchError(`Bench not found`, "NOT_FOUND");

  const ordered = componentStopOrder(bench);

  const composeProject = dockerService.getComposeProjectName(projectId, benchId);
  const hadContainers = canHaveContainers(projectId, benchId);
  const couldBeUp = canComposeProjectBeUp(projectId, benchId);
  const composeOwners = ledgerRowsOf(projectId, benchId)
    .filter((entry) => listsComposeProject(entry, composeProject))
    .map((entry) => entry.pluginId);

  // One that does not stop, as when Docker does not run, holds up no other (#2052).
  const failures: unknown[] = [];
  for (const name of ordered) {
    await stopComponent(projectId, benchId, name).catch((err: unknown) => failures.push(err));
  }
  // What a plugin started under a name of its own is in the ledger alone, and
  // the rows go now.
  for (const id of ledgerProcessIds(projectId, benchId)) {
    await processManager.stopProcess(id);
  }
  // A full bench stop stops every component, so clear any residual ledger rows of
  // the bench. Its containers stay on record as stopped, for a Clear (#2052). A
  // container can take seconds to stop, so this comes before the last step: a component
  // that starts in that time keeps its row. When that step fails, the containers are on
  // record as up again.
  ledger.stopComposeProjectForAll(composeProject);
  const named = ledgerRowsOf(projectId, benchId).map((entry) => {
    const names = entry.composeProjects.filter((name) => name !== composeProject);
    releaseLedgerRow(entry, names);
    return { pluginId: entry.pluginId, names };
  });
  for (const { pluginId, names } of named) {
    await stopPluginProjects(bench, pluginId, names).catch((err: unknown) => failures.push(err));
  }
  // A component that the user gave another container does not stop its first one, also
  // when each component was stopped before, and the ledger lists the project as
  // stopped (#2061).
  if (hadContainers) {
    try {
      await stopContainersOf(bench);
    } catch (err) {
      // Without Docker nothing runs, so a second Stop needs none.
      const isDockerOff =
        (await dockerService.readComposeProjectState(composeProject)) === undefined;
      if (couldBeUp || !isDockerOff) {
        for (const pluginId of hasLedgerRows(bench) ? composeOwners : []) {
          ledger.recordComposeProject(pluginId, projectId, benchId, composeProject);
        }
        failures.push(err);
      }
    }
  }
  if (failures.length > 0) throw failures[0];

  // No resource of the bench is left for a swap to have unbound (HR-FR-009):
  // a stop, a restart and 'Restart with new config' all pass here, and the
  // next start provisions through the plugin's current process.
  pluginSwapState.clearBenchStale(projectId, benchId);
}

function updateBenchStatus(bench: Bench) {
  if (bench.status === "preparing" || bench.status === "clearing") return;
  // A hook that a teardown calls can report a status, and the bench stays when the
  // teardown fails.
  if (startsAreCalledOff(bench)) return;
  const statuses = Object.values(bench.components).map((s) => s.status);
  if (statuses.some((s) => s === "error")) {
    bench.status = "error";
  } else if (statuses.every((s) => s === "running")) {
    bench.status = "active";
  } else {
    bench.status = "idle";
  }
}

/**
 * The persisted fields of a bench that a hand edit of state.json can change
 * on a bench that is not live (HR-FR-013). The rest are written by the app
 * alone, such as the workspace path, the setup state and the delivery fields.
 */
const HAND_EDITABLE_BENCH_FIELDS = [
  "branch",
  "ports",
  "baseBranch",
  "baseCommit",
  "assignedIssue",
  "assignedContainers",
  "focusedSpecPath",
  "injectedJigId",
  "injectedJigSource",
] as const satisfies readonly (keyof PersistedBench & keyof Bench)[];

type HandEditableField = (typeof HAND_EDITABLE_BENCH_FIELDS)[number];

/** A bench is live while it runs or is set up or cleared: its state is not edited under it. */
const LIVE_BENCH_STATUSES: ReadonlySet<BenchStatus> = new Set(["active", "preparing", "clearing"]);

/**
 * The status under which a state.json edit of a bench is refused, or undefined
 * when the bench is not live. The bench status alone does not say so: it reads
 * 'idle' unless every component runs, and 'error' when any component errored,
 * so a bench with one component still running, starting or stopping is live
 * too, keeps the ports that component holds, and is reported active.
 */
function liveStatusForEdit(bench: Bench): BenchStatus | undefined {
  if (LIVE_BENCH_STATUSES.has(bench.status)) return bench.status;
  const componentLive = Object.values(bench.components).some((c) =>
    LIVE_COMPONENT_STATUSES.has(c.status),
  );
  return componentLive ? "active" : undefined;
}

/** One bench that a state.json edit touched. */
export interface BenchStateEditRef {
  projectId: string;
  benchId: number;
}

/** What one state.json edit did to the benches in memory. */
export interface BenchStateEdit {
  /** The benches that are not live whose edited fields were merged. */
  applied: BenchStateEditRef[];
  /**
   * The live benches whose fields the edit changed: nothing was merged into
   * them, and their records in the file were written back from memory.
   */
  refused: (BenchStateEditRef & { status: BenchStatus })[];
  /**
   * The benches that are not live whose records the edit changed in a field
   * that is not hand-editable, such as the workspace path: that change was not
   * merged, and their records in the file were written back from memory. Each
   * names the top-level fields that were undone.
   */
  reverted: (BenchStateEditRef & { fields: string[] })[];
  /**
   * The records in the file that match no bench in memory: no bench was made
   * of them, and they were dropped from the file again.
   */
  unmatched: BenchStateEditRef[];
  /**
   * The benches in memory whose records the edit removed from the file: the
   * bench is kept, and its record was put back in the file. A bench that is
   * being set up or cleared is not one, since the app writes its record only
   * once its setup is under way, and removes it before the bench leaves memory.
   * Nor is a bench that the file did not hold before the edit either, such as
   * one whose setup failed before its record was written: it stays out of the
   * file.
   */
  removed: BenchStateEditRef[];
}

function sameValue(a: unknown, b: unknown): boolean {
  // A JSON round trip drops undefined keys, as state.json does.
  const norm = (v: unknown): unknown =>
    v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  return isDeepStrictEqual(norm(a), norm(b));
}

/** The top-level fields whose values differ between two records, sorted. */
function changedFields(before: PersistedBench, after: PersistedBench): string[] {
  const a = before as unknown as Record<string, unknown>;
  const b = after as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((field) => !sameValue(a[field], b[field]))
    .sort();
}

const HAND_EDITABLE_FIELD_SET: ReadonlySet<string> = new Set(HAND_EDITABLE_BENCH_FIELDS);

/**
 * Apply a state.json edited outside the app to the benches in memory
 * (HR-FR-013). Each persisted record is matched to its bench by project and
 * number, and diffed against that bench's record in the content the app last
 * knew the file to hold (what it last wrote, read at boot, or took in from the
 * last hand edit), so only the fields the edit changed count as edited. A
 * bench in memory carries defaults that a legacy record never held, such as
 * its setup state, so a diff against memory would take those as edited. A
 * bench with no known record is diffed against memory.
 *
 * A bench that is not live takes the edited value of each hand-editable field;
 * a live bench, one whose status is live or that has a component still
 * running, starting or stopping, takes none, and is reported refused, so it
 * keeps its ports and stays up. An edit of a field that is not hand-editable,
 * such as the workspace path or the setup state, is reported reverted with the
 * fields it undid. A record with no bench in memory, and a bench whose record
 * the edit removed, are reported unmatched and removed: an edit neither
 * creates nor clears a bench. The corrected record of a bench that the start
 * left out has no bench in memory either, but it is not reported and stays in
 * the file. A bench with no record in the known content is not one the edit
 * removed, so it is not reported and not written.
 *
 * When the edit has any of these, the file is written back from memory: the
 * record of a refused or reverted bench is written from the bench, a removed
 * record is put back, and a record of no bench is dropped. Otherwise the file
 * would keep what memory does not hold: the next launch, which reads its
 * benches from the file, would load it, and a later write of a removed bench
 * would find no record to replace. The write goes through `atomicWrite`, so
 * the watch takes it as a self-write and applies nothing of it.
 */
export function applyStateFileEdit(persisted: PersistedState): BenchStateEdit {
  const result: BenchStateEdit = {
    applied: [],
    refused: [],
    reverted: [],
    unmatched: [],
    removed: [],
  };
  const known = new Map<string, PersistedBench>();
  for (const record of stateService.getKnownState()?.benches ?? []) {
    known.set(benchKey(record.projectId, record.id), record);
  }
  // The file as it is written back, when it has to be: one entry per record.
  const restored: PersistedBench[] = [];
  const recorded = new Set<string>();
  for (const record of persisted.benches) {
    const key = benchKey(record.projectId, record.id);
    recorded.add(key);
    const bench = benches.get(key);
    if (!bench && stateService.isLeftOutBench(record)) {
      // The user corrected the record: it stays, and the next start loads the bench.
      restored.push(record);
      continue;
    }
    if (!bench) {
      result.unmatched.push({ projectId: record.projectId, benchId: record.id });
      continue;
    }
    const prior = known.get(key) ?? stateService.toPersistedBench(bench);
    const edited = changedFields(prior, record);
    const changed = HAND_EDITABLE_BENCH_FIELDS.filter((field) => edited.includes(field));
    const notEditable = edited.filter((field) => !HAND_EDITABLE_FIELD_SET.has(field));
    const ref = { projectId: bench.projectId, benchId: bench.id };
    let refused = false;
    if (changed.length > 0) {
      const liveStatus = liveStatusForEdit(bench);
      if (liveStatus !== undefined) {
        refused = true;
        result.refused.push({ ...ref, status: liveStatus });
      } else {
        const assignedBefore = bench.assignedContainers;
        const target = bench as unknown as Record<HandEditableField, unknown>;
        for (const field of changed) target[field] = record[field];
        // A descriptor is for the assigned container that its component had.
        if (changed.includes("assignedContainers")) {
          dropBenchDescriptors(bench.projectId, bench.id);
        }
        for (const [name, component] of Object.entries(bench.components)) {
          const assignedId = bench.assignedContainers?.[name]?.containerId;
          if (assignedId !== assignedBefore?.[name]?.containerId) {
            stoppedBesideContainer.delete(component);
          }
        }
        result.applied.push(ref);
      }
    }
    // A refused bench is reported refused; the rest of what is undone here is
    // a change to a field that is not hand-editable.
    if (notEditable.length > 0 && !refused) result.reverted.push({ ...ref, fields: notEditable });
    const undo = refused || notEditable.length > 0;
    restored.push(undo ? stateService.toPersistedBench(bench) : record);
  }
  for (const bench of benches.values()) {
    const key = benchKey(bench.projectId, bench.id);
    if (recorded.has(key)) continue;
    if (bench.status === "preparing" || bench.status === "clearing") continue;
    // A bench the file did not hold before the edit either, such as one whose
    // setup failed before its record was written, was not removed by it.
    const prior = known.get(key);
    if (prior === undefined) continue;
    result.removed.push({ projectId: bench.projectId, benchId: bench.id });
    restored.push(prior);
  }
  const writeBack =
    result.refused.length > 0 ||
    result.reverted.length > 0 ||
    result.unmatched.length > 0 ||
    result.removed.length > 0;
  if (writeBack) {
    // saveState also records what it wrote as the known content.
    stateService.saveState({ ...persisted, benches: restored });
  } else {
    stateService.rememberState(persisted);
  }
  return result;
}

export function getBench(projectId: string, benchId: number): Bench | undefined {
  return benches.get(benchKey(projectId, benchId));
}

export function getBenches(projectId?: string): Bench[] {
  const all = Array.from(benches.values());
  if (projectId) {
    return all.filter((b) => b.projectId === projectId);
  }
  return all;
}

/**
 * Structured component logs for the GET /components/:name/logs surface. Returns
 * ComponentLogLine[] ({ source, text, ts }) so a plugin-backed component and a
 * built-in component yield the identical field shape (FR-014, NFR-004 parity).
 *
 * A plugin-backed component pushes logs into the structured store via
 * host.component.reportLog (see {@link buildReportLog}); a built-in component's
 * logs come from the process-manager buffer, now also structured. When a
 * plugin-backed store exists for this component it wins; otherwise the built-in
 * process buffer is read.
 */
export function getComponentLogs(
  projectId: string,
  benchId: number,
  componentName: string,
  tail?: number,
): ComponentLogLine[] {
  if (componentLogStore.hasComponentLogs(projectId, benchId, componentName)) {
    return componentLogStore.getComponentLogLines(projectId, benchId, componentName, tail);
  }
  // A declarative plugin-backed component's process logs are captured by
  // process-manager under the engine's id (pluginProcessId).
  const pluginId = benchPluginId(projectId, benchId, componentName);
  const pid = pluginId
    ? pluginProcessId({ pluginId, projectId, benchId }, componentName)
    : processId(projectId, benchId, componentName);
  return processManager.getProcessLogLines(pid, tail);
}

// Per-bench AuditLog registry (FR-019, #680). One in-memory AuditLog accumulates
// the privileged HostComponentBroker calls for a single (projectId, benchId), keyed
// the same way as the component-log store. The log is created lazily on first record
// and dropped when the bench is torn down. This is an in-process store only: nothing
// is persisted to state.json, so a bench's audit log is empty after a server restart.
const auditLogs = new Map<string, AuditLog>();

function auditLogKey(projectId: string, benchId: number): string {
  return `${projectId}:${benchId}`;
}

/**
 * Record one privileged broker call into the per-bench AuditLog (FR-019). This is
 * the audit sink future broker-per-bench wiring attaches to BrokerContext.recordAudit:
 * the broker stamps pluginId, benchId, method, params, and outcome, and the host
 * appends the entry here in call order. The bench's log is created on first record.
 */
export function recordAuditEntry(projectId: string, benchId: number, entry: AuditEntry): void {
  const k = auditLogKey(projectId, benchId);
  let log = auditLogs.get(k);
  if (!log) {
    log = new AuditLog();
    auditLogs.set(k, log);
  }
  log.record(entry);
}

/**
 * Query a bench's recorded privileged broker calls in chronological order, optionally
 * filtered by pluginId, for the GET .../audit-log surface (#680). A bench with no
 * recorded calls (or one that has been torn down) yields an empty array.
 */
export function queryAuditLog(projectId: string, benchId: number, pluginId?: string): AuditEntry[] {
  const log = auditLogs.get(auditLogKey(projectId, benchId));
  if (!log) return [];
  return log.query({ pluginId });
}

/**
 * Drop a bench's accumulated AuditLog. Called on bench teardown, alongside the
 * other per-bench in-memory state, so a cleared bench's audit history does not
 * leak into a later bench that reuses the same id.
 */
export function clearAuditLog(projectId: string, benchId: number): void {
  auditLogs.delete(auditLogKey(projectId, benchId));
}

/** Test-only reset of the whole per-bench AuditLog registry. */
export function _resetAuditLogsForTest(): void {
  auditLogs.clear();
}

/**
 * Characters that would let a reported URL break out of the surrounding command
 * once `{{urls.<name>}}` is substituted into a shell tool's `command` (which
 * `tool-launcher` hands to `/bin/sh`) or into a jig injected as terminal input.
 * Whitespace is included because the WHATWG URL parser strips tab, newline and
 * carriage return silently rather than rejecting them, so a normalised href is
 * not on its own safe to splice into a command line.
 */
const SHELL_UNSAFE_URL_CHARS = /[\s;&|`$(){}<>\\'"]/;

/**
 * Normalise a plugin-reported URL, or return undefined when it is not one the
 * host is willing to pass on (#1206). Two gates, because the value reaches two
 * very different sinks. The port-derived form it replaces could only ever be
 * `http(s)://localhost:<port>`, whereas a plugin-supplied string is arbitrary:
 *
 * 1. Scheme, so `file:` or a custom handler scheme never reaches the OS opener
 *    that the Tools browser path calls.
 * 2. Shell safety, because the same resolved value can also land in a shell
 *    tool's command and in jig text typed into a terminal. A plugin that never
 *    declared `permissions.processes` must not reach `/bin/sh` by reporting a
 *    URL, so anything carrying shell-significant characters is refused rather
 *    than escaped. That rules out `&`, and so rules out multi-parameter query
 *    strings; it is the conservative half of the trade and is documented in
 *    docs/configuration.md.
 *
 * The shell check runs against the RAW input as well as the parsed `href`,
 * because the URL parser rewrites rather than rejects: it strips tab, newline
 * and carriage return outright and percent-encodes backticks, `>` and spaces.
 * Testing only the href would therefore accept `https://e.test/x\ntouch /tmp/x`
 * and quietly store a different URL than the plugin reported. Refusing is the
 * honest answer; a URL carrying these is a plugin bug or an attack, and neither
 * deserves a silent rewrite.
 *
 * The parsed `href` is what is returned, so what gets stored and later
 * substituted is the normalised form the scheme check actually ran against.
 */
function normalizeReportedUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  if (SHELL_UNSAFE_URL_CHARS.test(value)) return undefined;
  let href: string;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    href = parsed.href;
  } catch {
    return undefined;
  }
  if (SHELL_UNSAFE_URL_CHARS.test(href)) return undefined;
  return href;
}

/**
 * Build the host.component.reportStatus sink for a plugin-backed component on a
 * given bench. Merging the pushed ComponentStatus into bench.components[name] and
 * broadcasting through the SAME sseService.broadcastBenchStatus path the built-in
 * Start/Stop flow uses is what gives the SSE stream parity: identical event shape
 * and identical dedup, with no duplicate or missing events (FR-014, NFR-004).
 *
 * This sink is the host-side wiring F1.11's plugin dispatch attaches to
 * BrokerContext.reportStatus / LifecycleContext.reportStatus at plugin
 * activation; it does not itself start any plugin.
 */
export function buildReportStatus(
  projectId: string,
  benchId: number,
): (status: ComponentStatus) => void {
  return (status: ComponentStatus) => {
    const bench = getBench(projectId, benchId);
    if (!bench) return;
    const existing = bench.components[status.name];
    // Merge over any existing entry so a partial push (e.g. a phase update that
    // omits pid) never drops a field the previous status carried.
    const merged = { ...existing, ...status };
    // A reported URL is acted on by the host on the user's behalf: the Tools
    // browser path hands it to `open`, and a shell tool or jig can splice it
    // into a command line. So it is normalised and vetted here rather than
    // trusted, and a rejected push leaves the previous value in place (#1206). A
    // push that omits `url` keeps whatever was reported before, since the value
    // is durable, not an in-flight marker.
    if (status.url !== undefined) {
      const normalized = normalizeReportedUrl(status.url);
      merged.url = normalized ?? existing?.url;
      if (normalized === undefined) {
        console.warn(
          `[bench-manager] ignoring reported URL for component '${status.name}': only http and https URLs with no whitespace or shell-significant characters are accepted`,
        );
      }
    }
    bench.components[status.name] = merged;
    // Persist a newly reported URL immediately. A runtime URL is typically
    // minted once per bench by a guarded first-run step, so losing it to a host
    // restart would leave no way to mint it again (#1206).
    if (merged.url !== existing?.url) {
      stateService.updateBench(stateService.toPersistedBench(bench));
    }
    updateBenchStatus(bench);
    sseService.broadcastBenchStatus(bench);
    // Also emit the per-component status-change event (#886). Consecutive
    // duplicates are suppressed and ts is clamped monotonic per component inside
    // sseService, so re-broadcasting the same status across phases is a no-op on
    // this stream (CP-TC-074).
    sseService.broadcastComponentStatusChange(projectId, benchId, status.name, merged.status);
  };
}

/**
 * Build the host.component.reportLog sink for a bench. Appends to the
 * restart-safe structured log store keyed by (projectId, benchId,
 * componentName), the read side of getComponentLogs. The `componentName` is the
 * one the broker call named in its params, so two components sharing one bench
 * (and one plugin) each route to their own log instead of overwriting whichever
 * provisioned last (#687).
 */
export function buildReportLog(
  projectId: string,
  benchId: number,
): (componentName: string, line: ComponentLogLine) => void {
  return (componentName: string, line: ComponentLogLine) => {
    componentLogStore.appendComponentLog(projectId, benchId, componentName, line);
  };
}

// Maps a broker permission category to the manifest's consent-category name.
// The broker speaks "process" (singular); the manifest / consent ledger speaks
// "processes". "docker" and "ports" line up one-to-one.
const BROKER_TO_CONSENT_CATEGORY: Record<BrokerPermissionCategory, PermissionCategory> = {
  process: "processes",
  docker: "docker",
  ports: "ports",
};

/**
 * Build and register the per-bench BrokerContext a component plugin's broker
 * handlers service for this bench (#686). The context carries this bench's ports,
 * the recordAudit sink wired to recordAuditEntry(projectId, benchId, entry), the
 * push sinks for host.component.report*, and a hasPermission check derived from
 * the plugin manifest's declared broker categories. Registered through
 * plugin-manager so the broker handlers (registered once on the plugin's shared
 * connection) resolve against it. Dropped on bench teardown via
 * unregisterBrokerContextsOfBench.
 */
function registerBrokerContextForBench(
  projectId: string,
  benchId: number,
  pluginId: string,
  ports: Record<string, number>,
  componentName: string,
): void {
  // Derive the categories the plugin declared from its manifest, so a broker
  // call outside the declared set is denied (and recorded "denied") rather than
  // delegated. An absent record / manifest declares nothing, so every privileged
  // call is denied: the safe default.
  const record = pluginManager.getRecord(pluginId);
  const declared = record?.manifest
    ? new Set(declaredCategories(record.manifest.permissions))
    : null;

  const bench = getBench(projectId, benchId);
  const ctx: BrokerContext = {
    pluginId,
    projectId,
    benchId,
    canStart: () => bench === undefined || !startsAreCalledOff(bench),
    readComposeProjectOrigin,
    // The component this context is being registered for. An imperative plugin's
    // reportStatus notification carries no `name`, so the broker routes that push
    // to this component (#887).
    componentName,
    ports,
    reportStatus: buildReportStatus(projectId, benchId),
    // The registry keys a BrokerContext by (pluginId, projectId, benchId), so when two
    // components in one bench share a plugin the later provision overwrites this
    // ctx. That is fine: both reportStatus and reportLog route by the component
    // the call names in its params (reportStatus via params.name, reportLog via
    // the componentName arg the broker passes through, #687), so neither
    // component's output is lost regardless of which provision installed the ctx.
    reportLog: buildReportLog(projectId, benchId),
    hasPermission: (category: BrokerPermissionCategory) =>
      declared !== null && declared.has(BROKER_TO_CONSENT_CATEGORY[category]),
    recordAudit: (entry: AuditEntry) => recordAuditEntry(projectId, benchId, entry),
    // assignContainer (the ResourceOwnershipLedger sink) stays out of this v1
    // wiring: the broker handler guards it with `?.`, and container-assignment
    // routing is not in scope for the audit wiring (#686).
  };
  pluginManager.registerBrokerContext(pluginId, ctx);
}

export async function refreshComponentStatuses() {
  const containerStatuses = await readContainerStatuses(benches.values());

  for (const bench of benches.values()) {
    const project = projectRegistry.getProject(bench.projectId);
    if (!project?.config) continue;
    const config = benchConfig(bench, project.config);

    for (const name of Object.keys(config.components)) {
      // What stops the bench sets the status of each component. The query of an
      // imperative plugin would give the plugin its broker context back.
      if (startsAreCalledOff(bench)) break;
      const componentStatus = bench.components[name];
      if (!componentStatus) continue;

      // Don't override error/stopping states: they must be cleared by an
      // explicit startComponent/stopComponent call. Also don't interfere while
      // an active startComponent call is managing the lifecycle (startedAt set).
      if (componentStatus.status === "error" || componentStatus.status === "stopping") continue;
      if (componentStatus.startedAt) continue;

      const descriptor = componentDescriptors.get(
        descriptorKindKey(bench.projectId, bench.id, name),
      );
      const pluginId = benchPluginId(bench.projectId, bench.id, name);
      const container = containerStatuses.get(descriptorKindKey(bench.projectId, bench.id, name));
      if (container && isOldAnswer(container, bench, name)) continue;

      if (container) {
        if (stoppedBesideContainer.has(componentStatus)) continue;
        // Track the container id alongside the live status so the reported
        // ComponentStatus carries the id while the container runs, and drops it
        // when the container goes unhealthy or stops out of band
        // (#892).
        if (container.status === "running") {
          componentStatus.status = "running";
          componentStatus.containerId = container.id ?? undefined;
          componentStatus.error = undefined;
        } else if (container.status === "starting") {
          componentStatus.status = "starting";
        } else if (container.status === "unhealthy") {
          componentStatus.status = "stopped";
          componentStatus.containerId = undefined;
          componentStatus.error = "Container health check failed";
        } else if (componentStatus.status === "running" || componentStatus.status === "starting") {
          componentStatus.status = "stopped";
          componentStatus.containerId = undefined;
        }
      } else if (pluginId && getComponentMode(pluginId) === "imperative") {
        // An imperative plugin owns its process/container handles, so the host
        // has no host-id process or descriptor to read: pull its status via the
        // plugin's health hook instead (#887, AC1). A plugin that does not run
        // has no answer.
        if (isNotBound(resolveBenchBinding(bench.projectId, bench.id, name))) continue;
        await refreshImperativeComponentStatus(bench, name, pluginId, componentStatus, config);
      } else if (pluginId && descriptor?.kind !== "docker") {
        const procStatus = processManager.getProcessStatus(
          componentProcessId(pluginId, bench, name),
        );
        if (procStatus.alive && componentStatus.status === "starting") {
          componentStatus.status = "running";
        } else if (
          !procStatus.alive &&
          (componentStatus.status === "running" || componentStatus.status === "starting")
        ) {
          componentStatus.status = "stopped";
          componentStatus.error =
            procStatus.exitCode !== null && procStatus.exitCode !== 0
              ? `Exited with code ${procStatus.exitCode}`
              : undefined;
        }
      }
    }

    updateBenchStatus(bench);
  }
}

const COMPONENT_STATUS_VALUES: readonly ComponentStatusValue[] = [
  "stopped",
  "starting",
  "running",
  "error",
  "stopping",
  "completed",
];

function isComponentStatusValue(value: unknown): value is ComponentStatusValue {
  return (
    typeof value === "string" && (COMPONENT_STATUS_VALUES as readonly string[]).includes(value)
  );
}

/**
 * Pull an imperative component's status through its plugin `health` hook (#887,
 * AC1). The host cannot read process/docker state for an imperative plugin (the
 * plugin owns the handles), so `health` is the sanctioned status query. The
 * broker is kept live first so a health hook that makes broker calls can route.
 * Best-effort: a plugin that is not running, or a health call that fails or
 * returns an unrecognised status, leaves the last pushed reportStatus in place
 * rather than forcing the component to an inferred state.
 */
async function refreshImperativeComponentStatus(
  bench: Bench,
  componentName: string,
  pluginId: string,
  componentStatus: ComponentStatus,
  config: RouboConfig,
): Promise<void> {
  try {
    const componentConfig = config.components[componentName];
    const root = variantHosts.componentRoot(bench);
    const tplCtx = buildTemplateContext(config, bench.id, root);
    const resolvedEnv = resolveServiceEnv(
      (componentConfig?.config?.env as Record<string, string> | undefined) ?? {},
      tplCtx,
    );
    registerBrokerContextForBench(bench.projectId, bench.id, pluginId, tplCtx.ports, componentName);
    const health = await pluginManager.invoke<unknown>(
      pluginId,
      "health",
      buildBenchContext(bench.projectId, bench.id, componentName, root, tplCtx.ports, resolvedEnv),
    );
    // A push replaces the entry, and a status pushed while the query ran is newer
    // than its answer. So the pushed one stays (#1922).
    if (bench.components[componentName] !== componentStatus) return;
    const status = (health as { status?: unknown } | undefined)?.status;
    if (isComponentStatusValue(status)) {
      componentStatus.status = status;
      if (status !== "error") componentStatus.error = undefined;
    }
  } catch {
    // Plugin not running / health failed: keep the last pushed status.
  }
}

// Component names index plain objects (bench.components, bench.ports,
// bench.assignedContainers) and arrive from user-controlled request params.
// The prototype-polluting keys. Any function that indexes a per-component record
// (bench.components, bench.ports, bench.assignedContainers) with a user-controlled
// name must reject these inline, before the lookup, or a '__proto__'/'constructor'/
// 'prototype' value would resolve to Object.prototype and the assignment that
// follows would mutate it (CodeQL js/prototype-polluting-assignment).
//
// The guard is inlined at each call site rather than wrapped in a helper on
// purpose: CodeQL only treats the membership check itself as a dataflow barrier
// when it lives in the same function as the sink and dominates it. A helper call
// is not recognized, even sharing a function with the sink, so it leaves the
// alert open.
const PROTOTYPE_POLLUTING_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

export async function assignContainer(
  projectId: string,
  benchId: number,
  componentName: string,
  containerId: string,
): Promise<Bench> {
  if (PROTOTYPE_POLLUTING_KEYS.includes(componentName)) {
    throw new BenchError(`Invalid component name '${componentName}'`, "INVALID_COMPONENT");
  }

  const bench = getBench(projectId, benchId);
  if (!bench)
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");

  const project = projectRegistry.getProject(projectId);
  if (!project?.config) throw new BenchError(`Project config not found`, "PROJECT_NOT_FOUND");

  const componentConfig = benchConfig(bench, project.config).components[componentName];
  if (!componentConfig)
    throw new BenchError(`Component '${componentName}' not defined`, "COMPONENT_NOT_FOUND");

  // No core `type === 'database'` guard (#663): the assigned container is
  // validated generically (it exists, it publishes a port) and the bound plugin
  // owns the type-specific adoption. At provision time provisionComponent injects
  // `assignedContainerId` into the plugin's translate config, so the database
  // plugin emits a descriptor the LifecycleEngine adopts (the plugin path), and
  // assignment is gated on the plugin's `docker` permission via the broker.
  const container = await dockerService.getContainerInfoById(containerId);
  if (!container)
    throw new BenchError(`Container '${containerId}' not found`, "CONTAINER_NOT_FOUND");
  if (!container.port)
    throw new BenchError(`Container '${containerId}' has no published port`, "NO_PORT");

  if (!bench.assignedContainers) bench.assignedContainers = {};
  bench.assignedContainers[componentName] = {
    containerId: container.id,
    containerName: container.name,
    port: container.port,
  };

  bench.ports[componentName] = container.port;

  // A changed container assignment changes the descriptor translate would emit
  // (it now carries assignedContainerId), so drop any cached descriptor to force
  // a re-translate on the next start (the cache is otherwise authoritative,
  // CP-TC-002).
  componentDescriptors.delete(descriptorKindKey(projectId, benchId, componentName));

  // Update component status to reflect external container
  if (bench.components[componentName]) {
    bench.components[componentName].status = container.status === "running" ? "running" : "stopped";
    stoppedBesideContainer.delete(bench.components[componentName]);
  }

  stateService.updateBench(stateService.toPersistedBench(bench));

  updateBenchStatus(bench);
  return bench;
}

export async function unassignContainer(
  projectId: string,
  benchId: number,
  componentName: string,
): Promise<Bench> {
  if (PROTOTYPE_POLLUTING_KEYS.includes(componentName)) {
    throw new BenchError(`Invalid component name '${componentName}'`, "INVALID_COMPONENT");
  }

  const bench = getBench(projectId, benchId);
  if (!bench)
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");

  const project = projectRegistry.getProject(projectId);
  if (!project?.config) throw new BenchError(`Project config not found`, "PROJECT_NOT_FOUND");

  if (!bench.assignedContainers?.[componentName]) {
    throw new BenchError(`No container assigned to component '${componentName}'`, "NOT_ASSIGNED");
  }

  const remaining = Object.fromEntries(
    Object.entries(bench.assignedContainers).filter(([key]) => key !== componentName),
  );
  bench.assignedContainers = Object.keys(remaining).length > 0 ? remaining : undefined;

  // Dropping the assignment changes the descriptor translate would emit, so drop
  // any cached descriptor to force a re-translate on the next start (CP-TC-002).
  componentDescriptors.delete(descriptorKindKey(projectId, benchId, componentName));

  // Restore original allocated port
  const ports = allocatePorts(benchConfig(bench, project.config), benchId);
  bench.ports[componentName] = ports[componentName];

  // Reset component status since it's no longer backed by a container
  if (bench.components[componentName]) {
    bench.components[componentName].status = "stopped";
    bench.components[componentName].containerId = undefined;
    stoppedBesideContainer.delete(bench.components[componentName]);
  }

  stateService.updateBench(stateService.toPersistedBench(bench));

  updateBenchStatus(bench);
  return bench;
}

/**
 * Re-points a TestBench at a different focused spec (FR-024). Validates and
 * contains the new focusedSpecPath against the project repo (same barrier as
 * create), updates bench.focusedSpecPath to the resolved absolute path, persists,
 * and returns the updated bench. The prior spec's test-results.json is untouched:
 * results are keyed per spec, so re-pointing loses nothing and staleness is
 * re-evaluated on the next plan load. Rejects with BenchError when the bench is
 * not found, its variant hosts no re-pointable TestBench (the TestbenchHostResolver's
 * focus answer), or the path fails validation/containment.
 */
export function setFocusedSpecPath(
  projectId: string,
  benchId: number,
  focusedSpecPath: string,
): Bench {
  const bench = getBench(projectId, benchId);
  if (!bench) throw new BenchError("Bench not found", "NOT_FOUND");
  const host = resolveTestbenchHost(bench, "focus");
  if (!host.ok) {
    throw new BenchError(host.error, host.code ?? "NOT_TESTBENCH");
  }
  const project = projectRegistry.getProject(projectId);
  if (!project?.config) {
    throw new BenchError(`Project '${projectId}' not found`, "PROJECT_NOT_FOUND");
  }
  let resolvedPath: string;
  try {
    resolvedPath = resolveFocusedSpec(project.repoPath, focusedSpecPath).resolvedPath;
  } catch (err) {
    throw new BenchError(`Invalid focusedSpecPath: ${(err as Error).message}`, "INVALID_FOCUS");
  }
  bench.focusedSpecPath = resolvedPath;
  stateService.updateBench(stateService.toPersistedBench(bench));
  return bench;
}

export class BenchError extends Error {
  constructor(
    message: string,
    public code: string,
    /**
     * Set only on a `COMPONENT_NOT_BOUND` error whose bound plugin is not
     * installed: where that plugin id can be installed from (CPHMTP-FR-008, issue
     * #978). The route serialises it so the missing-plugin surface can offer
     * install-from-<source> (or pick-a-source) instead of a dead end. Absent for
     * every other error, which carries no install affordance.
     */
    public resolution?: MissingPluginResolution,
    /**
     * Set only on a `COMPONENT_NOT_BOUND` error whose bound plugin is installed but
     * not consented (#991): the plugin id whose permissions still need
     * acknowledging. The route serialises it so the bench page can open an
     * actionable consent prompt rather than stopping silently. Absent for every
     * other error, mirroring `resolution`.
     */
    public consent?: { pluginId: string },
  ) {
    super(message);
    this.name = "BenchError";
  }
}

// Test-only surface. `reloadFromState` drops the in-memory `benches` Map and
// re-hydrates it from `state.json` using the same logic as `initialize()`.
// The e2e harness route `POST /test/__register-fixture-project` calls it
// after `state.addBench(...)` so seeded benches become visible to
// `getBenches` without a server restart. `initialize()` on its own would
// append duplicates if called twice with the same projectId+id, so this
// helper clears first.
//
// A bench that the reload does not bring back has left memory with no Clear,
// as each bench does at `POST /test/__reset`. Its number goes to the next
// bench of the project, so the reload calls `clearBenchRuntimeState` for it,
// as Clear and a forced unregister do. That drops its cached descriptors, its
// audit log, its broker contexts, its component status records, its component
// logs and its plugin swap marks. With the cached descriptors left in place, the next bench with
// that number started the command of the bench before it (#1864).
export const __test = {
  reloadFromState(): void {
    const before = Array.from(benches.values());
    benches.clear();
    initialize();
    for (const bench of before) {
      if (benches.has(benchKey(bench.projectId, bench.id))) continue;
      clearBenchRuntimeState(bench.projectId, bench.id);
      clearBenchRepathed(bench.projectId, bench.id);
    }
  },
};
