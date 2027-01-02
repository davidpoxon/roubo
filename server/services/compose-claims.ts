import type { BrokerContext, ResourceOwnershipEntry } from "@roubo/shared";
import type * as dockerService from "./docker.js";
import type { ComposeProjectState } from "./docker.js";
import type * as ledger from "./resource-ownership-ledger.js";

/**
 * Which compose projects the ledger may list, and how it follows a start and a stop.
 *
 * A Clear takes each listed project down with its volumes, and a plugin with hooks of
 * its own gives `host.docker.composeUp` any project name. So the ledger gets such a name
 * only when Docker had nothing of the project before the start: else a Clear could
 * delete a stack of the user (#2047).
 */

/** The start of each name that Roubo gives to a compose project. */
export const ROUBO_PROJECT_PREFIX = "roubo-";

/** The names that `getComposeProjectName` gives, one for each bench. */
const PROJECT_OF_A_BENCH = /^roubo-(.+)-bench-(\d+)$/;

type Docker = Pick<
  typeof dockerService,
  "readComposeProjectState" | "isStartingContainers" | "getComposeProjectName"
>;

type FailureLedger = Pick<
  typeof ledger,
  | "getEntry"
  | "recordComposeProject"
  | "stopComposeProject"
  | "stopComposeProjectForAll"
  | "removeComposeProject"
  | "isComposeProjectUpForAnother"
>;

/** The bench that a name of the form that Roubo gives is for, or undefined for another name. */
export function benchOfProject(
  projectName: string,
): { projectId: string; benchId: number } | undefined {
  const match = PROJECT_OF_A_BENCH.exec(projectName);
  return match ? { projectId: match[1], benchId: Number(match[2]) } : undefined;
}

/** The plugin and the bench that a ledger entry is for. */
type Owner = Pick<BrokerContext, "pluginId" | "projectId" | "benchId">;

/** What the ledger and Docker said before a start. */
export interface ProjectBeforeStart {
  isDockerOn: boolean;
  wasUp: boolean;
}

/** Whether a ledger entry lists a compose project, up or stopped. */
export function listsComposeProject(entry: ResourceOwnershipEntry, projectName: string): boolean {
  return (
    entry.composeProjects.includes(projectName) ||
    entry.stoppedComposeProjects?.includes(projectName) === true
  );
}

/**
 * The volumes of each project that the last start of Roubo left with no container, as an
 * init run or an `up` that failed can do. Only these volumes then tell that the project is
 * still the one of the plugin. Roubo forgets them when it quits.
 */
const volumesOfStart = new Map<string, ReadonlySet<string>>();

type VolumeReader = Pick<typeof dockerService, "readComposeProjectVolumes">;
type ProjectReader = VolumeReader & Pick<typeof dockerService, "readComposeProjectFolders">;

/**
 * Notes the volumes of a project of a plugin when a start that Roubo ran left no container in
 * it. With a container there is no note: when it is gone later, the user removed it, and can
 * have put data of their own in the volumes since.
 */
export async function noteVolumes(projectName: string, docker: ProjectReader): Promise<void> {
  // A name that Roubo gives needs no proof.
  if (benchOfProject(projectName)) return;
  volumesOfStart.delete(projectName);
  try {
    const folders = await docker.readComposeProjectFolders(projectName);
    if (folders.length > 0) return;
    volumesOfStart.set(projectName, new Set(await docker.readComposeProjectVolumes(projectName)));
  } catch {
    // Docker did not answer. With no note, volumes with no container count as the user's.
  }
}

/**
 * Whether the last start that Roubo ran in a project left each volume that it has now, and no
 * container. Also true with no volume: a network alone holds no data. Throws when Docker does not answer.
 */
export async function hasOnlyVolumesOfStart(
  projectName: string,
  docker: VolumeReader,
): Promise<boolean> {
  const known = volumesOfStart.get(projectName);
  const volumes = await docker.readComposeProjectVolumes(projectName);
  return volumes.every((volume) => known?.has(volume));
}

/** Whether the ledger lists a compose project for a bench. */
function isOnRecord(projectName: string, led: Pick<typeof ledger, "getAllEntries">): boolean {
  return led.getAllEntries().some((entry) => listsComposeProject(entry, projectName));
}

/**
 * Whose a project is that a plugin starts containers in now. `unknown`: Docker did not
 * say what it has of it.
 */
export type ProjectOwner = "roubo" | "other" | "unknown";

/**
 * Says whose a project is that a plugin starts containers in now, so whether the ledger
 * may list it. `state` is what Docker had of it before.
 *
 * - The name that Roubo gives to this bench: Roubo's. The one of another bench is not of
 *   this one, and neither is its data.
 * - Another name: Roubo's when Docker had nothing of it. Or when a bench has it on record
 *   since such a start, and all its containers come from Roubo, or it has none and only
 *   volumes that the last start left with no container. So a second start of one bench keeps the record, and
 *   so does a second bench that uses the same name. With other volumes and no container,
 *   nobody can tell whose they are. While a start on record runs, its volumes are not
 *   known yet.
 */
export async function readProjectOwner(
  ctx: BrokerContext,
  projectName: string,
  state: ComposeProjectState | undefined,
  docker: Docker,
  led: Pick<typeof ledger, "getAllEntries">,
): Promise<ProjectOwner> {
  if (projectName === docker.getComposeProjectName(ctx.projectId, ctx.benchId)) return "roubo";
  if (benchOfProject(projectName)) return "other";
  if (state === undefined) return "unknown";
  if (state === "none") return "roubo";
  if (!isOnRecord(projectName, led)) return "other";
  if (docker.isStartingContainers(projectName)) return "roubo";
  try {
    const origin = await ctx.readComposeProjectOrigin?.(projectName);
    return origin === "roubo" ? "roubo" : "other";
  } catch {
    return "unknown";
  }
}

/**
 * Takes a project that is not Roubo's from each row that lists it. A plugin adds its
 * containers to it now: when the user removes their own ones later, only those of the
 * plugin are left, and the volumes of the user would look like the ones of the plugin.
 */
export function forgetProjectOfOther(
  projectName: string,
  led: Pick<typeof ledger, "getAllEntries" | "removeComposeProject">,
): void {
  // The name of another bench is on record for that bench, with its own data.
  if (!benchOfProject(projectName) && isOnRecord(projectName, led)) {
    led.removeComposeProject(projectName);
  }
}

/**
 * Notes that a start in a project of Roubo is done. When another start took the project
 * from the ledger meanwhile, because it is not Roubo's any more, it stays out.
 */
export function noteStartedProject(
  { pluginId, projectId, benchId }: Owner,
  projectName: string,
  led: Pick<typeof ledger, "getAllEntries" | "recordComposeProject">,
): void {
  if (benchOfProject(projectName) || isOnRecord(projectName, led)) {
    led.recordComposeProject(pluginId, projectId, benchId, projectName);
  }
}

/**
 * Lists a project just before containers start in it: a start creates the network, the
 * volumes and the container before it ends (#2059). Without Docker it creates nothing, and
 * then a Clear must not need Docker (#2052).
 */
export function listStartingProject(
  { pluginId, projectId, benchId }: Owner,
  projectName: string,
  state: ComposeProjectState | undefined,
  led: FailureLedger,
): ProjectBeforeStart {
  const isDockerOn = state !== undefined;
  const entry = led.getEntry(pluginId, projectId, benchId);
  const wasUp = entry?.composeProjects.includes(projectName) === true;
  if (isDockerOn) led.recordComposeProject(pluginId, projectId, benchId, projectName);
  return { isDockerOn, wasUp };
}

/**
 * Corrects the ledger after a start that failed, by what Docker has of the project now.
 * A start that is called off leaves the ledger to the Clear.
 */
export async function noteFailedStart(
  { pluginId, projectId, benchId }: Owner,
  projectName: string,
  before: ProjectBeforeStart,
  docker: Docker,
  led: FailureLedger,
  isCalledOff: () => boolean,
): Promise<void> {
  const wasStarting = docker.isStartingContainers(projectName);
  const state = await docker.readComposeProjectState(projectName);
  if (isCalledOff()) return;
  if (state && !before.isDockerOn) {
    led.recordComposeProject(pluginId, projectId, benchId, projectName);
  }
  if (state === "up" || wasStarting || docker.isStartingContainers(projectName)) {
    // When it is a component of another plugin that is up, this plugin has none.
    if (!before.wasUp && led.isComposeProjectUpForAnother(pluginId, projectName)) {
      led.stopComposeProject(pluginId, projectId, benchId, projectName);
    }
  } else if (state === "stopped") {
    led.stopComposeProjectForAll(projectName);
  } else if (state === "none") {
    led.removeComposeProject(projectName);
  }
}

/** Corrects the ledger after a stop or a `down` of a project, by what Docker has of it now. */
export async function noteStoppedProject(
  projectName: string,
  docker: Docker,
  led: Pick<typeof ledger, "getAllEntries" | "stopComposeProjectForAll" | "removeComposeProject">,
): Promise<void> {
  if (!isOnRecord(projectName, led)) return;
  const state = await docker.readComposeProjectState(projectName);
  if (docker.isStartingContainers(projectName)) return;
  if (state === "stopped") led.stopComposeProjectForAll(projectName);
  if (state === "none") led.removeComposeProject(projectName);
}
