// The real terminal service over a fake process for each session. Import this
// module before any module of the server: the fake holds for the modules that
// load after it.
import { afterEach, beforeEach, vi } from "vitest";
import { spawn } from "node-pty";
import type { Bench, TerminalSession } from "@roubo/shared";
import { createMockPty, lastPtyOf } from "./terminal.js";

vi.mock("node-pty", () => ({ spawn: vi.fn(() => createMockPty()) }));

import { createAgentSession, createSession, destroyAllSessions } from "../services/terminal.js";

/** Open a live session in the workspace of the bench. */
export function openSession(bench: Bench): TerminalSession {
  return createSession(bench.projectId, bench.id, bench.workspacePath, bench.projectId);
}

/** Launch the agent in the workspace of the bench, and answer its session and its process. */
export async function openAgentSession(bench: Bench, agentPluginId: string) {
  const { session } = await createAgentSession({
    projectId: bench.projectId,
    benchId: bench.id,
    workspacePath: bench.workspacePath,
    projectName: bench.projectId,
    agentPluginId,
  });
  return { session, pty: lastPtyOf(vi.mocked(spawn)) };
}

/** The program that started last, with its process. */
export function lastSpawn() {
  const [file, args, options] = vi.mocked(spawn).mock.lastCall ?? [];
  return { file, args, options, pty: lastPtyOf(vi.mocked(spawn)) };
}

/** Start each test with no program started, and end each session of a test with the test. */
export function useLiveTerminal(): void {
  beforeEach(() => {
    vi.mocked(spawn).mockClear();
  });
  afterEach(destroyAllSessions);
}
