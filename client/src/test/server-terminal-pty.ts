// The server of a delivery journey with the real terminal service. The process of
// each session is a fake, and the folder of the server is a temporary one. A
// journey imports it first, before `spec-bench-server.ts`.
import { rmSync } from "node:fs";
import { afterAll, vi } from "vitest";
import type { TerminalSession } from "@roubo/shared";

export interface FakePtyProcess {
  pid: number;
  written: string[];
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): { dispose: () => void };
  onExit(listener: (exit: { exitCode: number; signal?: number }) => void): {
    dispose: () => void;
  };
  exit(exitCode: number): void;
}

const terminalServices = vi.hoisted(() => ({
  rouboDir: "",
  spawnPty: undefined as (() => FakePtyProcess) | undefined,
}));

vi.mock("node-pty", () => ({
  spawn: vi.fn(() => {
    if (terminalServices.spawnPty === undefined) throw new Error("no PTY stand-in");
    return terminalServices.spawnPty();
  }),
}));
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

import {
  createSession,
  destroyAllSessions,
  getSessions,
} from "../../../server/services/terminal.js";
import { PROJECT_ID } from "./spec-bench-journey";
import { RouboServer, type ServerPlace } from "./spec-bench-server";

afterAll(() => {
  if (terminalServices.rouboDir !== "") {
    rmSync(terminalServices.rouboDir, { recursive: true, force: true });
  }
});

function fakePty(): FakePtyProcess {
  const dataListeners = new Set<(data: string) => void>();
  const exitListeners = new Set<(exit: { exitCode: number; signal?: number }) => void>();
  const written: string[] = [];
  let ended = false;
  const pty: FakePtyProcess = {
    pid: 4242,
    written,
    write: (data) => {
      written.push(data);
    },
    resize: () => undefined,
    kill: () => pty.exit(0),
    onData: (listener) => {
      dataListeners.add(listener);
      return { dispose: () => dataListeners.delete(listener) };
    },
    onExit: (listener) => {
      exitListeners.add(listener);
      return { dispose: () => exitListeners.delete(listener) };
    },
    exit: (exitCode) => {
      if (ended) return;
      ended = true;
      for (const listener of [...exitListeners]) listener({ exitCode });
    },
  };
  return pty;
}

/** A server whose launches open a session in the real terminal service. */
export class TerminalServer extends RouboServer {
  /** The session and the process of each launch, in order. */
  sessions: TerminalSession[] = [];
  processes: FakePtyProcess[] = [];

  constructor(at: ServerPlace, options?: ConstructorParameters<typeof RouboServer>[1]) {
    super(at, options);
    terminalServices.spawnPty = () => {
      const pty = fakePty();
      this.processes.push(pty);
      return pty;
    };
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
    terminalServices.spawnPty = undefined;
  }
}
