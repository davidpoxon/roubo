import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { spawnMock } from "../test/fake-pty.js";
import { createMockPty } from "../test/terminal.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const mockMkdirSync = vi.fn();
const mockUnlinkSync = vi.fn();
const mockReaddirSync = vi.fn<(...args: unknown[]) => string[]>().mockReturnValue([]);
const mockReadFileSync = vi.fn().mockReturnValue("{}");

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    default: {
      ...actual,
      mkdirSync: (...args: unknown[]) => mockMkdirSync(...args),
      unlinkSync: (...args: unknown[]) => mockUnlinkSync(...args),
      readdirSync: (...args: unknown[]) => mockReaddirSync(...args),
      readFileSync: (...args: unknown[]) => mockReadFileSync(...args),
    },
  };
});

const mockAtomicWrite = vi.fn();

vi.mock("./state.js", () => ({
  atomicWrite: (...args: unknown[]) => mockAtomicWrite(...args),
  getRouboDir: () => "/tmp/roubo-test",
}));

const mockDismissBySession = vi.fn();
const mockCreateNotification = vi.fn();
const mockDismissWaitingForSession = vi.fn().mockReturnValue(false);

vi.mock("./notification.js", () => ({
  dismissBySession: (...args: unknown[]) => mockDismissBySession(...args),
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
  dismissWaitingForSession: (...args: unknown[]) => mockDismissWaitingForSession(...args),
  WAITING_NOTIFICATION_TYPES: new Set(["terminal-waiting", "agent-waiting"]),
}));

const mockGetBench = vi.fn();
const mockGetBenches = vi.fn();

vi.mock("./bench-manager.js", () => ({
  getBench: (...args: unknown[]) => mockGetBench(...args),
  getBenches: () => mockGetBenches(),
}));

vi.mock("./env.js", () => ({
  // terminal.ts branches on this class to word the missing-binary failure, so a
  // mocked env module must still carry it.
  AgentCommandNotFoundError: class AgentCommandNotFoundError extends Error {
    constructor(
      public readonly command: string,
      public readonly tried: string[],
    ) {
      super(`Agent CLI "${command}" was not found. Tried: ${tried.join(", ")}`);
      this.name = "AgentCommandNotFoundError";
    }
  },
  getLoginShell: () => "/bin/zsh",
  cleanEnv: vi.fn(() => ({})),
  // Identity: binary resolution (#1056) is env.ts's job and is pinned in env.test.ts.
  resolveAgentCommand: (command: string) => command,
}));

// The spawn-helper diagnosis (#1103) reads the real node_modules, so it is
// stubbed here to keep these assertions about the wiring rather than about the
// machine the suite happens to run on. pty-preflight.test.ts owns the diagnosis
// itself.
const mockWithSpawnHelperDiagnosis = vi.fn((detail: string) => detail);

vi.mock("./pty-preflight.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pty-preflight.js")>();
  return {
    ...actual,
    withSpawnHelperDiagnosis: (...args: [string]) => mockWithSpawnHelperDiagnosis(...args),
  };
});

function createMockWs(overrides: Record<string, unknown> = {}) {
  const sent: string[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    readyState: 1,
    OPEN: 1,
    send: (data: string) => sent.push(data),
    close: vi.fn(),
    terminate: vi.fn(),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)?.push(handler);
    },
    _sent: sent,
    _trigger: (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
    ...overrides,
  } as any;
}

/** A viewer sends its size, with how many `resize-applied` frames it has seen. */
function resize(
  ws: ReturnType<typeof createMockWs>,
  cols: number,
  rows: number,
  resizesSeen?: unknown,
) {
  ws._trigger("message", Buffer.from(JSON.stringify({ type: "resize", cols, rows, resizesSeen })));
}

/** A viewer says whether the user can see it, and the size that fits it. */
function view(
  ws: ReturnType<typeof createMockWs>,
  state: { hidden: boolean; cols?: number; rows?: number },
) {
  ws._trigger("message", Buffer.from(JSON.stringify({ type: "view", ...state })));
}

const applied = (cols: number, rows: number) =>
  JSON.stringify({ type: "resize-applied", cols, rows });

/** The frame of a size that the PTY gets because a viewer left. */
const restored = (cols: number, rows: number) =>
  JSON.stringify({ type: "resize-applied", cols, rows, restored: true });

// How long the PTY keeps the size of a viewer that left.
const RESTORE_DELAY = 2_000;

beforeEach(() => {
  allowConsole("info", /^\{"event":"terminal\.socket-(attached|detached)"/);
  vi.resetModules();
  vi.useFakeTimers();
  spawnMock.mockReset();
  mockAtomicWrite.mockReset();
  mockMkdirSync.mockReset();
  mockUnlinkSync.mockReset();
  mockReaddirSync.mockReset().mockReturnValue([]);
  mockReadFileSync.mockReset().mockReturnValue("{}");
  mockDismissBySession.mockReset();
  mockCreateNotification.mockReset();
  mockDismissWaitingForSession.mockReset().mockReturnValue(false);
  mockGetBench.mockReset().mockReturnValue({ id: 1, projectId: "project1", notifications: [] });
  mockGetBenches.mockReset().mockReturnValue([]);
  mockWithSpawnHelperDiagnosis.mockReset().mockImplementation((detail: string) => detail);
});

afterEach(() => {
  vi.useRealTimers();
});

async function loadModule() {
  return await import("./terminal.js");
}

// The first import compiles the module and all that it imports, which is not the time
// of one test.
beforeAll(async () => {
  await loadModule();
});

describe("createSession", () => {
  it("creates a shell session and returns metadata", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");

    expect(session.id).toMatch(UUID_REGEX);
    expect(session.benchKey).toBe("project1:1");
    expect(session.label).toContain("Terminal");
    expect(session.label).toContain("My Project");
    expect(session.command).toBeUndefined();
    expect(session.status).toBe("live");
    expect(spawnMock).toHaveBeenCalledWith(
      "/bin/zsh",
      // `-l`: a plain terminal is a login shell, as Terminal.app opens one (#1154)
      ["-l"],
      expect.objectContaining({
        cwd: "/workspace",
        cols: 80,
        rows: 24,
      }),
    );
  });

  it("strips host-internal env vars from the PTY env (issue #877)", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    vi.stubEnv("ROUBO_PRODUCTION", "1");
    vi.stubEnv("ROUBO_PORT", "63923");
    try {
      createSession("project1", 1, "/workspace", "My Project");

      const spawnEnv = (spawnMock.mock.calls[0][2] as { env: Record<string, string> }).env;
      // The host app's state-resolution flags must not leak into bench
      // sessions: with ROUBO_PRODUCTION inherited, a dev/e2e server started
      // inside a bench resolves state to the real ~/.roubo.
      expect(spawnEnv).not.toHaveProperty("ROUBO_PRODUCTION");
      expect(spawnEnv).not.toHaveProperty("ROUBO_PORT");
      // The rest of the environment still flows through.
      expect(spawnEnv.PATH).toBe(process.env.PATH);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["light", "0;15"],
    ["dark", "15;0"],
  ] as const)("hints a %s app theme to the shell as COLORFGBG (#1383)", async (theme, hint) => {
    spawnMock.mockReturnValue(createMockPty());
    const { createSession } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project", theme);

    const spawnEnv = (spawnMock.mock.calls[0][2] as { env: Record<string, string> }).env;
    expect(spawnEnv.COLORFGBG).toBe(hint);
  });

  it("leaves an inherited COLORFGBG alone when no theme is known (#1383)", async () => {
    spawnMock.mockReturnValue(createMockPty());
    const { createSession } = await loadModule();

    vi.stubEnv("COLORFGBG", "7;0");
    try {
      createSession("project1", 1, "/workspace", "My Project");

      const spawnEnv = (spawnMock.mock.calls[0][2] as { env: Record<string, string> }).env;
      expect(spawnEnv.COLORFGBG).toBe("7;0");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("carries the spawn-helper diagnosis into a spawn failure (#1103)", async () => {
    spawnMock.mockImplementation(() => {
      throw new Error("posix_spawnp failed.");
    });
    mockWithSpawnHelperDiagnosis.mockImplementation(
      (detail: string) => `${detail} Run \`chmod +x /pkg/node-pty/prebuilds/x/spawn-helper\`.`,
    );
    const { createSession } = await loadModule();

    // On its own `posix_spawnp failed` names neither the cause nor the fix,
    // which is what made #1103 cost a full verification run.
    expect(() => createSession("project1", 1, "/workspace", "My Project")).toThrow(
      /posix_spawnp failed\..*chmod \+x \/pkg\/node-pty\/prebuilds\/x\/spawn-helper/,
    );
  });

  it("persists session on creation", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");

    expect(mockAtomicWrite).toHaveBeenCalled();
    const [filePath, content] = mockAtomicWrite.mock.calls[0];
    expect(filePath).toContain("terminal-sessions");
    const parsed = JSON.parse(content);
    expect(parsed.session.status).toBe("live");
    expect(parsed.buffer).toEqual([]);
  });
});

describe("output buffer", () => {
  it("buffers PTY output", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");

    // Emit data while no WS connected
    pty._emit("data", "line 1\r\n");
    pty._emit("data", "line 2\r\n");

    // Connect WS and check replay
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    const replay = JSON.parse(ws._sent[0]);
    expect(replay.type).toBe("replay");
    expect(replay.lines).toEqual(["line 1\r\n", "line 2\r\n"]);
  });

  it("evicts oldest entries when buffer exceeds max", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");

    // Fill buffer past 5000
    for (let i = 0; i < 5010; i++) {
      pty._emit("data", `line-${i}\n`);
    }

    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    const replay = JSON.parse(ws._sent[0]);
    expect(replay.lines).toHaveLength(5000);
    expect(replay.lines[0]).toBe("line-10\n");
    expect(replay.lines[4999]).toBe("line-5009\n");
  });

  it("forwards output to connected WebSocket in real time", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    // Clear replay message
    ws._sent.length = 0;

    pty._emit("data", "hello");
    expect(ws._sent).toHaveLength(1);
    expect(JSON.parse(ws._sent[0])).toEqual({ type: "output", data: "hello" });
  });
});

describe("session input", () => {
  it("counts socket input and writeToSession input, and no output", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, writeToSession, getSessionInputCount } =
      await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    expect(getSessionInputCount(session.id)).toBe(0);

    pty._emit("data", "prompt$ ");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "ls\n" })));
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "resize", cols: 100, rows: 30 })));
    expect(writeToSession(session.id, "/jig\n")).toBe(true);

    expect(getSessionInputCount(session.id)).toBe(2);
    expect(pty.write.mock.calls).toEqual([["ls\n"], ["/jig\n"]]);
    expect(getSessionInputCount("no-such-session")).toBeUndefined();
  });

  it("never writes the input to disk", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, writeToSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    writeToSession(session.id, "a-secret\n");
    pty._emit("data", "out\r\n");
    vi.advanceTimersByTime(1_000);

    expect(mockAtomicWrite).toHaveBeenCalled();
    for (const [, content] of mockAtomicWrite.mock.calls) {
      expect(String(content)).not.toContain("a-secret");
    }
  });

  it("knows no input count of a session restored after a restart", async () => {
    const id = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
    mockReaddirSync.mockReturnValue([`${id}.json`]);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        session: {
          id,
          benchKey: "project1:1",
          label: "Terminal 1",
          createdAt: "2026-01-01",
          status: "live",
        },
        buffer: ["old"],
        persistedAt: "2026-01-01",
      }),
    );

    const { loadPersistedSessions, getSessionInputCount, writeToSession } = await loadModule();
    loadPersistedSessions();

    expect(getSessionInputCount(id)).toBeUndefined();
    expect(writeToSession(id, "ls\n")).toBe(false);
  });
});

describe("getSessions", () => {
  it("returns sessions for a specific bench", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, getSessions } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");
    createSession("project1", 1, "/workspace", "My Project");
    createSession("project1", 2, "/workspace2", "My Project");

    const sessions = getSessions("project1", 1);
    expect(sessions).toHaveLength(2);
    expect(sessions.every((s) => s.benchKey === "project1:1")).toBe(true);
  });
});

describe("isLiveSession", () => {
  it("returns true for live sessions", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, isLiveSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    expect(isLiveSession(session.id)).toBe(true);
  });

  it("returns false for non-existent sessions", async () => {
    const { isLiveSession } = await loadModule();
    expect(isLiveSession("nonexistent")).toBe(false);
  });
});

describe("destroySession", () => {
  it("kills the pty, deletes persisted file, and returns true", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, destroySession, getSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const result = destroySession(session.id);

    expect(result).toBe(true);
    expect(pty.kill).toHaveBeenCalled();
    expect(getSession(session.id)).toBeUndefined();
    expect(mockUnlinkSync).toHaveBeenCalled();
  });

  it("returns false for non-existent session", async () => {
    const { destroySession } = await loadModule();
    expect(destroySession("nonexistent")).toBe(false);
  });
});

describe("destroyBenchSessions", () => {
  it("destroys all sessions for a bench and deletes persisted files", async () => {
    const ptys = [createMockPty(), createMockPty(), createMockPty()];
    let callIdx = 0;
    spawnMock.mockImplementation(() => ptys[callIdx++]);
    const { createSession, destroyBenchSessions, getSessions } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");
    createSession("project1", 1, "/workspace", "My Project");
    createSession("project1", 2, "/workspace2", "My Project");

    mockUnlinkSync.mockClear();
    destroyBenchSessions("project1", 1);

    expect(getSessions("project1", 1)).toHaveLength(0);
    expect(getSessions("project1", 2)).toHaveLength(1);
    expect(ptys[0].kill).toHaveBeenCalled();
    expect(ptys[1].kill).toHaveBeenCalled();
    expect(ptys[2].kill).not.toHaveBeenCalled();
    expect(mockUnlinkSync).toHaveBeenCalledTimes(2);
  });
});

describe("destroyAllSessions", () => {
  it("persists live sessions before killing", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, destroyAllSessions } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");
    mockAtomicWrite.mockClear();

    destroyAllSessions();

    // Should have persisted with status 'ended' before killing
    expect(mockAtomicWrite).toHaveBeenCalled();
    const content = JSON.parse(mockAtomicWrite.mock.calls[0][1]);
    expect(content.session.status).toBe("ended");
    expect(pty.kill).toHaveBeenCalled();
  });
});

describe("hasSession", () => {
  it("returns true for existing session", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, hasSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    expect(hasSession(session.id)).toBe(true);
  });

  it("returns false for non-existent session", async () => {
    const { hasSession } = await loadModule();
    expect(hasSession("nonexistent")).toBe(false);
  });
});

describe("handleWebSocket", () => {
  it("closes WebSocket for non-existent session", async () => {
    const { handleWebSocket } = await loadModule();
    const ws = createMockWs();

    handleWebSocket("nonexistent", ws);
    expect(ws.close).toHaveBeenCalledWith(4004, "Session not found");
  });

  it("sends replay on connect", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    pty._emit("data", "buffered");

    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    const replay = JSON.parse(ws._sent[0]);
    expect(replay.type).toBe("replay");
    expect(replay.lines).toEqual(["buffered"]);
    expect(replay.exitCode).toBeUndefined();
  });

  it("includes exitCode in replay when process has exited", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    pty._emit("data", "output");
    pty._emit("exit", { exitCode: 0 });

    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    const replay = JSON.parse(ws._sent[0]);
    expect(replay.exitCode).toBe(0);
  });

  it("MBI-TC-014 gives two viewers of one session the replay, the output, the echo of either input and the exit", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    pty._emit("data", "before\r\n");
    const tab = createMockWs();
    const second = createMockWs();

    handleWebSocket(session.id, tab);
    handleWebSocket(session.id, second);

    expect(tab.close).not.toHaveBeenCalled();
    for (const ws of [tab, second]) {
      expect(JSON.parse(ws._sent[0])).toMatchObject({ type: "replay", lines: ["before\r\n"] });
    }
    pty._emit("data", "live\r\n");
    for (const ws of [tab, second]) {
      expect(ws._sent.map((m: string) => JSON.parse(m))).toContainEqual({
        type: "output",
        data: "live\r\n",
      });
    }
    // Either viewer can type into the session, and the program echoes to both.
    pty.write.mockImplementation((data) => pty._emit("data", `echo:${data}`));
    second._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "y\r" })));
    tab._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "n\r" })));
    expect(pty.write.mock.calls).toEqual([["y\r"], ["n\r"]]);

    pty._emit("exit", { exitCode: 3 });
    for (const ws of [tab, second]) {
      expect(ws._sent.slice(-3).map((m: string) => JSON.parse(m))).toEqual([
        { type: "output", data: "echo:y\r" },
        { type: "output", data: "echo:n\r" },
        { type: "exit", code: 3 },
      ]);
    }
  });

  it("MBI-TC-010 sends a single viewer the recorded frames, and none for its own resize", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    pty._emit("data", "before\r\n");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "resize", cols: 120, rows: 40 })));
    // The session waits, and the output after a look is its redraw.
    vi.advanceTimersByTime(10_000);
    expect(mockCreateNotification).toHaveBeenCalledOnce();
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "\x1b[I" })));
    pty._emit("data", "live\r\n");
    vi.advanceTimersByTime(30_000);
    pty._emit("exit", { exitCode: 0 });

    // The recorded frames: a change of one breaks a client of another version.
    expect(ws._sent).toEqual([
      '{"type":"replay","lines":["before\\r\\n"],"cols":80,"rows":24}',
      '{"type":"output","data":"live\\r\\n"}',
      '{"type":"ping"}',
      '{"type":"exit","code":0}',
    ]);
  });

  it("MBI-TC-016 ends neither the session nor the other viewer when one viewer detaches", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, hasSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const tab = createMockWs();
    const second = createMockWs();
    handleWebSocket(session.id, tab);
    handleWebSocket(session.id, second);

    second._trigger("close");
    tab._sent.length = 0;
    second._sent.length = 0;
    pty._emit("data", "still running\r\n");

    expect(hasSession(session.id)).toBe(true);
    expect(pty.kill).not.toHaveBeenCalled();
    expect(tab.close).not.toHaveBeenCalled();
    expect(tab._sent.map((m: string) => JSON.parse(m))).toEqual([
      { type: "output", data: "still running\r\n" },
    ]);
    expect(second._sent).toEqual([]);

    // The remaining viewer keeps its heartbeat; the detached one gets none.
    vi.advanceTimersByTime(40_000);
    expect(tab._sent.some((m: string) => JSON.parse(m).type === "ping")).toBe(true);
    expect(second._sent).toEqual([]);
    expect(second.terminate).not.toHaveBeenCalled();
  });

  it("MBI-TC-016 drops a severed viewer 40 seconds after its last pong, and it alone", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, isLiveSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const answering = createMockWs();
    // A severed peer answers no ping and no closing handshake, so only
    // `terminate` ends its socket.
    const severed = createMockWs();
    severed.terminate.mockImplementation(() => severed._trigger("close"));
    handleWebSocket(session.id, answering);
    handleWebSocket(session.id, severed);

    vi.advanceTimersByTime(30_000);
    answering._trigger("message", Buffer.from(JSON.stringify({ type: "pong" })));
    vi.advanceTimersByTime(9_999);
    expect(severed.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(severed.terminate).toHaveBeenCalledTimes(1);

    severed._sent.length = 0;
    pty._emit("data", "still running\r\n");
    expect(severed._sent).toEqual([]);
    expect(isLiveSession(session.id)).toBe(true);
    expect(answering.terminate).not.toHaveBeenCalled();
    expect(JSON.parse(answering._sent.at(-1))).toEqual({
      type: "output",
      data: "still running\r\n",
    });
  });

  it("closes every attached viewer when the session is destroyed", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, destroySession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const tab = createMockWs();
    const second = createMockWs();
    handleWebSocket(session.id, tab);
    handleWebSocket(session.id, second);

    destroySession(session.id);

    expect(tab.close).toHaveBeenCalled();
    expect(second.close).toHaveBeenCalled();
  });

  it("forwards input from WebSocket to pty", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "ls\n" })));
    expect(pty.write).toHaveBeenCalledWith("ls\n");
  });

  it("handles resize messages", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    ws._trigger("message", Buffer.from(JSON.stringify({ type: "resize", cols: 120, rows: 40 })));
    expect(pty.resize).toHaveBeenCalledWith(120, 40);
  });

  it("MBI-TC-015 gives the PTY the last size sent, and tells it to the other viewer only (#1661)", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const first = createMockWs();
    const second = createMockWs();
    handleWebSocket(session.id, first);
    handleWebSocket(session.id, second);
    first._sent.length = 0;
    second._sent.length = 0;

    resize(first, 120, 40);
    expect(pty).toMatchObject({ cols: 120, rows: 40 });
    resize(second, 80, 24, 1);
    expect(pty).toMatchObject({ cols: 80, rows: 24 });

    // The first viewer sends its unchanged size again when it is shown again or
    // takes focus, which brings the PTY back to it.
    resize(first, 120, 40, 1);
    expect(pty).toMatchObject({ cols: 120, rows: 40 });

    expect(first._sent).toEqual([applied(80, 24)]);
    expect(second._sent).toEqual([applied(120, 40), applied(120, 40)]);
  });

  it.each([
    ["no count, so none seen", undefined],
    ["a count that is not a number", "1"],
  ])(
    "repeats the applied size to a sender whose resize crossed another viewer's: %s",
    async (_, resizesSeen) => {
      const pty = createMockPty();
      spawnMock.mockReturnValue(pty);
      const { createSession, handleWebSocket } = await loadModule();

      const session = createSession("project1", 1, "/workspace", "My Project");
      const first = createMockWs();
      const second = createMockWs();
      handleWebSocket(session.id, first);
      handleWebSocket(session.id, second);
      first._sent.length = 0;
      second._sent.length = 0;

      // The second viewer sends its size before the frame of the first one's
      // resize reaches it. It then takes 120x40, which the PTY no longer has.
      resize(first, 120, 40);
      resize(second, 80, 24, resizesSeen);
      expect(first._sent).toEqual([applied(80, 24)]);
      expect(second._sent).toEqual([applied(120, 40), applied(80, 24)]);

      // The repeated frame counts too: a viewer that has not seen it is told again,
      // and one that has seen each frame is not.
      resize(second, 81, 24, 1);
      expect(second._sent.slice(2)).toEqual([applied(81, 24)]);
      resize(second, 82, 24, 3);
      expect(second._sent).toHaveLength(3);
      expect(pty).toMatchObject({ cols: 82, rows: 24 });
    },
  );

  it("gives the PTY the size that a remaining viewer sent last when the viewer in use detaches", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const first = createMockWs();
    const second = createMockWs();
    const third = createMockWs();
    // It has sent no size, as a viewer in a hidden panel.
    const hidden = createMockWs();
    for (const ws of [first, second, third, hidden]) handleWebSocket(session.id, ws);
    resize(first, 110, 35);
    resize(second, 100, 30, 1);
    resize(first, 120, 40, 1);
    resize(third, 80, 24, 2);
    for (const ws of [first, second, third, hidden]) ws._sent.length = 0;

    third._trigger("close");
    vi.advanceTimersByTime(RESTORE_DELAY);
    expect(pty).toMatchObject({ cols: 120, rows: 40 });
    for (const ws of [first, second, hidden]) expect(ws._sent).toEqual([restored(120, 40)]);
    expect(third._sent).toEqual([]);

    // The frame counts as one that the viewer has seen.
    resize(first, 121, 40, 3);
    expect(first._sent).toHaveLength(1);

    // The PTY has the size of the first viewer, so nothing changes for it.
    second._trigger("close");
    vi.advanceTimersByTime(RESTORE_DELAY);
    expect(first._sent).toHaveLength(1);
    expect(pty.resize).toHaveBeenCalledTimes(6);
  });

  describe("the size of the PTY after a viewer left", () => {
    /** Viewers of one session that each sent a size, in this order. */
    async function sizedViewers(...sizes: Array<[cols: number, rows: number]>) {
      const pty = createMockPty();
      spawnMock.mockReturnValue(pty);
      const { createSession, handleWebSocket } = await loadModule();
      const session = createSession("project1", 1, "/workspace", "My Project");
      const attach = () => {
        const ws = createMockWs();
        handleWebSocket(session.id, ws);
        return ws;
      };
      const viewers = sizes.map(attach);
      sizes.forEach(([cols, rows], i) => resize(viewers[i], cols, rows, i));
      pty.resize.mockClear();
      const leave = (ws: ReturnType<typeof createMockWs>) => {
        ws._trigger("close");
        vi.advanceTimersByTime(RESTORE_DELAY);
      };
      return { pty, viewers, attach, leave };
    }

    it("stays when a remaining viewer has it, also when another one sent its size later", async () => {
      const { pty, viewers, leave } = await sizedViewers([120, 40], [80, 24], [120, 40], [90, 20]);
      const [a, c, b, d] = viewers;
      resize(b, 120, 40, 4);
      pty.resize.mockClear();

      leave(b);
      expect(pty.resize).not.toHaveBeenCalled();

      // The viewer that has the size now counts as the last one that sent its size.
      resize(c, 80, 24, 9);
      leave(c);
      expect(pty).toMatchObject({ cols: 120, rows: 40 });
      expect(a._sent.at(-1)).toBe(restored(120, 40));
      expect(d._sent.at(-1)).toBe(restored(120, 40));
    });

    it("comes from a viewer that the user can see, before a hidden one that sent its size later", async () => {
      const { pty, viewers, leave } = await sizedViewers([120, 40], [80, 24], [100, 30]);
      const [, c, b] = viewers;
      view(c, { hidden: true });

      leave(b);
      expect(pty).toMatchObject({ cols: 120, rows: 40 });
    });

    it("comes from a hidden viewer when the user can see none, and from one that is shown again", async () => {
      const { pty, viewers, leave } = await sizedViewers([120, 40], [80, 24], [90, 20], [100, 30]);
      const [a, c, d, b] = viewers;
      for (const ws of [a, c, d]) view(ws, { hidden: true });

      leave(b);
      expect(pty).toMatchObject({ cols: 90, rows: 20 });
      // The other hidden viewer sent its size later than this one.
      view(a, { hidden: false });
      leave(d);
      expect(pty).toMatchObject({ cols: 120, rows: 40 });
    });

    it("is the one that a viewer took as its own, and not the older one that it sent", async () => {
      const { pty, viewers, leave } = await sizedViewers([80, 24], [120, 40]);
      const [a, b] = viewers;
      view(a, { hidden: true, cols: 120, rows: 40 });
      expect(pty.resize).not.toHaveBeenCalled();

      leave(b);
      expect(pty.resize).not.toHaveBeenCalled();
    });

    it("comes from a viewer that only told its size when no other one is left", async () => {
      const { pty, viewers, attach, leave } = await sizedViewers([120, 40], [100, 30]);
      const [a, b] = viewers;
      const card = attach();
      view(card, { hidden: false, cols: 80, rows: 24 });
      expect(pty.resize).not.toHaveBeenCalled();

      leave(b);
      expect(pty).toMatchObject({ cols: 120, rows: 40 });
      leave(a);
      expect(pty).toMatchObject({ cols: 80, rows: 24 });
      expect(card._sent.at(-1)).toBe(restored(80, 24));
    });

    it("comes from a viewer that told its size once the user can see none with the present one", async () => {
      const { pty, viewers, attach } = await sizedViewers([120, 40]);
      const card = attach();
      view(card, { hidden: false, cols: 80, rows: 24 });
      vi.advanceTimersByTime(RESTORE_DELAY);
      expect(pty.resize).not.toHaveBeenCalled();

      view(viewers[0], { hidden: true });
      view(card, { hidden: false, cols: 90, rows: 20 });
      expect(pty.resize).not.toHaveBeenCalled();
      vi.advanceTimersByTime(RESTORE_DELAY);
      expect(pty).toMatchObject({ cols: 90, rows: 20 });
      expect(card._sent.at(-1)).toBe(restored(90, 20));
    });

    it("does not change when the page of the viewer in use reloads", async () => {
      const { pty, viewers, attach } = await sizedViewers([80, 24], [100, 30], [120, 40]);
      const [a, other, b] = viewers;
      a._sent.length = 0;
      // Another viewer left just before, which does not shorten the time.
      other._trigger("close");
      vi.advanceTimersByTime(RESTORE_DELAY - 1);
      b._trigger("close");
      vi.advanceTimersByTime(RESTORE_DELAY - 1);
      expect(pty.resize).not.toHaveBeenCalled();

      const reloaded = attach();
      resize(reloaded, 120, 40);
      expect(a._sent).toEqual([applied(120, 40)]);

      // A second reload has the whole time again.
      reloaded._trigger("close");
      vi.advanceTimersByTime(RESTORE_DELAY - 1);
      expect(pty.resize.mock.calls).toEqual([[120, 40]]);
      vi.advanceTimersByTime(1);
      expect(pty).toMatchObject({ cols: 80, rows: 24 });
    });
  });

  it("survives a PTY that has ended when the viewer in use detaches", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const first = createMockWs();
    const second = createMockWs();
    const third = createMockWs();
    for (const ws of [first, second, third]) handleWebSocket(session.id, ws);
    resize(first, 120, 40);
    resize(second, 100, 30, 1);
    resize(third, 80, 24, 2);
    first._sent.length = 0;

    // node-pty throws when the process is gone, which can be before the exit
    // event. An error in a close handler would end the server.
    pty.resize.mockReset().mockImplementation(() => {
      throw new Error("ioctl(2) failed, EBADF");
    });
    third._trigger("close");
    expect(() => vi.advanceTimersByTime(RESTORE_DELAY)).not.toThrow();
    expect(pty.resize).toHaveBeenCalledExactlyOnceWith(100, 30);
    expect(first._sent).toEqual([]);

    pty._emit("exit", { exitCode: 0 });
    second._trigger("close");
    vi.advanceTimersByTime(RESTORE_DELAY);
    expect(pty.resize).toHaveBeenCalledOnce();
  });

  it("#1661 carries the PTY's size on the replay, so a hidden viewer parses it at that size", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const first = createMockWs();
    handleWebSocket(session.id, first);
    first._trigger("message", Buffer.from(JSON.stringify({ type: "resize", cols: 164, rows: 29 })));

    const second = createMockWs();
    handleWebSocket(session.id, second);
    expect(JSON.parse(second._sent[0])).toMatchObject({ type: "replay", cols: 164, rows: 29 });
  });

  it("says on the replay whether an attached viewer has sent a size", async () => {
    spawnMock.mockReturnValue(createMockPty());
    const { createSession, handleWebSocket } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    const attach = () => {
      const ws = createMockWs();
      handleWebSocket(session.id, ws);
      return { ws, replay: JSON.parse(ws._sent[0]) };
    };

    const first = attach();
    expect(first.replay).not.toHaveProperty("sizedByView");
    // The first viewer is attached, but has sent no size.
    expect(attach().replay).not.toHaveProperty("sizedByView");

    resize(first.ws, 120, 40);
    expect(attach().replay).toMatchObject({ cols: 120, rows: 40, sizedByView: true });

    first.ws._trigger("close");
    expect(attach().replay).not.toHaveProperty("sizedByView");
  });

  it("MBI-TC-018 writes one log line when a viewer attaches and one when it detaches", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, destroySession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const first = createMockWs();
    handleWebSocket(session.id, first);
    const lines = expectConsole("info", "terminal.socket-");
    const line = (event: string, viewers: number) => ({
      event,
      sessionId: session.id,
      benchKey: "project1:1",
      viewers,
      at: new Date().toISOString(),
    });

    const second = createMockWs();
    handleWebSocket(session.id, second);
    second._trigger("close");
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      line("terminal.socket-attached", 2),
      line("terminal.socket-detached", 1),
    ]);

    // A destroyed session closes its sockets, and each one detaches once too.
    lines.length = 0;
    destroySession(session.id);
    first._trigger("close");
    expect(lines.map((l) => JSON.parse(l))).toEqual([line("terminal.socket-detached", 0)]);
  });

  it("sends ping at interval", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);
    ws._sent.length = 0;

    vi.advanceTimersByTime(30_000);
    expect(ws._sent.some((m: string) => JSON.parse(m).type === "ping")).toBe(true);
  });

  it("clears pong deadline when pong received", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    // Trigger ping
    vi.advanceTimersByTime(30_000);
    // Send pong
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "pong" })));
    // Wait past deadline: should NOT drop the socket
    vi.advanceTimersByTime(10_000);

    expect(ws.terminate).not.toHaveBeenCalled();
  });
});

describe("ghost sessions", () => {
  it("closes ghost session WS with 4410 after replay", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, destroyAllSessions } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    pty._emit("data", "before shutdown");

    // Simulate shutdown creating ghost
    destroyAllSessions();

    // Reload module to simulate restart with persisted data
    mockReaddirSync.mockReturnValue([`${session.id}.json`]);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        session: { ...session, status: "ended" },
        buffer: ["before shutdown"],
        persistedAt: new Date().toISOString(),
      }),
    );

    const { loadPersistedSessions, handleWebSocket: handleWs2, isLiveSession } = await loadModule();
    loadPersistedSessions();

    expect(isLiveSession(session.id)).toBe(false);

    const ws = createMockWs();
    handleWs2(session.id, ws);

    const replay = JSON.parse(ws._sent[0]);
    expect(replay.type).toBe("replay");
    expect(replay.lines).toEqual(["before shutdown"]);
    expect(ws.close).toHaveBeenCalledWith(4410, "Session ended");
  });

  it("loadPersistedSessions marks sessions as ended", async () => {
    mockReaddirSync.mockReturnValue(["term-123.json"]);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        session: {
          id: "term-123",
          benchKey: "project1:1",
          label: "Terminal 1",
          createdAt: "2026-01-01",
          status: "live",
        },
        buffer: ["data"],
        persistedAt: "2026-01-01",
      }),
    );

    const { loadPersistedSessions, getSession } = await loadModule();
    loadPersistedSessions();

    const session = getSession("term-123");
    expect(session?.status).toBe("ended");
  });

  it("PU-TC-060 puts none of the content of an unreadable session file in the log", async () => {
    mockReaddirSync.mockReturnValue(["broken.json"]);
    mockReadFileSync.mockReturnValue("token=hunter2");
    const warnings = expectConsole("warn", /session file/);

    const { loadPersistedSessions } = await loadModule();
    loadPersistedSessions();

    expect(warnings).toEqual([expect.stringContaining("broken.json")]);
    expect(warnings[0]).not.toContain("hunter2");
    expect(mockUnlinkSync).not.toHaveBeenCalled();
    expect(mockAtomicWrite).not.toHaveBeenCalled();
  });

  const laterId = "11111111-2222-4333-8444-555555555555";
  it.each([
    [
      "a scrollback that is not a list",
      { session: { id: laterId, benchKey: "project1:1" }, buffer: { chunks: ["data"] } },
    ],
    ["a session with no id", { session: { benchKey: "project1:1" }, buffer: ["data"] }],
    ["a session with no bench key", { session: { id: laterId }, buffer: ["data"] }],
  ])("PU-TC-060 leaves a session file with %s as it is", async (_name, content) => {
    mockReaddirSync.mockReturnValue(["later.json"]);
    mockReadFileSync.mockReturnValue(JSON.stringify(content));
    const warnings = expectConsole("warn", /session file/);

    const { loadPersistedSessions, getSession } = await loadModule();
    loadPersistedSessions();

    expect(warnings).toEqual([expect.stringContaining("later.json")]);
    expect(getSession(laterId)).toBeUndefined();
    expect(mockAtomicWrite).not.toHaveBeenCalled();
  });

  it("restores an unexpected exit and a launch failure, and replays both after a restart", async () => {
    const unexpectedExit = {
      exitCode: 137,
      signal: "SIGKILL",
      timeToExitMs: 2_700_000,
      endedAt: "2026-10-07T09:00:00.000Z",
    };
    const launchFailure = {
      class: "launch-failure",
      message: "Acme Agent failed to launch: exited in 0.4s.",
      actions: ["retry"],
    };
    mockReaddirSync.mockReturnValue(["11111111-2222-4333-8444-555555555555.json"]);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        session: {
          id: "11111111-2222-4333-8444-555555555555",
          benchKey: "project1:1",
          label: "Acme 1",
          createdAt: "2026-01-01",
          status: "ended",
          exitCode: 137,
          unexpectedExit,
        },
        buffer: ["data"],
        persistedAt: "2026-01-01",
        launchFailure,
      }),
    );

    const { loadPersistedSessions, getSession, handleWebSocket: handleWs } = await loadModule();
    mockAtomicWrite.mockClear();
    loadPersistedSessions();

    expect(getSession("11111111-2222-4333-8444-555555555555")?.unexpectedExit).toEqual(
      unexpectedExit,
    );
    const ws = createMockWs();
    handleWs("11111111-2222-4333-8444-555555555555", ws);
    const replay = JSON.parse(ws._sent[0]);
    expect(replay.unexpectedExit).toEqual(unexpectedExit);
    expect(replay.launchFailure).toEqual(launchFailure);
    // Re-persisting after load must not drop either one.
    const rewritten = JSON.parse(mockAtomicWrite.mock.calls.at(-1)?.[1] as string);
    expect(rewritten.session.unexpectedExit).toEqual(unexpectedExit);
    expect(rewritten.launchFailure).toEqual(launchFailure);
  });

  it("spends the correlation token of a restored session (AP-TC-084)", async () => {
    // A restart leaves the record addressable so its scrollback survives, but
    // there is no live agent behind it, so a hook POST quoting its id must be
    // rejected rather than raise a waiting notification.
    mockReaddirSync.mockReturnValue(["term-restored.json"]);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        session: {
          id: "term-restored",
          benchKey: "project1:1",
          label: "Acme 1",
          createdAt: "2026-01-01",
          command: "acme",
          status: "live",
        },
        buffer: ["data"],
        persistedAt: "2026-01-01",
      }),
    );

    const { loadPersistedSessions, getSession, isHookNotificationEligible } = await loadModule();
    loadPersistedSessions();

    expect(getSession("term-restored")).toBeDefined();
    expect(isHookNotificationEligible("term-restored")).toBe(false);
  });
});

describe("PTY exit", () => {
  it("records no unexpected exit for a plain shell, whatever killed it", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, getSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    vi.spyOn(Date, "now").mockImplementation(() => Date.parse("2030-01-01T00:00:00Z"));
    pty._emit("exit", { exitCode: 137 });

    expect(getSession(session.id)?.unexpectedExit).toBeUndefined();
  });

  it("updates session status and persists on exit", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, getSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    mockAtomicWrite.mockClear();

    pty._emit("exit", { exitCode: 42 });

    const updated = getSession(session.id);
    expect(updated?.status).toBe("ended");
    expect(updated?.exitCode).toBe(42);
    expect(mockAtomicWrite).toHaveBeenCalled();
  });

  it("sends exit message to connected WebSocket", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);
    ws._sent.length = 0;

    pty._emit("exit", { exitCode: 0 });

    // Only handleWebSocket's exitHandler sends to WS; createSession's onExit only persists
    const exitMsgs = ws._sent.filter((m: string) => JSON.parse(m).type === "exit");
    expect(exitMsgs).toHaveLength(1);
    expect(JSON.parse(exitMsgs[0])).toEqual({ type: "exit", code: 0 });
  });

  it("returns null when benchId portion after first colon is not a number", async () => {
    const { parseBenchKey } = await loadModule();
    // The first colon splits: projectId='proj', benchId=parseInt('with:colon:2')=NaN → returns null
    expect(parseBenchKey("proj:with:colon:2")).toBeNull();
  });

  it("returns null when there is no colon", async () => {
    const { parseBenchKey } = await loadModule();
    expect(parseBenchKey("nocolon")).toBeNull();
  });

  it("returns null when benchId is not a number", async () => {
    const { parseBenchKey } = await loadModule();
    expect(parseBenchKey("project1:abc")).toBeNull();
  });
});

describe("auto-clear agent-waiting notifications on input", () => {
  it("calls dismissBySession for a shell session on input", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "ls\n" })));

    expect(mockGetBench).toHaveBeenCalledWith("project1", 1);
    expect(mockDismissBySession).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project1" }),
      session.id,
    );
  });

  it("calls dismissBySession for input that core writes", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, writeToSession } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    pty._emit("data", "prompt: ");

    writeToSession(session.id, "the jig\r");
    vi.advanceTimersByTime(2000);

    // The input answers the prompt, so its quiet raises nothing.
    expect(mockCreateNotification).not.toHaveBeenCalled();

    expect(mockDismissBySession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectId: "project1" }),
      session.id,
    );
  });

  it("keeps the wait when core writes text that the user has yet to submit, also when it is echoed", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, writeToSession } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);
    pty._emit("data", "prompt: ");
    vi.advanceTimersByTime(2000);
    mockGetBench.mockReturnValue({
      id: 1,
      projectId: "project1",
      notifications: [{ id: "n1", type: "terminal-waiting", sourceSessionId: session.id }],
    });

    writeToSession(session.id, "the jig\nin two lines");
    pty._emit("data", "the jig");
    expect(pty.write).toHaveBeenCalledExactlyOnceWith("the jig\nin two lines");
    expect(mockDismissBySession).not.toHaveBeenCalled();
    expect(mockDismissWaitingForSession).not.toHaveBeenCalled();
    // The view did not write the text, so it cannot know that its echo ends no wait.
    expect(JSON.parse(ws._sent.at(-1))).toEqual({ type: "output", data: "the jig", redraw: true });

    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "\r" })));
    expect(mockDismissBySession).toHaveBeenCalledOnce();
  });

  it("does not break terminal input when dismissBySession throws", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    mockDismissBySession.mockImplementation(() => {
      throw new Error("bench gone");
    });
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    // Should not throw: error handling is symmetric for all terminal types
    expect(() => {
      ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "ls\n" })));
    }).not.toThrow();
    expect(pty.write).toHaveBeenCalledWith("ls\n");
  });
});

describe("terminal-waiting quiescence detection", () => {
  it("emits terminal-waiting notification after output quiesces for a shell session", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");

    pty._emit("data", "some output\r\n");
    expect(mockCreateNotification).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2000);

    expect(mockGetBench).toHaveBeenCalledWith("project1", 1);
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project1" }),
      "terminal-waiting",
      session.id,
      { label: session.label },
    );
  });

  it("resets the quiescence timer when more output arrives", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");

    pty._emit("data", "first chunk\r\n");
    vi.advanceTimersByTime(1000);
    expect(mockCreateNotification).not.toHaveBeenCalled();

    // More output resets the timer
    pty._emit("data", "second chunk\r\n");
    vi.advanceTimersByTime(1000);
    expect(mockCreateNotification).not.toHaveBeenCalled();

    // Full debounce after last output
    vi.advanceTimersByTime(1000);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("does not emit terminal-waiting after the session exits", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");

    pty._emit("data", "some output\r\n");
    pty._emit("exit", { exitCode: 0 });

    vi.advanceTimersByTime(2000);

    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("does not emit terminal-waiting after the session is destroyed", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, destroySession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");

    pty._emit("data", "some output\r\n");
    destroySession(session.id);

    vi.advanceTimersByTime(2000);

    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("cancels the quiescence timer and dismisses notifications when input is received", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    pty._emit("data", "prompt: ");

    // User types before quiescence timer fires
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "answer\n" })));

    // Timer would have fired here, but it was cancelled by input
    vi.advanceTimersByTime(2000);
    expect(mockCreateNotification).not.toHaveBeenCalled();

    expect(mockDismissBySession).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project1" }),
      session.id,
    );
  });

  it("still raises when the terminal reports its focus, which counts as no input", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket, getSessionInputCount } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    pty._emit("data", "prompt: ");
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "\x1b[I" })));
    vi.advanceTimersByTime(2000);

    expect(mockCreateNotification).toHaveBeenCalledOnce();
    expect(getSessionInputCount(session.id)).toBe(0);
  });

  it("MBI-TC-038 raises for a session that is quiet already when its last view closes", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    const views = [createMockWs(), createMockWs()];
    for (const ws of views) handleWebSocket(session.id, ws);

    pty._emit("data", "prompt: ");
    vi.advanceTimersByTime(1000);
    for (const ws of views) ws._trigger("close");

    vi.advanceTimersByTime(999);
    expect(mockCreateNotification).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mockCreateNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectId: "project1" }),
      "terminal-waiting",
      session.id,
      { label: session.label },
    );
  });

  it("keeps the quiescence timer of an idle session when the WebSocket reconnects", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws1 = createMockWs();
    handleWebSocket(session.id, ws1);

    // Terminal emits output then goes idle
    pty._emit("data", "prompt: ");

    // User navigates away before quiescence timer fires, and a new WS connects
    vi.advanceTimersByTime(1000);
    expect(mockCreateNotification).not.toHaveBeenCalled();

    const ws2 = createMockWs();
    handleWebSocket(session.id, ws2);

    // The timer still fires 2s after the last output, not after the reconnect
    vi.advanceTimersByTime(1000);
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project1" }),
      "terminal-waiting",
      session.id,
      { label: session.label },
    );
  });

  it("does not break terminal output on notification errors", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    mockGetBench.mockImplementation(() => {
      throw new Error("bench gone");
    });
    const { createSession } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");

    // Should not throw
    expect(() => {
      pty._emit("data", "some output\r\n");
      vi.advanceTimersByTime(2000);
    }).not.toThrow();
  });

  it("does not re-fire on WS reconnect when no fresh output has arrived since the last notification", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws1 = createMockWs();
    handleWebSocket(session.id, ws1);

    // Terminal emits output, then the quiescence timer fires once.
    pty._emit("data", "prompt: ");
    vi.advanceTimersByTime(2000);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);

    // Simulate WS reconnect with no further output: the user may have dismissed
    // the notification, but the underlying state has not changed. The reconnect
    // must not fire a fresh notification.
    const ws2 = createMockWs();
    handleWebSocket(session.id, ws2);
    vi.advanceTimersByTime(2000);

    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("re-fires after a reconnect when fresh output has arrived since the last notification", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws1 = createMockWs();
    handleWebSocket(session.id, ws1);

    pty._emit("data", "prompt: ");
    vi.advanceTimersByTime(2000);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);

    // Step the clock so the next output's timestamp is strictly later than
    // the notification's lastNotifiedAt (the strict-greater guard treats ties
    // as "no fresh output").
    vi.advanceTimersByTime(1);

    // Fresh output arrives after the previous notification (e.g. background
    // process printed). The next idle window should be eligible to re-notify.
    pty._emit("data", "more output\r\n");

    const ws2 = createMockWs();
    handleWebSocket(session.id, ws2);
    vi.advanceTimersByTime(2000);

    expect(mockCreateNotification).toHaveBeenCalledTimes(2);
  });

  it("dismisses waiting notifications when fresh PTY output arrives", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");

    // Wire a bench with a matching agent-waiting notification only after the
    // session id is known, so the pre-check finds something to dismiss.
    mockGetBench.mockReturnValue({
      id: 1,
      projectId: "project1",
      notifications: [
        {
          id: "notif-1",
          type: "agent-waiting",
          priority: "action-needed",
          sourceSessionId: session.id,
          createdAt: "2026-01-01",
        },
      ],
    });

    pty._emit("data", "the session resumes work\r\n");

    expect(mockDismissWaitingForSession).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project1" }),
      session.id,
      "output",
    );
  });

  it("dismisses waiting notifications when the process exits", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");

    pty._emit("exit", { exitCode: 0 });

    expect(mockDismissWaitingForSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectId: "project1" }),
      session.id,
      "exit",
    );
  });

  it("dismisses the waiting notifications that the state file kept over a restart", async () => {
    const bench = {
      id: 1,
      projectId: "project1",
      notifications: [
        { id: "n1", type: "agent-waiting", sourceSessionId: "gone" },
        { id: "n2", type: "agent-exited", sourceSessionId: "ended" },
        { id: "n3", type: "component-error" },
      ],
    };
    mockGetBenches.mockReturnValue([bench]);
    const { loadPersistedSessions } = await loadModule();

    // No session file is there, so the drop does not depend on one.
    loadPersistedSessions();

    expect(mockDismissWaitingForSession).toHaveBeenCalledExactlyOnceWith(bench, "gone", "restart");
  });

  it("skips the dismiss path when the bench has no waiting notifications", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    // Default mockGetBench returns notifications: [], so nothing to dismiss
    const { createSession } = await loadModule();

    createSession("project1", 1, "/workspace", "My Project");

    pty._emit("data", "some output\r\n");

    expect(mockDismissWaitingForSession).not.toHaveBeenCalled();
  });

  it("resets the notify-gate after user input so the next idle window with fresh output fires", async () => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();

    const session = createSession("project1", 1, "/workspace", "My Project");
    const ws = createMockWs();
    handleWebSocket(session.id, ws);

    // First idle window: notification fires.
    pty._emit("data", "prompt: ");
    vi.advanceTimersByTime(2000);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);

    // User types: this resets lastNotifiedAt so the next idle window can fire
    // even though the gate would otherwise still be held by the prior notify.
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "x" })));

    // Fresh output arrives (e.g. shell echo), then the shell idles again.
    vi.advanceTimersByTime(1);
    pty._emit("data", "x\r\nprompt: ");
    vi.advanceTimersByTime(2000);

    expect(mockCreateNotification).toHaveBeenCalledTimes(2);
  });
});

describe("the redraw that a resize or a look causes", () => {
  type Ws = ReturnType<typeof createMockWs>;

  const input = (ws: Ws, data: string) =>
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data })));

  // A session with a waiting notification and two views, of which the narrow one is
  // in use. It got that size long ago.
  async function waitingSession() {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    const attach = () => {
      const ws = createMockWs();
      handleWebSocket(session.id, ws);
      return ws;
    };
    const wide = attach();
    const narrow = attach();
    resize(wide, 120, 40);
    resize(narrow, 80, 24, 1);
    vi.advanceTimersByTime(60_000);
    mockGetBench.mockReturnValue({
      id: 1,
      projectId: "project1",
      notifications: [{ id: "n1", type: "agent-waiting", sourceSessionId: session.id }],
    });
    const dropped = (reason: string) => [expect.anything(), session.id, reason];
    return { pty, wide, narrow, attach, sessionId: session.id, dropped };
  }

  it.each<[string, (views: { wide: Ws; narrow: Ws }) => void]>([
    [
      "the view in use closes and leaves a wider one",
      ({ narrow }) => {
        narrow._trigger("close");
        vi.advanceTimersByTime(RESTORE_DELAY);
      },
    ],
    ["a view sends another size", ({ wide }) => resize(wide, 121, 40)],
    ["the terminal gains focus", ({ wide }) => input(wide, "\x1b[I")],
    ["the terminal loses focus", ({ wide }) => input(wide, "\x1b[O")],
    ["the user scrolls with the wheel", ({ wide }) => input(wide, "\x1b[<65;10;5M")],
    ["the user clicks and no focus report came", ({ wide }) => input(wide, "\x1b[<0;10;5M")],
  ])("keeps the waiting notification when %s, until output goes on", async (_, look) => {
    const { pty, wide, narrow, dropped } = await waitingSession();

    look({ wide, narrow });
    pty._emit("data", "the screen");
    vi.advanceTimersByTime(999);
    pty._emit("data", " drawn again");
    expect(mockDismissWaitingForSession).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    pty._emit("data", "the next step");
    expect(mockDismissWaitingForSession.mock.calls).toEqual([dropped("output")]);
  });

  it.each<[string, (narrow: Ws) => void]>([
    ["output goes on", () => vi.advanceTimersByTime(1000)],
    ["a view answers", (narrow) => input(narrow, "y")],
  ])("marks the redraw for each view, until %s", async (_, endWait) => {
    const { pty, wide, narrow } = await waitingSession();
    const output = (data: string) => {
      wide._sent.length = 0;
      pty._emit("data", data);
      expect(narrow._sent.at(-1)).toBe(wide._sent[0]);
      return JSON.parse(wide._sent[0]);
    };

    input(narrow, "\x1b[I");
    expect(output("the screen")).toEqual({ type: "output", data: "the screen", redraw: true });
    endWait(narrow);
    expect(output("the next step")).toEqual({ type: "output", data: "the next step" });
  });

  it("marks the redraw also for a view that is alone since, or that came since", async () => {
    const { pty, wide, narrow, attach } = await waitingSession();
    const redraw = { type: "output", data: "the screen", redraw: true };

    input(narrow, "\x1b[O");
    narrow._trigger("close");
    pty._emit("data", "the screen");
    expect(JSON.parse(wide._sent.at(-1))).toEqual(redraw);

    input(wide, "\x1b[O");
    const late = attach();
    pty._emit("data", "the screen");
    expect(JSON.parse(late._sent.at(-1))).toEqual(redraw);
  });

  it("still drops the notification for input and for the exit", async () => {
    const { pty, wide, narrow, sessionId, dropped } = await waitingSession();

    narrow._trigger("close");
    vi.advanceTimersByTime(RESTORE_DELAY);
    pty._emit("data", "the screen drawn again");
    input(wide, "y");
    expect(mockDismissBySession).toHaveBeenCalledExactlyOnceWith(expect.anything(), sessionId);

    pty._emit("exit", { exitCode: 0 });
    expect(mockDismissWaitingForSession.mock.calls).toEqual([dropped("exit")]);
  });

  it.each<[string, (steps: { redraw: () => void; dismiss: () => void }) => void]>([
    [
      "before",
      ({ redraw, dismiss }) => {
        redraw();
        dismiss();
      },
    ],
    [
      "after",
      ({ redraw, dismiss }) => {
        dismiss();
        redraw();
      },
    ],
  ])("raises no second wait for a redraw %s the user dismissed the first one", async (_, steps) => {
    const pty = createMockPty();
    spawnMock.mockReturnValue(pty);
    const { createSession, handleWebSocket } = await loadModule();
    const session = createSession("project1", 1, "/workspace", "My Project");
    const bench = { id: 1, projectId: "project1", notifications: [] as unknown[] };
    mockGetBench.mockReturnValue(bench);
    mockCreateNotification.mockImplementation((_bench, type, sourceSessionId) =>
      bench.notifications.push({ id: "n1", type, sourceSessionId }),
    );
    pty._emit("data", "prompt: ");
    vi.advanceTimersByTime(2000);
    expect(bench.notifications).toHaveLength(1);

    steps({
      redraw: () => {
        const ws = createMockWs();
        handleWebSocket(session.id, ws);
        resize(ws, 120, 40);
        vi.advanceTimersByTime(1);
        pty._emit("data", "prompt: ");
      },
      dismiss: () => void (bench.notifications = []),
    });
    vi.advanceTimersByTime(60_000);
    expect(bench.notifications).toEqual([]);

    // The program goes on by itself, so its next quiet is another wait.
    pty._emit("data", "done, next prompt: ");
    vi.advanceTimersByTime(2000);
    expect(bench.notifications).toHaveLength(1);
  });

  it("does not wait for a redraw when the size stays the same", async () => {
    const { pty, narrow, dropped } = await waitingSession();

    resize(narrow, 80, 24, 1);
    pty._emit("data", "the next step");
    expect(mockDismissWaitingForSession.mock.calls).toEqual([dropped("output")]);
  });
});
