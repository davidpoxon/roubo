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
import { EventEmitter } from "node:events";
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

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node-pty", () => ({ spawn: spawnMock }));

const pipelineMocks = vi.hoisted(() => ({ prepareAgentLaunch: vi.fn() }));
vi.mock("./agent-launch-pipeline.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent-launch-pipeline.js")>();
  return { ...actual, prepareAgentLaunch: pipelineMocks.prepareAgentLaunch };
});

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

function createMockPty() {
  const emitter = new EventEmitter();
  return {
    cols: 80,
    rows: 24,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    onData: (fn: (data: string) => void) => {
      emitter.on("data", fn);
      return { dispose: () => emitter.removeListener("data", fn) };
    },
    onExit: (fn: (e: { exitCode: number }) => void) => {
      emitter.on("exit", fn);
      return { dispose: () => emitter.removeListener("exit", fn) };
    },
    _emit: (event: string, data: unknown) => emitter.emit(event, data),
  };
}

function lastPty(): ReturnType<typeof createMockPty> {
  const results = spawnMock.mock.results;
  return results[results.length - 1]?.value as ReturnType<typeof createMockPty>;
}

function createMockWs() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    readyState: 1,
    OPEN: 1,
    send: vi.fn(),
    close: vi.fn(),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
    },
    _trigger: (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
  };
}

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
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-attention-ws-"));
  spawnMock.mockReset().mockImplementation(() => createMockPty());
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

  it("dcb_tc_102 an idle notification of the session of an old delivery raises the alert", async () => {
    const session = await launch();
    // The delivery session of the bench, but its record is not a live v3 one.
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
    lastPty()._emit("data", "done");
    vi.advanceTimersByTime(8_000);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      session.id,
      { label: session.label },
    );
  });

  it("dcb_tc_102 the quiescence fallback of an old delivery host raises the alert of today", async () => {
    const session = await launch();
    host(session.id, false);
    noteWaitingNotification(bench, session.id, "idle_prompt");
    vi.mocked(notificationService.createNotification).mockClear();
    vi.useFakeTimers();
    lastPty()._emit("data", "done");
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
    lastPty()._emit("data", "done");
    vi.advanceTimersByTime(8_000);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      session.id,
      { label: session.label },
    );
  });
});
