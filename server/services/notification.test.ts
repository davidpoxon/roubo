import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";

vi.mock("./state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("./state.js")>()).toPersistedBench,
}));

vi.mock("./sse.js", () => ({
  broadcast: vi.fn(),
}));

// Notifications persist through a background guard on the in-memory bench map.
// Mock the bench-manager boundary so the guard is controllable and the real,
// heavy module stays out of these unit tests. Default: the bench is live.
const benchManagerMocks = vi.hoisted(() => ({
  isBenchLive: vi.fn<(projectId: string, benchId: number) => boolean>(() => true),
}));
vi.mock("./bench-manager.js", () => benchManagerMocks);

import type { Bench } from "@roubo/shared";
import * as stateService from "./state.js";
import * as sseService from "./sse.js";
import { makeBench } from "../test/fixtures.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";
import {
  createNotification,
  dismissBenchLevelForBench,
  dismissBySession,
  dismissOne,
  dismissWaitingForSession,
  getNotifications,
  markWaitSeen,
  noteHookReport,
} from "./notification.js";

const mockUpdateBench = vi.mocked(stateService.updateBench);
const mockBroadcast = vi.mocked(sseService.broadcast);

beforeEach(() => {
  vi.clearAllMocks();
  benchManagerMocks.isBenchLive.mockReturnValue(true);
  // The routine lines of each raise and drop of a waiting notification.
  allowConsole("info", /^\[notifications\] stack-(raise|drop) /);
});

describe("createNotification", () => {
  it("creates a notification, adds it to bench, and persists", () => {
    const bench = makeBench();

    const result = createNotification(bench, "bench-ready");

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0]).toBe(result);
    expect(result.type).toBe("bench-ready");
    expect(result.priority).toBe("info");
    expect(result.id).toBeTypeOf("string");
    expect(result.createdAt).toBeTypeOf("string");
    expect(result.sourceSessionId).toBeUndefined();
    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({ notifications: bench.notifications }),
    );
    expect(mockBroadcast).toHaveBeenCalledWith({
      type: "notifications",
      projectId: "test-project",
      benchId: 1,
      notifications: bench.notifications,
    });
  });

  it("preserves benchSetupComplete when persisting (#997)", () => {
    // updateBench replaces the whole record, so omitting the flag would erase it
    // from state.json, and initialize hydrates an absent flag as `true`. The
    // bench-error notification fires on the failed-setup path that must stay
    // retryable, so a dropped `false` would make a failed setup look complete.
    const bench = makeBench({ benchSetupComplete: false });

    createNotification(bench, "bench-error");

    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({ benchSetupComplete: false }),
    );
  });

  it("does not persist a bench teardown already cleared (#1191)", () => {
    // A late PTY-driven notification must not write the bench back into
    // state.json: the record would outlive the cleared bench, block unregister
    // and hydrate back into the UI on the next launch.
    benchManagerMocks.isBenchLive.mockReturnValue(false);
    const bench = makeBench();

    const result = createNotification(bench, "terminal-waiting", "session-1");

    expect(result).toBeDefined();
    expect(mockUpdateBench).not.toHaveBeenCalled();
    // The in-memory notification and its SSE broadcast still happen; only the
    // durable write is suppressed.
    expect(bench.notifications).toHaveLength(1);
    expect(mockBroadcast).toHaveBeenCalled();
  });

  it("assigns action-needed priority for agent-waiting", () => {
    const bench = makeBench();
    const result = createNotification(bench, "agent-waiting", "session-1");
    expect(result.priority).toBe("action-needed");
  });

  it("assigns action-needed priority for bench-error", () => {
    const bench = makeBench();
    const result = createNotification(bench, "bench-error");
    expect(result.priority).toBe("action-needed");
  });

  it("assigns action-needed priority for component-error", () => {
    const bench = makeBench();
    const result = createNotification(bench, "component-error");
    expect(result.priority).toBe("action-needed");
  });

  it("assigns action-needed priority for agent-exited", () => {
    const bench = makeBench();
    const result = createNotification(bench, "agent-exited", "session-1");
    expect(result.priority).toBe("action-needed");
  });

  it("assigns info priority for bench-ready", () => {
    const bench = makeBench();
    const result = createNotification(bench, "bench-ready");
    expect(result.priority).toBe("info");
  });

  it("assigns action-needed priority for terminal-waiting", () => {
    const bench = makeBench();
    const result = createNotification(bench, "terminal-waiting", "session-1");
    expect(result.priority).toBe("action-needed");
  });

  it("deduplicates terminal-waiting for the same session", () => {
    const bench = makeBench();

    const first = createNotification(bench, "terminal-waiting", "session-1");
    vi.clearAllMocks();

    const second = createNotification(bench, "terminal-waiting", "session-1");

    expect(second).toBe(first);
    expect(bench.notifications).toHaveLength(1);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("stores metadata on the notification", () => {
    const bench = makeBench();
    const result = createNotification(bench, "bench-error", undefined, { step: "setup" });
    expect(result.metadata).toEqual({ step: "setup" });
  });

  it("deduplicates when same type and sourceSessionId exist", () => {
    const bench = makeBench();

    const first = createNotification(bench, "agent-waiting", "session-1");
    vi.clearAllMocks();

    const second = createNotification(bench, "agent-waiting", "session-1");

    expect(second).toBe(first);
    expect(bench.notifications).toHaveLength(1);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("deduplicates when same type and both sourceSessionId are undefined", () => {
    const bench = makeBench();

    const first = createNotification(bench, "bench-ready");
    vi.clearAllMocks();

    const second = createNotification(bench, "bench-ready");

    expect(second).toBe(first);
    expect(bench.notifications).toHaveLength(1);
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("does not deduplicate when type differs", () => {
    const bench = makeBench();

    createNotification(bench, "agent-exited", "session-1");
    createNotification(bench, "agent-waiting", "session-1");

    expect(bench.notifications).toHaveLength(2);
  });

  it("does not deduplicate when sourceSessionId differs", () => {
    const bench = makeBench();

    createNotification(bench, "agent-exited", "session-1");
    createNotification(bench, "agent-exited", "session-2");

    expect(bench.notifications).toHaveLength(2);
  });

  it("stores sourceSessionId on the notification", () => {
    const bench = makeBench();

    const result = createNotification(bench, "agent-waiting", "session-abc");

    expect(result.sourceSessionId).toBe("session-abc");
  });

  it("generates unique IDs for each notification", () => {
    const bench = makeBench();
    const first = createNotification(bench, "agent-exited", "session-1");
    const second = createNotification(bench, "bench-ready");

    expect(first.id).not.toBe(second.id);
  });

  it("preserves injectedJigId when persisting", () => {
    const bench = makeBench({ injectedJigId: "my-jig" });

    createNotification(bench, "bench-ready");

    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({ injectedJigId: "my-jig" }),
    );
  });

  it("preserves injectedJigSource when persisting", () => {
    const bench = makeBench({
      injectedJigId: "my-jig",
      injectedJigSource: "issue-type-mapping",
    });

    createNotification(bench, "bench-ready");

    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({ injectedJigSource: "issue-type-mapping" }),
    );
  });

  it("assigns action-needed priority for agent-launch-failed", () => {
    const bench = makeBench();
    const result = createNotification(bench, "agent-launch-failed");
    expect(result.priority).toBe("action-needed");
  });

  it("assigns action-needed priority for agent-exited-unexpectedly", () => {
    const bench = makeBench();
    const result = createNotification(bench, "agent-exited-unexpectedly", "session-1");
    expect(result.priority).toBe("action-needed");
  });

  it("stores the unexpected exit on the notification, scoped to its session", () => {
    const bench = makeBench();
    const exit = {
      exitCode: 137,
      signal: "SIGKILL",
      timeToExitMs: 2_700_000,
      endedAt: "2026-10-07T09:00:00.000Z",
    };

    const result = createNotification(
      bench,
      "agent-exited-unexpectedly",
      "session-1",
      { label: "Session 1" },
      undefined,
      exit,
    );

    expect(result.unexpectedExit).toEqual(exit);
    expect(result.sourceSessionId).toBe("session-1");
    expect(mockUpdateBench).toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "notifications", benchId: bench.id }),
    );
  });

  it("replaces the unexpected exit on a repeat for the same session and persists it", () => {
    const bench = makeBench();
    const base = { timeToExitMs: 60_000, endedAt: "2026-10-07T09:00:00.000Z" };
    createNotification(bench, "agent-exited-unexpectedly", "session-1", undefined, undefined, {
      ...base,
      exitCode: 3,
      signal: null,
    });
    mockUpdateBench.mockClear();

    createNotification(bench, "agent-exited-unexpectedly", "session-1", undefined, undefined, {
      ...base,
      exitCode: 137,
      signal: "SIGKILL",
    });

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].unexpectedExit?.signal).toBe("SIGKILL");
    expect(mockUpdateBench).toHaveBeenCalledTimes(1);
  });

  it("does not persist a repeat that carries the identical unexpected exit", () => {
    const bench = makeBench();
    const exit = {
      exitCode: 137,
      signal: "SIGKILL",
      timeToExitMs: 60_000,
      endedAt: "2026-10-07T09:00:00.000Z",
    };
    createNotification(bench, "agent-exited-unexpectedly", "session-1", undefined, undefined, exit);
    mockUpdateBench.mockClear();

    createNotification(bench, "agent-exited-unexpectedly", "session-1", undefined, undefined, {
      ...exit,
    });

    expect(mockUpdateBench).not.toHaveBeenCalled();
  });

  it("assigns info priority for agent-fallback", () => {
    const bench = makeBench();
    const result = createNotification(bench, "agent-fallback");
    expect(result.priority).toBe("info");
  });

  it("stores launchFailure on the notification", () => {
    const bench = makeBench();
    const failure = {
      class: "missing-binary" as const,
      message: 'Acme Agent could not start: the "acme" CLI was not found.',
      guidance: "Install the agent CLI. Tried: /usr/bin/acme, /opt/acme/bin/acme.",
      actions: ["open-plugin-settings" as const, "retry" as const],
    };

    const result = createNotification(bench, "agent-launch-failed", undefined, undefined, failure);

    expect(result.launchFailure).toEqual(failure);
  });

  it("redacts captured output in launchFailure before persisting (NFR-004)", () => {
    const bench = makeBench();
    const failure = {
      class: "launch-failure" as const,
      message: "Acme Agent failed to launch: exited in 0.2s.",
      actions: [],
      capturedOutput: "Authorization: Bearer ghp_1234567890abcdef1234567890abcdef1234",
    };

    const result = createNotification(bench, "agent-launch-failed", undefined, undefined, failure);

    expect(result.launchFailure?.capturedOutput).not.toContain(
      "ghp_1234567890abcdef1234567890abcdef1234",
    );
    expect(result.launchFailure?.capturedOutput).toContain("[REDACTED]");
  });

  it("overwrites the stale launchFailure on a repeat failure and persists it (dedupe fix)", () => {
    const bench = makeBench();
    const first = createNotification(bench, "agent-launch-failed", undefined, undefined, {
      class: "missing-binary" as const,
      message: "first failure",
      actions: [] as const,
    });
    vi.clearAllMocks();

    const second = createNotification(bench, "agent-launch-failed", undefined, undefined, {
      class: "launch-failure" as const,
      message: "second failure",
      actions: [] as const,
    });

    // Previously this branch mutated the in-memory record but never called
    // updateBench or broadcast, so a second failure's detail never reached
    // state.json or an already-open dashboard.
    expect(second).toBe(first);
    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].launchFailure?.message).toBe("second failure");
    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({
        notifications: expect.arrayContaining([
          expect.objectContaining({
            launchFailure: expect.objectContaining({ message: "second failure" }),
          }),
        ]),
      }),
    );
    expect(mockBroadcast).toHaveBeenCalled();
  });

  it("clears a stale launchFailure when a repeat carries only a message", () => {
    const bench = makeBench();
    createNotification(bench, "agent-launch-failed", undefined, undefined, {
      class: "missing-binary" as const,
      message: "structured failure",
      actions: [] as const,
    });

    createNotification(bench, "agent-launch-failed", undefined, { message: "no agent resolved" });

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].launchFailure).toBeUndefined();
    expect(bench.notifications[0].metadata).toEqual({ message: "no agent resolved" });
  });

  it("does not persist or broadcast a repeat whose payload is unchanged", () => {
    // terminal.ts repeats agent-waiting with the same label on every idle tick.
    const bench = makeBench();
    createNotification(bench, "agent-waiting", "s1", { label: "Claude" });
    vi.clearAllMocks();

    createNotification(bench, "agent-waiting", "s1", { label: "Claude" });

    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("persists the full bench record on a repeat, not a hand-listed subset", () => {
    // updateBench replaces the whole record, so any field left out of the write
    // is erased from state.json.
    const bench = makeBench({
      variant: "testbench",
      focusedSpecPath: "specs/a",
      components: {
        backend: {
          name: "backend",
          status: "running",
          setupComplete: false,
          url: "http://localhost:5000",
        },
      },
      baseBranch: "main",
      baseCommit: "abc1234",
      injectedJigId: "feature-dev",
      injectedJigSource: "app",
      benchSetupComplete: false,
    });
    createNotification(bench, "agent-waiting", "s1", { label: "first" });
    vi.clearAllMocks();

    createNotification(bench, "agent-waiting", "s1", { label: "second" });

    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "testbench",
        focusedSpecPath: "specs/a",
        componentSetupState: { backend: false },
        componentUrls: { backend: "http://localhost:5000" },
        baseBranch: "main",
        baseCommit: "abc1234",
        injectedJigId: "feature-dev",
        injectedJigSource: "app",
        benchSetupComplete: false,
      }),
    );
  });
});

describe("the origin of a waiting notification", () => {
  const hook = { origin: "hook" };
  const quiet = { label: "Agent" };

  it("is quiescence when no hook reported the wait", () => {
    const bench = makeBench();
    createNotification(bench, "agent-waiting", "origin-quiet", quiet);
    createNotification(bench, "terminal-waiting", "origin-shell", { label: "Shell" });
    expect(bench.notifications.map((n) => n.metadata)).toEqual([
      { label: "Agent", origin: "quiescence" },
      { label: "Shell", origin: "quiescence" },
    ]);
  });

  it("stays hook when the terminal then goes quiet", () => {
    const bench = makeBench();
    const raised = createNotification(bench, "agent-waiting", "origin-live", hook);
    createNotification(bench, "agent-waiting", "origin-live", quiet);
    expect(bench.notifications).toEqual([raised]);
    expect(raised.metadata).toEqual({ label: "Agent", origin: "hook" });
  });

  it("becomes hook when a hook reports a wait that was inferred", () => {
    const bench = makeBench();
    const raised = createNotification(bench, "agent-waiting", "origin-late", quiet);
    createNotification(bench, "agent-waiting", "origin-late", hook);
    expect(raised.metadata).toEqual({ label: "Agent", origin: "hook" });
  });

  it("is hook for a raise after the agent repainted, until the user types", () => {
    const bench = makeBench();
    const origin = () => bench.notifications[0]?.metadata?.origin;
    createNotification(bench, "agent-waiting", "origin-repaint", hook);

    dismissWaitingForSession(bench, "origin-repaint", "output");
    createNotification(bench, "agent-waiting", "origin-repaint", quiet);
    expect(origin()).toBe("hook");

    dismissBySession(bench, "origin-repaint");
    createNotification(bench, "agent-waiting", "origin-repaint", quiet);
    expect(origin()).toBe("quiescence");
  });

  it("is hook after a report of the hook that raised nothing", () => {
    const bench = makeBench();
    noteHookReport("origin-silent");
    const raised = createNotification(bench, "agent-waiting", "origin-silent", quiet);
    expect(raised.metadata?.origin).toBe("hook");
  });

  it("is not hook for another session of the bench", () => {
    const bench = makeBench();
    createNotification(bench, "agent-waiting", "origin-one", hook);
    const other = createNotification(bench, "agent-waiting", "origin-two", quiet);
    expect(other.metadata?.origin).toBe("quiescence");
  });
});

describe("the stack lines of the log", () => {
  const stackLines = () => expectConsole("info", "[notifications] stack-");

  it("has one raise line with the origin, and none for a repeat", () => {
    const lines = stackLines();
    const bench = makeBench();
    createNotification(bench, "agent-waiting", "log-raise", { origin: "hook" });
    createNotification(bench, "agent-waiting", "log-raise", { label: "Agent" });
    createNotification(bench, "terminal-waiting", "log-shell", { label: "Shell" });
    expect(lines).toEqual([
      "[notifications] stack-raise type=agent-waiting bench=test-project:1 session=log-raise origin=hook",
      "[notifications] stack-raise type=terminal-waiting bench=test-project:1 session=log-shell origin=quiescence",
    ]);
  });

  it.each([
    ["output", (bench: Bench) => dismissWaitingForSession(bench, "log-drop", "output")],
    ["exit", (bench: Bench) => dismissWaitingForSession(bench, "log-drop", "exit")],
    ["restart", (bench: Bench) => dismissWaitingForSession(bench, "log-drop", "restart")],
    ["input", (bench: Bench) => dismissBySession(bench, "log-drop")],
    ["dismissed", (bench: Bench) => dismissOne(bench, bench.notifications[0].id)],
  ])("has one drop line with the reason %s, and none when nothing is left", (reason, drop) => {
    const bench = makeBench();
    createNotification(bench, "agent-waiting", "log-drop");
    const other = createNotification(bench, "agent-waiting", "log-other");
    const lines = stackLines();
    drop(bench);
    dismissBySession(bench, "log-drop");
    expect(lines).toEqual([
      `[notifications] stack-drop type=agent-waiting bench=test-project:1 session=log-drop reason=${reason}`,
    ]);
    expect(bench.notifications).toEqual([other]);
  });

  it("has no line for a notification of another type", () => {
    const lines = stackLines();
    const bench = makeBench();
    createNotification(bench, "agent-exited", "log-exited");
    createNotification(bench, "agent-waiting", "log-exited");
    dismissBySession(bench, "log-exited");
    expect(bench.notifications).toEqual([]);
    expect(lines.map((line) => line.split(" ").slice(1, 3))).toEqual([
      ["stack-raise", "type=agent-waiting"],
      ["stack-drop", "type=agent-waiting"],
    ]);
  });
});

describe("dismissBenchLevelForBench", () => {
  it("removes bench-level notifications and keeps session-scoped ones", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
      {
        id: "n2",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "s1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    dismissBenchLevelForBench(bench);

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].id).toBe("n2");
    expect(mockUpdateBench).toHaveBeenCalledWith(
      expect.objectContaining({ notifications: bench.notifications }),
    );
    expect(mockBroadcast).toHaveBeenCalledWith({
      type: "notifications",
      projectId: "test-project",
      benchId: 1,
      notifications: bench.notifications,
    });
  });

  it("is a no-op when only session-scoped notifications exist", () => {
    const bench = makeBench();
    bench.notifications = [
      {
        id: "n1",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "s1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    dismissBenchLevelForBench(bench);

    expect(bench.notifications).toHaveLength(1);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("is a no-op when no notifications exist", () => {
    const bench = makeBench();

    dismissBenchLevelForBench(bench);

    expect(bench.notifications).toHaveLength(0);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("preserves session-scoped notifications so they are not silently auto-dismissed on bench open", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
      {
        id: "n2",
        type: "component-error",
        priority: "action-needed",
        sourceSessionId: "component-error::api",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    dismissBenchLevelForBench(bench);

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].id).toBe("n2");
  });

  // AP-NFR-003: a failed auto-launch has to stay visible until the user
  // dismisses it explicitly, so opening the bench (which calls this) must not
  // clear it the way an ordinary bench-level notice is cleared.
  it("keeps an agent-launch-failed notification when bench-level notifications are dismissed", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
      {
        id: "n2",
        type: "agent-launch-failed",
        priority: "action-needed",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    dismissBenchLevelForBench(bench);

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].id).toBe("n2");
  });

  it("keeps an unexpected-exit notice when the bench is opened, since it is session-scoped", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
      {
        id: "n2",
        type: "agent-exited-unexpectedly",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    dismissBenchLevelForBench(bench);

    expect(bench.notifications.map((n) => n.id)).toEqual(["n2"]);
  });

  it("keeps an agent-fallback notification, which is sticky until dismissed explicitly", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "agent-fallback", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    dismissBenchLevelForBench(bench);

    expect(bench.notifications.map((n) => n.id)).toEqual(["n1"]);
  });
});
describe("dismissOne", () => {
  it("removes the notification with the matching ID", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
      {
        id: "n2",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "s1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    dismissOne(bench, "n1");

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].id).toBe("n2");
    expect(mockUpdateBench).toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith({
      type: "notifications",
      projectId: "test-project",
      benchId: 1,
      notifications: bench.notifications,
    });
  });

  it("is a no-op when ID does not match", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    dismissOne(bench, "nonexistent");

    expect(bench.notifications).toHaveLength(1);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });
});

describe("markWaitSeen", () => {
  const waitingBench = () => {
    const bench = makeBench();
    const wait = createNotification(bench, "agent-waiting", "s1", { origin: "hook" });
    vi.clearAllMocks();
    return { bench, wait };
  };

  it("keeps the wait with the time of the first look, and tells the windows once", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    onTestFinished(() => void vi.useRealTimers());
    const { bench, wait } = waitingBench();

    markWaitSeen(bench, wait.id);
    vi.advanceTimersByTime(60_000);
    markWaitSeen(bench, wait.id);

    expect(bench.notifications).toEqual([{ ...wait, seenAt: "2026-01-01T00:00:00.000Z" }]);
    expect(mockUpdateBench).toHaveBeenCalledOnce();
    expect(mockBroadcast).toHaveBeenCalledExactlyOnceWith({
      type: "notifications",
      projectId: "test-project",
      benchId: 1,
      notifications: bench.notifications,
    });
  });

  it("marks only a wait that is there", () => {
    const { bench } = waitingBench();
    const exited = createNotification(bench, "agent-exited", "s1");
    vi.clearAllMocks();

    markWaitSeen(bench, exited.id);
    markWaitSeen(bench, "nonexistent");

    expect(bench.notifications.map(({ seenAt }) => seenAt)).toEqual([undefined, undefined]);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("alerts again, with a new id and time, when the agent reports the wait once more", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    onTestFinished(() => void vi.useRealTimers());
    const { bench, wait } = waitingBench();
    const before = { ...wait };
    markWaitSeen(bench, wait.id);
    vi.clearAllMocks();
    vi.advanceTimersByTime(60_000);

    createNotification(bench, "agent-waiting", "s1", { origin: "hook" });

    expect(bench.notifications).toEqual([
      { ...before, id: expect.any(String), createdAt: "2026-01-01T00:01:00.000Z" },
    ]);
    expect(bench.notifications[0]).not.toHaveProperty("seenAt");
    expect(bench.notifications[0].id).not.toBe(before.id);
    expect(mockUpdateBench).toHaveBeenCalledOnce();
    expect(mockBroadcast).toHaveBeenCalledOnce();
  });

  it("alerts no more when only the terminal is quiet", () => {
    const { bench, wait } = waitingBench();
    markWaitSeen(bench, wait.id);
    const seen = { ...wait };

    createNotification(bench, "agent-waiting", "s1", { origin: "quiescence" });

    expect(bench.notifications).toEqual([seen]);
  });
});

describe("dismissBySession", () => {
  it("removes all notifications with matching sourceSessionId", () => {
    const bench = makeBench();
    bench.notifications = [
      {
        id: "n1",
        type: "agent-exited",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "n2",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      { id: "n3", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    dismissBySession(bench, "session-1");

    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].id).toBe("n3");
    expect(mockUpdateBench).toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith({
      type: "notifications",
      projectId: "test-project",
      benchId: 1,
      notifications: bench.notifications,
    });
  });

  it("is a no-op when no notifications match the session", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    dismissBySession(bench, "session-x");

    expect(bench.notifications).toHaveLength(1);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it("is a no-op when bench has no notifications", () => {
    const bench = makeBench();

    dismissBySession(bench, "session-x");

    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });
});

describe("dismissWaitingForSession", () => {
  it("removes only terminal-waiting and agent-waiting notifications for the session", () => {
    const bench = makeBench();
    bench.notifications = [
      {
        id: "n1",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "n2",
        type: "terminal-waiting",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "n3",
        type: "agent-exited",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      { id: "n4", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    const result = dismissWaitingForSession(bench, "session-1", "output");

    expect(result).toBe(true);
    expect(bench.notifications.map((n) => n.id)).toEqual(["n3", "n4"]);
    expect(mockUpdateBench).toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith({
      type: "notifications",
      projectId: "test-project",
      benchId: 1,
      notifications: bench.notifications,
    });
  });

  it("does not affect waiting notifications for other sessions", () => {
    const bench = makeBench();
    bench.notifications = [
      {
        id: "n1",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "n2",
        type: "agent-waiting",
        priority: "action-needed",
        sourceSessionId: "session-2",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const result = dismissWaitingForSession(bench, "session-1", "output");

    expect(result).toBe(true);
    expect(bench.notifications).toHaveLength(1);
    expect(bench.notifications[0].id).toBe("n2");
  });

  it("returns false and does not persist or broadcast when nothing matches", () => {
    const bench = makeBench();
    bench.notifications = [
      {
        id: "n1",
        type: "agent-exited",
        priority: "action-needed",
        sourceSessionId: "session-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const result = dismissWaitingForSession(bench, "session-1", "output");

    expect(result).toBe(false);
    expect(bench.notifications).toHaveLength(1);
    expect(mockUpdateBench).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });
});

describe("getNotifications", () => {
  it("returns a copy of the notifications array from the bench", () => {
    const bench = makeBench();
    bench.notifications = [
      { id: "n1", type: "bench-ready", priority: "info", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    const result = getNotifications(bench);

    expect(result).not.toBe(bench.notifications);
    expect(result).toEqual(bench.notifications);
    expect(result).toHaveLength(1);
  });

  it("returns empty array when bench has no notifications", () => {
    const bench = makeBench();

    const result = getNotifications(bench);

    expect(result).toEqual([]);
  });
});
