/** The key of the window that shows this page. A browser tab counts as the main window. */
export const windowKey = (): RouboWindowKey => window.roubo?.windowKey ?? "main";

/** The key of the window of a bench. */
export const benchWindowKey = (projectId: string, benchId: number): RouboWindowKey =>
  `bench:${projectId}:${benchId}`;

/** The key of the window of one terminal session. */
export const facetWindowKey = (
  projectId: string,
  benchId: number,
  sessionId: string,
): RouboWindowKey => `facet:${projectId}:${benchId}:${sessionId}`;

/** The terminal session that this window was opened for, or null in each other window. */
export function ownFacet(): RouboSessionRef | null {
  const [kind, projectId, benchId, sessionId] = windowKey().split(":");
  return kind === "facet" ? { projectId, benchId: Number(benchId), sessionId } : null;
}

/** The bench that this window was opened for, or null in the main window. */
export function ownBench(): { projectId: string; benchId: string; path: string } | null {
  const [kind, projectId, benchId] = windowKey().split(":");
  if (kind === "main") return null;
  return { projectId, benchId, path: `/projects/${projectId}/benches/${benchId}` };
}

// One window asks the window of a bench, or of a terminal, to show its own page. All windows
// of the desktop app have the same origin, so they share the channel.
const SHOW_BENCH_CHANNEL = "roubo-show-bench";

const answerListeners = new Set<(answer: RouboWindowOpened) => unknown>();

/** Call `callback` with the answer to each window that this page asks for. */
export function onWindowAnswer(callback: (answer: RouboWindowOpened) => unknown): () => void {
  answerListeners.add(callback);
  return () => void answerListeners.delete(callback);
}

const tellAnswer = (answer: RouboWindowOpened | undefined): void => {
  if (answer) for (const listener of answerListeners) listener(answer);
};

const askForOwnPage = (key: RouboWindowKey): void => {
  const channel = new BroadcastChannel(SHOW_BENCH_CHANNEL);
  channel.postMessage(key);
  channel.close();
};

/** Open the window of a terminal session. One that is open already comes to the front, on its terminal. */
export async function showFacetWindow(
  projectId: string,
  benchId: number,
  sessionId: string,
): Promise<void> {
  tellAnswer(await window.roubo?.tearOffTerminal(projectId, benchId, sessionId));
  askForOwnPage(facetWindowKey(projectId, benchId, sessionId));
}

/** Open the window of a bench. One that is open already comes to the front, on its bench. */
export async function showBenchWindow(projectId: string, benchId: number): Promise<void> {
  tellAnswer(await window.roubo?.openBenchWindow(projectId, benchId));
  askForOwnPage(benchWindowKey(projectId, benchId));
}

/** Call `callback` each time that another window asks this one to show its own page. */
export function onShowBench(callback: () => void): () => void {
  const channel = new BroadcastChannel(SHOW_BENCH_CHANNEL);
  channel.onmessage = ({ data }) => {
    if (data === windowKey()) callback();
  };
  return () => channel.close();
}
