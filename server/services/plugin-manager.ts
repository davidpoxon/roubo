import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createWriteStream, existsSync, realpathSync, statSync, type WriteStream } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import semver from "semver";
import treeKill from "tree-kill";
import {
  parseManifest,
  type ConnectionState,
  type IsolationNotice,
  type LogLine,
  type PluginError,
  type PluginManifest,
  type PluginRecord,
  type PluginSource,
  type PluginStatus,
  type RestartEvent,
} from "@roubo/shared";
import type { ConnectionStatus, ValidateConfigResult } from "@roubo/plugin-sdk";
import type { AuditEntry, BrokerContext, IsolationTier } from "@roubo/shared";
import { cleanEnv } from "./env.js";
import {
  CancellationTokenSource,
  createConnection,
  isAnswering,
  type JsonRpcConnection,
} from "./plugin-rpc.js";
import { registerHostHandlers } from "./plugin-host-api.js";
import { registerBrokerHandlers } from "./component-broker.js";
import * as ledger from "./resource-ownership-ledger.js";
import * as swapState from "./plugin-swap-state.js";
import { PluginInUseError } from "./plugin-in-use.js";
import { AuditLog } from "./audit-log.js";
import {
  buildSandboxedSpawn,
  defaultIsolationProbes,
  deriveEgressPolicy,
  detectIsolationCapabilities,
  ensureEgressImage,
  ensureImage,
  removeSandboxContainer,
  sandboxContainerName,
  selectTier,
  type IsolationProbes,
} from "./plugin-isolation-sandbox.js";
import { redactSecrets } from "./log-redaction.js";
import { DEFAULT_OUTCOME_REASONS, isInsideWatchRoots } from "./input-watcher.js";
import * as projectRegistry from "./project-registry.js";
import { resolveActivePlugin } from "./active-plugin.js";
import * as pluginEnableState from "./plugin-enable-state.js";
import * as pluginConsentState from "./plugin-consent-state.js";
import * as pluginProvenanceState from "./plugin-provenance-state.js";
import * as issueSnapshotCache from "./issue-snapshot-cache.js";
import { cutListQueryService } from "./cut-list-query-service.js";
import type { PluginEnableState, PluginEnableStateValue } from "@roubo/shared";
import { declaredCategories, isConsentGatedKind } from "@roubo/shared";
import { PLUGIN_ID_RE, assertSafeIdentifier, resolveWithin } from "../lib/safe-path.js";

// 1.3.0 (#646): the `component` plugin kind lands, alongside the `ports`
// and `docker` permission categories and the `contractVersion` /
// `descriptorSchemaVersion` manifest fields. The bump is backward-compatible:
// the new kind, categories, and fields are all additive (the manifest schema's
// `permissions` is `.passthrough()` and the version fields are optional), so an
// existing integration plugin built against 1.0.0 through 1.2.0 keeps working
// unchanged. No existing contract method changed shape.
// 1.4.0 (#1026): the `agent` plugin kind lands, alongside the
// `translateLaunch` contract and the AgentLaunchDescriptor's declared
// capabilities. The bump is the same additive class as the component bump: the
// new kind and the new contract method are additive (an agent plugin answers
// `translateLaunch`; nothing else registers it), so an existing integration or
// component plugin built against 1.0.0 through 1.3.0 keeps working unchanged.
// No existing contract method changed shape and no new privilege was added to
// the runtime sandbox (AP-NFR-001).
// 1.5.0 (#1115): `agentInstallLocations` lands on the `kind: agent`
// manifest, and with it a host that probes an agent plugin's own declared
// install locations when its CLI is not on the PATH the server inherits. Same
// additive class again: the field is optional, so an existing integration,
// component, or agent plugin built against 1.0.0 through 1.4.0 keeps working
// unchanged, and no contract method changed shape.
//
// It gets its own version rather than riding along on 1.4.0 because
// `PluginManifestSchema` is `.strict()`: a manifest carrying an unknown key
// fails validation outright rather than having it ignored, so a published
// manifest declaring the field would hard-fail plugin load on every host
// predating #1115. Note what the range can and cannot do about that. It cannot
// fence off a host that does not know the key at all: `parseManifest` runs
// before `manifest.roubo` is ever compared against this constant (in
// `buildEntryFromDir` below, and again in `plugin-installer.ts`), so such a
// host reports `invalid-manifest` and never reads the range. What it does buy
// is a clean, version-named refusal from a host that knows the field but sits
// below the floor, which is only expressible once the host API is bumped. The
// other half of the gate is the release: #1115 and this bump ship together, so
// no released host predates the key. That is what this version is for (issue
// #1115), and it is why the first-party agent manifests declaring the field pin
// `roubo: ^1.5.0`. Teaching the host to answer with the version it needs
// instead of an unknown-key error, so the gate stops resting on release order,
// is #1118.
// 1.6.0 (#1263): the optional `choiceProbes` manifest key lands, binding a
// configuration field to a host-executed probe with a named parse mode. Same
// additive class and the same reason for its own version as 1.5.0: the key is
// optional, so every plugin built against 1.0.0 through 1.5.0 keeps working
// unchanged, but the strict manifest schema means a manifest declaring it must
// pin `roubo: ^1.6.0` for a clean, version-named refusal from an older host.
// The `file-notifier` notification variant (#1264) and the notifier's stdin
// payload mode (#1265) ride the same 1.6.0: both are additive members of the
// launch descriptor rather than manifest keys, so no existing plugin sees them,
// and a plugin that emits one declares `roubo: ^1.6.0` alongside `choiceProbes`.
// #1269 turns the version-named refusal into a gate: a manifest fixture test
// drives a Cursor-shaped manifest through a simulated pre-1.6.0 host (both one
// whose schema lacks the key and one that knows it but sits below the floor)
// and asserts the refusal names `^1.6.0` rather than an unrecognised key.
// 1.7.0 (#1344): the `upsertArray` write op lands, merging one object into
// an array in a workspace file and replacing only the entry the host wrote
// before. Same additive class as the 1.6.0 descriptor members: it is a new
// member of a union no existing plugin names, so nothing built against 1.0.0
// through 1.6.0 changes behaviour. The floor matters because the descriptor
// schema is strict in the same way the manifest is: a pre-1.7.0 host rejects a
// descriptor carrying the op, and that refusal arrives at launch rather than at
// install. Pinning `roubo: ^1.7.0` moves it forward to the version-named
// refusal a user can act on, which is why the Cursor manifest declares it.
// 1.8.0 (#1345): the optional `agentPermissionRuleTiers` manifest key
// lands, naming which tiers of the fine-grained permission rules an agent CLI's
// own rules format carries, so the permissions screen can stop offering a tier
// the write would drop. Same additive class and the same reason for its own
// version as 1.5.0 and 1.6.0: the key is optional, so every plugin built
// against 1.0.0 through 1.7.0 keeps working unchanged and is still offered all
// three tiers, but the strict manifest schema means a manifest declaring it
// must pin `roubo: ^1.8.0` for a clean, version-named refusal from an older
// host rather than an unknown-key error. It takes its own version rather than
// riding 1.7.0 because 1.7.0 was already released, as `@roubo/plugin-sdk`
// 0.6.0, without this key: a host that reports it may well not know the key,
// so a `^1.7.0` pin would be accepted and then fail on the unrecognised key,
// which is the failure the floor exists to replace.
// 1.9.0 (APCC-NFR-003): the optional `agentInstallGuidance` manifest key lands,
// declaring how a user installs and updates an agent CLI, so a missing-CLI or
// below-floor launch failure names the plugin's own step rather than a bare
// "install the agent CLI". Same additive class as 1.8.0: every plugin built
// against 1.0.0 through 1.8.0 keeps working unchanged and keeps the generic
// wording, but a manifest declaring the key must pin `roubo: ^1.9.0`. It takes
// its own version rather than riding 1.8.0 because hosts built from main
// already report 1.8.0 without the key, so a `^1.8.0` pin would be accepted by
// one of them and then fail on the unrecognised key.
export const HOST_API_VERSION = "1.9.0";
export const RESTART_BUDGET = 3;
export const RESTART_WINDOW_MS = 5 * 60 * 1000;
export const SHUTDOWN_GRACE_MS = 5000;
export const DEFAULT_RPC_TIMEOUT_MS = 30_000;
export const BACKOFF_SCHEDULE_MS = [500, 1000, 2000];

/**
 * The timings of the supervisor that `initialize` can set (#1910). Each one
 * that is left out takes its default, which is what a user gets:
 * SHUTDOWN_GRACE_MS and BACKOFF_SCHEDULE_MS.
 */
export interface PluginManagerTimings {
  /**
   * How long a stop waits for a plugin to exit after SIGTERM before it sends
   * SIGKILL. A stop also waits no longer than this for the removal of the
   * container of a plugin.
   */
  shutdownGraceMs?: number;
  /**
   * The delay before the restart of a plugin that crashed: the first value
   * for the first crash in the restart window, the second for the second, and
   * the last value for each crash after that.
   */
  restartBackoffMs?: readonly [number, ...number[]];
}

let shutdownGraceMs = SHUTDOWN_GRACE_MS;
let restartBackoffMs: readonly number[] = BACKOFF_SCHEDULE_MS;

// IP-WU-044: getConnectionStatus is polled by the UI; cache per plugin for 30s
// and de-dup concurrent in-flight calls so UI fan-out doesn't thunder against
// the plugin process. RPC timeout is tighter than DEFAULT_RPC_TIMEOUT_MS so a
// hung plugin can't stall the status indicator for half a minute.
export const CONNECTION_STATUS_TTL_MS = 30_000;
export const CONNECTION_STATUS_RPC_TIMEOUT_MS = 5_000;

let LOG_ROTATION_BYTES = 5 * 1024 * 1024;

interface PluginEntry {
  record: PluginRecord;
  process: ChildProcess | null;
  connection: JsonRpcConnection | null;
  logStream: WriteStream | null;
  logBytes: number;
  logOpenPromise: Promise<void> | null;
  legacyRotateChecked: boolean;
  // The entry goes away, so no line is written to its log any more (`endLog`).
  logEnded: boolean;
  intentionalStop: boolean;
  restartTimer: NodeJS.Timeout | null;
  // In-flight pre-restart cleanup promise for a crashed component plugin (issue
  // #885). The supervisor fires `onComponentPluginPreRestart` at the moment of an
  // unexpected exit and captures its promise here (not fire-and-forget) so the
  // post-restart re-provision can await it before bringing a new container up.
  // Without this, the slow cleanup's `docker stop` lands after re-provision and
  // stops the freshly recovered container. `null` when no
  // cleanup is in flight. This holds ALL the pre-restart teardowns for this plugin
  // that are currently in flight, not just the latest: within the restart budget
  // overlapping crashes leave several teardowns (each a `docker stop` of the
  // containers of the same deterministic compose project) running at once, and the post-restart
  // re-provision must await every one of them before bringing a new container up
  // (#890), or a late `docker stop` stops the freshly recovered container.
  // Each teardown adds itself here when it starts and removes itself when it
  // settles. Empty when no cleanup is in flight.
  preRestartCleanups: Set<Promise<void>>;
  // Monotonic counter bumped every time a pre-restart cleanup is fired in
  // `handleChildExit` (#890). Overlapping crashes within the restart budget
  // each spawn a restart-timer callback; the callback captures this at its start
  // and re-provisions only when it is still the latest after every teardown has
  // settled, so exactly one cycle (the last crash) re-provisions and never
  // overlaps a later cycle's still in-flight teardown.
  preRestartEpoch: number;
  // True while swapProcess replaces this plugin's process (HR-FR-009), from the
  // stop of the old process until the new one has started and its resources
  // are re-bound, or has failed to start. handleChildExit treats an exit seen
  // while it is set like an intentional stop, so a swap never reaches the crash
  // path: no pre-restart teardown, no restart budget, no re-provision. An exit
  // during the re-bind is still a failure of the swap (see swapRebinding).
  swapping: boolean;
  // The benches of the swap whose new process has passed its start check and
  // is being re-bound, else `null`. An exit of that process is a real failure
  // of the swap, not its own stop: handleChildExit then marks the plugin
  // errored and stale with these benches and closes the swap gap, still without
  // reaching the crash path, so the ledger and the resources stay as they are.
  swapRebinding: swapState.SwapBenchRef[] | null;
  // The swap queued last on this entry, so a second swap runs after the first
  // rather than racing it. `null` when no swap has run.
  swapChain: Promise<void> | null;
  // The enable() that runs, from the spawn of the process until its result is
  // saved, else `null`. A second enable() and a restart() get its result, and a
  // swap waits for its end, so that no other start replaces the process that it
  // judges (#2389).
  enabling: Promise<void> | null;
}

const plugins = new Map<string, PluginEntry>();
let initialized = false;

// The docker container name of each live docker-tier child (#1501), keyed by
// the `docker run` CLI process. SIGKILL ends that process, not the container,
// and a plugin that does not exit on stdin EOF keeps the container running, so
// every exit of such a child is followed by a force-remove of the container by
// this name. Keyed by child rather than held on the entry because a stop that
// gives up on a child must still reach that child's container after a restart
// has handed the entry to a new child.
const sandboxContainers = new WeakMap<ChildProcess, string>();

// The children a stopPluginProcess is ending. That stop removes the child's
// container itself and awaits it, so the exit listener leaves those alone and
// removes the container for every other exit: a crash, and a kill the host
// makes outside a stop, such as the one after an RPC init failure (#1501).
const stoppingChildren = new WeakSet<ChildProcess>();

/**
 * Force-remove a docker-tier child's container (#1501). Best-effort: a failure
 * or a daemon that does not answer within the shutdown grace is logged, never
 * thrown, so a stop or the crash path is never blocked on it for longer.
 */
async function removePluginContainer(entry: PluginEntry, name: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), shutdownGraceMs);
    timer.unref();
  });
  try {
    const outcome = await Promise.race([removeSandboxContainer(name), timeout]);
    if (outcome === "timeout") {
      await writeLog(entry, "host", `container removal timed out: ${name}`, "warn");
    }
  } catch (err) {
    await writeLog(
      entry,
      "host",
      `container removal failed: ${name}: ${(err as Error).message}`,
      "warn",
    ).catch(() => {});
  } finally {
    clearTimeout(timer);
  }
}

// Crash-cleanup / auto-recovery hooks (#657, FR-015 / FR-016).
//
// When a `component`-kind plugin crashes, the host must reap the processes and
// compose projects it owned before respawning (no orphans, no duplicate
// containers on restart), then re-provision the affected components once the
// plugin is back. bench-manager owns the ledger and the re-provision path, but
// importing bench-manager here would create a cycle (bench-manager imports the
// plugin-manager API). So bench-manager injects its handlers via
// `registerComponentPluginHooks`; plugin-manager only knows the two callback
// shapes, never bench-manager itself. Both are optional: integration-only
// installs and the unit tests that never register them keep working unchanged.
export interface ComponentPluginHooks {
  /**
   * Fired before a crashed component plugin is restarted (and before the
   * budget-exhaustion error path). The host stops every process and compose
   * project the plugin owned, scoped to that plugin's ledger entries only, so
   * sibling components are untouched (graceful degradation).
   */
  onComponentPluginPreRestart?: (pluginId: string) => void | Promise<void>;
  /**
   * Fired after a crashed component plugin has been respawned. The host
   * re-provisions the components the plugin was supervising (auto-recovery).
   */
  onComponentPluginRestarted?: (pluginId: string) => void | Promise<void>;
  /**
   * Fired when a crashed component plugin exhausts its restart budget within the
   * window, so no further auto-restart is attempted (#886). The host surfaces
   * the terminal failure at the component level: it marks the plugin's bound
   * components `error` with a status detail and notifies, instead of leaving the
   * failure visible only as plugin-level state.
   */
  onComponentPluginBudgetExhausted?: (pluginId: string) => void | Promise<void>;
  /**
   * Fired once swapProcess has started the new process of a component plugin
   * (HR-FR-009), and once restart() or enable() brings up a plugin that a
   * failed swap left stale. Host-internal, not an SDK hook. The host drops the
   * plugin's cached descriptors, re-binds each ledger entry by its
   * deterministic handle (compose projects by name, host processes by
   * process-manager id), runs a `translate` round trip on the new connection,
   * and marks a bench stale when a resource did not re-bind. It never stops a
   * resource.
   */
  onComponentPluginSwapped?: (pluginId: string) => void | Promise<void>;
  /**
   * Asked by swapProcess before the stop: each bench, by project and number,
   * that holds a resource of this plugin in the ownership ledger. A swap whose
   * new process does not start marks these benches stale. The host's bench
   * registry knows which benches bind the plugin in their config and the
   * handles its engine gave them, so it picks the ledger rows that a swap
   * re-binds. Host-internal, like `onComponentPluginSwapped`.
   */
  findBenchesUsingPlugin?: (pluginId: string) => swapState.SwapBenchRef[];
  /**
   * The numbers of the benches with a component of this imperative plugin that
   * runs, starts or stops. Such a plugin holds the component in its process, and the
   * ownership ledger does not list all that it started, such as a container in a
   * compose project that was there already (#2047, #2156).
   * Empty for another plugin. Host-internal, like `onComponentPluginSwapped`.
   */
  findBenchesRunningImperativePlugin?: (pluginId: string) => number[];
  /**
   * Asked by swapProcess before the stop: the components that benches bind to
   * this plugin whose config the next manifest no longer accepts, each named
   * for the refusal message. Empty when the swap keeps every binding. Host-
   * internal, like `onComponentPluginSwapped`.
   */
  findBindingsBrokenBySwap?: (pluginId: string, next: PluginManifest) => string[];
}
let componentPluginHooks: ComponentPluginHooks = {};

/**
 * Registers the bench-manager crash-cleanup / re-provision callbacks the
 * supervisor fires for `component`-kind plugins. Called once at boot. Passing
 * `null` clears them (used by tests to restore a clean slate).
 */
export function registerComponentPluginHooks(hooks: ComponentPluginHooks | null): void {
  componentPluginHooks = hooks ?? {};
}

function isComponentPlugin(entry: PluginEntry): boolean {
  return entry.record.manifest?.kind === "component";
}

function isAgentPlugin(entry: PluginEntry): boolean {
  return entry.record.manifest?.kind === "agent";
}

// HostComponentBroker runtime wiring (F2.1, #686; precise routing #687, #1499).
//
// A component plugin is spawned ONCE per plugin and multiplexes benches over the
// single shared connection (architecture.md 'Components'), but a BrokerContext is
// per bench: it carries that bench's ports, permission check, and the
// recordAudit sink wired to its per-bench AuditLog. We reconcile the two
// lifetimes with a per-(pluginId, projectId, benchId) registry: spawnPlugin
// registers the broker handlers ONCE on a component plugin's connection, backed
// by a resolver that reads this registry; bench-manager registers a per-bench
// BrokerContext when a bench provisions a plugin-bound component and drops it on
// teardown. The project is part of the key because bench ids restart at 1 in
// each project, so two projects' bench 1 on one plugin are two contexts (#1499).
//
// Every broker call carries the `benchId` it acts for in its params (#687), and
// an SDK from #1499 on also stamps its `projectId`: the SDK reads both from the
// in-flight lifecycle call, so the resolver looks the context up by the exact
// key. A call from any bench resolves to that bench's own context (correct
// ports, correct audit attribution), even when several benches concurrently
// share one plugin connection. A plugin built on an older SDK stamps no
// `projectId`; its call resolves only when exactly one project has a context
// for that benchId, since picking one of several would misroute it. A call that
// matches no bound context returns null, which the broker surfaces as a
// no-broker-context internal error.
const brokerContexts = new Map<string, BrokerContext>();

function brokerContextKey(pluginId: string, projectId: string, benchId: number): string {
  // JSON keeps the parts apart: a plugin or project id may itself contain ':'.
  return JSON.stringify([pluginId, projectId, benchId]);
}

/**
 * Register the per-bench BrokerContext a component plugin's broker handlers
 * service for `ctx.projectId`'s bench `ctx.benchId`. Called by bench-manager
 * when a bench provisions a plugin-bound component. The broker handlers
 * themselves are registered once on the plugin's connection at spawn; this only
 * supplies the context they resolve against, so privileged broker calls
 * accumulate AuditEntry rows into the right per-bench AuditLog (#686).
 */
export function registerBrokerContext(pluginId: string, ctx: BrokerContext): void {
  brokerContexts.set(brokerContextKey(pluginId, ctx.projectId, ctx.benchId), ctx);
}

/**
 * Drop each BrokerContext of `projectId`'s bench `benchId`, whatever plugin
 * registered it. Called by bench-manager on bench teardown alongside
 * clearAuditLog, so a torn-down bench's context does not leak into a later bench
 * that reuses the same id. The contexts are found here and not through the
 * config of the project, which can be gone by then (#1886).
 */
export function unregisterBrokerContextsOfBench(projectId: string, benchId: number): void {
  for (const [key, ctx] of brokerContexts) {
    if (ctx.projectId === projectId && ctx.benchId === benchId) brokerContexts.delete(key);
  }
}

/**
 * Resolve the BrokerContext for a plugin's connection by the `benchId` and
 * `projectId` the call named in its params: an exact lookup, or `null` when no
 * bench with that key is currently bound. Without a `projectId` (a plugin built
 * on an SDK from before #1499) it resolves the one context bound for that
 * benchId, or `null` when none or several projects have one. The broker
 * handlers call this per request (see BrokerContextResolver in
 * component-broker.ts).
 */
function resolveBrokerContext(
  pluginId: string,
  benchId: number,
  projectId: string | undefined,
): BrokerContext | null {
  if (projectId !== undefined) {
    return brokerContexts.get(brokerContextKey(pluginId, projectId, benchId)) ?? null;
  }
  let match: BrokerContext | null = null;
  for (const ctx of brokerContexts.values()) {
    if (ctx.pluginId !== pluginId || ctx.benchId !== benchId) continue;
    if (match) return null;
    match = ctx;
  }
  return match;
}

// AC5 (#676): record an OS-attributed blocked attempt where the backend can
// attribute the syscall to the plugin. The PluginIsolationSandbox keeps its own
// minimal, in-process AuditLog and records sandbox-sourced denials into it
// (source:"sandbox"), queryable via __test. This is distinct from the per-bench
// broker AuditLog (owned by bench-manager): the sandbox tier may deny below the
// broker, where there is no bench context to route the entry through.
const sandboxAuditLog = new AuditLog();

// #746: dedup set for docker-mount-unshared isolation notices. Keyed by the
// resolved plugin dir so a respawn loop for the same plugin dir emits the
// notice at most once per host process lifetime.
const mountUnsharedNoticed = new Set<string>();

/**
 * Returns true when a sandboxed spawn failure message indicates that the
 * plugin directory is not a Docker Desktop shared path ("Mounts denied",
 * "is not shared from the host and is not known to Docker", etc.).
 */
function classifyMountUnshared(reason: string): boolean {
  return /not shared from the host|Mounts denied|is not known to Docker/i.test(reason);
}

/**
 * Returns true when the docker tier is about to spawn against a resolved plugin
 * dir that is known to be outside Docker Desktop's default file-sharing
 * allow-list, so the spawn would fail with a mount-unavailable error. Today this
 * is the macOS `/Applications/` prefix (where a packaged Roubo.app installs
 * bundled plugins); other platforms have no known-unshared prefix. Pure so the
 * proactive pre-check can be unit-tested without a live Docker daemon or a real
 * `/Applications` plugin dir.
 */
function isKnownUnsharedDockerPath(platform: NodeJS.Platform, resolvedDir: string): boolean {
  if (platform !== "darwin") return false;
  const normalized = resolvedDir.replace(/\/+$/, "");
  return normalized === "/Applications" || normalized.startsWith("/Applications/");
}

/**
 * Records a docker-mount-unshared isolation notice on `entry.record`. Dedups
 * by resolved plugin dir: if this dir has already been noticed in the current
 * host process, the call is a no-op. The notice names the concrete path and
 * includes the Docker Desktop File sharing remediation.
 */
function recordIsolationNotice(entry: PluginEntry, resolvedPluginDir: string): void {
  if (mountUnsharedNoticed.has(resolvedPluginDir)) return;
  mountUnsharedNoticed.add(resolvedPluginDir);
  const notice: IsolationNotice = {
    kind: "docker-mount-unshared",
    pluginDir: resolvedPluginDir,
    message:
      `The docker isolation tier could not engage because "${resolvedPluginDir}" is not a ` +
      `Docker Desktop shared path. The plugin is running on the broker-only floor as a ` +
      `fallback. To enable OS-level isolation, add this path (or its parent) to ` +
      `Docker Desktop > Settings > Resources > File sharing, or install the plugin into ` +
      `a user-plugins location that is already shared (e.g. ~/.roubo/plugins/).`,
    at: nowIso(),
  };
  if (!entry.record.isolationNotices) entry.record.isolationNotices = [];
  entry.record.isolationNotices.push(notice);
}

// Predicate override for the isKnownUnsharedDockerPath pre-check (#749). In
// production this is null and the real isKnownUnsharedDockerPath function runs.
// Tests set it via __test.setKnownUnsharedDockerPathFn to exercise the tier
// downgrade path without needing a real /Applications dir on the test runner.
let knownUnsharedDockerPathFn:
  ((platform: NodeJS.Platform, resolvedDir: string) => boolean) | null = null;

// Isolation probes (NFR-005: query each runtime, never assume). The real
// host-capability probes (defaultIsolationProbes: Docker daemon reachability via
// dockerode ping, Apple `container` presence, Virtualization.framework
// conservatively false until a VM backend ships) are installed at boot in
// initialize(). Tests swap them via __test.setIsolationProbes to exercise tier
// selection deterministically without a live daemon. Each probe is
// exception-safe, so a throw/rejection degrades the host one rung rather than
// crashing detection; on a host with no usable runtime selectTier returns the
// broker-only floor and spawnPlugin's behaviour is byte-for-byte the direct
// spawn it has always used. The module-load default below stays conservative
// (all false) so any code path that resolves a tier before initialize() runs
// the floor.
let isolationProbes: IsolationProbes = {
  vzVm: () => false,
  appleContainer: () => false,
  docker: () => false,
};

/**
 * Resolve the isolation tier for a plugin: detect host capabilities (injected
 * probes) and select the highest available rung, degrading to the broker-only
 * floor. Pure floor selection means a host with no isolation runtime keeps the
 * exact direct-spawn path it has today.
 */
async function resolveIsolationTier(): Promise<IsolationTier> {
  const capabilities = await detectIsolationCapabilities(isolationProbes);
  return selectTier(capabilities);
}

interface CachedConnectionStatus {
  value: ConnectionStatus;
  expiresAt: number;
}
const connectionStatusCache = new Map<string, CachedConnectionStatus>();
const inFlightConnectionStatusRequests = new Map<string, Promise<ConnectionStatus>>();
// ESM bindings prevent vitest from spying on `invoke` from this module's own
// test file. Funnel the connection-status RPC calls through a swappable
// reference so tests can inject a mock via `__test.setConnectionStatusInvoker`.
type ConnectionStatusInvoker = <T>(
  pluginId: string,
  method: string,
  params: unknown,
  opts?: { timeoutMs?: number },
) => Promise<T>;
let connectionStatusInvoker: ConnectionStatusInvoker = (pluginId, method, params, opts) =>
  invoke(pluginId, method, params, opts);
// IP-WU-046: enable-state snapshot loaded once at initialize() and kept in sync
// via setPluginEnabled/removePlugin write-throughs. `null` means the file
// did not exist on boot (legacy install), in which case every discovered
// plugin is treated as implicitly "enabled" per architecture.md:1097.
let enableStateCache: PluginEnableState | null = null;

// IP-WU-063: when ROUBO_E2E=1, Playwright specs can pin the stubbed plugin to a
// specific scenario pack and frozen-now ISO. POST /test/__reset writes these
// via __test.setE2EConfig; spawnPlugin appends them to argv. Outside the e2e
// harness they are always null and the spawn argv is unchanged.
let e2eScenario: string | null = null;
let e2eNow: string | null = null;

// IP-TC-153 / IP-NFR-023: every plugin connection-status transition is written to
// the host's existing log destination (process stdout via console.info) as a
// single JSON line tagged with `event: "plugin.connection-state.changed"`. No
// new logging infrastructure is introduced; sister host-side log calls live
// at `plugin-discovery (bundled)` / `(user)` warnings below.
//
// A second, ROUBO_E2E=1-only buffer mirrors emissions so the Playwright
// harness (IP-TC-169) can poll a deterministic surface instead of scraping the
// running server's stdout. The buffer is empty in production builds because
// nothing writes to it when ROUBO_E2E is unset.
export const CONNECTION_STATE_CHANGED_EVENT = "plugin.connection-state.changed";
export interface ConnectionStateLogEntry {
  event: typeof CONNECTION_STATE_CHANGED_EVENT;
  pluginId: string;
  previousState: ConnectionState | null;
  newState: ConnectionState;
  trigger: string;
  at: string;
}
const E2E_CONNECTION_STATE_LOG_TAP_MAX = 200;
const e2eConnectionStateLogTap: ConnectionStateLogEntry[] = [];

function isPluginEnabled(pluginId: string): boolean {
  if (!enableStateCache) return true; // legacy install: preserve existing behaviour
  const value = enableStateCache.plugins[pluginId];
  // Missing entries also default to "enabled" so a newly installed plugin (e.g.
  // installed via the install pipeline before its first toggle) is not silently
  // held back. A plugin held for consent (HR-FR-008), enabled or disabled by
  // the user during the hold, is not enabled either.
  return value === undefined || value === "enabled";
}

/**
 * Whether `value` holds a plugin for want of consent (HR-FR-008): it was
 * registered from disk with no ConsentRecord, and the user either left it
 * (`"awaiting-consent"`) or disabled it during the hold
 * (`"disabled-awaiting-consent"`).
 */
function isHeldValue(value: PluginEnableStateValue | undefined): boolean {
  return value === "awaiting-consent" || value === "disabled-awaiting-consent";
}

/**
 * Whether `pluginId` is held for want of consent and still has no
 * ConsentRecord (HR-FR-008): it must not be started, and enable() and
 * restart() refuse it. The hold lives in plugins-state.json, so it holds
 * after a relaunch too. A plain `"enabled"` or `"disabled"` value is not a
 * hold, but at launch initialize() turns the value of each user-root
 * component or agent plugin with no ConsentRecord into one first.
 */
function isAwaitingConsent(pluginId: string): boolean {
  return (
    isHeldValue(enableStateCache?.plugins[pluginId]) && !pluginConsentState.hasConsent(pluginId)
  );
}

/**
 * The value a grant of consent turns a held value into: `"enabled"` for a
 * plugin left held, and `"disabled"` for one the user disabled during the
 * hold, so the disable survives the grant. Undefined for a value that is not
 * a hold.
 */
function valueAfterConsent(
  value: PluginEnableStateValue | undefined,
): PluginEnableStateValue | undefined {
  if (value === "awaiting-consent") return "enabled";
  if (value === "disabled-awaiting-consent") return "disabled";
  return undefined;
}

/**
 * The hold that keeps a plugin whose enable value is `current` from starting
 * until it is consented: `"disabled-awaiting-consent"` for a plugin the user
 * disabled, so the disable survives the grant, and `"awaiting-consent"`
 * otherwise.
 */
function heldValueFor(current: PluginEnableStateValue | undefined): PluginEnableStateValue {
  return current === "disabled" || current === "disabled-awaiting-consent"
    ? "disabled-awaiting-consent"
    : "awaiting-consent";
}

/** Write the value a grant of consent leaves for a held `pluginId`, if it is held. */
function liftConsentHold(pluginId: string): void {
  const next = valueAfterConsent(enableStateCache?.plugins[pluginId]);
  if (next !== undefined) {
    enableStateCache = pluginEnableState.setPluginEnableValue(pluginId, next);
  }
}

/** Drop `pluginId` from the in-process enable-state copy, as removePlugin does on disk. */
function forgetCachedEnableValue(pluginId: string): void {
  if (!enableStateCache || !(pluginId in enableStateCache.plugins)) return;
  const { [pluginId]: _dropped, ...rest } = enableStateCache.plugins;
  void _dropped;
  enableStateCache = { ...enableStateCache, plugins: rest };
}

function awaitingConsentError(pluginId: string): Error {
  return new Error(
    `Plugin "${pluginId}" has no consent yet. Grant consent in Settings > Plugins to enable it.`,
  );
}

function bundledPluginsRoot(): string | null {
  const override = process.env.ROUBO_BUNDLED_PLUGINS_DIR;
  if (override) return override;
  // Clean break (CPHM-FR-008 / NFR-005): the packaged app no longer ships a
  // bundled plugin source directory, and the host no longer discovers one.
  // First-party plugins are served from the NETWORK marketplace catalog and
  // installed into the user root on demand (the first-run SEED channel was
  // retired, #993). Returning null makes the
  // bundled-discovery call in initialize() a no-op in production; only the
  // explicit ROUBO_BUNDLED_PLUGINS_DIR override (used by tests and diagnostics)
  // re-enables bundled discovery.
  return null;
}

function userPluginsRoot(): string {
  const override = process.env.ROUBO_USER_PLUGINS_DIR;
  if (override) return override;
  return path.join(homedir(), ".roubo", "plugins");
}

/**
 * Path to the user plugins root (`~/.roubo/plugins/` by default). Exposed so
 * the install pipeline can place its staging directory under the same root,
 * which makes the final `rename(staging, target)` an atomic same-filesystem
 * move.
 */
export function getUserPluginsRoot(): string {
  return userPluginsRoot();
}

function logDirFor(pluginId: string): string {
  // Logs always live under the user plugins root (typically `~/.roubo/plugins/<id>/logs`),
  // even for bundled plugins. Tests override the root via ROUBO_USER_PLUGINS_DIR.
  //
  // Defence in depth: under vitest, refuse to fall back to the real ~/.roubo directory when
  // ROUBO_USER_PLUGINS_DIR isn't set. A previous race (env var cleared before in-flight writes
  // resolved) leaked test errors into the user's production log file. Throwing here turns that
  // class of bug into a loud test failure instead of silent pollution.
  if (process.env.NODE_ENV === "test" && !process.env.ROUBO_USER_PLUGINS_DIR) {
    throw new Error(
      "plugin-manager: refusing to write logs to the real user plugins dir under NODE_ENV=test " +
        "(set ROUBO_USER_PLUGINS_DIR to an isolated tmp dir from your test setup)",
    );
  }
  // Regex-validate pluginId so CodeQL recognises a sanitizer on the tainted segment
  // before it flows into path.resolve / path.relative below.
  assertSafeIdentifier(pluginId, PLUGIN_ID_RE, "pluginId");
  const root = path.resolve(userPluginsRoot());
  const resolved = path.resolve(root, pluginId, "logs");
  // Containment check uses path.relative + startsWith("..") because that is the shape
  // CodeQL's default js/path-injection suite recognises as a sanitizer (mirrors
  // `readLogs` below).
  const rel = path.relative(root, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `plugin-manager: plugin id "${pluginId}" resolves outside the plugins root; rejecting`,
    );
  }
  return resolved;
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeRecord(
  id: string,
  manifest: PluginManifest | null,
  manifestPath: string,
  pluginDir: string,
  source: PluginSource,
  status: PluginStatus,
  lastError: PluginError | null,
): PluginRecord {
  return {
    id,
    manifest,
    manifestPath,
    pluginDir,
    source,
    status,
    lastError,
    restartHistory: [],
    pid: null,
    ...marketplaceProvenanceFields(id),
  };
}

/**
 * The marketplace provenance fields for a record being rebuilt from disk (issue
 * #966). A PluginRecord is re-derived from the plugin directory on every load, so
 * the source the consumer chose at install cannot survive on the record itself: it
 * is read back here from the ledger the install commit wrote.
 *
 * Returns an empty object when the plugin has no ledger row (a bundled plugin, or
 * an install predating the ledger), so the fields stay genuinely absent rather
 * than present-and-undefined, and absent keeps meaning first-party / verified.
 */
function marketplaceProvenanceFields(
  id: string,
): Pick<PluginRecord, "sourceId" | "sourceUrl" | "unverified" | "orphaned"> {
  const provenance = pluginProvenanceState.getProvenance(id);
  if (!provenance) return {};
  const fields: Pick<PluginRecord, "sourceId" | "sourceUrl" | "unverified" | "orphaned"> = {
    sourceId: provenance.sourceId,
    sourceUrl: provenance.sourceUrl,
    unverified: provenance.unverified,
  };
  // Only surfaced once the source was removed (#968): an un-orphaned row
  // leaves the key genuinely absent rather than present-and-false.
  if (provenance.orphaned !== undefined) fields.orphaned = provenance.orphaned;
  return fields;
}

function isValidEntryPath(entry: string): boolean {
  if (path.isAbsolute(entry)) return false;
  const normalized = path.normalize(entry);
  if (normalized.startsWith("..")) return false;
  if (normalized.split(path.sep).includes("..")) return false;
  return true;
}

async function readManifestFile(dir: string): Promise<{ path: string; text: string } | null> {
  for (const filename of ["roubo-plugin.yaml", "roubo-plugin.yml"]) {
    const candidate = resolveWithin(dir, filename);
    try {
      const text = await readFile(candidate, "utf8");
      return { path: candidate, text };
    } catch {
      // try next
    }
  }
  return null;
}

function makeEmptyEntry(record: PluginRecord): PluginEntry {
  return {
    record,
    process: null,
    connection: null,
    logStream: null,
    logBytes: 0,
    logOpenPromise: null,
    legacyRotateChecked: false,
    logEnded: false,
    intentionalStop: false,
    restartTimer: null,
    preRestartCleanups: new Set(),
    preRestartEpoch: 0,
    swapping: false,
    swapRebinding: null,
    swapChain: null,
    enabling: null,
  };
}

// Test-only stand-in for an older host (#1269): the version the range gate below
// compares against when a test simulates a host below a manifest's floor. Null
// in production, so the gate always reads HOST_API_VERSION there.
let hostApiVersionOverride: string | null = null;

/**
 * The actionable host-incompatibility message for a declared `roubo` range, or
 * null when there is no incompatibility to report (#1118).
 *
 * Returns null when the range is absent, is not a range node-semver can parse,
 * or is one this host satisfies. That "null means carry on" shape is what lets
 * the strict-parse failure path consult it without becoming a way to smuggle an
 * unknown key past validation: a manifest this host is in range for still falls
 * through to the schema error it produces today.
 *
 * This runs after the plugin is already on disk. Marking an incompatible
 * marketplace listing BEFORE it is downloaded needs the range on the catalog
 * entry, which is #1134.
 */
function incompatibleRangeMessage(
  declared: string | undefined,
  hostVersion: string = hostApiVersionOverride ?? HOST_API_VERSION,
): string | null {
  if (declared === undefined) return null;
  if (!semver.validRange(declared)) return null;
  if (semver.satisfies(hostVersion, declared, { includePrerelease: false })) return null;
  return `Plugin requires roubo "${declared}" but host is ${hostVersion}`;
}

interface BuiltEntry {
  /** The map key under which this entry should be stored (manifest.id when valid, dir name otherwise). */
  idForMap: string;
  manifest: PluginManifest | null;
  entry: PluginEntry;
}

/**
 * Builds a single plugin entry from a directory by reading + validating its
 * manifest. Returns null when the directory contains no manifest file at all
 * (caller skips it). Duplicate-id handling is the caller's responsibility.
 */
async function buildEntryFromDir(
  pluginDir: string,
  source: PluginSource,
  fallbackId: string,
): Promise<BuiltEntry | null> {
  const manifestFile = await readManifestFile(pluginDir);
  if (!manifestFile) return null;

  const parsed = parseManifest(manifestFile.text, manifestFile.path);
  if (!parsed.ok) {
    // #1118: the manifest schema is `.strict()`, so a host that predates a
    // manifest field fails here on the unrecognized key and never reaches the
    // range check below. The declared `roubo` range exists to describe exactly
    // that host, so when it excludes this one, the exclusion is the real reason
    // the parse failed and is what gets reported. Anything this host is in range
    // for still fails the strict parse as before.
    const rangeError = incompatibleRangeMessage(parsed.error.declaredRoubo);
    const record = rangeError
      ? makeRecord(fallbackId, null, manifestFile.path, pluginDir, source, "incompatible", {
          code: "incompatible-host",
          message: rangeError,
        })
      : makeRecord(fallbackId, null, manifestFile.path, pluginDir, source, "invalid", {
          code: "invalid-manifest",
          message: parsed.error.message,
        });
    return { idForMap: fallbackId, manifest: null, entry: makeEmptyEntry(record) };
  }

  const manifest = parsed.manifest;

  if (!semver.validRange(manifest.roubo)) {
    const record = makeRecord(
      manifest.id,
      manifest,
      manifestFile.path,
      pluginDir,
      source,
      "invalid",
      {
        code: "invalid-roubo-range",
        message: `Manifest "roubo" field is not a valid semver range: ${manifest.roubo}`,
      },
    );
    return { idForMap: manifest.id, manifest, entry: makeEmptyEntry(record) };
  }

  const incompatible = incompatibleRangeMessage(manifest.roubo);
  if (incompatible) {
    const record = makeRecord(
      manifest.id,
      manifest,
      manifestFile.path,
      pluginDir,
      source,
      "incompatible",
      {
        code: "incompatible-host",
        message: incompatible,
      },
    );
    return { idForMap: manifest.id, manifest, entry: makeEmptyEntry(record) };
  }

  if (!isValidEntryPath(manifest.entry)) {
    const record = makeRecord(
      manifest.id,
      manifest,
      manifestFile.path,
      pluginDir,
      source,
      "invalid",
      {
        code: "invalid-entry",
        message: `Manifest "entry" must be a relative path within the plugin directory: ${manifest.entry}`,
      },
    );
    return { idForMap: manifest.id, manifest, entry: makeEmptyEntry(record) };
  }

  const record = makeRecord(
    manifest.id,
    manifest,
    manifestFile.path,
    pluginDir,
    source,
    "disabled",
    null,
  );
  return { idForMap: manifest.id, manifest, entry: makeEmptyEntry(record) };
}

async function discoverRoot(
  root: string,
  source: PluginSource,
  acc: Map<string, PluginEntry>,
): Promise<void> {
  // `root` comes from bundledPluginsRoot / userPluginsRoot, both of which read
  // server-controlled env overrides (ROUBO_BUNDLED_PLUGINS_DIR /
  // ROUBO_USER_PLUGINS_DIR). CodeQL models process.env as a user-controlled
  // source for js/path-injection, so resolve the root and run the same inline
  // path.relative containment barrier readLogs/logDirFor use before the readdir
  // sink. The guard is recognised by the default js/path-injection suite; a
  // value that isn't a well-formed absolute path is rejected rather than read.
  const resolvedRoot = path.resolve(root);
  const rel = path.relative(path.parse(resolvedRoot).root, resolvedRoot);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `plugin-manager: plugins root "${root}" is not a valid absolute path; rejecting`,
    );
  }

  let dirents;
  try {
    dirents = await readdir(resolvedRoot, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }

  for (const dirent of dirents) {
    if (!dirent.isDirectory() && !dirent.isSymbolicLink()) continue;
    // Skip the install-staging area used by plugin-installer.
    if (dirent.name === ".staging") continue;
    let pluginDir: string;
    try {
      pluginDir = resolveWithin(resolvedRoot, dirent.name);
    } catch {
      // dirent.name was a traversal payload (only possible via a hostile filesystem); skip it.
      continue;
    }
    const built = await buildEntryFromDir(pluginDir, source, dirent.name);
    if (!built) continue;

    if (acc.has(built.idForMap)) {
      // Bundled wins on duplicate ids: if a bundled entry already claimed
      // this id, mark the user-side one as invalid with a duplicate-id error.
      if (source === "user") {
        const manifestPath = built.entry.record.manifestPath;
        const dupRecord = makeRecord(
          built.idForMap,
          built.manifest,
          manifestPath,
          pluginDir,
          source,
          "invalid",
          {
            code: "duplicate-id",
            message: `Plugin id "${built.idForMap}" is already provided by a bundled plugin`,
          },
        );
        acc.set(`${built.idForMap}__user_duplicate`, makeEmptyEntry(dupRecord));
      }
      continue;
    }

    acc.set(built.idForMap, built.entry);
  }
}

async function ensureLogDir(pluginId: string): Promise<string> {
  const dir = logDirFor(pluginId);
  await mkdir(dir, { recursive: true });
  return dir;
}

// Matches the on-disk format produced by formatLogLine: `<ISO ts> <source>[ [level]] <text>`.
// Exported via __test for unit-test parity.
const LOG_RECORD_RE = /^(\S+) (stdout|stderr|host)(?: \[(info|warn|error)\])? (.*)$/;

// One-time legacy migration: pre-fix log files stored embedded newlines verbatim, so a single
// record spanned multiple physical lines. Reading them back fragmented the record and the
// fallback timestamp made continuation lines look like they were written "now". Detect any line
// that doesn't match the strict format and rotate the whole file aside so the user starts clean.
async function rotateLegacyLogIfNeeded(pluginId: string): Promise<void> {
  // Derive the log directory from pluginId via logDirFor, which validates that the resolved path
  // stays within userPluginsRoot(). Constructing the path here (rather than accepting a pre-built
  // dir string) keeps the sanitisation visible to CodeQL's interprocedural taint analysis.
  const dir = logDirFor(pluginId);
  const current = resolveWithin(dir, "current.log");
  let text: string;
  try {
    text = await readFile(current, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    return;
  }
  const lines = text.split("\n").filter((l) => l.length > 0);
  if (lines.length === 0) return;
  const hasLegacy = lines.some((l) => !LOG_RECORD_RE.test(l));
  if (!hasLegacy) return;
  const previous = resolveWithin(dir, "previous.log");
  try {
    await unlink(previous);
  } catch {
    // best-effort; rename will overwrite on POSIX
  }
  try {
    await rename(current, previous);
  } catch {
    // best-effort
  }
}

async function openLogStream(entry: PluginEntry): Promise<void> {
  if (entry.logStream) return;
  if (entry.logOpenPromise) return entry.logOpenPromise;
  entry.logOpenPromise = (async () => {
    const dir = await ensureLogDir(entry.record.id);
    if (!entry.legacyRotateChecked) {
      entry.legacyRotateChecked = true;
      await rotateLegacyLogIfNeeded(entry.record.id);
    }
    const current = resolveWithin(dir, "current.log");
    let bytes = 0;
    if (existsSync(current)) {
      try {
        bytes = statSync(current).size;
      } catch {
        bytes = 0;
      }
    }
    entry.logBytes = bytes;
    entry.logStream = createWriteStream(current, { flags: "a" });
  })();
  try {
    await entry.logOpenPromise;
  } finally {
    entry.logOpenPromise = null;
  }
}

async function rotateLogIfNeeded(entry: PluginEntry, addedBytes: number): Promise<void> {
  entry.logBytes += addedBytes;
  if (entry.logBytes < LOG_ROTATION_BYTES) return;
  const stream = entry.logStream;
  if (!stream) return;
  entry.logStream = null;
  entry.logBytes = 0;
  await new Promise<void>((resolve) => stream.end(resolve));
  const dir = await ensureLogDir(entry.record.id);
  const current = resolveWithin(dir, "current.log");
  const previous = resolveWithin(dir, "previous.log");
  try {
    await rename(current, previous);
  } catch {
    // best-effort
  }
}

// Escape backslashes and newlines so a single log record always occupies one physical line.
// Reversed by unescapeLogText in parseLogLine; order matters (backslash first on the way in,
// backslash last on the way out) so encoded sequences don't get double-decoded.
function escapeLogText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
}

function unescapeLogText(text: string): string {
  return text.replace(/\\([\\nr])/g, (_, ch) => (ch === "n" ? "\n" : ch === "r" ? "\r" : "\\"));
}

function formatLogLine(
  source: "stdout" | "stderr" | "host",
  text: string,
  level?: "info" | "warn" | "error",
): string {
  const ts = nowIso();
  const lvl = level ? ` [${level}]` : "";
  // Redact before escaping so secrets are masked regardless of source (stderr, host-logger
  // notifications, denial logs, RPC error strings). This is the single chokepoint every log
  // line passes through, so nothing reaches disk or the logs API without scrubbing.
  return `${ts} ${source}${lvl} ${escapeLogText(redactSecrets(text))}\n`;
}

// Tracks every in-flight writeLog promise. Two consumers drain this:
//   1. `readLogs()` snapshots and awaits it before reading the file so callers observe
//      writes enqueued just before this tick (denial logs from plugin-host-api.ts,
//      host-logger notifications, stderr fan-out). Without this, the file-read
//      can beat the write-callback under CI load.
//   2. `__test.flushLogs()` drains it in afterEach before clearing ROUBO_USER_PLUGINS_DIR,
//      so a still-pending write can't race the env-var clear and leak into ~/.roubo.
const pendingWrites = new Set<Promise<void>>();

async function writeLog(
  entry: PluginEntry,
  source: "stdout" | "stderr" | "host",
  text: string,
  level?: "info" | "warn" | "error",
): Promise<void> {
  if (entry.logEnded) return;
  const work = (async () => {
    if (!entry.logStream) {
      await openLogStream(entry);
    }
    const line = formatLogLine(source, text, level);
    const stream = entry.logStream;
    if (stream) {
      // Await the write callback so subsequent readFile()s observe the new bytes. Without this
      // the call returns immediately while the kernel buffer is still draining, and tests (or
      // a polling readLogs) can miss the entry that was just written.
      await new Promise<void>((resolve, reject) => {
        stream.write(line, (err) => (err ? reject(err) : resolve()));
      });
    }
    await rotateLogIfNeeded(entry, Buffer.byteLength(line, "utf8"));
  })();
  pendingWrites.add(work);
  try {
    await work;
  } finally {
    pendingWrites.delete(work);
  }
}

function attachStdioLogging(entry: PluginEntry, proc: ChildProcess): void {
  // IMPORTANT: stdout is the JSON-RPC transport (see createConnection -> StreamMessageReader on
  // proc.stdout). Every request the plugin sends, including host.fetch with its Authorization
  // header, travels over stdout as a protocol frame. Mirroring stdout to the log file would
  // therefore persist bearer tokens to disk and expose them via the logs API, so we capture
  // stderr only. Plugins surface diagnostics through host.logger.* (logged under the "host"
  // source) or stderr; neither carries the protocol frames.
  const handleStderr = (buf: Buffer) => {
    const lines = buf.toString("utf8").split("\n");
    for (const raw of lines) {
      if (raw.length === 0) continue;
      writeLog(entry, "stderr", raw).catch(() => {});
    }
  };
  proc.stderr?.on("data", handleStderr);
}

// #945: the missing-entry / not-built failure has a kind-aware recovery hint.
// A component plugin is installed from the marketplace, so its actionable
// recovery is to reinstall it from there (there is no local build to fix); an
// agent plugin is distributed the same way (#1026), so it shares that guidance.
// Every other kind (integration, and any future kind) keeps the build-output
// guidance. The banner renders this message verbatim (ErroredBanner), so the
// marketplace-recovery guidance IP-TC-082 requires has to live in the host-produced
// message here.
function missingEntryMessage(
  entryRel: string,
  resolvedDir: string,
  kind: PluginManifest["kind"] | undefined,
): string {
  const base = `Plugin entry file not found: ${entryRel} (in ${resolvedDir}). The plugin may not be built;`;
  return kind === "component" || kind === "agent"
    ? `${base} reinstall it from the marketplace.`
    : `${base} check its build output exists.`;
}

// A failed launch such as ENOENT (a `docker` CLI missing from the GUI app's
// PATH) does not throw from spawn(): Node returns a child with no pid and emits
// 'error' on a later tick. An 'error' emit with no listener is an uncaught
// exception, which the Electron main process shows as a crash dialog. Attach
// the listener here, before any caller checks the pid, so every child the
// plugin start path creates has one, including a child that never started.
function spawnPluginChild(
  entry: PluginEntry,
  command: string,
  args: string[],
  options: SpawnOptions,
): ChildProcess {
  const child = spawn(command, args, options);
  child.on("error", (err) => {
    writeLog(entry, "host", `process error: ${err.message}`, "error").catch(() => {});
  });
  return child;
}

async function spawnPlugin(entry: PluginEntry): Promise<void> {
  const manifest = entry.record.manifest;
  if (!manifest) return;
  entry.intentionalStop = false;
  entry.logEnded = false;

  const resolvedDir = path.resolve(entry.record.pluginDir);
  const entryPath = path.join(resolvedDir, manifest.entry);
  // Defensive: confirm resolved path is still inside the plugin dir.
  const resolvedEntry = path.resolve(entryPath);
  const entryRel = path.relative(resolvedDir, resolvedEntry);
  if (entryRel.startsWith("..") || path.isAbsolute(entryRel)) {
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "invalid-entry",
      message: `Resolved entry path escapes plugin directory: ${resolvedEntry}`,
    };
    return;
  }

  // #760: confirm the entry file actually exists on the host before spawning.
  // The container path is DOCKER_CONTAINER_DIR/<entryRel> (the host plugin dir
  // is bind-mounted at /roubo-plugin), so a missing or unbuilt host entry
  // (e.g. dist/index.js absent because the plugin was never built) makes Node
  // exit 1 with a raw MODULE_NOT_FOUND once the container starts. That runtime
  // exit charges the restart budget three times and then disables the
  // component, never surfacing the real cause. Fail fast here with an
  // actionable, plugin-scoped error instead, so the doomed restart loop never
  // starts (mirrors the invalid-entry branch above and the #749 "skip the
  // doomed spawn" philosophy).
  if (!existsSync(resolvedEntry) || !statSync(resolvedEntry).isFile()) {
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "missing-entry",
      message: missingEntryMessage(entryRel, resolvedDir, manifest.kind),
    };
    return;
  }

  // #763: existsSync/statSync above both follow symlinks, so an entry symlinked
  // to a real file OUTSIDE the plugin dir passes the host check yet is
  // unresolvable inside the container. The docker isolation tier bind-mounts
  // only the plugin dir read-only at /roubo-plugin (buildSandboxedSpawn), so a
  // symlink whose real target escapes that mount is followed by Node to a path
  // that is not mounted, exiting 1 with a raw MODULE_NOT_FOUND that charges the
  // restart budget three times and disables the component. Resolve the real
  // path and re-apply the same containment invariant the lexical guard above
  // enforces: a real target that stays inside the plugin dir is mounted too and
  // is fine to spawn; one that escapes (or dangles, ENOENT from realpathSync)
  // fails fast with the same actionable missing-entry error so the doomed
  // restart loop never starts (mirrors the #749 skip-the-doomed-spawn
  // philosophy). Containment is checked against the plugin dir's REAL path: a
  // symlinked plugin dir is legitimate (docker follows it when mounting), so
  // resolving the dir too keeps the check from false-positiving on it and only
  // catches a symlink whose target leaves the mounted tree.
  let realEntry: string;
  let realDir: string;
  try {
    realEntry = realpathSync(resolvedEntry);
    realDir = realpathSync(resolvedDir);
  } catch {
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "missing-entry",
      message: missingEntryMessage(entryRel, resolvedDir, manifest.kind),
    };
    return;
  }
  const realRel = path.relative(realDir, realEntry);
  if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "missing-entry",
      message: `Plugin entry resolves outside the plugin directory: ${entryRel} -> ${realEntry} (in ${resolvedDir}). The entry may be a symlink pointing outside the plugin; only files inside the plugin directory are mounted.`,
    };
    return;
  }

  const spawnArgs: string[] = [entryPath];
  if (process.env.ROUBO_E2E === "1") {
    if (e2eScenario !== null) spawnArgs.push(`--scenario=${e2eScenario}`);
    if (e2eNow !== null) spawnArgs.push(`--now=${e2eNow}`);
  }

  // The only environment a plugin process itself ever needs (#1377): plugins
  // never read process.env at runtime, they get credentials via
  // host.credentials.* and make requests via host.fetch, so these two
  // host-set identity variables are the plugin's whole declared surface.
  const pluginEnv: Record<string, string> = {
    ROUBO_PLUGIN_ID: manifest.id,
    ROUBO_HOST_API_VERSION: HOST_API_VERSION,
  };

  const spawnEnv: Record<string, string> = {
    ...cleanEnv(),
    // Under Electron, process.execPath is the Electron binary. Without this flag it would
    // launch as a new GUI app and exit code 0 within seconds. With the flag, Electron runs
    // the entry as Node. Plain Node ignores the variable, so this is safe in dev too.
    ELECTRON_RUN_AS_NODE: "1",
    ...pluginEnv,
  };

  // PluginIsolationSandbox tier selection (F2.3, #676). Select the highest
  // OS-isolation rung the host supports; degrade to the broker-only floor when
  // none is present. The floor path below is byte-for-byte the direct spawn
  // Roubo has always used; a non-floor tier wraps that node invocation in the
  // sandbox runtime (e.g. `docker run --network none …`) so an undeclared
  // outbound connection is blocked at the OS layer (AC2). A failed sandbox
  // spawn follows the same errored/restart path as a direct spawn, so a blocked
  // out-of-band attempt never crashes the host or its siblings (AC3).
  const tier = await resolveIsolationTier();

  // #749: effectiveTier starts as the resolved tier and may be downgraded to
  // broker-only by the pre-check below or by a failed image provisioning step.
  // It must be declared before the pre-check so the pre-check can set it.
  let effectiveTier = tier;

  // #746: proactive pre-check. On macOS, paths under /Applications/ are not in
  // Docker Desktop's default file-sharing allow-list, so a docker-tier spawn
  // against a plugin installed there will certainly fail with exit 125 (mounts
  // denied). The docker process gets a pid and exits normally, so the #742
  // spawn-level fallback never fires and the plugin crash-loops instead.
  // Record the isolation notice (as before) AND downgrade effectiveTier to
  // broker-only so the doomed docker spawn and image-provisioning step are
  // skipped entirely (#749).
  const checkUnsharedPath = knownUnsharedDockerPathFn ?? isKnownUnsharedDockerPath;
  if (tier === "docker" && checkUnsharedPath(process.platform, resolvedDir)) {
    recordIsolationNotice(entry, resolvedDir);
    effectiveTier = "broker-only";
  }

  // For the docker tier, ensure the required image is available before
  // attempting the container spawn. If provisioning fails (e.g. Docker Desktop
  // not running on macOS, the plugin dir is not a shared path, the image
  // registry is unreachable, or the egress image build fails), fall back to
  // the broker-only floor rather than crash-looping inside the container.
  //
  // The deny-all path pulls node:24-slim (a standard registry image).
  // The allow-listed path builds roubo-plugin-egress:node24 on demand from an
  // inline Dockerfile (node:24-slim + iptables), so no external publish is
  // needed. Both paths reuse the same fallback-to-floor error handling.
  if (effectiveTier === "docker") {
    try {
      const egressPolicy = deriveEgressPolicy(manifest);
      if (egressPolicy.mode === "allow-listed") {
        await ensureEgressImage();
      } else {
        await ensureImage();
      }
    } catch (imageErr) {
      await writeLog(
        entry,
        "host",
        `docker image provisioning failed, falling back to broker-only floor: ${(imageErr as Error).message}`,
        "warn",
      );
      effectiveTier = "broker-only";
    }
  }

  const sandboxed =
    effectiveTier === "broker-only"
      ? null
      : buildSandboxedSpawn(manifest, effectiveTier, {
          pluginDir: resolvedDir,
          entryPath,
          // #1377: only the plugin's own declared env crosses into the
          // container; cleanEnv() (the host's full environment, credentials
          // included) is scoped to the `docker` CLI process itself, which
          // needs it to find its binary and reach the daemon.
          pluginEnv,
          hostEnv: cleanEnv(),
          // #1501: a name per spawn, so a stop can remove the container even
          // when it outlives the SIGKILLed `docker run` CLI process.
          containerName: sandboxContainerName(entry.record.id),
        });
  const spawnCommand = sandboxed ? sandboxed.command : process.execPath;
  // For the docker tier the entry and any e2e args are already baked into the
  // container command via the volume mount; for the floor path spawnArgs.slice(1)
  // carries any extra args (e2e scenario flags) that trail the entry path.
  const finalArgs = sandboxed ? [...sandboxed.args, ...spawnArgs.slice(1)] : spawnArgs;

  // Track whether we are attempting a sandboxed spawn so we can detect a
  // sandbox failure and fall back to the floor exactly once (#742).
  const attemptedSandbox = sandboxed !== null;

  // Perform the primary spawn attempt. On a sandboxed failure (throw or no pid),
  // fall back ONCE to the broker-only floor and record a "sandbox-fallback"
  // restart event so the fallback is observable (#742).
  let proc: ChildProcess | null = null;

  // Primary attempt: sandboxed (docker) or floor.
  let primaryFailed = false;
  let primaryFailReason = "";
  try {
    proc = spawnPluginChild(entry, spawnCommand, finalArgs, {
      cwd: entry.record.pluginDir,
      // #1377: a sandboxed (docker) spawn gets sandboxed.env (the docker CLI's
      // own env, plus the container env it resolves the name-only -e flags
      // from); the floor spawn gets spawnEnv (the full host env), unchanged.
      env: sandboxed ? sandboxed.env : spawnEnv,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    if (proc.pid === undefined) {
      primaryFailed = true;
      primaryFailReason = "no pid returned";
      proc = null;
    } else if (sandboxed?.containerName) {
      sandboxContainers.set(proc, sandboxed.containerName);
    }
  } catch (err) {
    primaryFailed = true;
    primaryFailReason = (err as Error).message;
  }

  if (primaryFailed && attemptedSandbox) {
    // Sandboxed spawn threw or returned no pid (e.g. bind-mount not shared on
    // macOS Docker Desktop, or a docker CLI removed after the probe ran). Retry
    // ONCE on the broker-only floor before charging the restart budget (#742).
    await writeLog(
      entry,
      "host",
      `sandboxed spawn failed (${primaryFailReason}); retrying on broker-only floor`,
      "warn",
    );
    // #746: if the failure is specifically a bind-mount-unavailable condition,
    // surface a structured, actionable notice on the record so the UI can
    // present remediation guidance rather than only having a log line.
    if (classifyMountUnshared(primaryFailReason)) {
      recordIsolationNotice(entry, resolvedDir);
    }
    entry.record.restartHistory.push({
      at: nowIso(),
      reason: "sandbox-fallback",
      exitCode: null,
    });
    let fallbackFailed = false;
    let fallbackFailReason = "";
    try {
      proc = spawnPluginChild(entry, process.execPath, spawnArgs, {
        cwd: entry.record.pluginDir,
        env: spawnEnv,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
      });
      if (proc.pid === undefined) {
        fallbackFailed = true;
        fallbackFailReason = "Floor spawn also returned no pid";
        proc = null;
      }
    } catch (err) {
      fallbackFailed = true;
      fallbackFailReason = (err as Error).message;
    }
    if (fallbackFailed) {
      entry.record.status = "errored";
      entry.record.lastError = {
        code: "spawn-failed",
        message: fallbackFailReason,
      };
      entry.record.restartHistory.push({
        at: nowIso(),
        reason: "spawn-failed",
        exitCode: null,
      });
      await writeLog(entry, "host", `floor spawn also failed: ${fallbackFailReason}`, "error");
      return;
    }
  } else if (primaryFailed) {
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "spawn-failed",
      message: primaryFailReason,
    };
    entry.record.restartHistory.push({
      at: nowIso(),
      reason: "spawn-failed",
      exitCode: null,
    });
    await writeLog(entry, "host", `spawn failed: ${primaryFailReason}`, "error");
    return;
  }

  if (!proc) return;

  const child = proc;
  entry.process = child;
  entry.record.pid = child.pid ?? null;
  entry.record.status = "enabled";
  entry.record.lastError = null;
  // Listen for exit before the first await below. The child is already
  // published as running, so a crash during the RPC wiring must still reach
  // handleChildExit; an exit emitted before the listener exists is lost, and
  // the record would stay "enabled" with a dead pid and no restart scheduled.
  // An exit from a child that no longer owns the entry is ignored: a newer
  // spawn has taken the slot, and handling the old exit there would tear down
  // the new child's connection and count the exit as its crash (#1387).
  child.on("exit", (code) => {
    if (entry.process !== child) return;
    // #1501: a docker CLI that exits outside a stop (a crash, or the host's
    // own kill after an RPC init failure) may leave its container running.
    // Remove it without holding up a restart; the respawn gets a new name, so
    // it never collides with this one. A stop removes the container itself
    // and awaits it, in stopPluginProcess.
    const containerName = sandboxContainers.get(child);
    if (containerName && !stoppingChildren.has(child)) {
      void removePluginContainer(entry, containerName);
    }
    handleChildExit(entry, code);
  });
  attachStdioLogging(entry, child);

  let closed = false;
  try {
    const connection = createConnection(child);
    entry.connection = connection;
    connection.onError((error) => {
      writeLog(entry, "host", `rpc error: ${error.message}`, "warn").catch(() => {});
    });
    connection.onClose(() => {
      // The 'exit' listener above drives state transitions. This only notes
      // that the wiring below may now fail because the child went away.
      closed = true;
    });
    await registerHostHandlers(connection, entry.record, (level, text) => {
      writeLog(entry, "host", text, level).catch(() => {});
    });
    // The child exited while the handlers were wiring. handleChildExit has
    // already recorded the crash and decided restart or errored; leave its
    // state alone.
    if (entry.process !== child) return;
    // HostComponentBroker wiring (F2.1, #686). Register the broker's privileged
    // host.process.* / host.docker.* / host.ports.* / host.component.* handlers
    // ONCE on a component plugin's connection. They resolve their per-bench
    // BrokerContext through the registry above, which bench-manager populates as
    // benches provision plugin-bound components, so privileged calls accumulate
    // AuditEntry rows into the right per-bench AuditLog. Integration plugins never
    // expose the broker surface, so they keep the v1 host handlers only.
    if (isComponentPlugin(entry)) {
      const pluginId = entry.record.id;
      registerBrokerHandlers(
        connection,
        (benchId, projectId) => resolveBrokerContext(pluginId, benchId, projectId),
        {
          // Wire the real ResourceOwnershipLedger so a process the broker spawns
          // on this plugin's behalf is tracked and reaped by crash cleanup / the
          // startup sweep (#887, AC4).
          ledger,
          log: (level, text) => {
            writeLog(entry, "host", text, level).catch(() => {});
          },
        },
      );
    }
    // Agent plugins (#1026) deliberately register NOTHING here. An agent plugin
    // is spawned-and-RPC like an integration plugin: it answers
    // `translateLaunch` and returns a declarative AgentLaunchDescriptor the host
    // validates and executes. The absence of any agent-specific broker handler
    // at this seam IS the AP-NFR-001 guarantee that enabling an agent plugin
    // grants no privilege beyond the existing runtime sandbox. In particular the
    // plugin never gains a filesystem handle onto a bench workspace, so the
    // workspace writes it declares are executed core-side by the agent launch
    // executor (agent-launch-executor.ts), never by the plugin (AP-TC-014
    // S003-O02). Do not add a broker registration for `agent` here without
    // re-deriving that guarantee.
  } catch (err) {
    // A child that died mid-wiring makes the wiring throw on its closed
    // connection. That is a crash, not an RPC init failure. Either
    // handleChildExit has already handled it, or the connection's close was
    // processed before the child's 'exit' and the listener has yet to run. In
    // the second case leave the stop unintentional so the listener charges the
    // budget and schedules the restart. Kill the child anyway, in case only
    // its stdio closed and it is still running, then wait for its exit so
    // spawnPlugin never resolves "enabled" for a dead child: a restart's
    // re-provision is gated on that status. entry.process is still this child,
    // so handleChildExit has not run and the exit event is still to come.
    if (entry.process !== child) return;
    if (closed) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await exited;
      return;
    }
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "rpc-init-failed",
      message: (err as Error).message,
    };
    // The host kills this child itself, so the exit listener must not charge
    // it to the restart budget or schedule a respawn.
    entry.intentionalStop = true;
    child.kill("SIGKILL");
    return;
  }
}

function handleChildExit(entry: PluginEntry, exitCode: number | null): void {
  entry.record.pid = null;
  // An exit during a swap is the swap's own stop, or the new process failing
  // to start: neither is a crash (HR-FR-009).
  const stoppedByHost = entry.intentionalStop;
  const wasIntentional = stoppedByHost || entry.swapping;
  entry.intentionalStop = false;
  if (entry.connection) {
    try {
      entry.connection.dispose();
    } catch {
      // ignore
    }
    entry.connection = null;
  }
  entry.process = null;

  // The new process of a swap passed its start check, then exited while its
  // resources were being re-bound. That is a failure of the swap, so it is
  // recorded as one, but it stays off the crash path as the rest of the swap
  // does: no pre-restart teardown, no restart, and the ledger is kept. Closing
  // the swap gap lets a call that waits on it fail now rather than at the gap's
  // timeout.
  const rebindBenches = entry.swapRebinding;
  if (rebindBenches && !stoppedByHost) {
    entry.swapRebinding = null;
    const pluginId = entry.record.id;
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "swap-process-exited",
      message: `The new process of plugin "${pluginId}" exited (code=${exitCode}) while its bench resources were being re-bound. The bench resources it managed are still running.`,
    };
    swapState.markPluginStale(pluginId, rebindBenches);
    swapState.closeSwapGap(pluginId);
    writeLog(entry, "host", entry.record.lastError.message, "error").catch(() => {});
    return;
  }

  if (wasIntentional) {
    if (entry.record.status === "enabled") {
      entry.record.status = "disabled";
    }
    return;
  }

  if (
    entry.record.status === "disabled" ||
    entry.record.status === "incompatible" ||
    entry.record.status === "invalid"
  ) {
    return;
  }

  // Unexpected exit of a component plugin. Reap the resources it owned before we
  // do anything else (#657): this runs whether we go on to restart or to
  // error out on an exhausted budget, so a crash never leaves orphaned processes
  // or compose projects, and a restart never duplicates containers. The cleanup
  // is scoped to this plugin's ledger entries, so sibling components survive
  // (graceful degradation). It does not block the supervisor's budget/backoff
  // bookkeeping below (still fired now, not awaited here), but its promise is
  // captured on the entry so the post-restart re-provision can await it (issue
  // #885): re-provision must not bring a new container up while the teardown's
  // slow `docker stop` is still in flight, or it stops the freshly recovered
  // container.
  if (isComponentPlugin(entry) && componentPluginHooks.onComponentPluginPreRestart) {
    // Bump the epoch on each crash so an overlapping crash's restart callback can
    // tell it has been superseded (#890).
    entry.preRestartEpoch += 1;
    // Track this teardown alongside any still in flight from an overlapping crash,
    // and remove it once it settles. The restart-timer callback awaits the whole
    // set (not just the latest) before re-provisioning, so a late `docker stop` can
    // never land on a freshly recovered container (#890).
    const cleanup = invokeComponentHook(
      entry,
      "pre-restart cleanup",
      componentPluginHooks.onComponentPluginPreRestart,
    );
    entry.preRestartCleanups.add(cleanup);
    void cleanup
      .catch(() => {})
      .finally(() => {
        entry.preRestartCleanups.delete(cleanup);
      });
  }

  // Unexpected exit. Record in restart history and decide whether to restart.
  const now = Date.now();
  const event: RestartEvent = {
    at: new Date(now).toISOString(),
    reason: "unexpected-exit",
    exitCode,
  };
  entry.record.restartHistory.push(event);
  // Trim history older than the window for budget purposes.
  const cutoff = now - RESTART_WINDOW_MS;
  const recent = entry.record.restartHistory.filter((e) => Date.parse(e.at) >= cutoff);

  if (recent.length >= RESTART_BUDGET) {
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "restart-budget-exhausted",
      message: `Plugin exited ${recent.length} times within ${RESTART_WINDOW_MS / 1000}s; auto-restart disabled. Click Restart to retry.`,
    };
    writeLog(entry, "host", entry.record.lastError.message, "error").catch(() => {});
    // Surface the terminal failure at the component level (#886): drive the
    // plugin's bound components to `error` + statusDetail and notify. Fired
    // fire-and-forget so a slow handler never blocks the supervisor.
    if (isComponentPlugin(entry) && componentPluginHooks.onComponentPluginBudgetExhausted) {
      void invokeComponentHook(
        entry,
        "budget-exhaustion surface",
        componentPluginHooks.onComponentPluginBudgetExhausted,
      );
    }
    return;
  }

  const attemptIndex = Math.min(recent.length - 1, restartBackoffMs.length - 1);
  const delay = restartBackoffMs[Math.max(0, attemptIndex)];
  writeLog(
    entry,
    "host",
    `plugin exited (code=${exitCode}); restarting in ${delay}ms (attempt ${recent.length}/${RESTART_BUDGET})`,
    "warn",
  ).catch(() => {});
  entry.restartTimer = setTimeout(() => {
    entry.restartTimer = null;
    if (entry.intentionalStop || !initialized) return;
    // Capture this crash cycle's pre-restart epoch before respawning (issue
    // #890). The timer fires before this cycle's respawn, and a later crash can
    // only happen once that respawn has produced a running child, so no later
    // crash can have bumped the epoch by this point. Capturing here (not after
    // the async respawn resolves) closes the window where a crash during
    // `spawnPlugin`'s post-spawn wiring could reassign the slot before this
    // callback read the epoch, which would let an earlier cycle mistake itself
    // for the latest and re-provision alongside the true last cycle.
    const epochAtStart = entry.preRestartEpoch;
    void spawnPlugin(entry).then(async () => {
      // Auto-recovery (FR-016): once the plugin is back up, re-provision the
      // components it supervises. Only on a successful respawn; a failed spawn
      // leaves the entry errored and runs no re-provision.
      if (
        isComponentPlugin(entry) &&
        entry.record.status === "enabled" &&
        componentPluginHooks.onComponentPluginRestarted
      ) {
        // Sequence re-provision after the pre-restart teardown (#885). The
        // cleanup updates its ledger entries and completes its `docker stop` before
        // we bring any new container up, so a late one can no longer target the
        // freshly recovered container.
        //
        // Within the restart budget, overlapping crashes leave SEVERAL teardowns
        // in flight at once (#890), each stopping the containers of the same
        // deterministic compose project. They can settle in
        // any order, so awaiting only the latest is not enough: an earlier crash's
        // `docker stop` could still be running when a later one has settled, and
        // re-provisioning then would let that earlier one stop the freshly
        // recovered container. Two mechanisms cooperate so start and stop never
        // overlap on the shared project name, even across overlapping crashes:
        //
        //   1. Drain ALL in-flight teardowns: await every teardown in
        //      `preRestartCleanups` (not just the latest) until the set is empty.
        //      Loop because a later crash can add another teardown while we await;
        //      that later crash also bumps the epoch, so the guard below hands
        //      re-provision to the last cycle. Each teardown removes itself from
        //      the set when it settles (see `handleChildExit`). Best-effort per
        //      resource already, so a rejected teardown cannot block recovery
        //      (`allSettled` never rejects).
        //   2. Epoch guard (below): only the last crash cycle re-provisions, so
        //      the overlapping callbacks re-provision exactly once rather than
        //      once each. `epochAtStart` was captured before the respawn above.
        while (entry.preRestartCleanups.size > 0) {
          await Promise.allSettled([...entry.preRestartCleanups]);
        }
        // Only the latest crash cycle re-provisions (#890). An overlapping
        // earlier cycle, whose teardown was superseded within the budget, bumped
        // the epoch when its successor crashed, so it stops here. The last cycle
        // (its epoch still current after every teardown has settled) re-provisions
        // exactly once, after all in-flight teardowns have completed. This avoids
        // both the overlap and a double re-provision across the overlapping
        // callbacks.
        if (entry.preRestartEpoch !== epochAtStart) return;
        // Re-check the guard after the teardown await (#885): the ~10-15s
        // wait is a TOCTOU window in which the plugin may have exhausted its
        // restart budget (status flips to `errored`) or been intentionally
        // stopped by the user. Re-provisioning then would bring components up for
        // a plugin the supervisor has errored or the user has stopped, orphaning
        // a container with no supervisor. The initial guard above ran before the
        // await, so re-assert it here.
        if (entry.intentionalStop || entry.record.status !== "enabled") return;
        await invokeComponentHook(
          entry,
          "post-restart re-provision",
          componentPluginHooks.onComponentPluginRestarted,
        );
      }
    });
  }, delay);
  if (typeof entry.restartTimer.unref === "function") entry.restartTimer.unref();
}

/**
 * Invokes a component-plugin crash hook, swallowing and logging any rejection.
 * A hook failure must never crash the supervisor or abort the restart loop:
 * cleanup and re-provision are best-effort, and the startup sweep is the
 * backstop for anything they miss.
 */
async function invokeComponentHook(
  entry: PluginEntry,
  label: string,
  hook: (pluginId: string) => void | Promise<void>,
): Promise<void> {
  try {
    await hook(entry.record.id);
  } catch (err) {
    await writeLog(entry, "host", `${label} hook failed: ${(err as Error).message}`, "error").catch(
      () => {},
    );
  }
}

async function stopPluginProcess(entry: PluginEntry): Promise<void> {
  entry.intentionalStop = true;
  if (entry.restartTimer) {
    clearTimeout(entry.restartTimer);
    entry.restartTimer = null;
  }
  const proc = entry.process;
  if (!proc || !proc.pid) return;
  stoppingChildren.add(proc);

  // Resolve on the child's 'exit' only, never on the SIGKILL callback (#1387).
  // tree-kill calls back as soon as the signal is sent, before the exit event
  // is delivered. A caller that spawns on the same entry next (restart) would
  // then reset intentionalStop before the old exit arrived, and the exit would
  // run the crash path. This listener is added after spawnPlugin's, so by the
  // time the stop resolves handleChildExit has seen the exit as intentional.
  // The one exception is a SIGKILL that failed: no exit is coming, so the stop
  // gives up rather than hang, and the exit listener's ownership check keeps a
  // later exit of this child away from whatever owns the entry by then.
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      const pid = proc.pid;
      if (!pid) return;
      treeKill(pid, "SIGKILL", (err) => {
        if (!err) return;
        writeLog(entry, "host", `SIGKILL failed: ${err.message}`, "error").catch(() => {});
        resolve();
      });
    }, shutdownGraceMs);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    const pid = proc.pid;
    if (pid) {
      treeKill(pid, "SIGTERM", (err) => {
        if (err) {
          // best-effort; if SIGTERM failed, wait for exit anyway
          // the timer will SIGKILL as fallback
        }
      });
    }
  });

  // #1501: on the docker tier, the SIGTERM above reaches the plugin through the
  // container's init process, so a plugin without a SIGTERM handler exits at
  // once. A plugin that traps SIGTERM is SIGKILLed, but that ends the `docker
  // run` CLI only, and the container keeps running when the plugin does not
  // exit on stdin EOF. So the stop is complete only once the container is
  // removed by name. On the usual path the CLI exited because the container
  // did, and the removal finds it already gone.
  const containerName = sandboxContainers.get(proc);
  if (containerName) await removePluginContainer(entry, containerName);
}

export async function initialize(
  options: { holdUnconsented?: boolean } & PluginManagerTimings = {},
): Promise<void> {
  if (initialized) {
    throw new Error("plugin-manager already initialized");
  }
  initialized = true;
  shutdownGraceMs = options.shutdownGraceMs ?? SHUTDOWN_GRACE_MS;
  restartBackoffMs = options.restartBackoffMs ?? BACKOFF_SCHEDULE_MS;

  // PluginIsolationSandbox runtime detection (F2.3, #676 / #684). Install the
  // real host-capability probes so the OS-isolation tier actually engages at
  // runtime: a host with a reachable Docker daemon selects the docker rung and a
  // plugin declaring no network hosts is spawned under `docker run --network
  // none` (AC2). A host with no usable runtime keeps the broker-only floor. The
  // probes are exception-safe, so a failing probe degrades a rung without
  // crashing boot (NFR-005). Under NODE_ENV=test we keep the conservative floor
  // (matching the existing test-env guard above) so the unit suite never probes
  // a live Docker daemon at boot; tier-selection tests inject deterministic
  // fakes via __test.setIsolationProbes instead.
  //
  // The e2e harness (ROUBO_E2E=1) is held on the floor for the same reason: its
  // fixture plugins are local Node stub scripts launched by the direct spawn,
  // not container images. On a CI runner (or any dev box) with a reachable
  // Docker daemon the docker rung would otherwise wrap every spawn in
  // `docker run node:lts <entry>`, which cannot reach the host-side stub and
  // sends each plugin to `errored`. Container-mount wiring that would let the
  // sandbox launch a real plugin inside the container is the full-F2.3 runtime
  // work tracked under F2.1; until it lands the harness must launch stubs
  // directly. This mirrors the other ROUBO_E2E guards in this file.
  if (process.env.NODE_ENV !== "test" && process.env.ROUBO_E2E !== "1") {
    isolationProbes = defaultIsolationProbes();
  }

  // IP-WU-046: load the persisted enable-state once at boot. The migrate.run()
  // pass that ran moments earlier seeds this file; a missing file means
  // legacy install (pre-WU-046), and isPluginEnabled() preserves the prior
  // behaviour by defaulting everything to enabled.
  enableStateCache = pluginEnableState.loadEnableState();

  const discovered = new Map<string, PluginEntry>();
  // Clean break (CPHM-FR-008): bundledPluginsRoot() returns null in production
  // (the app no longer ships or discovers a bundled plugin source dir), so this
  // is a no-op unless a test / diagnostic ROUBO_BUNDLED_PLUGINS_DIR override is
  // set. First-party plugins install from the NETWORK marketplace catalog on
  // demand (the first-run SEED channel was retired, #688).
  const bundledRoot = bundledPluginsRoot();
  if (bundledRoot !== null) {
    try {
      await discoverRoot(bundledRoot, "bundled", discovered);
    } catch (err) {
      console.warn("plugin discovery (bundled) failed:", (err as Error).message);
    }
  }
  try {
    await discoverRoot(userPluginsRoot(), "user", discovered);
  } catch (err) {
    console.warn("plugin discovery (user) failed:", (err as Error).message);
  }

  for (const [id, entry] of discovered) {
    plugins.set(id, entry);
  }
  if (options.holdUnconsented === true) holdUnconsentedPlugins();

  const spawns: Promise<void>[] = [];
  for (const entry of plugins.values()) {
    if (entry.record.status !== "disabled" || !entry.record.manifest) continue;
    if (!isPluginEnabled(entry.record.id)) continue;
    spawns.push(spawnPlugin(entry));
  }
  await Promise.all(spawns);
}

/**
 * Hold, at launch, each plugin in the user plugins root that could run code
 * with no consent (HR-FR-008): a component or agent plugin with no
 * ConsentRecord. Such a plugin was copied into the root while the app was
 * closed, was installed before the install recorded consent, or is a held
 * plugin whose value a hand edit of plugins-state.json changed while the app
 * was closed. The file does not tell these apart, so each is held whatever its
 * value: written `"disabled-awaiting-consent"` when it is `"disabled"`, and
 * `"awaiting-consent"` otherwise. initialize() then does not start it, and
 * enable() and restart() refuse it until it is consented.
 *
 * initialize() runs this before it starts any plugin when it is called with
 * `holdUnconsented`, as the launch in index.ts calls it. A bundled or
 * integration plugin is never held. The e2e harness, whose fixture plugins
 * sit in the user plugins root with no ConsentRecord, launches and resets
 * without this pass. Returns the ids it held.
 */
function holdUnconsentedPlugins(): string[] {
  const held: string[] = [];
  for (const entry of plugins.values()) {
    const id = entry.record.id;
    const manifest = entry.record.manifest;
    if (entry.record.source !== "user" || !manifest) continue;
    if (!isConsentGatedKind(manifest.kind)) continue;
    if (pluginConsentState.hasConsent(id)) continue;
    const current = enableStateCache?.plugins[id];
    if (isHeldValue(current)) continue;
    enableStateCache = pluginEnableState.setPluginEnableValue(id, heldValueFor(current));
    held.push(id);
  }
  if (held.length > 0) {
    console.log(`[plugin-manager] held for consent at launch: ${held.join(", ")}`);
  }
  return held;
}

export async function shutdown(): Promise<void> {
  // Cancel any pending restart timers across all entries first so they don't
  // race the teardown by spawning into a sandbox that's about to be removed.
  for (const entry of plugins.values()) {
    entry.intentionalStop = true;
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }
  }
  const live = Array.from(plugins.values()).filter((e) => e.process !== null);
  await Promise.all(live.map(stopPluginProcess));
  for (const entry of plugins.values()) {
    if (entry.logStream) {
      const s = entry.logStream;
      entry.logStream = null;
      await new Promise<void>((resolve) => s.end(resolve));
    }
  }
  plugins.clear();
  enableStateCache = null;
  // IP-FR-014: snapshots are in-process and tied to the running plugin set; drop
  // them on shutdown so a subsequent initialize() starts from a clean cache.
  issueSnapshotCache.clearAll();
  initialized = false;
}

export function listInstalled(): PluginRecord[] {
  return Array.from(plugins.values()).map(copyRecord);
}

// A defensive copy of an entry's record, with `stale` read from the swap state
// (HR-FR-009): it is derived on each read, never stored on the record.
function copyRecord(entry: PluginEntry): PluginRecord {
  return {
    ...entry.record,
    restartHistory: [...entry.record.restartHistory],
    ...(entry.record.isolationNotices
      ? { isolationNotices: [...entry.record.isolationNotices] }
      : {}),
    stale: swapState.isPluginStale(entry.record.id),
  };
}

/**
 * The parsed manifests of every installed `component`-kind plugin. The project
 * registry reads this to validate a project's component bindings against the
 * bound plugin's `configSchema` at config-load (#884, CP-TC-005): a
 * binding to an id absent from this list is an unknown-plugin error, and a
 * binding whose `config` violates the plugin's `configSchema` is a path-keyed
 * config error. Entries without a parsed manifest (a malformed install) are
 * skipped rather than surfaced as unknown plugins.
 */
export function getComponentManifests(): PluginManifest[] {
  const manifests: PluginManifest[] = [];
  for (const entry of plugins.values()) {
    if (isComponentPlugin(entry) && entry.record.manifest) {
      manifests.push(entry.record.manifest);
    }
  }
  return manifests;
}

/**
 * The parsed manifests of every installed `agent`-kind plugin (#1026,
 * AP-FR-001). This is the agent registry's inventory: the settings UI and the
 * launch path read it to enumerate the agents a user can pick, and
 * `agent-plugin-registry.resolveAgent` gates any actual use of one behind the
 * install / compatibility / consent / availability chain. Entries without a
 * parsed manifest (a malformed install) are skipped, mirroring
 * `getComponentManifests`.
 */
export function getAgentManifests(): PluginManifest[] {
  const manifests: PluginManifest[] = [];
  for (const entry of plugins.values()) {
    if (isAgentPlugin(entry) && entry.record.manifest) {
      manifests.push(entry.record.manifest);
    }
  }
  return manifests;
}

/**
 * Fetch a single installed plugin's record, or `undefined` if unknown. Returns
 * a defensive copy so callers can't mutate the live entry. Useful for routes
 * that need to branch on `status` without walking `listInstalled()`.
 */
export function getRecord(pluginId: string): PluginRecord | undefined {
  const entry = plugins.get(pluginId);
  if (!entry) return undefined;
  return copyRecord(entry);
}

/**
 * The live JSON-RPC connection for a running plugin, or `null` when the plugin
 * is unknown or not currently running (disabled, invalid, incompatible, errored,
 * or mid-restart). Component plugins are spawned once per plugin and multiplex
 * benches via `BenchContext.benchId`, so the ComponentPluginRegistry hands this
 * single shared connection to every bench that binds to the plugin (#651,
 * architecture.md 'Components'). The supervision (discovery, semver validation,
 * spawn, the restart budget, enable-state) is the same kind-agnostic path
 * integration plugins use; nothing here is component-specific.
 */
export function getConnection(pluginId: string): JsonRpcConnection | null {
  const entry = plugins.get(pluginId);
  if (!entry) return null;
  if (!entry.process) return null;
  return entry.connection;
}

/** How long a new process must stay up after its first answer, because it can exit just after it. */
const START_SETTLE_MS = 250;

/**
 * How long a new process has for its first answer. A computer with much work starts a process
 * slowly, and a container takes longer. One that is silent for all that time counts as started,
 * because a plugin can also be slow with its own work.
 */
const START_ANSWER_LIMIT_MS = 10_000;

/** Resolves true when `proc` exits within `ms`, false when it is still up then. */
function exitsWithin(proc: ChildProcess, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      proc.off("exit", onExit);
      resolve(false);
    }, ms);
    if (typeof timer.unref === "function") timer.unref();
    proc.once("exit", onExit);
  });
}

/**
 * Whether the new process of `entry` exits at its start (IP-TC-154, IP-NFR-024). spawn()
 * returns before the entry of the plugin runs, so a crash in its first lines comes later. Time
 * alone cannot tell a slow start from a good one, so this also waits for a first answer.
 */
async function exitsAtStart(entry: PluginEntry, proc: ChildProcess): Promise<boolean> {
  const firstAnswer = entry.connection ? isAnswering(entry.connection) : Promise.resolve();
  return Promise.race([
    exitsWithin(proc, START_ANSWER_LIMIT_MS),
    firstAnswer.then(() => exitsWithin(proc, START_SETTLE_MS)),
  ]);
}

/**
 * Start a plugin, and save that it is enabled once its start holds. A call during the start
 * of an earlier one gets the result of that one.
 */
export async function enable(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  if (!entry.record.manifest) {
    throw new Error(`Plugin "${pluginId}" has no valid manifest`);
  }
  if (entry.record.status === "incompatible") {
    throw new Error(`Plugin "${pluginId}" is incompatible with this host`);
  }
  if (isAwaitingConsent(pluginId)) throw awaitingConsentError(pluginId);
  if (entry.enabling) return entry.enabling;
  if (entry.process) {
    // Already running. Record the user's intent and return; the on-disk file
    // converges with the runtime here even if it had drifted (e.g. a prior
    // crashed write).
    enableStateCache = pluginEnableState.setPluginEnabled(pluginId, true);
    return;
  }
  entry.enabling = startEnabled(entry).finally(() => {
    entry.enabling = null;
  });
  await entry.enabling;
  // Not a part of the start: a disable() can come during it, and an enable() after that one
  // must start the plugin again.
  await rebindIfSwapStale(entry);
}

async function startEnabled(entry: PluginEntry): Promise<void> {
  const pluginId = entry.record.id;
  entry.record.status = "disabled" as PluginStatus;
  entry.record.lastError = null as PluginError | null;
  await spawnPlugin(entry);

  // Synchronous spawn failures (path traversal, spawn throw, missing pid,
  // RPC init failure) leave the record in status="errored". Surface them
  // before touching plugins-state.json. The `as` casts above widen the
  // literals so TS retains the full union after the mutation that
  // spawnPlugin performs across the await boundary.
  if (entry.record.status === "errored") {
    const err = entry.record.lastError;
    throw new Error(err ? err.message : `Plugin "${pluginId}" failed to start`);
  }

  // The child may exit after spawn() resolves and before the write below. Wait for its start,
  // so that the enabled state is not kept for a process that is about to die. The restart
  // logic in handleChildExit also runs for this exit and would eventually
  // mark the record as "errored" via restart-budget, but the UI needs the
  // failure surfaced now. A child that exited while spawnPlugin was still
  // wiring it has already been through handleChildExit, which cleared
  // entry.process, so a null process here is an early exit too.
  const proc = entry.process as ChildProcess | null;
  const exitedEarly = !proc || (await exitsAtStart(entry, proc));
  if (exitedEarly) {
    // Roll the runtime back so plugins-state.json (still "disabled") and
    // the in-memory record agree. Cancel any pending restart timer that
    // handleChildExit may have scheduled and clear the restart history so
    // a later manual retry starts from a clean budget.
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }
    const lastExit = entry.record.restartHistory.at(-1);
    entry.record.restartHistory = [];
    entry.record.status = "disabled";
    entry.record.lastError = null;
    const detail =
      lastExit && lastExit.exitCode !== null
        ? `exited with code ${lastExit.exitCode}`
        : "process exited before host could connect";
    throw new Error(`Plugin "${pluginId}" failed to start: ${detail}`);
  }

  try {
    enableStateCache = pluginEnableState.setPluginEnabled(pluginId, true);
  } catch (err) {
    // Disk-write failed after a successful spawn. Roll back the spawn so
    // disk ("disabled") and runtime ("disabled") stay consistent. Preserves
    // IP-WU-046's original concern about FS-write failures.
    await stopPluginProcess(entry);
    entry.record.status = "disabled";
    throw err;
  }
}

export async function disable(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  // A plugin held for consent keeps its hold in the value it is disabled to,
  // "disabled-awaiting-consent": enable() and restart() still refuse it while
  // it has no ConsentRecord, also after a relaunch, and a later grant of
  // consent leaves it "disabled" (HR-FR-008).
  enableStateCache = isAwaitingConsent(pluginId)
    ? pluginEnableState.setPluginEnableValue(pluginId, "disabled-awaiting-consent")
    : pluginEnableState.setPluginEnabled(pluginId, false);
  // FR-004 / NFR-001 (per Spike 553, #576): disable EVICTS the persistent disk
  // snapshots. This is deliberately distinct from the in-memory
  // issue-snapshot-cache, which is kept warm on disable so the route's
  // errored/disabled stale fallback (IP-FR-014) still has something to serve. The
  // disk cache is the stale-while-revalidate warm path for a *healthy* plugin
  // and must not be served once the plugin is disabled.
  cutListQueryService.evictPlugin(pluginId);
  if (!entry.process) {
    entry.record.status = "disabled";
    return;
  }
  await stopPluginProcess(entry);
  entry.record.status = "disabled";
}

export async function restart(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  if (!entry.record.manifest) {
    throw new Error(`Plugin "${pluginId}" has no valid manifest`);
  }
  // A plugin held for consent is never running, and starts only once consented.
  if (isAwaitingConsent(pluginId)) throw awaitingConsentError(pluginId);
  // The process is new, and to stop it would end the enable() as a failed one.
  if (entry.enabling) return entry.enabling;
  if (entry.process) {
    await stopPluginProcess(entry);
  }
  // Clear the restart window per architecture decision #7.
  entry.record.restartHistory = [];
  entry.record.lastError = null;
  await spawnPlugin(entry);
  await rebindIfSwapStale(entry);
}

/**
 * Re-binds the bench resources of a plugin that a swap left stale, once
 * restart() or enable() has brought it up (HR-FR-009). The plugin's stale mark,
 * and the bench marks under it, are cleared first; the re-bind marks again each
 * bench whose resource still does not re-bind. A plugin that is not stale, or
 * not up, is left as it is.
 */
async function rebindIfSwapStale(entry: PluginEntry): Promise<void> {
  const pluginId = entry.record.id;
  if (!swapState.isPluginStale(pluginId)) return;
  if (entry.record.status !== "enabled" || !entry.process) return;
  const benches = swapBenchesOf(entry);
  swapState.clearPluginStale(pluginId);
  await rebindSwappedResources(entry, benches);
}

/**
 * The benches, by project and number, whose resources a swap of `entry` must
 * keep: asked of the host through `findBenchesUsingPlugin`. Empty for a plugin
 * that is not a component plugin, or when no host hook is registered.
 */
function swapBenchesOf(entry: PluginEntry): swapState.SwapBenchRef[] {
  if (!isComponentPlugin(entry)) return [];
  return componentPluginHooks.findBenchesUsingPlugin?.(entry.record.id) ?? [];
}

/**
 * The ids of the benches that use `pluginId`, ascending: each bench whose
 * ownership ledger entry under the plugin still records a host process or a
 * compose project (HR-FR-010), and each bench with a component of an imperative
 * plugin that runs, starts or stops. It is the single source of the removal refusal. It
 * returns bench numbers without their project, so a number here
 * can stand for a bench of more than one project; a swap names its benches by
 * project through `findBenchesUsingPlugin` instead.
 */
export function benchesUsingPlugin(pluginId: string): number[] {
  const ids = new Set(componentPluginHooks.findBenchesRunningImperativePlugin?.(pluginId));
  for (const entry of ledger.getAllEntries()) {
    if (entry.pluginId !== pluginId) continue;
    if (entry.processIds.length === 0 && entry.composeProjects.length === 0) continue;
    ids.add(entry.benchId);
  }
  return [...ids].sort((a, b) => a - b);
}

/** Why swapProcess refused a swap before it stopped anything. */
export type SwapRefusalReason =
  "invalid-manifest" | "imperative" | "kind" | "contract-version" | "component-type" | "permission";

/**
 * Thrown by swapProcess when it refuses a swap (HR-FR-009). It is thrown
 * before the old process is stopped, so the old process keeps running and the
 * bench resources stay bound to it.
 */
export class PluginSwapRefusedError extends Error {
  readonly code = "plugin-swap-refused";
  readonly pluginId: string;
  readonly reason: SwapRefusalReason;
  /** Why, without the plugin name: "its kind changed from component to agent". */
  readonly detail: string;
  /**
   * The numbers of the benches that hold the plugin's component state, for an
   * `imperative` refusal: the user stops them before the update. At least one
   * for that reason, and empty for any other.
   */
  readonly benchIds: number[];

  constructor(
    pluginId: string,
    reason: SwapRefusalReason,
    detail: string,
    benchIds: number[] = [],
  ) {
    super(`Plugin "${pluginId}" was not swapped: ${detail}`);
    this.name = "PluginSwapRefusedError";
    this.pluginId = pluginId;
    this.reason = reason;
    this.detail = detail;
    this.benchIds = benchIds;
  }
}

// Benches whose plugin is mid-update through the installer, keyed by plugin id:
// uninstallForUpdate records them, and registerInstalled re-attaches the ledger
// to the re-registered entry by starting it as a swap (HR-FR-009).
const pendingUpdates = new Map<string, swapState.SwapBenchRef[]>();

/**
 * The reason to refuse swapping `entry` to the plugin built from its directory,
 * or null when the swap keeps every binding. An imperative plugin owns its
 * resources inside the old process, so it cannot be swapped while a bench uses
 * it; a change of kind, contract version, a component config a bench uses, or a
 * permission that needs consent would break a binding the benches rely on.
 */
function swapRefusal(
  entry: PluginEntry,
  current: PluginManifest,
  built: BuiltEntry | null,
): PluginSwapRefusedError | null {
  const id = entry.record.id;
  const next = built?.manifest ?? null;
  if (!built || !next || built.entry.record.status !== "disabled") {
    const detail = built?.entry.record.lastError?.message ?? "no manifest was found";
    return new PluginSwapRefusedError(
      id,
      "invalid-manifest",
      `its new manifest is not valid: ${detail}`,
    );
  }
  if (next.id !== id) {
    return new PluginSwapRefusedError(
      id,
      "invalid-manifest",
      `its new manifest names "${next.id}"`,
    );
  }
  return bindingRefusal(entry, current, next, "swap");
}

/**
 * The reason a swap of `entry` from `current` to `next` would break a binding
 * the benches rely on, or null when it keeps every one. An imperative plugin
 * that no bench uses holds nothing in its process, so it is replaced on both
 * paths (#2156). On the installer's `update` path the confirm is itself the
 * consent step for the new manifest's permissions, so only a `swap` checks
 * consent.
 */
function bindingRefusal(
  entry: PluginEntry,
  current: PluginManifest,
  next: PluginManifest,
  path: "swap" | "update",
): PluginSwapRefusedError | null {
  const id = entry.record.id;
  // Not from `findBenchesUsingPlugin`: an imperative plugin picks its own process
  // ids (see `updateRefusal`).
  const benchIds = benchesUsingPlugin(id);
  const imperative = current.componentMode === "imperative" || next.componentMode === "imperative";
  if (imperative && benchIds.length > 0) {
    return new PluginSwapRefusedError(
      id,
      "imperative",
      path === "swap"
        ? "an imperative component plugin owns its resources in its process; restart the benches that use it instead"
        : "an imperative component plugin owns its resources in its process",
      benchIds,
    );
  }
  if (next.kind !== current.kind) {
    return new PluginSwapRefusedError(
      id,
      "kind",
      `its kind changed from ${current.kind} to ${next.kind}`,
    );
  }
  if (next.contractVersion !== current.contractVersion) {
    return new PluginSwapRefusedError(
      id,
      "contract-version",
      `its contractVersion changed from ${current.contractVersion ?? "none"} to ${next.contractVersion ?? "none"}`,
    );
  }
  if (path === "swap") {
    const consent = pluginConsentState.getConsent(id);
    const covered = new Set<string>(
      consent ? consent.acknowledgedCategories : declaredCategories(current.permissions),
    );
    const needsConsent = declaredCategories(next.permissions).filter((c) => !covered.has(c));
    if (needsConsent.length > 0) {
      return new PluginSwapRefusedError(
        id,
        "permission",
        `it declares permissions that need consent: ${needsConsent.join(", ")}`,
      );
    }
  }
  const broken = isComponentPlugin(entry)
    ? (componentPluginHooks.findBindingsBrokenBySwap?.(id, next) ?? [])
    : [];
  if (broken.length > 0) {
    return new PluginSwapRefusedError(
      id,
      "component-type",
      `its new manifest no longer accepts ${broken.join(", ")}`,
    );
  }
  return null;
}

/**
 * Starts the new process of a swap on `entry`, which the caller holds in
 * `swapping`, so an exit at start is not read as a crash and no pre-restart
 * teardown runs. When the process does not start, the plugin and `benches`
 * are marked stale and every bench resource is left running. When it starts,
 * the host re-binds the ledger through `onComponentPluginSwapped`; when the new
 * process exits during that re-bind, the plugin is errored and it and
 * `benches` are marked stale, again with every bench resource left running.
 */
async function startSwappedProcess(
  entry: PluginEntry,
  benches: swapState.SwapBenchRef[],
): Promise<void> {
  const pluginId = entry.record.id;
  await spawnPlugin(entry);
  const proc = entry.process as ChildProcess | null;
  const started =
    proc !== null &&
    entry.record.status === "enabled" &&
    !(await exitsAtStart(entry, proc)) &&
    entry.process === proc;
  if (!started) {
    const cause = entry.record.lastError?.message ?? "the process exited at start";
    entry.record.status = "errored";
    entry.record.lastError = {
      code: "swap-start-failed",
      message: `The new process of plugin "${pluginId}" did not start (${cause}). The bench resources it managed are still running.`,
    };
    swapState.markPluginStale(pluginId, benches);
    await writeLog(entry, "host", entry.record.lastError.message, "error").catch(() => {});
    return;
  }
  swapState.clearPluginStale(pluginId);
  // From here an exit of the new process is a failure of the swap, which
  // handleChildExit records (errored, stale, swap gap closed) without reaching
  // the crash path.
  entry.swapRebinding = benches;
  try {
    await rebindSwappedResources(entry, benches);
  } finally {
    entry.swapRebinding = null;
  }
  if (entry.process !== proc) {
    // The new process is gone, so the re-bind did not hold: the swap does not
    // end as a success, also for a plugin that no bench uses.
    swapState.markPluginStale(pluginId, benches);
  }
}

/**
 * Re-binds the bench resources of `entry`'s new process through the host's
 * `onComponentPluginSwapped`. When the hook throws, the plugin and `benches`
 * are marked stale; no resource is stopped.
 */
async function rebindSwappedResources(
  entry: PluginEntry,
  benches: swapState.SwapBenchRef[],
): Promise<void> {
  const pluginId = entry.record.id;
  if (isComponentPlugin(entry) && componentPluginHooks.onComponentPluginSwapped) {
    try {
      await componentPluginHooks.onComponentPluginSwapped(pluginId);
    } catch (err) {
      swapState.markPluginStale(pluginId, benches);
      await writeLog(
        entry,
        "host",
        `swap re-bind hook failed: ${(err as Error).message}`,
        "error",
      ).catch(() => {});
    }
  }
}

/**
 * Replace the running process of `pluginId` with one started from its plugin
 * directory as it is now, keeping every bench resource the plugin manages
 * (HR-FR-009). The containers stay with the Docker daemon and the host
 * processes with the server, so nothing is stopped: after the new process
 * starts, each ledger entry is re-bound to it by its deterministic handle.
 *
 * The swap never reaches the crash path: no pre-restart teardown runs and the
 * ledger is never cleared, also when the new process does not start or exits
 * during the re-bind. Those cases, and a resource that does not re-bind, mark
 * the plugin and its benches stale and leave the resources running.
 *
 * Rejects with PluginSwapRefusedError, before the stop, for an imperative
 * plugin that a bench uses or a binding-breaking manifest change. A swap of a
 * plugin that is not running only takes the new manifest. When the directory left
 * every watch root during the stop, nothing is started from it: the plugin is
 * errored, and it and its benches are stale (HR-NFR-001). Only a component plugin holds bench
 * resources, so a plugin of any other kind is stopped and started as a restart
 * does, and an exit of its new process takes the crash path with its restart
 * budget. Swaps of one plugin run one at a time.
 */
export function swapProcess(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) return Promise.reject(new Error(`Unknown plugin: ${pluginId}`));
  const run = (entry.swapChain ?? Promise.resolve()).catch(() => {}).then(() => runSwap(entry));
  entry.swapChain = run;
  return run;
}

/**
 * Whether the directory or the entry file of `entry` resolves out of every watch
 * root now, as when it became a symlink while the old process stopped (#2148). The
 * swap then starts nothing: the plugin is errored, and it and `benches` are stale.
 */
async function leftWatchRoots(
  entry: PluginEntry,
  benches: swapState.SwapBenchRef[],
): Promise<boolean> {
  const { id, pluginDir, manifest } = entry.record;
  const started = [pluginDir, path.join(pluginDir, manifest?.entry ?? "")];
  if (started.every((file) => isInsideWatchRoots(file))) return false;
  entry.record.status = "errored";
  entry.record.lastError = {
    code: "swap-start-failed",
    message: `The new process of plugin "${id}" was not started: ${DEFAULT_OUTCOME_REASONS.outside}.`,
  };
  swapState.markPluginStale(id, benches);
  return true;
}

async function runSwap(entry: PluginEntry): Promise<void> {
  const pluginId = entry.record.id;
  let built: Awaited<ReturnType<typeof buildEntryFromDir>>;
  do {
    // The swap needs a process of its own, because the directory changed. After a start that
    // failed the plugin is off, and the swap then starts nothing. An enable() can also come
    // during the read, and a bench or the directory can change during the wait for it.
    await entry.enabling?.catch(() => {});
    built = await buildEntryFromDir(entry.record.pluginDir, entry.record.source, pluginId);
  } while (entry.enabling);
  if (plugins.get(pluginId) !== entry) throw new Error(`Unknown plugin: ${pluginId}`);
  const current = entry.record.manifest;
  if (!current) throw new Error(`Plugin "${pluginId}" has no valid manifest`);

  const refusal = swapRefusal(entry, current, built);
  if (refusal || !built?.manifest) {
    const error =
      refusal ?? new PluginSwapRefusedError(pluginId, "invalid-manifest", "no manifest was found");
    await writeLog(entry, "host", error.message, "warn").catch(() => {});
    throw error;
  }

  const wasRunning = entry.process !== null;
  entry.record.manifest = built.manifest;
  entry.record.manifestPath = built.entry.record.manifestPath;
  if (!wasRunning) return;

  if (!isComponentPlugin(entry)) {
    await stopPluginProcess(entry);
    entry.record.restartHistory = [];
    entry.record.lastError = null;
    if (await leftWatchRoots(entry, [])) return;
    await spawnPlugin(entry);
    return;
  }

  const benches = swapBenchesOf(entry);
  entry.swapping = true;
  swapState.openSwapGap(pluginId);
  try {
    await stopPluginProcess(entry);
    entry.record.restartHistory = [];
    entry.record.lastError = null;
    if (await leftWatchRoots(entry, benches)) return;
    await startSwappedProcess(entry, benches);
  } finally {
    entry.swapping = false;
    swapState.closeSwapGap(pluginId);
  }
}

/**
 * Uninstall a third-party plugin: stop its host process, remove its directory
 * from disk, and drop it from the in-memory registry so it no longer appears
 * in `listInstalled()`.
 *
 * Throws when:
 *  - the plugin is unknown,
 *  - the plugin is bundled (IP-FR-016: bundled plugins are not uninstallable),
 *  - a bench uses the plugin (HR-FR-010): a PluginInUseError naming each bench
 *    from `benchesUsingPlugin`. The user clears those benches first,
 *  - any project's effective integration config still references the plugin.
 *    The user must clear or reassign each project's integration plugin
 *    before retrying, mirroring the jig-delete-when-referenced rule.
 */
export async function uninstall(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  if (entry.record.source === "bundled") {
    throw new Error(`Bundled plugins cannot be uninstalled: ${pluginId}`);
  }

  const benchIds = benchesUsingPlugin(pluginId);
  if (benchIds.length > 0) {
    throw new PluginInUseError(pluginId, benchIds);
  }

  const referencingProjects: string[] = [];
  for (const project of projectRegistry.getProjects()) {
    const active = resolveActivePlugin(project.id);
    if (active?.pluginId === pluginId) referencingProjects.push(project.id);
  }
  if (referencingProjects.length > 0) {
    throw new Error(
      `Plugin "${pluginId}" is the active integration for project(s): ${referencingProjects.join(", ")}. Clear or reassign each project's integration plugin first.`,
    );
  }

  await stopPluginProcess(entry);
  await endLog(entry);
  await rm(entry.record.pluginDir, { recursive: true, force: true });
  dropUninstalled(entry);
}

/**
 * Unregister a user plugin whose directory was removed from disk (HR-FR-007):
 * stop its process and drop it and its bookkeeping as `uninstall` does. The
 * directory is already gone, so nothing is removed from disk, and the
 * active-integration guard does not apply: the plugin cannot keep running
 * from a directory that no longer exists once its process stops.
 *
 * Throws a PluginInUseError, before anything is stopped, while a bench uses
 * the plugin (HR-FR-010): its process keeps running and the benches keep their
 * resources until the user clears them.
 */
export async function unregisterRemoved(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  if (entry.record.source === "bundled") {
    throw new Error(`Bundled plugins cannot be uninstalled: ${pluginId}`);
  }
  const benchIds = benchesUsingPlugin(pluginId);
  if (benchIds.length > 0) {
    throw new PluginInUseError(pluginId, benchIds);
  }
  await stopPluginProcess(entry);
  await endLog(entry);
  dropUninstalled(entry);
}

/**
 * Drop the entry of a user plugin that never had a valid manifest (status
 * `invalid` or `incompatible`, so no process), so its directory can be
 * registered again once it is fixed. Does nothing for any other entry.
 */
export async function forgetInvalidEntry(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry || entry.record.source !== "user" || entry.process) return;
  if (entry.record.status !== "invalid" && entry.record.status !== "incompatible") return;
  await endLog(entry);
  plugins.delete(pluginId);
}

/**
 * End the log of an entry whose folder is about to go or to change hands. A line
 * that the old process sent and that arrives after its exit is dropped: to open
 * the log for it would make the folder of the plugin again (#2004).
 */
async function endLog(entry: PluginEntry): Promise<void> {
  entry.logEnded = true;
  await Promise.allSettled([...pendingWrites]);
  if (!entry.logStream) return;
  const stream = entry.logStream;
  entry.logStream = null;
  await new Promise<void>((resolve) => stream.end(resolve));
}

/** The bookkeeping of an uninstall, once the process is stopped. */
function dropUninstalled(entry: PluginEntry): void {
  const pluginId = entry.record.id;
  plugins.delete(pluginId);
  // IP-WU-046: keep plugins-state.json in sync so a re-installed plugin id
  // doesn't carry the prior install's enable bit by accident.
  pluginEnableState.removePlugin(pluginId);
  forgetCachedEnableValue(pluginId);
  // #884 (CP-TC-096): drop the plugin's ConsentRecord so a stale consent
  // does not survive an uninstall. A re-installed id must re-acknowledge its
  // declared permissions before the component-plugin registry consent gate
  // admits it. Deliberately NOT done in uninstallForUpdate: an in-place update
  // keeps the same id and preserves consent.
  pluginConsentState.removeConsent(pluginId);
  // #966: drop the marketplace provenance row for the same reason. A
  // re-installed id is a fresh install-from choice, so a stale row must not make
  // it look like it still came from the previously chosen source. Also NOT done in
  // uninstallForUpdate: an in-place update re-stamps the row itself.
  pluginProvenanceState.removeProvenance(pluginId);
  // IP-FR-014: a re-installed plugin id is a different deployment; previously
  // cached issues should not bleed across the uninstall boundary. Note that
  // we deliberately do *not* clear the snapshot on disable(): IP-FR-014 calls
  // for serving the last-good snapshot while a plugin is `disabled`.
  issueSnapshotCache.clearSnapshot(pluginId);
  // FR-004 / NFR-001: additionally drop the persistent disk snapshots for this
  // plugin. Separate from the in-memory clearSnapshot above (which feeds the
  // errored/disabled stale fallback): the disk cache has its own lifecycle and
  // must not survive an uninstall.
  cutListQueryService.evictPlugin(pluginId);
  // A swap's stale mark belongs to this deployment of the plugin.
  swapState.clearPluginStale(pluginId);
}

/** Why an installer update was refused, and the benches that use the plugin. */
export interface UpdateRefusal {
  reason: SwapRefusalReason;
  /** Why, without the plugin name: "its kind changed from component to agent". */
  detail: string;
  /** The benches that use the plugin, from `benchesUsingPlugin`, ascending. */
  benchIds: number[];
}

/**
 * The reason to refuse an installer update of `pluginId` to `next` before its
 * old process stops, or null when the update may go ahead. The update stops the
 * old process as a swap does (HR-FR-009), so while a bench uses the plugin it
 * takes the swap's refusals: an imperative plugin, and a change of kind,
 * contract version or a component config a bench uses. A plugin no bench uses
 * has no binding to break, and updates as before.
 *
 * Whether a bench uses the plugin comes from `benchesUsingPlugin`, the source of
 * the removal refusal (HR-FR-010), and not from the swap's
 * `findBenchesUsingPlugin`: that one keeps only the handles a declarative
 * plugin's engine names, and an imperative plugin picks its own process ids.
 */
export function updateRefusal(pluginId: string, next: PluginManifest): UpdateRefusal | null {
  const entry = plugins.get(pluginId);
  const current = entry?.record.manifest;
  if (!entry || !current) return null;
  const benchIds = benchesUsingPlugin(pluginId);
  if (benchIds.length === 0) return null;
  const refusal = bindingRefusal(entry, current, next, "update");
  return refusal ? { reason: refusal.reason, detail: refusal.detail, benchIds } : null;
}

/**
 * Tear down the running plugin's in-memory state for an in-place UPDATE of the
 * same id (the marketplace update flow, #688), without deleting the
 * plugin directory and without the active-integration guard `uninstall`
 * enforces.
 *
 * The two differences from `uninstall` are deliberate and exactly what the
 * update flow needs:
 *  - **No directory removal.** The installer owns the on-disk swap: it moves the
 *    existing directory aside as a backup before calling this, so destroying it
 *    here would defeat the rollback. The caller is responsible for the backup
 *    and for either landing the new copy or restoring the old one. The old
 *    process can make the directory again for its log while it stops, and
 *    writes nothing to it once this returns.
 *  - **No active-integration guard.** Re-installing the SAME id keeps every
 *    project's integration binding valid (the binding is by id, which does not
 *    change across an update), so refusing to update an in-use integration the
 *    way `uninstall` refuses to remove one would block a primary update flow
 *    (CP-FR-020) for no benefit.
 *
 * Bookkeeping otherwise mirrors `uninstall`: stop the process, end the log,
 * drop the registry entry, and clear the enable bit and issue caches so
 * the freshly-registered copy starts clean (an updated id is a new deployment,
 * IP-FR-014). Throws when the plugin is unknown or bundled (bundled plugins are
 * not updatable in place; the installer guards this too).
 */
export async function uninstallForUpdate(pluginId: string): Promise<void> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  if (entry.record.source === "bundled") {
    throw new Error(`Bundled plugins cannot be updated in place: ${pluginId}`);
  }

  if (isComponentPlugin(entry)) {
    // The update of a component plugin keeps the benches' resources
    // (HR-FR-009): stop the old process as a swap does, so its exit never
    // reaches the crash path, and hold the swap gap open so a component start or
    // stop waits for the re-registered entry. registerInstalled re-attaches the
    // ledger to that entry. Any other kind holds no bench resources, so its
    // update stops and starts the process as before, with crash restart.
    pendingUpdates.set(pluginId, swapBenchesOf(entry));
    swapState.openSwapGap(pluginId);
    entry.swapping = true;
    try {
      await stopPluginProcess(entry);
    } finally {
      entry.swapping = false;
    }
  } else {
    await stopPluginProcess(entry);
  }

  await endLog(entry);

  plugins.delete(pluginId);
  pluginEnableState.removePlugin(pluginId);
  forgetCachedEnableValue(pluginId);
  issueSnapshotCache.clearSnapshot(pluginId);
  cutListQueryService.evictPlugin(pluginId);
}

/**
 * Add a freshly-installed plugin directory to the in-memory state and start
 * it. Called by the plugin-installer after it has moved a validated staging
 * directory into `~/.roubo/plugins/<id>/`. The caller is responsible for
 * having ruled out duplicate ids before invoking this: we throw if the id
 * is already known.
 *
 * With `inertUntilConsent` (a plugin found on disk, HR-FR-008) a component or
 * agent plugin with no ConsentRecord is registered but not started, and its
 * enable value is written `"awaiting-consent"`, or `"disabled-awaiting-consent"`
 * when the user disabled it, so neither a relaunch nor enable() or restart()
 * starts it before `startAfterConsent`. Any other plugin
 * found on disk, an integration plugin or a consented one, is started unless
 * the user disabled it. Registration never grants consent.
 */
export async function registerInstalled(
  pluginDir: string,
  options: { inertUntilConsent?: boolean } = {},
): Promise<PluginRecord> {
  const fallbackId = path.basename(pluginDir);
  const built = await buildEntryFromDir(pluginDir, "user", fallbackId);
  if (!built) {
    throw new Error(`No roubo-plugin manifest found in ${pluginDir}`);
  }
  if (plugins.has(built.idForMap)) {
    throw new Error(`Plugin "${built.idForMap}" is already registered`);
  }
  plugins.set(built.idForMap, built.entry);

  // An update of a component plugin through the installer (uninstallForUpdate,
  // then this) re-attaches the ledger to the re-registered entry: the new
  // process starts as a swap, so an exit at start is no crash, and the benches'
  // resources are re-bound to it rather than torn down (HR-FR-009). A new
  // manifest of another kind starts as a fresh plugin, and the gap still closes.
  const pendingUpdate = pendingUpdates.get(built.idForMap);
  pendingUpdates.delete(built.idForMap);
  const updateBenches = pendingUpdate && isComponentPlugin(built.entry) ? pendingUpdate : undefined;

  const id = built.idForMap;
  const fromDisk = options.inertUntilConsent === true && !updateBenches;
  const consented = fromDisk && pluginConsentState.hasConsent(id);
  const awaitingConsent =
    fromDisk &&
    built.entry.record.manifest !== null &&
    isConsentGatedKind(built.entry.record.manifest.kind) &&
    !consented;
  const current = enableStateCache?.plugins[id];
  if (awaitingConsent) {
    // A plugin the user disabled stays disabled, held as
    // "disabled-awaiting-consent": enable() refuses it until consent, and a
    // grant of consent then leaves it "disabled".
    const held = heldValueFor(current);
    if (current !== held) {
      enableStateCache = pluginEnableState.setPluginEnableValue(id, held);
    }
  } else if (fromDisk && consented) {
    // A leftover hold whose consent has since been recorded.
    liftConsentHold(id);
  }
  const inert = awaitingConsent || (fromDisk && !isPluginEnabled(id));
  if (built.entry.record.status === "disabled" && built.entry.record.manifest && !inert) {
    if (updateBenches) {
      built.entry.swapping = true;
      try {
        await startSwappedProcess(built.entry, updateBenches);
      } finally {
        built.entry.swapping = false;
      }
    } else {
      await spawnPlugin(built.entry);
    }
  }
  if (pendingUpdate) swapState.closeSwapGap(built.idForMap);

  return copyRecord(built.entry);
}

/** What a plugin directory holds, read and validated as discovery reads it. */
export interface PluginDirInspection {
  /** The manifest id, or the directory name when the manifest does not parse. */
  id: string;
  manifest: PluginManifest | null;
  /** Why the directory cannot be registered, or null when it can. */
  error: PluginError | null;
}

/**
 * Read and validate the plugin directory `pluginDir` without registering it.
 * Null when it holds no manifest file at all.
 */
export async function inspectPluginDir(pluginDir: string): Promise<PluginDirInspection | null> {
  const built = await buildEntryFromDir(pluginDir, "user", path.basename(pluginDir));
  if (!built) return null;
  const record = built.entry.record;
  return {
    id: built.idForMap,
    manifest: built.manifest,
    error: record.status === "disabled" && record.manifest ? null : record.lastError,
  };
}

/**
 * Start a registered plugin that was left inert for want of consent, once it
 * has a ConsentRecord (HR-FR-008): its `"awaiting-consent"` value turns
 * `"enabled"`, and its `"disabled-awaiting-consent"` value turns `"disabled"`,
 * so a disable made during the hold survives the grant. A plugin that is
 * running, has no valid manifest, is not consented, or that the user disabled,
 * also while it awaited consent, is not started.
 *
 * Resolves true only when this call started the plugin's process, so a caller
 * can name the plugins that a grant of consent actually started.
 */
export async function startAfterConsent(pluginId: string): Promise<boolean> {
  const entry = plugins.get(pluginId);
  if (!entry || entry.process || !entry.record.manifest) return false;
  if (entry.record.status !== "disabled") return false;
  if (!pluginConsentState.hasConsent(pluginId)) return false;
  liftConsentHold(pluginId);
  if (!isPluginEnabled(pluginId)) return false;
  await spawnPlugin(entry);
  return entry.process !== null && entry.process !== undefined;
}

/** What a reload of plugins-state.json changed in the running plugins. */
export interface EnableStateReload {
  /** Plugins the edit disabled, in registry order. Each one running was stopped. */
  disabled: string[];
  /** Plugins the edit enabled that were started. */
  enabled: string[];
}

/**
 * Apply a plugins-state.json edited outside the app (HR-FR-012): the
 * enable-state cache is read again, and each registered plugin whose value
 * changed is brought in line with it. A plugin the edit disables is stopped
 * as `disable()` stops it. A plugin the edit enables starts only as `enable()`
 * would let it: it needs a valid manifest and, for a consent-gated plugin, a
 * ConsentRecord. A consent-gated plugin with no ConsentRecord is not started,
 * and its value is written back as `"awaiting-consent"`, the hold that a
 * relaunch would also keep. A plugin held for consent that the edit sets to a
 * plain `"disabled"` keeps its hold: its value is written back as
 * `"disabled-awaiting-consent"`, as a disable in the app writes it, so
 * enable() and restart() go on refusing it until it is consented. A plugin whose
 * start fails is left stopped, with its error on its record.
 */
export async function reloadEnableState(): Promise<EnableStateReload> {
  const before = new Map<string, { enabled: boolean; held: boolean }>();
  for (const id of plugins.keys()) {
    before.set(id, { enabled: isPluginEnabled(id), held: isAwaitingConsent(id) });
  }
  enableStateCache = pluginEnableState.loadEnableState();
  const result: EnableStateReload = { disabled: [], enabled: [] };
  for (const [id, entry] of plugins) {
    const was = before.get(id)?.enabled ?? true;
    const now = isPluginEnabled(id);
    if (was && !now) {
      result.disabled.push(id);
      cutListQueryService.evictPlugin(id);
      if (entry.process) await stopPluginProcess(entry);
      entry.record.status = "disabled";
    } else if (!was && now) {
      if (entry.process || !entry.record.manifest) continue;
      if (entry.record.status !== "disabled") continue;
      // Decide from consent itself: the cache already holds the edit, so a
      // hold that the edit removed no longer shows in it.
      if (isConsentGatedKind(entry.record.manifest.kind) && !pluginConsentState.hasConsent(id)) {
        enableStateCache = pluginEnableState.setPluginEnableValue(id, "awaiting-consent");
        continue;
      }
      await spawnPlugin(entry);
      if (entry.process) result.enabled.push(id);
    } else if (
      before.get(id)?.held === true &&
      enableStateCache?.plugins[id] === "disabled" &&
      !pluginConsentState.hasConsent(id)
    ) {
      enableStateCache = pluginEnableState.setPluginEnableValue(id, "disabled-awaiting-consent");
    }
  }
  return result;
}

/**
 * One-click remediation for a bundled plugin that cannot engage OS-level docker
 * isolation because the read-only app bundle (e.g. `/Applications/Roubo.app/.../plugins/<id>`)
 * is not a Docker Desktop shared path (#758). Copies the bundled plugin
 * directory into the user plugins root (`~/.roubo/plugins/<id>/`, which is
 * already a shared path), supersedes the in-memory bundled entry, then registers
 * and starts the user copy from the shared location so the docker tier can
 * engage on a host that shares `~/.roubo/plugins/`.
 *
 * The supersede happens AFTER a successful copy but BEFORE `registerInstalled`:
 *  - copy first, so a partial-copy failure leaves the bundled entry intact and
 *    running (nothing is torn down on the error path),
 *  - supersede (drop the bundled in-memory entry) before register, so
 *    `registerInstalled`'s duplicate-id guard does not throw and exactly one
 *    visible entry remains, now `source: "user"`.
 *
 * We deliberately do NOT reuse `uninstallForUpdate()`: it throws for a bundled
 * source by design. The bundled directory on disk is left untouched (it lives in
 * the read-only app bundle); only the in-memory entry is dropped so the user
 * copy takes precedence. The bundled entry is not re-scanned back in because
 * `listInstalled()` reads solely from the in-memory `plugins` map; discovery
 * only runs at `initialize()`.
 *
 * Throws when the plugin is unknown or is not a bundled plugin (the action is
 * offered only for `source === "bundled"`).
 */
export async function reinstallIntoUserRoot(pluginId: string): Promise<PluginRecord> {
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  if (entry.record.source !== "bundled") {
    throw new Error(
      `Only bundled plugins can be reinstalled into the shared location: ${pluginId}`,
    );
  }

  const sourceDir = path.resolve(entry.record.pluginDir);
  // Regex-validate pluginId, then build the copy destination with resolveWithin
  // so the user-supplied id is laundered before it reaches the `cp` sink. The
  // route already rejects ids that fail PLUGIN_ID_RE, but validating here too
  // keeps the function safe regardless of caller and presents the
  // join-under-fixed-root barrier CodeQL's js/path-injection suite recognises
  // as a sanitizer (a crafted id like "../foo" can never escape the user root).
  assertSafeIdentifier(pluginId, PLUGIN_ID_RE, "pluginId");
  const targetDir = resolveWithin(getUserPluginsRoot(), pluginId);

  // Copy first. A failure here leaves the bundled entry intact and running, so
  // the user can retry. `recursive` copies the whole plugin tree; symlinks in
  // the bundle are dereferenced so the user copy is self-contained.
  await cp(sourceDir, targetDir, { recursive: true, dereference: true });

  // Supersede the bundled in-memory entry only after the copy succeeded: stop
  // its process, close its log stream, and drop it from the registry so the
  // duplicate-id guard in registerInstalled does not fire and only the user
  // copy remains visible.
  await stopPluginProcess(entry);
  await endLog(entry);
  plugins.delete(pluginId);

  return registerInstalled(targetDir);
}

/**
 * Record an OS-attributed blocked attempt against a plugin (AC5, #676), e.g. an
 * undeclared outbound connection blocked at the sandbox boundary. Lands in the
 * sandbox audit log with outcome "denied" and source "sandbox". Exposed so the
 * sandbox-attribution path (and tests) can record a denial; where the OS layer
 * cannot attribute a syscall to the plugin, callers log at the OS layer only
 * and skip this (CP-TC-094 S002 is conditional).
 */
export function recordSandboxDenial(args: {
  pluginId: string;
  benchId: number;
  method: string;
  params: unknown;
}): void {
  const entry: AuditEntry = {
    ts: nowIso(),
    pluginId: args.pluginId,
    benchId: args.benchId,
    method: args.method,
    params: args.params,
    outcome: "denied",
    source: "sandbox",
  };
  sandboxAuditLog.record(entry);
}

/**
 * Query the sandbox audit log (F2.3, #676), optionally filtered by plugin
 * and/or bench. Returns OS-attributed denials in chronological order so a
 * blocked out-of-band attempt is auditable even though the v2 broker AuditLog is
 * not yet runtime-wired into spawnPlugin.
 */
export function querySandboxAudit(
  filter: { pluginId?: string; benchId?: number } = {},
): AuditEntry[] {
  return sandboxAuditLog.query(filter);
}

/**
 * Inject the host's OS-isolation capability probes (NFR-005). initialize()
 * installs the real Virtualization.framework / Apple container / Docker
 * detection (defaultIsolationProbes) at boot; this setter lets tests pin
 * deterministic fakes. Passing `null` restores the conservative all-false floor
 * (not the real probes), so a test that resets keeps a live daemon out of the
 * loop and the host runs the broker-only floor until real probes are installed.
 */
export function setIsolationProbes(probes: IsolationProbes | null): void {
  isolationProbes = probes ?? {
    vzVm: () => false,
    appleContainer: () => false,
    docker: () => false,
  };
}

export async function invoke<T = unknown>(
  pluginId: string,
  method: string,
  params: unknown,
  opts?: { timeoutMs?: number },
): Promise<T> {
  let entry = plugins.get(pluginId);
  // A call that lands in a swap gap, between the stop of the old process and
  // the start of the new one, waits for the new process rather than failing
  // with plugin-not-enabled (HR-FR-009). A call on a live connection never
  // waits, so the swap's own round trips on the new process go straight
  // through.
  if ((!entry?.connection || !entry.process) && swapState.isInSwapGap(pluginId)) {
    await swapState.waitForSwapGap(pluginId);
    entry = plugins.get(pluginId);
  }
  if (!entry) {
    throw makeRpcError("unknown-plugin", `Unknown plugin: ${pluginId}`, method);
  }
  if (!entry.connection || !entry.process) {
    // The code is the same for each plugin that does not run, so the status
    // goes with it: the user repairs a plugin that has an error in another
    // way than a plugin that is turned off (#1874).
    const err = makeRpcError(
      "plugin-not-enabled",
      `Plugin "${pluginId}" is not running (status=${entry.record.status})`,
      method,
    );
    err.pluginStatus = entry.record.status;
    throw err;
  }
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const tokenSource = new CancellationTokenSource();
  let timer: NodeJS.Timeout | null = null;
  const connection = entry.connection;
  try {
    const result = await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        timer = null;
        tokenSource.cancel();
        reject(makeRpcError("timeout", `Call to ${method} timed out after ${timeoutMs}ms`, method));
      }, timeoutMs);
      connection
        .sendRequest<T>(method, params, tokenSource.token)
        .then((value) => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          resolve(value);
        })
        .catch((err: Error & { code?: unknown }) => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          // If the cause is cancellation due to our own timeout we already rejected.
          if (tokenSource.token.isCancellationRequested) return;
          // vscode-jsonrpc surfaces JSON-RPC error -32601 as a numeric `code` on
          // a ResponseError. Translate it to the string "MethodNotFound" so
          // callers (e.g. plugin-activation's setActiveConfig guard) can detect
          // plugins that don't implement an optional method.
          const code =
            typeof err.code === "number" && err.code === -32601 ? "MethodNotFound" : "rpc-error";
          reject(makeRpcError(code, err.message ?? String(err), method));
        });
    });
    return result;
  } finally {
    tokenSource.dispose();
  }
}

// Plugin IDs are validated by the manifest schema, but readLogs may be reached from HTTP
// routes that take the id from a URL parameter. Re-check structurally so path traversal is
// impossible regardless of caller assumptions, and so CodeQL can see the sanitization.
const LOG_FILE_NAMES = new Set(["current", "previous"]);

export async function readLogs(
  pluginId: string,
  file: "current" | "previous" = "current",
  lines = 500,
): Promise<LogLine[]> {
  assertSafeIdentifier(pluginId, PLUGIN_ID_RE, "pluginId");
  if (!LOG_FILE_NAMES.has(file)) {
    throw new Error(`Invalid log file: ${file}`);
  }
  const entry = plugins.get(pluginId);
  if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
  // Confine the resolved log path to the plugin's log directory. Even though pluginId is
  // regex-validated above, this containment check gives CodeQL a sanitizer it recognizes
  // for the js/path-injection rule.
  const root = path.resolve(userPluginsRoot());
  const filePath = path.resolve(root, pluginId, "logs", `${file}.log`);
  const rel = path.relative(root, filePath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Invalid log path for plugin: ${pluginId}`);
  }
  // Host loggers (denial paths in plugin-host-api.ts, stderr from
  // attachStdioLogging, RPC error handlers) add their writeLog promise to
  // `pendingWrites` synchronously but settle asynchronously. Snapshot the
  // set once and await it so this read observes every write that was
  // enqueued before readLogs was called. Snapshot once, not a while-loop:
  // under a chatty live plugin a `while (pendingWrites.size > 0)` would
  // livelock as new stderr lines kept arriving.
  if (pendingWrites.size > 0) {
    await Promise.allSettled(Array.from(pendingWrites));
  }
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const allLines = text.split("\n").filter((l) => l.length > 0);
  const tail = allLines.slice(-lines);
  return tail.map(parseLogLine);
}

function parseLogLine(raw: string): LogLine {
  // Format: <ISO ts> <source>[ [level]] <text>
  // Lines that don't match are pre-fix legacy data (or a continuation line from an entry whose
  // text contained an unescaped newline). Return ts: "" so the UI doesn't synthesise a misleading
  // "now" timestamp at read time.
  const match = raw.match(/^(\S+) (stdout|stderr|host)(?: \[(info|warn|error)\])? (.*)$/);
  if (!match) {
    return { ts: "", source: "host", text: raw };
  }
  const [, ts, source, level, text] = match;
  return {
    ts,
    source: source as LogLine["source"],
    level: (level as LogLine["level"]) ?? undefined,
    text: unescapeLogText(text),
  };
}

/**
 * IP-WU-044: cached, de-duped wrapper around the plugin's `getConnectionStatus`
 * RPC (host-API 1.1.0+, IP-FR-054/IP-FR-055). Plugins built against 1.0.0 don't
 * implement `getConnectionStatus`; the host catches the `MethodNotFound` and
 * falls back to invoking `validateConfig`, inferring `connected` vs
 * `auth-problem` from the result (IP-TC-113).
 *
 * Results are cached for 30 seconds per `pluginId`; concurrent calls within
 * the in-flight window share a single RPC invocation. Callers resolve the
 * plugin-wide config (same shape as `setActiveConfig`) and pass it in, which
 * keeps this layer free of the project-registry / overrides plumbing.
 */
export async function getConnectionStatus(
  pluginId: string,
  config: Record<string, unknown>,
  options: { force?: boolean; trigger?: string } = {},
): Promise<ConnectionStatus> {
  if (!options.force) {
    const cached = connectionStatusCache.get(pluginId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  // Always consult the in-flight map, even when `force` is set: this is what
  // gives the IP-WU-050 opportunistic re-check its per-plugin dedup. Two
  // concurrent forced calls share one RPC; a forced call piggy-backs on an
  // in-flight non-forced call (and vice versa).
  const inFlight = inFlightConnectionStatusRequests.get(pluginId);
  if (inFlight) return inFlight;

  // Snapshot the previously-cached state (if any) before issuing the RPC so
  // the state-transition journal can compare against it once the new value
  // arrives. `null` means we have never observed a value for this plugin.
  const previousState: ConnectionState | null =
    connectionStatusCache.get(pluginId)?.value.state ?? null;
  const trigger = options.trigger ?? "opportunistic-recheck";

  const promise = fetchConnectionStatus(pluginId, config)
    .then((value) => {
      connectionStatusCache.set(pluginId, {
        value,
        expiresAt: Date.now() + CONNECTION_STATUS_TTL_MS,
      });
      if (previousState !== value.state) {
        recordConnectionStateTransition(pluginId, previousState, value.state, trigger);
      }
      return value;
    })
    .finally(() => {
      inFlightConnectionStatusRequests.delete(pluginId);
    });

  inFlightConnectionStatusRequests.set(pluginId, promise);
  return promise;
}

function recordConnectionStateTransition(
  pluginId: string,
  previousState: ConnectionState | null,
  newState: ConnectionState,
  trigger: string,
): void {
  const entry: ConnectionStateLogEntry = {
    event: CONNECTION_STATE_CHANGED_EVENT,
    pluginId,
    previousState,
    newState,
    trigger,
    at: nowIso(),
  };
  // IP-NFR-023: durable host-side structured log. Single JSON line on stdout via
  // the existing log destination. The payload intentionally carries only
  // pluginId + states + trigger + ISO timestamp; no detail / credentials / PII.
  console.info(JSON.stringify(entry));
  if (process.env.ROUBO_E2E === "1") {
    e2eConnectionStateLogTap.push(entry);
    if (e2eConnectionStateLogTap.length > E2E_CONNECTION_STATE_LOG_TAP_MAX) {
      e2eConnectionStateLogTap.splice(
        0,
        e2eConnectionStateLogTap.length - E2E_CONNECTION_STATE_LOG_TAP_MAX,
      );
    }
  }
}

/**
 * Drop the cached `getConnectionStatus` value for a single plugin. Call this
 * the moment the host changes credentials for a plugin (e.g. after the
 * github-com OAuth exchange writes a new token to the keyring) so the next
 * UI poll skips the 30-second cache and re-probes under the new credential.
 */
export function invalidateConnectionStatus(pluginId: string): void {
  connectionStatusCache.delete(pluginId);
  inFlightConnectionStatusRequests.delete(pluginId);
}

async function fetchConnectionStatus(
  pluginId: string,
  config: Record<string, unknown>,
): Promise<ConnectionStatus> {
  // Push the plugin-wide config (e.g. a GHE instance URL) before probing so a
  // stateful plugin can answer getConnectionStatus on a cold process. Without
  // this, a plugin that implements getConnectionStatus (host-API >= 1.1.0)
  // never reaches the MethodNotFound -> validateConfig fallback below, so its
  // active config stays unset and it reports "No active configuration". Gated
  // on a non-empty `instance` so plugins with a fixed API host (github.com)
  // are not needlessly cache-reset on every poll. Best-effort: plugins without
  // plugin-wide config don't implement setActiveConfig (MethodNotFound).
  if (typeof config.instance === "string" && config.instance.length > 0) {
    try {
      await connectionStatusInvoker(
        pluginId,
        "setActiveConfig",
        { config },
        {
          timeoutMs: CONNECTION_STATUS_RPC_TIMEOUT_MS,
        },
      );
    } catch (err) {
      if (!isMethodNotFound(err)) {
        return {
          state: "errored",
          detail: errorMessage(err),
          checkedAt: nowIso(),
        };
      }
    }
  }

  try {
    return await connectionStatusInvoker<ConnectionStatus>(
      pluginId,
      "getConnectionStatus",
      undefined,
      { timeoutMs: CONNECTION_STATUS_RPC_TIMEOUT_MS },
    );
  } catch (err) {
    if (!isMethodNotFound(err)) {
      return {
        state: "errored",
        detail: errorMessage(err),
        checkedAt: nowIso(),
      };
    }
    return await connectionStatusViaValidateConfig(pluginId, config);
  }
}

async function connectionStatusViaValidateConfig(
  pluginId: string,
  config: Record<string, unknown>,
): Promise<ConnectionStatus> {
  let result: ValidateConfigResult;
  try {
    result = await connectionStatusInvoker<ValidateConfigResult>(
      pluginId,
      "validateConfig",
      { config },
      { timeoutMs: CONNECTION_STATUS_RPC_TIMEOUT_MS },
    );
  } catch (err) {
    if (isMethodNotFound(err)) {
      // No plugin-wide config to validate (e.g. github.com with a fixed
      // API host). The spec treats this as healthy in the fallback path.
      return { state: "connected", checkedAt: nowIso() };
    }
    return {
      state: "errored",
      detail: errorMessage(err),
      checkedAt: nowIso(),
    };
  }

  if (result.ok) {
    return { state: "connected", checkedAt: nowIso() };
  }
  return {
    state: "auth-problem",
    detail: result.errors?.[0]?.message,
    checkedAt: nowIso(),
  };
}

function isMethodNotFound(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && code === "MethodNotFound";
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (typeof err === "object" && err !== null) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return String(err);
}

function makeRpcError(code: string, message: string, methodName?: string): Error & PluginError {
  const err = new Error(message) as Error & PluginError;
  err.code = code;
  err.message = message;
  if (methodName) err.methodName = methodName;
  return err;
}

// Test-only helpers: exported so tests can reset state and tune internals.
export const __test = {
  reset(): void {
    plugins.clear();
    initialized = false;
    enableStateCache = null;
    connectionStatusCache.clear();
    inFlightConnectionStatusRequests.clear();
    connectionStatusInvoker = (pluginId, method, params, opts) =>
      invoke(pluginId, method, params, opts);
    LOG_ROTATION_BYTES = 5 * 1024 * 1024;
    shutdownGraceMs = SHUTDOWN_GRACE_MS;
    restartBackoffMs = BACKOFF_SCHEDULE_MS;
    e2eScenario = null;
    e2eNow = null;
    e2eConnectionStateLogTap.length = 0;
    setIsolationProbes(null);
    knownUnsharedDockerPathFn = null;
    sandboxAuditLog.clear();
    brokerContexts.clear();
    mountUnsharedNoticed.clear();
    hostApiVersionOverride = null;
    pendingUpdates.clear();
    swapState.resetForTests();
  },
  // #1269: simulate a host below a manifest's declared `roubo` floor, so the
  // version-named refusal is asserted by a fixture test rather than resting on
  // release order. Only the discovery-time range gate reads it. Null restores
  // HOST_API_VERSION; `reset()` also clears it.
  setHostApiVersion(version: string | null): void {
    hostApiVersionOverride = version;
  },
  incompatibleRangeMessage(declared: string | undefined, hostVersion?: string): string | null {
    return incompatibleRangeMessage(declared, hostVersion);
  },
  // #686 / #687 / #1499: the per-call resolver the broker handlers read, exposed
  // so tests can assert which bench context a multiplexed connection resolves the
  // named benchId (and projectId) to.
  resolveBrokerContext(
    pluginId: string,
    benchId: number,
    projectId?: string,
  ): BrokerContext | null {
    return resolveBrokerContext(pluginId, benchId, projectId);
  },
  setIsolationProbes(probes: IsolationProbes | null): void {
    setIsolationProbes(probes);
  },
  // #749: override the isKnownUnsharedDockerPath predicate so tests can exercise
  // the pre-check + tier-downgrade path without needing a real /Applications dir.
  // Pass null to restore the production predicate.
  setKnownUnsharedDockerPathFn(
    fn: ((platform: NodeJS.Platform, resolvedDir: string) => boolean) | null,
  ): void {
    knownUnsharedDockerPathFn = fn;
  },
  resolveIsolationTier(): Promise<IsolationTier> {
    return resolveIsolationTier();
  },
  // #746: the pure predicate behind the proactive docker-mount-unshared
  // pre-check, exposed so tests can exercise the known-unshared-path logic
  // without a real `/Applications` plugin dir or a live Docker daemon.
  isKnownUnsharedDockerPath(platform: NodeJS.Platform, resolvedDir: string): boolean {
    return isKnownUnsharedDockerPath(platform, resolvedDir);
  },
  setE2EConfig(config: { scenario: string | null; now: string | null }): void {
    e2eScenario = config.scenario;
    e2eNow = config.now;
  },
  getE2EConfig(): { scenario: string | null; now: string | null } {
    return { scenario: e2eScenario, now: e2eNow };
  },
  // #990 (CPHMTP-TC-011): re-derive every live record's marketplace
  // provenance (sourceId / sourceUrl / unverified / orphaned) from the on-disk
  // ledger, WITHOUT respawning the plugin processes. A PluginRecord's provenance
  // is baked on at build time (makeRecord -> marketplaceProvenanceFields), so a
  // row written or orphan-stamped in plugins-provenance.json AFTER initialize()
  // only reaches the record on the next rebuild, which in production is a
  // relaunch (see the "stamps orphaned from the ledger row when the source was
  // removed" unit test, which sets the ledger then re-initialize()s). The
  // marketplace-removal e2e drives that rebuild explicitly through this
  // ROUBO_E2E-only seam so the orphaned aftermath is observable in-session the
  // way it becomes visible after a relaunch. Each record's four provenance keys
  // are stripped then re-applied so a field that left the ledger goes genuinely
  // absent (the "absent means not orphaned / first-party-eligible" contract).
  refreshProvenanceFromLedger(): void {
    for (const entry of plugins.values()) {
      const base = { ...entry.record };
      delete base.sourceId;
      delete base.sourceUrl;
      delete base.unverified;
      delete base.orphaned;
      entry.record = { ...base, ...marketplaceProvenanceFields(entry.record.id) };
    }
  },
  resetConnectionStatusCache(): void {
    connectionStatusCache.clear();
    inFlightConnectionStatusRequests.clear();
  },
  // IP-TC-153 e2e tap accessors. The tap is only populated when ROUBO_E2E=1
  // (see `recordConnectionStateTransition`); in production both helpers return
  // an empty buffer. These exist so the Playwright harness can poll a
  // deterministic surface without scraping the running server's stdout.
  resetE2EConnectionStateLogTap(): void {
    e2eConnectionStateLogTap.length = 0;
  },
  getE2EConnectionStateLogTap(): ConnectionStateLogEntry[] {
    return e2eConnectionStateLogTap.slice();
  },
  setConnectionStatusInvoker(fn: ConnectionStatusInvoker | null): void {
    connectionStatusInvoker =
      fn ?? ((pluginId, method, params, opts) => invoke(pluginId, method, params, opts));
  },
  setEnableStateCache(state: PluginEnableState | null): void {
    enableStateCache = state;
  },
  getEnableStateCache(): PluginEnableState | null {
    return enableStateCache;
  },
  setLogRotationBytes(bytes: number): void {
    LOG_ROTATION_BYTES = bytes;
  },
  getEntry(pluginId: string): PluginEntry | undefined {
    return plugins.get(pluginId);
  },
  // IP-TC-163 (#272): SIGKILL the live child of `pluginId` so the supervisor sees
  // a genuine `unexpected-exit` and runs the full restart-budget path in
  // `handleChildExit`. Gated by ROUBO_E2E so production builds can't trigger
  // it. We intentionally do not flip `intentionalStop`: the goal is to
  // exercise the real auto-restart loop, not the clean-shutdown path.
  crashRunningPlugin(pluginId: string): { pid: number } {
    if (process.env.ROUBO_E2E !== "1") {
      throw new Error("crashRunningPlugin requires ROUBO_E2E=1");
    }
    const entry = plugins.get(pluginId);
    if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
    const pid = entry.process?.pid;
    if (!pid) {
      throw new Error(`Plugin "${pluginId}" is not running (status=${entry.record.status})`);
    }
    process.kill(pid, "SIGKILL");
    return { pid };
  },
  async appendLog(
    pluginId: string,
    source: "stdout" | "stderr" | "host",
    text: string,
  ): Promise<void> {
    const entry = plugins.get(pluginId);
    if (!entry) throw new Error(`Unknown plugin: ${pluginId}`);
    await writeLog(entry, source, text);
  },
  // Resolves after every currently-pending writeLog has settled. Tests call this in afterEach
  // before clearing ROUBO_USER_PLUGINS_DIR to keep async writes from racing the cleanup.
  async flushLogs(): Promise<void> {
    while (pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(pendingWrites));
    }
  },
  logRecordRegex: LOG_RECORD_RE,
  escapeLogText,
  unescapeLogText,
  bundledRoot: bundledPluginsRoot,
  userRoot: userPluginsRoot,
};
