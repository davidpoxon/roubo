// The server of a delivery journey with the real terminal service. The process of
// each session is a fake, and the folder of the server is a temporary one. A
// journey imports it first, before `spec-bench-server.ts`.
import { rmSync } from "node:fs";
import { afterAll, vi } from "vitest";
import type { TerminalSession } from "@roubo/shared";

const terminalServices = vi.hoisted(() => ({ rouboDir: "" }));

vi.mock("../../../server/services/state.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  terminalServices.rouboDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "spec-bench-journey-roubo-")),
  );
  return {
    ...actual,
    updateBench: vi.fn(),
    loadSettings: vi.fn(() => ({})),
    getRouboDir: vi.fn(() => terminalServices.rouboDir),
  };
});

import { spawnMock } from "../../../server/test/fake-pty.js";
import {
  createSession,
  destroyAllSessions,
  getSessions,
} from "../../../server/services/terminal.js";
import { createMockPty, type MockPty } from "../../../server/test/terminal.js";
import { PROJECT_ID } from "./spec-bench-journey";
import { RouboServer, type ServerPlace } from "./spec-bench-server";

afterAll(() => {
  if (terminalServices.rouboDir !== "") {
    rmSync(terminalServices.rouboDir, { recursive: true, force: true });
  }
});

/** A server whose launches open a session in the real terminal service. */
export class TerminalServer extends RouboServer {
  /** The session and the process of each launch, in order. */
  sessions: TerminalSession[] = [];
  processes: MockPty[] = [];

  constructor(at: ServerPlace, options?: ConstructorParameters<typeof RouboServer>[1]) {
    super(at, options);
    spawnMock.mockImplementation(() => {
      const pty = createMockPty();
      // A process that the server stops ends, as a real one does.
      pty.kill.mockImplementation(() => pty._emit("exit", { exitCode: 0 }));
      this.processes.push(pty);
      return pty;
    });
  }

  protected override openSession(launch: Parameters<RouboServer["openSession"]>[0]): string {
    const { projectId, benchId, workspacePath } = launch;
    const session = createSession(projectId, benchId, workspacePath, "Demo");
    this.sessions.push(session);
    return session.id;
  }

  protected override sessionsOf(benchId: number): unknown[] {
    return getSessions(PROJECT_ID, benchId);
  }

  override close(): void {
    void super.close();
    destroyAllSessions();
    spawnMock.mockReset();
  }
}
