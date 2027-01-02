import path from "node:path";
import Dockerode from "dockerode";
import { runCommand, type RunCommandResult } from "./exec.js";

const docker = new Dockerode();

export interface DockerStartOptions {
  composeFile: string;
  service: string;
  projectName: string;
  portOverrides: Record<string, string>; // env vars for docker-compose interpolation, e.g. { "HOST_PORT": "1434" }
  cwd: string;
}

interface StartingCommand {
  abort: AbortController;
  ended: Promise<RunCommandResult>;
}

const TAKEN_DOWN =
  "The start was ended, because the containers of the bench were stopped or taken down.";

/** The commands that start containers now, by compose project. */
const startingCommands = new Map<string, Set<StartingCommand>>();

/** Runs a compose command that starts containers, so that a `down` can end it. */
async function runStartingCommand(
  projectName: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs?: number,
): Promise<RunCommandResult> {
  const abort = new AbortController();
  const ended = runCommand("docker", args, cwd, env, timeoutMs, undefined, {
    signal: abort.signal,
  });
  const command = { abort, ended };
  const commands = startingCommands.get(projectName) ?? new Set();
  startingCommands.set(projectName, commands.add(command));
  try {
    return await ended;
  } finally {
    commands.delete(command);
    if (commands.size === 0) startingCommands.delete(projectName);
  }
}

/** Whether a command that starts containers in the project runs now. */
export function isStartingContainers(projectName: string): boolean {
  return startingCommands.has(projectName);
}

/**
 * Ends what still starts containers in the project. A `down` does this first: an
 * `up` that pulls an image would start its container after the `down` (#2043).
 * `runCommand` kills a command that does not end by itself.
 */
export async function endStartingCommands(projectName: string): Promise<void> {
  const commands = [...(startingCommands.get(projectName) ?? [])];
  for (const { abort } of commands) abort.abort();
  await Promise.allSettled(commands.map(({ ended }) => ended));
}

export async function composeUp(
  opts: DockerStartOptions,
): Promise<{ success: boolean; error?: string; stdout: string; stderr: string }> {
  const composeDir = path.dirname(path.resolve(opts.cwd, opts.composeFile));
  const composeFileName = path.basename(opts.composeFile);

  const args = ["compose", "-f", composeFileName, "-p", opts.projectName, "up", "-d", opts.service];

  const result = await runStartingCommand(opts.projectName, args, composeDir, {
    ...opts.portOverrides,
  });

  if (result.code !== 0) {
    return {
      success: false,
      error: result.aborted ? TAKEN_DOWN : result.stderr || result.stdout,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  return { success: true, stdout: result.stdout, stderr: result.stderr };
}

/** Throws what Docker said when a command failed (#2052). */
function assertDone({ code, stdout, stderr }: RunCommandResult): void {
  if (code === 0) return;
  throw new Error(stderr.trim() || stdout.trim() || `docker compose ended with code ${code}`);
}

/** Stops a service, or each service of the file. Throws when Docker did not do it. */
export async function composeStop(
  projectName: string,
  composeFile: string,
  cwd: string,
  service?: string,
): Promise<void> {
  const composeDir = path.dirname(path.resolve(cwd, composeFile));
  const composeFileName = path.basename(composeFile);

  // Omit the service arg entirely when none is given: `docker compose stop`
  // with no service stops each service of the file, whereas passing an
  // empty-string positional arg would be treated as a service filter matching
  // nothing.
  const args = ["compose", "-f", composeFileName, "-p", projectName, "stop"];
  if (service) args.push(service);

  let result = await runCommand("docker", args, composeDir);
  // Compose needs the file only for the `pre_stop` hooks of the service. It ends
  // with an error when the file asks for a variable, so stop the service without
  // the file then (#2049).
  if (result.code !== 0 && service) {
    const byName = ["compose", "-p", projectName, "stop", service];
    result = await runCommand("docker", byName, process.cwd());
  }
  assertDone(result);
}

/**
 * Stops each container of a compose project that runs, but for the ones of `keep`,
 * and ends a command that starts one. It runs no `pre_stop` hook. Throws when Docker
 * did not do it.
 */
export async function stopRunningContainers(projectName: string, keep: string[]): Promise<void> {
  await endStartingCommands(projectName);
  const ids = (await docker.listContainers())
    .filter((c) => c.Labels?.["com.docker.compose.project"] === projectName)
    .filter((c) => !keep.some((id) => c.Id.startsWith(id)))
    .map((c) => c.Id);
  if (ids.length > 0) assertDone(await runCommand("docker", ["stop", ...ids], process.cwd()));
}

/**
 * Takes down the services of one compose file, and runs their `pre_stop` hooks.
 * The services of another file of the project stay. Throws when Docker did not do
 * it, as for a file that asks for a variable (#2049): `composeDownByProject` needs
 * no file, and takes down all.
 */
export async function composeDown(
  projectName: string,
  composeFile: string,
  cwd: string,
): Promise<void> {
  const composeDir = path.dirname(path.resolve(cwd, composeFile));
  const composeFileName = path.basename(composeFile);

  await endStartingCommands(projectName);
  assertDone(
    await runCommand(
      "docker",
      ["compose", "-f", composeFileName, "-p", projectName, "down", "-v"],
      composeDir,
    ),
  );
}

/**
 * Takes a compose project down by its name, with no compose file (#657).
 * `docker compose -p <name> down -v` finds the containers, the volumes and the
 * networks by the `com.docker.compose.project` label that `composeUp` gave them.
 * So it takes down what each compose file of a bench started, and a file that
 * asks for a variable does not stop it (#2048, #2049). It runs no `pre_stop`
 * hook, because only the file has them. Runs from `process.cwd()`: the directory
 * is irrelevant when the project is selected by name. With `keepVolumes` it leaves the
 * volumes. Throws when Docker did not do it, for example because it does not run (#2052).
 */
export async function composeDownByProject(
  projectName: string,
  { keepVolumes = false }: { keepVolumes?: boolean } = {},
): Promise<void> {
  await endStartingCommands(projectName);
  const args = ["compose", "-p", projectName, "down", ...(keepVolumes ? [] : ["-v"])];
  assertDone(await runCommand("docker", args, process.cwd()));
}

export async function composeRunInit(opts: {
  composeFile: string;
  initService: string;
  projectName: string;
  portOverrides: Record<string, string>;
  cwd: string;
  timeoutMs?: number;
}): Promise<{ success: boolean; error?: string; stdout: string; stderr: string }> {
  const composeDir = path.dirname(path.resolve(opts.cwd, opts.composeFile));
  const composeFileName = path.basename(opts.composeFile);

  const args = [
    "compose",
    "-f",
    composeFileName,
    "-p",
    opts.projectName,
    "run",
    "--rm",
    opts.initService,
  ];

  const result = await runStartingCommand(
    opts.projectName,
    args,
    composeDir,
    { ...opts.portOverrides },
    opts.timeoutMs,
  );

  if (result.code !== 0) {
    return {
      success: false,
      error: result.aborted ? TAKEN_DOWN : `Init service failed: ${result.stderr || result.stdout}`,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  return { success: true, stdout: result.stdout, stderr: result.stderr };
}

function classifyRunningContainer(status: string): ContainerStatus {
  if (status.includes("(unhealthy)")) return "unhealthy";
  if (status.includes("(health") && !status.includes("(healthy)")) return "starting";
  return "running";
}

export async function getContainerStatus(
  projectName: string,
  service: string,
): Promise<ContainerStatus> {
  try {
    const containers = await docker.listContainers({ all: true });
    const match = containers.find(
      (c) =>
        c.Labels?.["com.docker.compose.project"] === projectName &&
        c.Labels?.["com.docker.compose.service"] === service,
    );
    if (!match) return "not_found";
    if (match.State === "running") {
      return classifyRunningContainer(match.Status);
    }
    return "stopped";
  } catch {
    return "not_found";
  }
}

export type ContainerStatus = "running" | "starting" | "stopped" | "not_found" | "unhealthy";

/**
 * A batched container-status entry: the classified status plus the resolved
 * container id (null when no container matched the query). The id lets callers
 * populate `ComponentStatus.containerId` from the same single listContainers
 * call, so the reconcile / refresh paths surface the id without a second docker
 * round-trip (#892).
 */
export interface ContainerStatusResult {
  status: ContainerStatus;
  id: string | null;
}

export async function getContainerStatuses(
  queries: Array<{ projectName: string; service: string }>,
): Promise<Map<string, ContainerStatusResult>> {
  const results = new Map<string, ContainerStatusResult>();
  try {
    const containers = await docker.listContainers({ all: true });
    for (const q of queries) {
      const key = `${q.projectName}/${q.service}`;
      const match = containers.find(
        (c) =>
          c.Labels?.["com.docker.compose.project"] === q.projectName &&
          c.Labels?.["com.docker.compose.service"] === q.service,
      );
      if (!match) {
        results.set(key, { status: "not_found", id: null });
        continue;
      }
      if (match.State === "running") {
        results.set(key, { status: classifyRunningContainer(match.Status), id: match.Id });
      } else {
        results.set(key, { status: "stopped", id: match.Id });
      }
    }
  } catch {
    for (const q of queries)
      results.set(`${q.projectName}/${q.service}`, { status: "not_found", id: null });
  }
  return results;
}

// Default timeout is 300s to accommodate slow-starting services (e.g. database migrations, seeding).
// Containers without a health check resolve immediately as 'running', so this only gates containers
// with a configured health check. Unhealthy containers exit early via the status check below.
export async function waitForHealthy(
  projectName: string,
  service: string,
  timeoutMs = 300_000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = await getContainerStatus(projectName, service);
    if (status === "running") return true;
    if (status === "stopped" || status === "not_found" || status === "unhealthy") return false;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

const DB_IMAGE_PATTERNS: Array<{ pattern: RegExp; defaultPort: number }> = [
  { pattern: /mssql|sqlserver|sql-server/i, defaultPort: 1433 },
  { pattern: /postgres/i, defaultPort: 5432 },
  { pattern: /mysql|mariadb/i, defaultPort: 3306 },
  { pattern: /redis/i, defaultPort: 6379 },
  { pattern: /mongo/i, defaultPort: 27017 },
];

export async function listDatabaseContainers(): Promise<
  Array<{
    id: string;
    name: string;
    image: string;
    port?: number;
    status: string;
  }>
> {
  try {
    const containers = await docker.listContainers({ all: true });
    return containers.flatMap((c) => {
      const match = DB_IMAGE_PATTERNS.find((p) => p.pattern.test(c.Image));
      if (!match) return [];
      return [
        {
          id: c.Id.slice(0, 12),
          name: c.Names[0]?.replace(/^\//, "") ?? c.Id.slice(0, 12),
          image: c.Image,
          port: c.Ports.find((p) => p.PrivatePort === match.defaultPort)?.PublicPort,
          status: c.State,
        },
      ];
    });
  } catch {
    return [];
  }
}

export async function getContainerStatusById(containerId: string): Promise<ContainerStatus> {
  try {
    const info = await docker.getContainer(containerId).inspect();
    if (!info.State.Running) return "stopped";
    const health = info.State.Health?.Status;
    if (health === "unhealthy") return "unhealthy";
    if (health && health !== "healthy") return "starting";
    return "running";
  } catch {
    return "not_found";
  }
}

/**
 * Resolve identity + published port for ANY container by id, independent of its
 * image type. Replaces the database-image-pattern lookup (`listDatabaseContainers`)
 * in the assign-container path so core carries no docker-image/component-type
 * knowledge there (#663, NFR-006): the host validates the assigned container
 * exists and exposes a port, and the bound plugin (via its `assignedContainerId`
 * descriptor) owns the type-specific adoption. Returns null when no container by
 * that id exists.
 */
export async function getContainerInfoById(containerId: string): Promise<{
  id: string;
  name: string;
  port?: number;
  status: string;
} | null> {
  try {
    const containers = await docker.listContainers({ all: true });
    const match = containers.find((c) => c.Id === containerId || c.Id.slice(0, 12) === containerId);
    if (!match) return null;
    return {
      id: match.Id.slice(0, 12),
      name: match.Names[0]?.replace(/^\//, "") ?? match.Id.slice(0, 12),
      port: match.Ports.find((p) => p.PublicPort)?.PublicPort,
      status: match.State,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve the container ID for a compose service in a project, or null when no
 * matching container exists. Used by the broker to report `composeUp`'s
 * containerId, which `composeUp` itself does not return (it returns only
 * stdout/stderr/success).
 */
export async function getContainerId(projectName: string, service: string): Promise<string | null> {
  try {
    const containers = await docker.listContainers({ all: true });
    const match = containers.find(
      (c) =>
        c.Labels?.["com.docker.compose.project"] === projectName &&
        c.Labels?.["com.docker.compose.service"] === service,
    );
    return match ? match.Id : null;
  } catch {
    return null;
  }
}

/**
 * Whether the compose project `projectName` has a running container. A plugin
 * swap re-binds a compose project by this name (HR-FR-009): the daemon, not the
 * plugin process, owns the containers, so a project that is still up after the
 * swap is the same one. False when the daemon cannot be reached.
 */
export async function isComposeProjectRunning(projectName: string): Promise<boolean> {
  try {
    const containers = await docker.listContainers({ all: true });
    return containers.some(
      (c) => c.Labels?.["com.docker.compose.project"] === projectName && c.State === "running",
    );
  } catch {
    return false;
  }
}

/** What Docker has of a compose project: a container that is up, something else of it, or nothing. */
export type ComposeProjectState = "up" | "stopped" | "none";

/** Undefined when Docker does not answer. */
export async function readComposeProjectState(
  projectName: string,
): Promise<ComposeProjectState | undefined> {
  const isOfProject = (resource: { Labels?: Record<string, string> | null }) =>
    resource.Labels?.["com.docker.compose.project"] === projectName;
  try {
    const [containers, volumes, networks] = await Promise.all([
      docker.listContainers({ all: true }),
      docker.listVolumes(),
      docker.listNetworks(),
    ]);
    const own = containers.filter(isOfProject);
    if (own.some((c) => !["created", "exited", "dead"].includes(c.State))) return "up";
    const others = [...(volumes.Volumes ?? []), ...networks];
    return own.length > 0 || others.some(isOfProject) ? "stopped" : "none";
  } catch {
    return undefined;
  }
}

/**
 * The folder of the compose file that each container of a project was started with, or an
 * empty text when Docker does not name it. Throws when Docker does not answer.
 */
export async function readComposeProjectFolders(projectName: string): Promise<string[]> {
  return (await docker.listContainers({ all: true }))
    .filter((c) => c.Labels?.["com.docker.compose.project"] === projectName)
    .map((c) => c.Labels["com.docker.compose.project.working_dir"] ?? "");
}

/**
 * The volumes of a project, each as its name and the time when Docker created it: a later
 * volume can have the same name. Throws when Docker does not answer.
 */
export async function readComposeProjectVolumes(projectName: string): Promise<string[]> {
  // Docker gives `CreatedAt`, and the types of dockerode leave it out.
  const volumes: { Name: string; CreatedAt?: string; Labels?: Record<string, string> | null }[] =
    (await docker.listVolumes()).Volumes ?? [];
  return volumes
    .filter((v) => v.Labels?.["com.docker.compose.project"] === projectName)
    .map((v) => `${v.Name} at ${v.CreatedAt}`);
}

/**
 * Whether a project has a volume that none of its containers mounts. Throws when Docker
 * does not answer.
 */
export async function hasUnmountedVolumes(projectName: string): Promise<boolean> {
  const isOfProject = (resource: { Labels?: Record<string, string> | null }) =>
    resource.Labels?.["com.docker.compose.project"] === projectName;
  const [containers, volumes] = await Promise.all([
    docker.listContainers({ all: true }),
    docker.listVolumes(),
  ]);
  const mounted = new Set(
    containers.filter(isOfProject).flatMap((c) => (c.Mounts ?? []).map(({ Name }) => Name)),
  );
  return (volumes.Volumes ?? []).some((v) => isOfProject(v) && !mounted.has(v.Name));
}

export function getComposeProjectName(projectId: string, benchNumber: number): string {
  return `roubo-${projectId}-bench-${benchNumber}`;
}
