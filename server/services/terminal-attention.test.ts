/**
 * The attention of a session in the terminal service (DCB-FR-054, DCB-FR-055;
 * DCB-TC-101, DCB-TC-102): the table of the notification types, the state
 * "asks" and its end, and the quiet idle host of a live delivery of contract 3.
 *
 * Like terminal-agent-session.test.ts, it launches real agent sessions through
 * `createAgentSession` with a mocked pipeline and a mocked node-pty, so the
 * hook wiring is the one a launch descriptor declares.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bench, PluginManifest } from "@roubo/shared";
import type { AgentLaunchDescriptor } from "@roubo/shared/agent-launch-descriptor-schema";

const stateMocks = vi.hoisted(() => ({
  atomicWrite: vi.fn(),
  getRouboDir: () => path.join(os.tmpdir(), "roubo-attention-test"),
}));

vi.mock("./state.js", () => stateMocks);

vi.mock("./notification.js", () => ({
  dismissBySession: vi.fn(),
  createNotification: vi.fn(),
  dismissWaitingForSession: vi.fn().mockReturnValue(false),
  WAITING_NOTIFICATION_TYPES: new Set(["terminal-waiting", "agent-waiting"]),
}));

vi.mock("./bench-manager.js", () => ({ getBench: vi.fn() }));
vi.mock("./sse.js", () => ({ broadcastDeliveryFrame: vi.fn() }));

vi.mock("./env.js", () => ({
  AgentCommandNotFoundError: class AgentCommandNotFoundError extends Error {},
  getLoginShell: () => "/bin/zsh",
  cleanEnv: vi.fn(() => ({})),
  resolveAgentCommand: (command: string) => command,
}));

const pipelineMocks = vi.hoisted(() => ({ prepareAgentLaunch: vi.fn() }));

vi.mock("./agent-launch-pipeline.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent-launch-pipeline.js")>();
  return { ...actual, prepareAgentLaunch: pipelineMocks.prepareAgentLaunch };
});

import { lastPty, spawnMock } from "../test/fake-pty.js";
import {
  NOTIFICATION_TYPE_ATTENTION,
  attentionOfNotificationType,
  createAgentSession,
  destroyAllSessions,
  getSessionAttention,
  handleWebSocket,
  noteWaitingNotification,
  setLiveDeliveryHostCheck,
} from "./terminal.js";
import * as notificationService from "./notification.js";
import * as benchManager from "./bench-manager.js";
import { broadcastDeliveryFrame } from "./sse.js";
import { createMockWs, emitWork } from "../test/terminal.js";
import { allowConsole } from "../../shared/test/console.js";

const HTTP_HOOK_NOTIFICATION = {
  kind: "http-hook",
  event: "waiting",
  carrier: {
    workspaceWrite: {
      relPath: ".acme/settings.json",
      format: "json",
      ops: [
        {
          op: "set",
          path: "hooks.Notification",
          value: [{ hooks: [{ type: "http", url: "http://localhost:{{port}}/api/hooks/x" }] }],
        },
      ],
    },
  },
  correlation: { field: "session_id", source: "agent-native" },
} as const;

const SPAWNED_NOTIFIER = {
  kind: "spawned-notifier",
  event: "turn-complete",
  carrier: { args: ["--notify", "{{notifier}} {{sessionId}}"] },
  payload: "json-arg",
  correlation: { source: "template", template: "{{sessionId}}" },
} as const;

const manifest = { id: "acme-agent", name: "Acme Agent", kind: "agent" } as PluginManifest;

function prepare(notification: unknown): void {
  pipelineMocks.prepareAgentLaunch.mockResolvedValue({
    pluginId: "acme-agent",
    manifest,
    effectiveConfig: {},
    descriptor: {
      schemaVersion: 1,
      kind: "agent-launch",
      command: "acme",
      args: [],
      capabilities: { notification },
    } as unknown as AgentLaunchDescriptor,
  });
}

let workspace: string;
let bench: Bench;
// The sessions that host a live delivery of contract 3, as the record service
// would tell them.
let liveHosts: Set<string>;

async function launch(notification: unknown = HTTP_HOOK_NOTIFICATION) {
  prepare(notification);
  const { session } = await createAgentSession({
    projectId: "roubo",
    benchId: 2,
    workspacePath: workspace,
    projectName: "My Project",
    agentPluginId: "acme-agent",
  });
  return session;
}

/** Makes the session the delivery session of the bench, of a live v3 delivery or not. */
function host(sessionId: string, live: boolean): void {
  bench.deliverySessionId = sessionId;
  if (live) liveHosts.add(sessionId);
}

beforeEach(() => {
  allowConsole("info", /^\{"event":"terminal\.socket-(attached|detached)"/);
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-attention-ws-"));
  spawnMock.mockReset();
  pipelineMocks.prepareAgentLaunch.mockReset();
  stateMocks.atomicWrite.mockReset();
  vi.mocked(notificationService.createNotification).mockReset();
  vi.mocked(notificationService.dismissBySession).mockReset();
  vi.mocked(broadcastDeliveryFrame).mockReset();
  bench = { id: 2, projectId: "roubo", notifications: [] } as unknown as Bench;
  vi.mocked(benchManager.getBench)
    .mockReset()
    .mockImplementation(() => bench);
  liveHosts = new Set();
  setLiveDeliveryHostCheck((_bench, sessionId) => liveHosts.has(sessionId));
});

afterEach(() => {
  destroyAllSessions();
  setLiveDeliveryHostCheck(null);
  vi.useRealTimers();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("the table of the notification types", () => {
  it("gives asks to a permission request or a question, and idle to an idle prompt", () => {
    expect(NOTIFICATION_TYPE_ATTENTION).toEqual({
      permission_prompt: "asks",
      elicitation_dialog: "asks",
      elicitation_url_dialog: "asks",
      agent_needs_input: "asks",
      idle_prompt: "idle",
      agent_completed: "idle",
    });
    expect(attentionOfNotificationType("permission_prompt")).toBe("asks");
    expect(attentionOfNotificationType("idle_prompt")).toBe("idle");
  });

  it("gives no attention to each other type, to no type, and to a name of the object prototype", () => {
    for (const type of [undefined, null, 7, "", "auth_success", "toString", "__proto__"]) {
      expect(attentionOfNotificationType(type), String(type)).toBeNull();
    }
  });
});

describe("DCB-TC-101 tell a permission request from an idle session", () => {
  it("dcb_tc_101 a permission request gives asks and raises one alert, and input in the terminal ends it", async () => {
    const session = await launch();
    host(session.id, true);

    expect(noteWaitingNotification(bench, session.id, "permission_prompt")).toBe(true);
    const asks = getSessionAttention(session.id);
    expect(asks?.kind).toBe("asks");
    expect(Number.isNaN(Date.parse(asks?.since ?? ""))).toBe(false);
    // The tab of the delivery reads its view again at once.
    expect(broadcastDeliveryFrame).toHaveBeenCalledWith("roubo", 2, 0, "record");

    // A repeat keeps the time the request began, and sends no second frame.
    vi.mocked(broadcastDeliveryFrame).mockClear();
    expect(noteWaitingNotification(bench, session.id, "permission_prompt")).toBe(true);
    expect(getSessionAttention(session.id)).toEqual(asks);
    expect(broadcastDeliveryFrame).not.toHaveBeenCalled();

    const ws = createMockWs();
    handleWebSocket(session.id, ws as never);
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "1" })));
    expect(getSessionAttention(session.id)).toBeNull();
    expect(broadcastDeliveryFrame).toHaveBeenCalledWith("roubo", 2, 0, "record");
  });

  it("dcb_tc_101 an idle notification of the host of a live v3 delivery gives idle and raises no alert", async () => {
    const session = await launch();
    host(session.id, true);
    noteWaitingNotification(bench, session.id, "permission_prompt");

    expect(noteWaitingNotification(bench, session.id, "idle_prompt")).toBe(false);
    expect(getSessionAttention(session.id)?.kind).toBe("idle");
    expect(noteWaitingNotification(bench, session.id, "agent_completed")).toBe(false);
  });

  it("dcb_tc_101 the quiescence fallback of a hook-wired live v3 host that sends the type raises no alert", async () => {
    const session = await launch();
    host(session.id, true);
    expect(noteWaitingNotification(bench, session.id, "idle_prompt")).toBe(false);
    vi.useFakeTimers();
    lastPty()._emit("data", "done");
    vi.advanceTimersByTime(60_000);
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("dcb_tc_101 the end of the session ends asks", async () => {
    const session = await launch();
    host(session.id, true);
    noteWaitingNotification(bench, session.id, "permission_prompt");
    lastPty()._emit("exit", { exitCode: 0 });
    expect(getSessionAttention(session.id)).toBeNull();
  });
});

describe("DCB-TC-102 keep the alerts of today", () => {
  it("dcb_tc_102 a notification with no type for a host of the new core gives no asks and raises the alert", async () => {
    const session = await launch();
    host(session.id, true);
    noteWaitingNotification(bench, session.id, "permission_prompt");

    // A later notification replaces the attention: with no type it is unknown.
    expect(noteWaitingNotification(bench, session.id, undefined)).toBe(true);
    expect(getSessionAttention(session.id)).toBeNull();
    expect(noteWaitingNotification(bench, session.id, "auth_success")).toBe(true);
    expect(getSessionAttention(session.id)).toBeNull();
  });

  it("dcb_tc_102 an idle notification of the session of a delivery with no live record raises the alert", async () => {
    const session = await launch();
    // The delivery session of the bench, but its record is not a live one.
    host(session.id, false);
    expect(noteWaitingNotification(bench, session.id, "idle_prompt")).toBe(true);
    expect(getSessionAttention(session.id)?.kind).toBe("idle");
  });

  it("dcb_tc_102 an idle notification of a session that hosts no delivery raises the alert", async () => {
    const session = await launch();
    // The check says live, but the bench names another delivery session.
    liveHosts.add(session.id);
    bench.deliverySessionId = "another-session";
    expect(noteWaitingNotification(bench, session.id, "idle_prompt")).toBe(true);
    // A session that is not the delivery session of its bench sends no frame.
    expect(broadcastDeliveryFrame).not.toHaveBeenCalled();
  });

  it("dcb_tc_102 a host that cannot be told keeps the alert", async () => {
    const session = await launch();
    host(session.id, true);
    setLiveDeliveryHostCheck(() => {
      throw new Error("the record cannot be read");
    });
    expect(noteWaitingNotification(bench, session.id, "idle_prompt")).toBe(true);
    setLiveDeliveryHostCheck(null);
    expect(noteWaitingNotification(bench, session.id, "idle_prompt")).toBe(true);
  });

  it("dcb_tc_102 the quiescence fallback of a hook-wired live v3 host that sends no type raises the alert of today", async () => {
    const session = await launch();
    host(session.id, true);
    // Its hook sends notifications, but never with a type of the table.
    expect(noteWaitingNotification(bench, session.id, undefined)).toBe(true);
    vi.mocked(notificationService.createNotification).mockClear();
    vi.useFakeTimers();
    emitWork(lastPty());
    vi.advanceTimersByTime(8_000);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      session.id,
      { label: session.label },
    );
  });

  it("dcb_tc_102 the quiescence fallback of the host of a delivery with no live record raises the alert", async () => {
    const session = await launch();
    host(session.id, false);
    noteWaitingNotification(bench, session.id, "idle_prompt");
    vi.mocked(notificationService.createNotification).mockClear();
    vi.useFakeTimers();
    emitWork(lastPty());
    vi.advanceTimersByTime(8_000);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      session.id,
      { label: session.label },
    );
  });

  it("dcb_tc_102 the quiescence fallback of a live v3 host with another wiring raises the alert of today", async () => {
    const session = await launch(SPAWNED_NOTIFIER);
    host(session.id, true);
    // It sends the type, so only its wiring keeps the fallback.
    noteWaitingNotification(bench, session.id, "agent_completed");
    vi.mocked(notificationService.createNotification).mockClear();
    vi.useFakeTimers();
    emitWork(lastPty());
    vi.advanceTimersByTime(8_000);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      session.id,
      { label: session.label },
    );
  });
});

describe("a session that waits for its own background work", () => {
  const MINUTE = 60_000;
  let sessionId: string;

  /** The report of the end of a turn with this work in flight, and whether it raises the alert. */
  const endTurn = (...work: string[]) => noteWaitingNotification(bench, sessionId, undefined, work);
  const report = (type: string) => noteWaitingNotification(bench, sessionId, type);

  /** The agent draws its screen, and then nothing for this long. */
  function drawThenQuiet(ms: number): void {
    lastPty()._emit("data", "a repaint");
    vi.advanceTimersByTime(ms);
  }

  /** The agent works, which ends a wait that it reported, and then draws nothing for 8 seconds. */
  function workThenQuiet(): void {
    emitWork(lastPty());
    vi.advanceTimersByTime(8_000);
  }

  const quietRaises = () => vi.mocked(notificationService.createNotification).mock.calls.length;

  function type(data: string): void {
    const ws = createMockWs();
    handleWebSocket(sessionId, ws as never);
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data })));
  }

  beforeEach(async () => {
    sessionId = (await launch()).id;
    vi.useFakeTimers();
  });

  it("raises no alert for the report, a later idle prompt or a quiet terminal", () => {
    expect(endTurn("shell-1")).toBe(false);
    drawThenQuiet(MINUTE);
    expect(report("idle_prompt")).toBe(false);
    vi.advanceTimersByTime(13 * MINUTE);
    expect(quietRaises()).toBe(0);
  });

  it("raises the alert of the next turn that ends with no work", () => {
    endTurn("shell-1");
    drawThenQuiet(MINUTE);
    expect(endTurn()).toBe(true);
    // The later reports of that wait are those of today.
    expect(report("idle_prompt")).toBe(true);
    workThenQuiet();
    expect(quietRaises()).toBe(1);
  });

  it.each([
    "permission_prompt",
    "elicitation_dialog",
    "elicitation_url_dialog",
    "agent_needs_input",
  ])(
    "raises the alert of %s at once, and again when the agent goes quiet after more work",
    (asks) => {
      endTurn("subagent-1");
      expect(report(asks)).toBe(true);
      workThenQuiet();
      expect(quietRaises()).toBe(1);
    },
  );

  it("raises the alert of an unknown type, which can be a request", () => {
    endTurn("shell-1");
    expect(report("auth_success")).toBe(true);
    workThenQuiet();
    expect(quietRaises()).toBe(1);
  });

  it("keeps an open request and its alert at each turn that ends beside it", () => {
    report("permission_prompt");
    for (const turn of [1, 2]) {
      expect(endTurn("subagent-1")).toBe(true);
      expect(getSessionAttention(sessionId)?.kind).toBe("asks");
      workThenQuiet();
      expect(quietRaises()).toBe(turn);
    }
    type("y");
    expect(endTurn("subagent-1")).toBe(false);
  });

  it("lets a click answer a request, also when a turn ends before the agent goes on", () => {
    report("permission_prompt");
    type("\x1b[<0;10;5M");
    endTurn("subagent-1");
    vi.advanceTimersByTime(1_000);
    lastPty()._emit("data", "the next step");
    expect(getSessionAttention(sessionId)).toBeNull();
  });

  it("ends with input of the user", () => {
    endTurn("shell-1");
    type("y");
    drawThenQuiet(8_000);
    expect(quietRaises()).toBe(1);
  });

  it("ends with a click that the agent goes on after", () => {
    endTurn("shell-1");
    type("\x1b[<0;10;5M");
    vi.advanceTimersByTime(1_000);
    drawThenQuiet(8_000);
    expect(quietRaises()).toBe(1);
  });

  it.each([
    ["exits", () => lastPty()._emit("exit", { exitCode: 0 })],
    ["is closed", destroyAllSessions],
  ])("leaves no timer when the session %s", (_name, end) => {
    endTurn("shell-1");
    endTurn("shell-1");
    end();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("raises one alert for a task that outlasts 15 minutes, which then holds back none", () => {
    endTurn("dev-server");
    drawThenQuiet(15 * MINUTE - 1);
    expect(quietRaises()).toBe(0);
    vi.advanceTimersByTime(8_001);
    expect(quietRaises()).toBe(1);

    type("next");
    expect(endTurn("dev-server")).toBe(true);
    // Other work still does.
    expect(endTurn("dev-server", "shell-2")).toBe(false);
  });

  it("raises the idle prompt that comes at the limit, before the terminal counts as quiet", () => {
    endTurn("dev-server");
    vi.advanceTimersByTime(15 * MINUTE);
    expect(report("idle_prompt")).toBe(true);
    expect(endTurn("dev-server")).toBe(true);
  });

  it("raises nothing at the limit for the quiet host of a live v3 delivery", () => {
    host(sessionId, true);
    report("idle_prompt");
    expect(endTurn("shell-1")).toBe(false);
    drawThenQuiet(16 * MINUTE);
    expect(quietRaises()).toBe(0);
    expect(endTurn()).toBe(false);
  });

  it("starts the limit again at each turn, so a loop that wakes in time raises none", () => {
    for (let run = 0; run < 5; run += 1) {
      expect(endTurn("loop")).toBe(false);
      drawThenQuiet(10 * MINUTE);
    }
    expect(quietRaises()).toBe(0);
  });

  it("keeps a loop whose run goes past the limit", () => {
    endTurn("loop");
    vi.advanceTimersByTime(15 * MINUTE - 1_000);
    // The agent draws its work until the run ends, after the limit.
    for (let second = 0; second < 5; second += 1) drawThenQuiet(1_000);
    expect(endTurn("loop")).toBe(false);
    expect(quietRaises()).toBe(0);
  });
});
