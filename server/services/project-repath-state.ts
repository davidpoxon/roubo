// The stale marks a project re-path leaves on the project's benches
// (HR-FR-014). A bench set up before its project moved keeps the workspace it
// was set up in, a worktree of the old checkout, so it reads stale until it is
// cleared or set up again, or the project moves back. The registry sets the marks and the bench serialiser reads them.
//
// It lives apart from project-registry and bench-manager so both, and the
// serialiser, can read it without importing each other. The marks are kept in
// memory only: a relaunch reads every bench from state.json afresh.

function benchKey(projectId: string, benchId: number): string {
  return JSON.stringify([projectId, benchId]);
}

/** The project path that each stale bench was set up from, by bench key. */
const marked = new Map<string, string>();

/**
 * Marks the benches of a project that moved from one path to another, and
 * returns the ids of those that are stale now. A move back to the path that a
 * bench was set up from drops its mark, since its workspace belongs there.
 */
export function markBenchesRepathed(
  projectId: string,
  benchIds: readonly number[],
  move: { from: string; to: string },
): number[] {
  return benchIds.filter((benchId) => {
    const key = benchKey(projectId, benchId);
    const setUpFrom = marked.get(key) ?? move.from;
    if (setUpFrom === move.to) {
      marked.delete(key);
      return false;
    }
    marked.set(key, setUpFrom);
    return true;
  });
}

/** The project path that a stale bench was set up from, or undefined for one that is not. */
export function setUpPathOfBench(projectId: string, benchId: number): string | undefined {
  return marked.get(benchKey(projectId, benchId));
}

/** Whether a re-path of its project left the bench stale. */
export function isBenchStaleFromRepath(projectId: string, benchId: number): boolean {
  return marked.has(benchKey(projectId, benchId));
}

/**
 * Drops the mark of one bench: the bench was cleared, or its workspace is made
 * again, so the bench that has the number next is set up at the project's
 * current path.
 */
export function clearBenchRepathed(projectId: string, benchId: number): void {
  marked.delete(benchKey(projectId, benchId));
}

/** Drops the mark of every bench of a project, when the project is unregistered. */
export function clearProjectRepathed(projectId: string): void {
  for (const key of [...marked.keys()]) {
    if ((JSON.parse(key) as [string, number])[0] === projectId) marked.delete(key);
  }
}

/** Test-only: forget every mark. */
export function resetForTests(): void {
  marked.clear();
}
