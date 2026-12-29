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

// One window asks the window of a bench to show that bench. All windows of the desktop
// app have the same origin, so they share the channel.
const SHOW_BENCH_CHANNEL = "roubo-show-bench";

/** Open the window of a bench. One that is open already comes to the front, on its bench. */
export async function showBenchWindow(projectId: string, benchId: number): Promise<void> {
  await window.roubo?.openBenchWindow(projectId, benchId);
  const channel = new BroadcastChannel(SHOW_BENCH_CHANNEL);
  channel.postMessage(benchWindowKey(projectId, benchId));
  channel.close();
}

/** Call `callback` each time that another window asks this one to show its bench. */
export function onShowBench(callback: () => void): () => void {
  const channel = new BroadcastChannel(SHOW_BENCH_CHANNEL);
  channel.onmessage = ({ data }) => {
    if (data === windowKey()) callback();
  };
  return () => channel.close();
}

/**
 * Close this window when it was opened for the bench, else call `stay`. The last window
 * stays open too, because Roubo quits without one.
 */
export function closeWindowOfBench(projectId: string, benchId: number, stay: () => void): void {
  const own = ownBench();
  if (!window.roubo || own?.projectId !== projectId || own.benchId !== String(benchId)) {
    stay();
    return;
  }
  const { listWindows, closeWindow } = window.roubo;
  listWindows()
    .then(({ keys }) => (keys.length > 1 ? closeWindow() : stay()))
    .catch(stay);
}
