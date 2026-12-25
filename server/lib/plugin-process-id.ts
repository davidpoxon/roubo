/** The plugin that a process runs for, and its bench. */
export interface ProcessOwner {
  pluginId: string;
  projectId: string;
  benchId: number;
}

/**
 * The id under which the process manager keeps a process that runs for a plugin
 * on a bench. It has the project, because bench numbers restart at 1 in each
 * project (#2032).
 *
 * The lifecycle engine names a process after its component, and the setup and the
 * migration of a component by their `phase`. A plugin that starts its own
 * processes chooses each `name`, which is its own on that bench only.
 */
export function pluginProcessId(
  { pluginId, projectId, benchId }: ProcessOwner,
  name: string,
  phase?: "setup" | "migration",
): string {
  const id = `${pluginId}:${projectId}:${benchId}:${name}`;
  return phase === undefined ? id : `${id}:${phase}`;
}
