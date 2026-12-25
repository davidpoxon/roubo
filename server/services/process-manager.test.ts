import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMockChild as _createMockChild } from "../test/fixtures.js";

function createMockChild(pid = 12345) {
  return _createMockChild(pid);
}

vi.mock("tree-kill", () => ({ default: vi.fn() }));

const mockSpawn = vi.fn();
vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

beforeEach(async () => {
  vi.resetModules();
  mockSpawn.mockReset();
});

const originalEnv = process.env;
afterEach(() => {
  process.env = originalEnv;
});

afterEach(() => {
  vi.useRealTimers();
});

async function loadModule() {
  const mod = await import("./process-manager.js");
  return mod;
}

describe("startProcess", () => {
  it("spawns a process and returns pid", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess } = await loadModule();

    const result = await startProcess("test-1", "node", ["app.js"], { PORT: "3000" }, "/cwd");

    expect(result).toEqual({ pid: 12345 });
    expect(mockSpawn).toHaveBeenCalledWith(
      "node",
      ["app.js"],
      expect.objectContaining({
        cwd: "/cwd",
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      }),
    );
  });

  it("strips ROUBO_ env vars from spawned process environment", async () => {
    process.env = { ...originalEnv, ROUBO_PRODUCTION: "1", ROUBO_PORT: "3333", MY_VAR: "kept" };
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess } = await loadModule();

    await startProcess("env-test", "node", ["app.js"], {}, "/cwd");

    const spawnedEnv = mockSpawn.mock.calls[0][2].env as Record<string, string>;
    expect(spawnedEnv.ROUBO_PRODUCTION).toBeUndefined();
    expect(spawnedEnv.ROUBO_PORT).toBeUndefined();
    expect(spawnedEnv.MY_VAR).toBe("kept");
  });

  it("kills existing process with same id", async () => {
    const treeKill = (await import("tree-kill")).default;
    const mockTreeKill = vi.mocked(treeKill);

    const child1 = createMockChild(11111);
    const child2 = createMockChild(22222);
    mockSpawn.mockReturnValueOnce(child1).mockReturnValueOnce(child2);

    const { startProcess } = await loadModule();

    startProcess("same-id", "node", ["a.js"], {}, "/cwd");
    // Starting with the same ID should trigger stopProcess on the first
    startProcess("same-id", "node", ["b.js"], {}, "/cwd");

    expect(mockTreeKill).toHaveBeenCalledWith(11111, "SIGTERM", expect.any(Function));
  });
});

describe("runProcess", () => {
  it("resolves with the exit code when the process closes", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    const promise = runProcess("run-ok", "echo", ["hi"], {}, "/cwd");
    child.emit("close", 0);

    await expect(promise).resolves.toEqual({ exitCode: 0, timedOut: false });
    expect(mockSpawn).toHaveBeenCalledWith(
      "echo",
      ["hi"],
      expect.objectContaining({ cwd: "/cwd", stdio: ["ignore", "pipe", "pipe"], shell: false }),
    );
  });

  it("resolves with a non-zero code on a failing close", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    const promise = runProcess("run-fail", "false", [], {}, "/cwd");
    child.emit("close", 2);

    await expect(promise).resolves.toEqual({ exitCode: 2, timedOut: false });
  });

  // #2030: with the code 0, a setup that was stopped counted as done.
  it("resolves with a non-zero code when a signal ends the command", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    const promise = runProcess("run-killed", "npm", ["ci"], {}, "/cwd");
    child.emit("close", null, "SIGTERM");

    await expect(promise).resolves.toEqual({ exitCode: 143, timedOut: false });
  });

  it("reports timedOut false when a process genuinely exits 124 (not sniffed)", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    // A process may legitimately exit with code 124 on its own; without a timer
    // firing it must NOT be labeled a timeout (#894).
    const promise = runProcess("run-124", "cmd", [], {}, "/cwd", 1000);
    child.emit("close", 124);

    await expect(promise).resolves.toEqual({ exitCode: 124, timedOut: false });
  });

  it("captures output into the log buffer readable via getProcessLogs", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess, getProcessLogs } = await loadModule();

    const promise = runProcess("run-logs", "node", ["x.js"], {}, "/cwd");
    child.stdout?.emit("data", Buffer.from("out line\n"));
    child.stderr?.emit("data", Buffer.from("err line\n"));
    child.emit("close", 0);
    await promise;

    expect(getProcessLogs("run-logs")).toEqual(["out line", "err line"]);
  });

  it("rejects when the process emits an error", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    const promise = runProcess("run-err", "missing", [], {}, "/cwd");
    child.emit("error", new Error("spawn ENOENT"));

    await expect(promise).rejects.toThrow("spawn ENOENT");
  });

  it("force-kills and resolves with code 124 and timedOut true when timeoutMs elapses", async () => {
    vi.useFakeTimers();
    const treeKill = (await import("tree-kill")).default;
    const mockTreeKill = vi.mocked(treeKill);
    mockTreeKill.mockReset();

    const child = createMockChild(77777);
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    const promise = runProcess("run-timeout", "sleep", ["999"], {}, "/cwd", 1000);
    vi.advanceTimersByTime(1000);

    expect(mockTreeKill).toHaveBeenCalledWith(77777, "SIGKILL", expect.any(Function));
    // timedOut is the explicit signal (#894): set true only on the timer path.
    await expect(promise).resolves.toEqual({ exitCode: 124, timedOut: true });
  });

  it("strips ROUBO_ env vars from the spawned environment", async () => {
    process.env = { ...originalEnv, ROUBO_PORT: "3333", KEEP_ME: "yes" };
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { runProcess } = await loadModule();

    const promise = runProcess("run-env", "node", ["x.js"], { EXTRA: "1" }, "/cwd");
    child.emit("close", 0);
    await promise;

    const spawnedEnv = mockSpawn.mock.calls[0][2].env as Record<string, string>;
    expect(spawnedEnv.ROUBO_PORT).toBeUndefined();
    expect(spawnedEnv.KEEP_ME).toBe("yes");
    expect(spawnedEnv.EXTRA).toBe("1");
  });
});

describe("log capture", () => {
  it("captures stdout and stderr", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessLogs } = await loadModule();

    startProcess("log-test", "node", ["app.js"], {}, "/cwd");

    child.stdout?.emit("data", Buffer.from("stdout line 1\nstdout line 2\n"));
    child.stderr?.emit("data", Buffer.from("stderr line 1\n"));

    const logs = getProcessLogs("log-test");
    expect(logs).toEqual(["stdout line 1", "stdout line 2", "stderr line 1"]);
  });

  it("exposes structured lines with source and ts via getProcessLogLines", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessLogLines } = await loadModule();

    startProcess("structured-test", "node", ["app.js"], {}, "/cwd");

    child.stdout?.emit("data", Buffer.from("out\n"));
    child.stderr?.emit("data", Buffer.from("err\n"));

    const lines = getProcessLogLines("structured-test");
    expect(lines.map((l) => ({ source: l.source, text: l.text }))).toEqual([
      { source: "stdout", text: "out" },
      { source: "stderr", text: "err" },
    ]);
    // Every line carries a parseable ISO timestamp.
    for (const line of lines) {
      expect(Number.isNaN(Date.parse(line.ts))).toBe(false);
    }
  });

  it("rotates logs at MAX_LOG_LINES (5000)", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessLogs } = await loadModule();

    startProcess("rotate-test", "node", ["app.js"], {}, "/cwd");

    // Push 5010 lines
    for (let i = 0; i < 5010; i++) {
      child.stdout?.emit("data", Buffer.from(`line-${i}\n`));
    }

    const logs = getProcessLogs("rotate-test", 5000);
    expect(logs.length).toBe(5000);
    // Oldest lines should have been shifted out
    expect(logs[0]).toBe("line-10");
    expect(logs[logs.length - 1]).toBe("line-5009");
  });
});

describe("process events", () => {
  it("close event sets alive:false and exitCode", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessStatus } = await loadModule();

    startProcess("close-test", "node", ["app.js"], {}, "/cwd");
    expect(getProcessStatus("close-test")).toEqual({ alive: true, exitCode: null });

    child.emit("close", 1);

    expect(getProcessStatus("close-test")).toEqual({ alive: false, exitCode: 1 });
  });

  it("error event sets alive:false and pushes error log", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessStatus, getProcessLogs } = await loadModule();

    startProcess("error-test", "node", ["app.js"], {}, "/cwd");

    child.emit("error", new Error("spawn ENOENT"));

    expect(getProcessStatus("error-test")).toEqual({ alive: false, exitCode: null });
    const logs = getProcessLogs("error-test");
    expect(logs).toContainEqual("[process error] spawn ENOENT");
  });
});

describe("getProcessStatus", () => {
  it("returns alive:false for unknown id", async () => {
    const { getProcessStatus } = await loadModule();
    expect(getProcessStatus("unknown")).toEqual({ alive: false, exitCode: null });
  });
});

describe("getProcessLogs", () => {
  it("returns empty for unknown id", async () => {
    const { getProcessLogs } = await loadModule();
    expect(getProcessLogs("unknown")).toEqual([]);
  });

  it("returns tail slice for known process", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessLogs } = await loadModule();

    startProcess("tail-test", "node", ["app.js"], {}, "/cwd");

    for (let i = 0; i < 10; i++) {
      child.stdout?.emit("data", Buffer.from(`line-${i}\n`));
    }

    const logs = getProcessLogs("tail-test", 3);
    expect(logs).toEqual(["line-7", "line-8", "line-9"]);
  });
});

describe("getProcessPid", () => {
  it("returns pid for known process", async () => {
    const child = createMockChild(99999);
    mockSpawn.mockReturnValue(child);
    const { startProcess, getProcessPid } = await loadModule();

    startProcess("pid-test", "node", ["app.js"], {}, "/cwd");
    expect(getProcessPid("pid-test")).toBe(99999);
  });

  it("returns undefined for unknown id", async () => {
    const { getProcessPid } = await loadModule();
    expect(getProcessPid("unknown")).toBeUndefined();
  });
});

describe("stopProcess", () => {
  it("resolves for unknown process", async () => {
    const { stopProcess } = await loadModule();
    await expect(stopProcess("unknown")).resolves.toBeUndefined();
  });

  it("resolves for dead process", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, stopProcess } = await loadModule();

    startProcess("dead-proc", "node", ["app.js"], {}, "/cwd");
    child.emit("close", 0);

    await expect(stopProcess("dead-proc")).resolves.toBeUndefined();
  });

  it("sends SIGTERM then SIGKILL after timeout", async () => {
    vi.useFakeTimers();

    const treeKill = (await import("tree-kill")).default;
    const mockTreeKill = vi.mocked(treeKill);
    mockTreeKill.mockReset();

    const child = createMockChild(55555);
    mockSpawn.mockReturnValue(child);
    const { startProcess, stopProcess } = await loadModule();

    startProcess("kill-test", "node", ["app.js"], {}, "/cwd");

    const stopPromise = stopProcess("kill-test");

    // SIGTERM should have been sent immediately
    expect(mockTreeKill).toHaveBeenCalledWith(55555, "SIGTERM", expect.any(Function));

    // Advance past the 5s timeout
    vi.advanceTimersByTime(5000);

    // SIGKILL should now have been sent
    expect(mockTreeKill).toHaveBeenCalledWith(55555, "SIGKILL", expect.any(Function));

    // The SIGKILL callback fires once the signal is sent, before the child's
    // exit. The stop resolves on the exit, not on the callback (#1387).
    let stopped = false;
    void stopPromise.then(() => {
      stopped = true;
    });
    const sigkillCall = mockTreeKill.mock.calls.find((c) => c[1] === "SIGKILL");
    if (!sigkillCall) throw new Error("expected SIGKILL call");
    const sigkillCallback = sigkillCall[2] as () => void;
    sigkillCallback();
    await Promise.resolve();
    expect(stopped).toBe(false);

    child.emit("exit", null, "SIGKILL");
    await stopPromise;
  });

  it("gives up when the SIGKILL fails, since no exit is coming (#1387)", async () => {
    vi.useFakeTimers();

    const treeKill = (await import("tree-kill")).default;
    const mockTreeKill = vi.mocked(treeKill);
    mockTreeKill.mockReset();
    mockTreeKill.mockImplementation((_pid, signal, cb) => {
      if (signal === "SIGKILL") cb?.(new Error("kill EPERM"));
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const child = createMockChild(88888);
    mockSpawn.mockReturnValue(child);
    const { startProcess, stopProcess, getProcessStatus } = await loadModule();

    await startProcess("eperm-test", "node", ["app.js"], {}, "/cwd");
    const stopPromise = stopProcess("eperm-test");
    vi.advanceTimersByTime(5000);
    await stopPromise;

    expect(getProcessStatus("eperm-test").alive).toBe(false);
    expect(warn).toHaveBeenCalledWith("SIGKILL failed for PID 88888:", "kill EPERM");
    warn.mockRestore();
  });

  it("resolves on exit even when the close never comes (#1387)", async () => {
    // An orphaned grandchild that tree-kill cannot find keeps the stdio pipes
    // open, so 'close' never fires. The stop must not wait for it.
    const child = createMockChild(66666);
    mockSpawn.mockReturnValue(child);
    const { startProcess, stopProcess, getProcessStatus } = await loadModule();

    await startProcess("orphan-test", "node", ["app.js"], {}, "/cwd");
    const stopPromise = stopProcess("orphan-test");
    child.emit("exit", 0, null);
    await stopPromise;

    expect(getProcessStatus("orphan-test").alive).toBe(false);
  });

  it("resolves at once for a child that has exited while its close is pending (#1387)", async () => {
    const child = createMockChild(77777);
    mockSpawn.mockReturnValue(child);
    const { startProcess, stopProcess } = await loadModule();

    await startProcess("exited-test", "node", ["app.js"], {}, "/cwd");
    Object.assign(child, { exitCode: 0 });
    child.emit("exit", 0, null);

    await expect(stopProcess("exited-test")).resolves.toBeUndefined();
  });

  it("leaves an entry that replaced the stopped process under its id (#1387)", async () => {
    const first = createMockChild(33333);
    const second = createMockChild(44444);
    mockSpawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { startProcess, stopProcess, runProcess, getProcessPid } = await loadModule();

    await startProcess("replace-test", "node", ["app.js"], {}, "/cwd");
    const stopPromise = stopProcess("replace-test");
    // runProcess registers under the id without stopping what is there.
    const running = runProcess("replace-test", "node", ["task.js"], {}, "/cwd");
    first.emit("exit", null, "SIGTERM");
    await stopPromise;

    expect(getProcessPid("replace-test")).toBe(44444);
    second.emit("close", 0);
    await running;
  });

  it("keeps a process restarted under the same id when the old one closes late (#1387)", async () => {
    vi.useFakeTimers();

    const treeKill = (await import("tree-kill")).default;
    const mockTreeKill = vi.mocked(treeKill);
    mockTreeKill.mockReset();

    const first = createMockChild(11111);
    const second = createMockChild(22222);
    mockSpawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { startProcess, stopProcess, getProcessPid, getProcessStatus } = await loadModule();

    await startProcess("restart-test", "node", ["app.js"], {}, "/cwd");

    // The old process ignores SIGTERM, so the stop escalates to SIGKILL, and
    // tree-kill calls back before the child's close arrives.
    const stopPromise = stopProcess("restart-test");
    vi.advanceTimersByTime(5000);
    const sigkillCall = mockTreeKill.mock.calls.find((c) => c[1] === "SIGKILL");
    if (!sigkillCall) throw new Error("expected SIGKILL call");
    (sigkillCall[2] as () => void)();
    await Promise.resolve();

    // Restart under the same id, then deliver the old process's exit, and its
    // close only after the new process is registered.
    const restartPromise = startProcess("restart-test", "node", ["app.js"], {}, "/cwd");
    await Promise.resolve();
    first.emit("exit", null, "SIGKILL");
    await stopPromise;
    await restartPromise;
    first.emit("close", null);

    expect(getProcessPid("restart-test")).toBe(22222);
    expect(getProcessStatus("restart-test").alive).toBe(true);
  });
});

describe("clearProcessLogs", () => {
  it("removes stored logs so subsequent reads return empty", async () => {
    const { storeCommandLogs, clearProcessLogs, getProcessLogs } = await loadModule();

    storeCommandLogs("clear-test", "old line\n", "");
    expect(getProcessLogs("clear-test")).toEqual(["old line"]);

    clearProcessLogs("clear-test");
    expect(getProcessLogs("clear-test")).toEqual([]);
  });

  it("is a no-op for unknown ids", async () => {
    const { clearProcessLogs } = await loadModule();
    expect(() => clearProcessLogs("nonexistent")).not.toThrow();
  });
});

describe("storeCommandLogs", () => {
  it("stores stdout and stderr lines under the given id", async () => {
    const { storeCommandLogs, getProcessLogs } = await loadModule();

    storeCommandLogs("cmd-test", "line1\nline2\n", "err1\n");

    expect(getProcessLogs("cmd-test")).toEqual(["line1", "line2", "err1"]);
  });

  it("appends to existing logs for a running process", async () => {
    const child = createMockChild();
    mockSpawn.mockReturnValue(child);
    const { startProcess, storeCommandLogs, getProcessLogs } = await loadModule();

    startProcess("append-test", "node", ["app.js"], {}, "/cwd");
    child.stdout?.emit("data", Buffer.from("from-process\n"));

    storeCommandLogs("append-test", "from-command\n", "");

    expect(getProcessLogs("append-test")).toEqual(["from-process", "from-command"]);
  });

  it("skips empty output", async () => {
    const { storeCommandLogs, getProcessLogs } = await loadModule();

    storeCommandLogs("empty-test", "", "");

    expect(getProcessLogs("empty-test")).toEqual([]);
  });
});

describe("stopAllProcesses", () => {
  it("stops all tracked processes", async () => {
    const treeKill = (await import("tree-kill")).default;
    const mockTreeKill = vi.mocked(treeKill);
    mockTreeKill.mockReset();

    const child1 = createMockChild(10001);
    const child2 = createMockChild(10002);
    mockSpawn.mockReturnValueOnce(child1).mockReturnValueOnce(child2);

    const { startProcess, stopAllProcesses } = await loadModule();

    startProcess("proc-1", "node", ["a.js"], {}, "/cwd");
    startProcess("proc-2", "node", ["b.js"], {}, "/cwd");

    // Simulate processes closing after SIGTERM
    mockTreeKill.mockImplementation((_pid, _signal, cb) => {
      // Simulate the child exiting on SIGTERM: 'exit', then 'close', as a
      // real child reports it
      if (_signal === "SIGTERM") {
        for (const [pid, child] of [
          [10001, child1],
          [10002, child2],
        ] as const) {
          if (_pid !== pid) continue;
          child.emit("exit", 0, null);
          child.emit("close", 0);
        }
      }
      if (cb) cb();
    });

    await stopAllProcesses();

    expect(mockTreeKill).toHaveBeenCalledWith(10001, "SIGTERM", expect.any(Function));
    expect(mockTreeKill).toHaveBeenCalledWith(10002, "SIGTERM", expect.any(Function));
  });
});
