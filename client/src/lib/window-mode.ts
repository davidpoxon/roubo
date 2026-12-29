/** The key of the window that shows this page. A browser tab counts as the main window. */
export const windowKey = (): RouboWindowKey => window.roubo?.windowKey ?? "main";

/** The key of the window of a bench. */
export const benchWindowKey = (projectId: string, benchId: number): RouboWindowKey =>
  `bench:${projectId}:${benchId}`;

/** The bench that this window was opened for, or null in the main window. */
export function ownBench(): { projectId: string; benchId: string; path: string } | null {
  const [kind, projectId, benchId] = windowKey().split(":");
  if (kind === "main") return null;
  return { projectId, benchId, path: `/projects/${projectId}/benches/${benchId}` };
}
