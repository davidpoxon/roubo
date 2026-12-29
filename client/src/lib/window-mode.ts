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

const answerListeners = new Set<(answer: RouboWindowOpened) => unknown>();

/** Call `callback` with the answer to each window that this page asks for. */
export function onWindowAnswer(callback: (answer: RouboWindowOpened) => unknown): () => void {
  answerListeners.add(callback);
  return () => void answerListeners.delete(callback);
}

/** Open the window of a bench. One that is open already comes to the front, on its bench. */
export async function showBenchWindow(projectId: string, benchId: number): Promise<void> {
  const answer = await window.roubo?.openBenchWindow(projectId, benchId);
  if (answer) for (const listener of answerListeners) listener(answer);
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

/** Close this window, unless it is the last one: Roubo quits without a window. */
export async function closeUnlessLast(): Promise<void> {
  if (!window.roubo) return;
  const { keys } = await window.roubo.listWindows();
  if (keys.length > 1) await window.roubo.closeWindow();
}
