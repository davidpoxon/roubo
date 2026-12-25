import fs from "node:fs";
import path from "node:path";
import {
  ProvisionDescriptorSchema,
  SUPPORTED_PROVISION_SCHEMA_VERSION,
  type ProvisionDescriptor,
  type DockerProvisionDescriptor,
  type ProcessProvisionDescriptor,
  type OneshotProvisionDescriptor,
} from "@roubo/shared/provision-descriptor-schema";
import type { ComponentLogLine, ComponentPhase, ComponentStatus } from "@roubo/shared";
import { resolveSpawn, shellHintForCommand } from "./exec.js";
import * as processManager from "./process-manager.js";
import * as dockerService from "./docker.js";
import * as ledger from "./resource-ownership-ledger.js";
import { pluginProcessId } from "../lib/plugin-process-id.js";

/**
 * The generic host-side LifecycleEngine (T1.5, #650).
 *
 * A component plugin's `translate(config)` emits a typed ProvisionDescriptor;
 * this engine is the declarative execution path that validates the descriptor's
 * schemaVersion, records ownership, and drives the docker / process / oneshot
 * phase sequence to completion. It pushes ComponentStatus (never polled,
 * NFR-002) and introduces the `completed` terminal state for a successful
 * one-shot (FR-014 / FR-022).
 *
 * Per spike #633 (SPK-3, architecture.md "Open questions"), the engine
 * sequences the fine-grained host operations (composeUp -> waitForHealthy ->
 * composeRunInit -> migration; startProcess / runProcess) coarsely IN-HOST to
 * stay within the NFR-002 budget. It does not call the broker over RPC to
 * itself; the broker remains the RPC surface only for the imperative escape
 * hatch. Host services are injected (mirroring the broker's
 * ProcessManagerLike / DockerLike dependency-injection style) so the engine is
 * unit-testable without real docker or real processes.
 *
 * Out of scope here (covered elsewhere): removing the bench-manager type
 * dispatch (F1.11) and crash cleanup / recovery (F1.12). The engine is added
 * ALONGSIDE the existing path; SSE wiring of the reportStatus sink is the
 * caller's concern, keeping the engine pure.
 */

/** The subset of process-manager the engine drives. Mirrors the broker's Pick. */
export type ProcessManagerLike = Pick<
  typeof processManager,
  "startProcess" | "runProcess" | "getProcessLogLines"
>;

/** The subset of the docker facade the engine drives. Mirrors the broker's Pick. */
export type DockerLike = Pick<
  typeof dockerService,
  | "readComposeProjectState"
  | "isStartingContainers"
  | "composeUp"
  | "waitForHealthy"
  | "composeRunInit"
  | "getContainerId"
  | "getContainerStatusById"
  | "getComposeProjectName"
>;

/** The subset of the ResourceOwnershipLedger the engine writes to (FR-015). */
export type LedgerLike = Pick<
  typeof ledger,
  | "recordProcess"
  | "recordComposeProject"
  | "stopComposeProject"
  | "stopComposeProjectForAll"
  | "removeComposeProject"
  | "getEntry"
  | "isComposeProjectUpForAnother"
>;

export interface LifecycleEngineDeps {
  processManager?: ProcessManagerLike;
  docker?: DockerLike;
  ledger?: LedgerLike;
}

/**
 * Per-bench-component execution context the engine needs. Ports are pre-resolved
 * host-side; `reportStatus` is the push sink (the caller wires it to SSE).
 */
export interface LifecycleContext {
  /** The owning plugin id, part of the ledger key (FR-015). */
  pluginId: string;
  /**
   * The project id, used to derive the compose project name and part of the
   * ledger key, since bench ids restart at 1 in each project (#1499).
   */
  projectId: string;
  /** The bench number within the project, part of the ledger key (FR-015). */
  benchId: number;
  /** The component this descriptor provisions. */
  componentName: string;
  /** The bench workspace directory; the cwd for compose / process operations. */
  workspacePath: string;
  /** Host-allocated ports for this bench, keyed by component name. */
  ports: Record<string, number>;
  /** Push sink for ComponentStatus updates (never polled, NFR-002). */
  reportStatus: (status: ComponentStatus) => void;
  /**
   * Push sink for structured log lines (#886). The engine forwards the
   * compose / init / migration output it drives here so a plugin-backed docker
   * component surfaces logs at GET .../components/:name/logs, even though a
   * declarative database plugin never calls host.component.reportLog itself (the
   * host owns that execution). Optional so the engine stays pure and unit tests
   * that only assert status can omit it.
   */
  reportLog?: (componentName: string, line: ComponentLogLine) => void;
  /**
   * Whether the component's one-time `setup` has already run on this bench.
   * Lets a Stop -> Start cycle skip re-running setup (FR-007 parity). When
   * undefined, setup runs if the descriptor declares it.
   */
  setupComplete?: boolean;
  /**
   * Aborted when the start is called off. What runs then is stopped, and a setup
   * that is stopped can end with the exit code 0, so the engine starts no further
   * phase (#2030).
   */
  signal?: AbortSignal;
}

/** The connection string resolved for a docker component, when one is templated. */
export interface LifecycleResult {
  status: ComponentStatus["status"];
  connection?: string;
}

const DEFAULT_PORT_ENV_VAR = "HOST_PORT";
const MIGRATION_TIMEOUT_MS = 300_000;
const INIT_TIMEOUT_MS = 120_000;
/**
 * Ceiling on how much captured output a `url.fromOutput` pattern is run over
 * (#1207). The pattern comes from a plugin, so it is untrusted with respect to
 * backtracking cost; matching only the tail bounds the work a pathological
 * pattern can do, and a URL a command prints is at the end of its output in
 * practice.
 */
const URL_OUTPUT_SCAN_CHARS = 64_000;

/**
 * Validate and execute one ProvisionDescriptor end-to-end. Resolves with the
 * terminal status (and the connection string for a docker component). The
 * descriptor is validated FIRST: a schemaVersion (or any shape) mismatch is
 * rejected before any host-service call or ledger write, and the component is
 * driven to `error` with a clear message (AC4).
 */
export async function runDescriptor(
  rawDescriptor: unknown,
  ctx: LifecycleContext,
  deps: LifecycleEngineDeps = {},
): Promise<LifecycleResult> {
  const pm = deps.processManager ?? processManager;
  const docker = deps.docker ?? dockerService;
  const led = deps.ledger ?? ledger;

  // --- Validation gate (AC4): reject before any host call or ledger write. ---
  const parsed = ProvisionDescriptorSchema.safeParse(rawDescriptor);
  if (!parsed.success) {
    const message = describeValidationFailure(rawDescriptor, parsed.error);
    return pushError(ctx, message);
  }

  const descriptor = parsed.data;
  try {
    switch (descriptor.kind) {
      case "docker":
        return await runDocker(descriptor, ctx, pm, docker, led);
      case "process":
        return await runProcess(descriptor, ctx, pm, led);
      case "oneshot":
        return await runOneshot(descriptor, ctx, pm, led);
    }
  } catch (err) {
    return pushError(ctx, err instanceof Error ? err.message : String(err));
  }
}

// --- shell-aware spawn helper (#1218) ----------------------------------------

/**
 * Runs a spawn and, when it fails in ARGV mode on a command that carries shell
 * syntax, rethrows with the metacharacter named and `shell` suggested (#1218).
 *
 * Without this, `command: nvm use && npm run dev` dies with `spawn nvm ENOENT`,
 * which names the wrong thing: the binary is missing because there is no shell
 * to define it, not because the command is misspelled. In shell mode, and on a
 * command holding no shell syntax, the original error passes through untouched.
 */
async function withShellHint<T>(
  command: string,
  shell: boolean | string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (shell !== undefined && shell !== false) throw err;
    const hint = shellHintForCommand(command);
    if (!hint) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${message}. ${hint}`, { cause: err });
  }
}

// --- docker phase machine (AC1) --------------------------------------------

async function runDocker(
  descriptor: DockerProvisionDescriptor,
  ctx: LifecycleContext,
  pm: ProcessManagerLike,
  docker: DockerLike,
  led: LedgerLike,
): Promise<LifecycleResult> {
  const phases: ComponentPhase[] = makeDockerPhases(descriptor);
  const projectName = docker.getComposeProjectName(ctx.projectId, ctx.benchId);

  // Resolve the allocated port into the compose env under portEnvVar, layered
  // over the component-level `env`. This mirrors the built-in database path,
  // which folds `componentConfig.env` into the compose `portOverrides` with the
  // port override applied last (see bench-manager `startDockerComponent`), so a
  // plugin-backed database reaches env parity (AC1 / CP-FR-004 / CP-FR-007).
  const port = ctx.ports[ctx.componentName];
  const portOverrides: Record<string, string> = { ...(descriptor.env ?? {}) };
  if (typeof port === "number") {
    portOverrides[descriptor.portEnvVar ?? DEFAULT_PORT_ENV_VAR] = String(port);
  }

  // External container assignment (AC3): when the descriptor names an already
  // running container, skip compose entirely (the user owns its lifecycle) and
  // only verify it is running, mirroring the built-in assigned-container path.
  if (descriptor.assignedContainerId) {
    startPhase(ctx, phases, "Starting container");
    const status = await docker.getContainerStatusById(descriptor.assignedContainerId);
    if (status !== "running") {
      throw new Error(`Assigned container '${descriptor.assignedContainerId}' is not running`);
    }
    const connection =
      descriptor.connection && typeof port === "number"
        ? resolveConnectionTemplate(descriptor.connection.template, ctx.componentName, port)
        : descriptor.connection?.template;
    // No command runs on this branch (the user owns the container), so only a
    // `url.template` can resolve here; a `url.fromOutput` has no output to match
    // against and simply reports nothing (#1207).
    const url = resolveDescriptorUrl(descriptor.url, ctx.componentName, port);
    completePhases(phases);
    // Surface the externally-assigned container id on the running status so the
    // integrated ComponentStatus reports it while the container is up
    // (#892), mirroring the pid the process path
    // attaches. The user owns this container's lifecycle; the id is theirs.
    push(ctx, "running", phases, undefined, {
      containerId: descriptor.assignedContainerId,
      ...urlExtra(url),
    });
    return { status: "running", connection };
  }

  // Accumulate the compose / init output a `url.fromOutput` pattern is matched
  // against (#1207). Both commands have completed and handed back their captured
  // stdout+stderr by the time the terminal `running` push is built.
  const capturedOutput: string[] = [];

  startPhase(ctx, phases, "Starting container");
  // `up` creates the network, the volumes and the container before it starts the
  // container, so the ledger gets the project first (AC5, #2059). Without Docker, `up`
  // creates nothing, and then a Clear must not need Docker (#2052).
  const isDockerOn = (await docker.readComposeProjectState(projectName)) !== undefined;
  assertNotCalledOff(ctx);
  const own = [ctx.pluginId, ctx.projectId, ctx.benchId] as const;
  const wasUp = led.getEntry(...own)?.composeProjects.includes(projectName);
  if (isDockerOn) led.recordComposeProject(...own, projectName);
  const up = await docker.composeUp({
    composeFile: descriptor.composeFile,
    service: descriptor.service,
    projectName,
    portOverrides,
    cwd: ctx.workspacePath,
  });
  // Forward compose output into the component log store (AC1, #886) before the
  // success gate, so a failed compose surfaces its diagnostic output too.
  forwardOutput(ctx, up.stdout, up.stderr);
  capturedOutput.push(up.stdout ?? "", up.stderr ?? "");
  if (!up.success) {
    const wasStarting = docker.isStartingContainers(projectName);
    const state = await docker.readComposeProjectState(projectName);
    // A start that is called off leaves the ledger to the Clear.
    assertNotCalledOff(ctx);
    if (state && !isDockerOn) led.recordComposeProject(...own, projectName);
    if (state === "up" || wasStarting || docker.isStartingContainers(projectName)) {
      // When it is a component of another plugin that is up, this plugin has none.
      if (!wasUp && led.isComposeProjectUpForAnother(ctx.pluginId, projectName)) {
        led.stopComposeProject(...own, projectName);
      }
    } else if (state === "stopped") {
      led.stopComposeProjectForAll(projectName);
    } else if (state === "none") {
      led.removeComposeProject(projectName);
    }
    throw new Error(up.error ?? "composeUp failed");
  }
  led.recordComposeProject(...own, projectName);

  startPhase(ctx, phases, "Waiting for healthy");
  const healthy = await docker.waitForHealthy(projectName, descriptor.service);
  if (!healthy) {
    throw new Error(`Container '${descriptor.service}' did not become healthy within timeout`);
  }

  if (descriptor.initService) {
    startPhase(ctx, phases, "Running init component");
    const init = await docker.composeRunInit({
      composeFile: descriptor.composeFile,
      initService: descriptor.initService,
      projectName,
      portOverrides,
      cwd: ctx.workspacePath,
      timeoutMs: INIT_TIMEOUT_MS,
    });
    forwardOutput(ctx, init.stdout, init.stderr);
    capturedOutput.push(init.stdout ?? "", init.stderr ?? "");
    if (!init.success) {
      throw new Error(init.error ?? "init service failed");
    }
  }

  if (descriptor.migration) {
    startPhase(ctx, phases, "Running migrations");
    // `args` are extra arguments appended to the migration command. In argv
    // mode they extend the parsed argv; in shell mode there is no argv to
    // extend (the whole command is one `-c` script), so they extend the command
    // line the shell interprets instead (#1218).
    const extraArgs = descriptor.migration.args ?? [];
    const shell = descriptor.migration.shell;
    const useShell = shell !== undefined && shell !== false;
    const migrationCommand = useShell
      ? [descriptor.migration.command, ...extraArgs].join(" ")
      : descriptor.migration.command;
    const { file, args } = resolveSpawn(migrationCommand, shell);
    if (!file) {
      throw new Error("migration command is empty");
    }
    const migrationArgs = useShell ? args : [...args, ...extraArgs];
    const migrationId = pluginProcessId(ctx, ctx.componentName, "migration");
    // Record before spawning (AC5): a host crash mid-migration (up to
    // MIGRATION_TIMEOUT_MS) must leave a ledger entry the orphan sweep can reap.
    led.recordProcess(ctx.pluginId, ctx.projectId, ctx.benchId, migrationId);
    const { exitCode } = await withShellHint(migrationCommand, shell, () =>
      pm.runProcess(
        migrationId,
        file,
        migrationArgs,
        portOverrides,
        ctx.workspacePath,
        MIGRATION_TIMEOUT_MS,
      ),
    );
    // runProcess buffered the migration output under `migrationId`, which the
    // logs route never reads (it keys on the component id). Forward it into the
    // component log store so migration output surfaces too (AC1, #886). Only read
    // the buffered lines back when a log sink is wired: forwardLines is a no-op
    // without ctx.reportLog, so fetching them otherwise is discarded work (and
    // lets a pure-status unit test omit getProcessLogLines from its mock).
    if (ctx.reportLog) {
      forwardLines(ctx, pm.getProcessLogLines(migrationId));
    }
    if (exitCode !== 0) {
      throw new Error(`migration failed with exit code ${exitCode}`);
    }
  }

  const connection =
    descriptor.connection && typeof port === "number"
      ? resolveConnectionTemplate(descriptor.connection.template, ctx.componentName, port)
      : descriptor.connection?.template;

  // Resolve the compose service's container id from the same seam the broker
  // uses after composeUp (docker.getContainerId), and attach it to the running
  // status so the integrated ComponentStatus reports it while the container is
  // up (#892), mirroring the pid the process path
  // attaches. composeUp itself does not return the id, so this is a cheap
  // post-success resolution; a null id (no matching container) simply omits it.
  const containerId = await docker.getContainerId(projectName, descriptor.service);

  const url = resolveDescriptorUrl(
    descriptor.url,
    ctx.componentName,
    port,
    capturedOutput.join("\n"),
  );

  completePhases(phases);
  push(ctx, "running", phases, undefined, {
    ...(containerId ? { containerId } : {}),
    ...urlExtra(url),
  });
  return { status: "running", connection };
}

// --- process phase machine (AC2) -------------------------------------------

async function runProcess(
  descriptor: ProcessProvisionDescriptor,
  ctx: LifecycleContext,
  pm: ProcessManagerLike,
  led: LedgerLike,
): Promise<LifecycleResult> {
  const cwd = descriptor.cwd ? path.resolve(ctx.workspacePath, descriptor.cwd) : ctx.workspacePath;
  // envFile is the engine's concern (architecture.md "Data model"): read and
  // merge it into env, with the descriptor's explicit env winning on conflict.
  const env = mergeEnv(descriptor.env, descriptor.envFile, ctx.workspacePath);

  const phases: ComponentPhase[] = [];
  const needsSetup = !!descriptor.setup && ctx.setupComplete !== true;
  if (needsSetup) {
    phases.push({ label: "Installing dependencies", status: "pending" });
  }
  phases.push({ label: "Starting process", status: "pending" });

  // Optional one-time setup, skipped on a Stop -> Start cycle (FR-007 parity).
  if (needsSetup) {
    startPhase(ctx, phases, "Installing dependencies");
    const setupCommand = descriptor.setup as string;
    const { file, args } = resolveSpawn(setupCommand, descriptor.shell);
    if (!file) {
      throw new Error("setup command is empty");
    }
    const setupId = pluginProcessId(ctx, ctx.componentName, "setup");
    // Record before spawning (AC5): an unbounded setup (e.g. `npm install`)
    // interrupted by a host crash must be reapable by the orphan sweep.
    led.recordProcess(ctx.pluginId, ctx.projectId, ctx.benchId, setupId);
    const { exitCode } = await withShellHint(setupCommand, descriptor.shell, () =>
      pm.runProcess(setupId, file, args, env, cwd, 0),
    );
    if (exitCode !== 0) {
      throw new Error(`setup failed with exit code ${exitCode}`);
    }
  }

  startPhase(ctx, phases, "Starting process");
  const { file, args } = resolveSpawn(descriptor.command, descriptor.shell);
  if (!file) {
    throw new Error("process command is empty");
  }
  const processId = pluginProcessId(ctx, ctx.componentName);
  const { pid } = await withShellHint(descriptor.command, descriptor.shell, () =>
    pm.startProcess(processId, file, args, env, cwd),
  );
  led.recordProcess(ctx.pluginId, ctx.projectId, ctx.benchId, processId);

  // `process` declares a `url.template` only: startProcess returns as soon as
  // the child is spawned, so there is no completed output for a regex (#1207).
  const url = resolveDescriptorUrl(descriptor.url, ctx.componentName, ctx.ports[ctx.componentName]);

  completePhases(phases);
  push(ctx, "running", phases, undefined, { pid, ...urlExtra(url) });
  return { status: "running" };
}

// --- oneshot phase machine (AC2, AC3) --------------------------------------

async function runOneshot(
  descriptor: OneshotProvisionDescriptor,
  ctx: LifecycleContext,
  pm: ProcessManagerLike,
  led: LedgerLike,
): Promise<LifecycleResult> {
  const cwd = descriptor.cwd ? path.resolve(ctx.workspacePath, descriptor.cwd) : ctx.workspacePath;
  const env = mergeEnv(descriptor.env, descriptor.envFile, ctx.workspacePath);

  const phases: ComponentPhase[] = [{ label: "Running", status: "pending" }];
  startPhase(ctx, phases, "Running");

  const { file, args } = resolveSpawn(descriptor.command, descriptor.shell);
  if (!file) {
    throw new Error("oneshot command is empty");
  }
  const processId = pluginProcessId(ctx, ctx.componentName);
  led.recordProcess(ctx.pluginId, ctx.projectId, ctx.benchId, processId);

  const { exitCode, timedOut } = await withShellHint(descriptor.command, descriptor.shell, () =>
    pm.runProcess(processId, file, args, env, cwd, descriptor.timeoutMs ?? 0),
  );

  if (exitCode !== 0) {
    // A non-zero exit (or a timeoutMs breach, which process-manager surfaces as
    // a non-zero exit code) drives the component to error, not completed.
    if (timedOut) {
      // Name the timeout at the component surface (#894): a timeoutMs breach is
      // reported with both an error and a statusDetail that carry the configured
      // budget, so a killed one-shot is distinguishable from a plain exit(124).
      const timeoutMs = descriptor.timeoutMs ?? 0;
      return pushError(
        ctx,
        `one-shot timed out after ${timeoutMs}ms and was force-killed (exit code ${exitCode})`,
        completePhasesError(phases),
        `Timed out after ${timeoutMs}ms`,
      );
    }
    return pushError(ctx, `one-shot exited with code ${exitCode}`, completePhasesError(phases));
  }

  // The one-shot has exited, so its output is buffered under `processId` and can
  // be read back synchronously. This is the motivating `url.fromOutput` case: a
  // deploy that prints the endpoint it just minted (#1207). Only read the buffer
  // back when a pattern actually needs it.
  const needsOutput = descriptor.url?.fromOutput !== undefined;
  const url = resolveDescriptorUrl(
    descriptor.url,
    ctx.componentName,
    ctx.ports[ctx.componentName],
    needsOutput
      ? pm
          .getProcessLogLines(processId)
          .map((line) => line.text)
          .join("\n")
      : undefined,
  );

  completePhases(phases);
  // A successful one-shot reaches the `completed` terminal state (AC3), distinct
  // from `stopped` (idle) and `error` (failed).
  push(ctx, "completed", phases, undefined, urlExtra(url));
  return { status: "completed" };
}

// --- helpers ---------------------------------------------------------------

/**
 * Forward a compose / init command's captured stdout+stderr into the component
 * log store via ctx.reportLog (AC1, #886). Splits each stream on newlines, drops
 * empty lines, and stamps each surviving line with its source and a capture
 * timestamp, matching process-manager's own line-capture shape. A no-op when the
 * caller wired no reportLog sink (a pure-status unit test).
 */
function forwardOutput(
  ctx: LifecycleContext,
  stdout: string | undefined,
  stderr: string | undefined,
): void {
  if (!ctx.reportLog) return;
  // Stamp each line with a distinct, increasing timestamp within the batch. The
  // component log store drops an exact consecutive duplicate (source + text + ts),
  // so a single shared batch ts would silently collapse a legitimately repeated
  // consecutive compose/init line (e.g. a wait-loop printing identical output).
  // A per-line millisecond increment keeps such lines distinct while staying
  // monotonic (AC1, #886).
  const base = Date.now();
  let offset = 0;
  for (const source of ["stdout", "stderr"] as const) {
    const text = (source === "stdout" ? stdout : stderr) ?? "";
    for (const line of text.split("\n")) {
      if (line.length === 0) continue;
      ctx.reportLog(ctx.componentName, {
        source,
        text: line,
        ts: new Date(base + offset).toISOString(),
      });
      offset += 1;
    }
  }
}

/**
 * Forward already-structured log lines (e.g. the migration output process-manager
 * buffered under a side id) into the component log store via ctx.reportLog. A
 * no-op when the caller wired no reportLog sink.
 */
function forwardLines(ctx: LifecycleContext, lines: ComponentLogLine[]): void {
  if (!ctx.reportLog) return;
  for (const line of lines) {
    ctx.reportLog(ctx.componentName, line);
  }
}

function makeDockerPhases(descriptor: DockerProvisionDescriptor): ComponentPhase[] {
  const phases: ComponentPhase[] = [
    { label: "Starting container", status: "pending" },
    { label: "Waiting for healthy", status: "pending" },
  ];
  if (descriptor.initService) {
    phases.push({ label: "Running init component", status: "pending" });
  }
  if (descriptor.migration) {
    phases.push({ label: "Running migrations", status: "pending" });
  }
  return phases;
}

/**
 * Resolve a connection template against the allocated port. Supports `{{port}}`
 * and `{{ports.<componentName>}}` placeholders, the same brace syntax built-in
 * connection strings use, so a plugin's translate emits a template the engine
 * fills with the host-allocated port (FR-007 connection-templating parity).
 */
function resolveConnectionTemplate(template: string, componentName: string, port: number): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_, expr: string) => {
    const key = expr.trim();
    if (key === "port") return String(port);
    if (key === `ports.${componentName}`) return String(port);
    return `{{${key}}}`;
  });
}

/**
 * Resolve the descriptor's declared runtime URL (#1207), the declarative route
 * to `ComponentStatus.url` that #1206 left open for `translate`-only plugins.
 *
 * `template` is filled from the host-allocated port through the same brace
 * substitution `connection.template` uses. `fromOutput` is a plugin-supplied
 * regular expression run over the output the executed command already
 * captured, returning capture group 1 when the pattern defines one and the
 * whole match otherwise, which is the only route for a URL minted while the
 * descriptor runs.
 *
 * Returns undefined for a pattern that does not match, output that was never
 * captured, or a pattern that will not compile: a URL is optional, so none of
 * those may fail the launch. The match is bounded to the tail of the output so
 * an expensive pattern cannot scan an unbounded buffer. Whatever comes back is
 * still vetted at the reportStatus sink, which accepts only http/https URLs
 * carrying no shell-significant characters.
 */
function resolveDescriptorUrl(
  url: { template?: string; fromOutput?: string } | undefined,
  componentName: string,
  port: number | undefined,
  output?: string,
): string | undefined {
  if (!url) return undefined;
  if (url.template !== undefined) {
    return typeof port === "number"
      ? resolveConnectionTemplate(url.template, componentName, port)
      : url.template;
  }
  if (url.fromOutput === undefined || !output) return undefined;
  const haystack =
    output.length > URL_OUTPUT_SCAN_CHARS ? output.slice(-URL_OUTPUT_SCAN_CHARS) : output;
  try {
    const match = new RegExp(url.fromOutput).exec(haystack);
    if (!match) return undefined;
    return match[1] ?? match[0];
  } catch (err) {
    console.warn(
      `[lifecycle-engine] ignoring url.fromOutput for component '${componentName}': ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return undefined;
  }
}

/** Pack a resolved URL into the `push` extra, omitting the key when there is none. */
function urlExtra(url: string | undefined): Partial<ComponentStatus> {
  return url ? { url } : {};
}

/**
 * Read `envFile` (relative to the workspace root) and merge its KEY=VALUE lines
 * under the explicit `env`, which wins on conflict. A missing file is ignored
 * (the plugin may declare an envFile the host writes elsewhere). This merge is
 * the engine's responsibility, not the plugin's pure translate (architecture.md
 * "Data model"), preserving FR-005 / FR-007 env/envFile injection parity.
 */
function mergeEnv(
  env: Record<string, string> | undefined,
  envFile: string | undefined,
  workspacePath: string,
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (envFile) {
    const filePath = path.join(workspacePath, envFile);
    let contents: string | undefined;
    try {
      contents = fs.readFileSync(filePath, "utf8");
    } catch {
      contents = undefined;
    }
    if (contents !== undefined) {
      for (const rawLine of contents.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        const value = stripQuotes(line.slice(eq + 1).trim());
        merged[key] = value;
      }
    }
  }
  if (env) {
    for (const [k, v] of Object.entries(env)) merged[k] = v;
  }
  return merged;
}

function stripQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Build a clear validation-failure message. A schemaVersion mismatch is the
 * headline case: surface the supplied version and the supported one so the
 * operator sees exactly why the descriptor was rejected (FR-017).
 */
function describeValidationFailure(raw: unknown, error: { message: string }): string {
  if (raw && typeof raw === "object" && "schemaVersion" in raw) {
    const supplied = (raw as { schemaVersion: unknown }).schemaVersion;
    if (supplied !== SUPPORTED_PROVISION_SCHEMA_VERSION) {
      return `Unsupported descriptor schemaVersion ${JSON.stringify(
        supplied,
      )}; this host supports schemaVersion ${SUPPORTED_PROVISION_SCHEMA_VERSION}`;
    }
  }
  return `Invalid ProvisionDescriptor: ${error.message}`;
}

function assertNotCalledOff(ctx: LifecycleContext): void {
  if (ctx.signal?.aborted) throw new Error("The start was called off");
}

/** Reports the phase that starts now, or throws when the start is called off. */
function startPhase(ctx: LifecycleContext, phases: ComponentPhase[], label: string): void {
  assertNotCalledOff(ctx);
  push(ctx, "starting", phases, label);
}

function push(
  ctx: LifecycleContext,
  status: ComponentStatus["status"],
  phases: ComponentPhase[],
  detail?: string,
  extra: Partial<ComponentStatus> = {},
): void {
  if (detail) {
    for (const phase of phases) {
      if (phase.label === detail) phase.status = "running";
      else if (phase.status === "running") phase.status = "done";
    }
  }
  ctx.reportStatus({
    name: ctx.componentName,
    status,
    phases: phases.length > 0 ? phases.map((p) => ({ ...p })) : undefined,
    setupComplete: ctx.setupComplete ?? true,
    statusDetail: detail,
    ...extra,
  });
}

function pushError(
  ctx: LifecycleContext,
  message: string,
  phases: ComponentPhase[] = [],
  statusDetail?: string,
): LifecycleResult {
  ctx.reportStatus({
    name: ctx.componentName,
    status: "error",
    error: message,
    phases: phases.length > 0 ? phases.map((p) => ({ ...p })) : undefined,
    setupComplete: ctx.setupComplete ?? true,
    statusDetail,
  });
  return { status: "error" };
}

function completePhases(phases: ComponentPhase[]): void {
  for (const phase of phases) phase.status = "done";
}

/** Mark the currently-running phase as errored, leaving the rest. */
function completePhasesError(phases: ComponentPhase[]): ComponentPhase[] {
  for (const phase of phases) {
    if (phase.status === "running") phase.status = "error";
  }
  return phases;
}

export type { ProvisionDescriptor };
