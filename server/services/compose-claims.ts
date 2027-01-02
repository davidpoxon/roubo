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
const PROJECT_OF_A_BENCH = /^roubo-.+-bench-\d+$/;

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

/** Whether a name has the form of the one that Roubo gives to a bench, any bench. */
export function isProjectOfABench(projectName: string): boolean {
  return PROJECT_OF_A_BENCH.test(projectName);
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
 * Whether the ledger may list a project that a plugin starts containers in now. `state`
 * is what Docker had of it before.
 *
 * - The name that Roubo gives to this bench: always. The one of another bench: never,
 *   because its data is not of this bench.
 * - Another name: when Docker had nothing of it. Or when a bench has it on record since
 *   such a start, and no container of it comes from elsewhere. So a second start of one
 *   bench keeps the record, and so does a second bench that uses the same name.
 * - When Docker did not answer, nobody knows what was there, so only what is on record
 *   counts.
 */
export async function mayListProject(
  ctx: BrokerContext,
  projectName: string,
  state: ComposeProjectState | undefined,
  docker: Docker,
  led: Pick<typeof ledger, "getAllEntries">,
): Promise<boolean> {
  if (projectName === docker.getComposeProjectName(ctx.projectId, ctx.benchId)) return true;
  if (isProjectOfABench(projectName)) return false;
  if (state === "none") return true;
  if (!led.getAllEntries().some((entry) => listsComposeProject(entry, projectName))) return false;
  try {
    const origin = await ctx.readComposeProjectOrigin?.(projectName);
    return origin === "roubo" || origin === "no-containers";
  } catch {
    return false;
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
  if (!led.getAllEntries().some((entry) => listsComposeProject(entry, projectName))) return;
  const state = await docker.readComposeProjectState(projectName);
  if (docker.isStartingContainers(projectName)) return;
  if (state === "stopped") led.stopComposeProjectForAll(projectName);
  if (state === "none") led.removeComposeProject(projectName);
}
