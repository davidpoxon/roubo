import * as projectRegistry from "../services/project-registry.js";

/** Wait until the roubo.yaml watch of the project is ready, and throw when it has none. */
export async function armed(projectId: string): Promise<void> {
  const watch = projectRegistry.__test.configWatch(projectId);
  if (!watch) throw new Error(`no roubo.yaml watch for ${projectId}`);
  await watch.ready;
}
