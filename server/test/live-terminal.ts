// The real terminal service over a fake process for each session. Import this
// module before any module of the server: the fake holds for the modules that
// load after it.
import { afterEach, vi } from "vitest";
import type { Bench, TerminalSession } from "@roubo/shared";
import { createMockPty } from "./terminal.js";

vi.mock("node-pty", () => ({ spawn: vi.fn(() => createMockPty()) }));

import { createSession, destroyAllSessions } from "../services/terminal.js";

/** Open a live session in the workspace of the bench. */
export function openSession(bench: Bench): TerminalSession {
  return createSession(bench.projectId, bench.id, bench.workspacePath, bench.projectId);
}

/** End each session of a test with the test. */
export function useLiveTerminal(): void {
  afterEach(destroyAllSessions);
}
