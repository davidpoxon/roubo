/**
 * The hook handler and the attention of the host session (DCB-FR-054,
 * DCB-FR-055; DCB-TC-101, DCB-TC-102), through the real terminal service and
 * the real record service: the record file in the bench workspace says
 * whether the session hosts a live delivery of contract 3, and the view of
 * the Delivery tab shows the attention of the session.
 *
 * Only the edges are mocked: node-pty and the plugin pipeline (no process),
 * the bench store, the notification store and the stream.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import express from "express";
import request from "supertest";
import type { Bench, PluginManifest } from "@roubo/shared";
import type { AgentLaunchDescriptor } from "@roubo/shared/agent-launch-descriptor-schema";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

const stateMocks = vi.hoisted(() => ({
  atomicWrite: vi.fn(),
  getRouboDir: () => path.join(os.tmpdir(), "roubo-hooks-attention-test"),
}));
vi.mock("../services/state.js", () => stateMocks);
vi.mock("../services/notification.js", () => ({
  dismissBySession: vi.fn(),
  createNotification: vi.fn(),
  dismissWaitingForSession: vi.fn().mockReturnValue(false),
  WAITING_NOTIFICATION_TYPES: new Set(["terminal-waiting", "agent-waiting"]),
}));
vi.mock("../services/bench-manager.js", () => ({ getBench: vi.fn() }));
vi.mock("../services/sse.js", () => ({
  broadcastDeliveryFrame: vi.fn(),
  getClientCount: vi.fn(() => 0),
}));
vi.mock("../services/env.js", () => ({
  AgentCommandNotFoundError: class AgentCommandNotFoundError extends Error {},
  getLoginShell: () => "/bin/zsh",
  cleanEnv: vi.fn(() => ({})),
  resolveAgentCommand: (command: string) => command,
}));
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node-pty", () => ({ spawn: spawnMock }));
const pipelineMocks = vi.hoisted(() => ({ prepareAgentLaunch: vi.fn() }));
vi.mock("../services/agent-launch-pipeline.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/agent-launch-pipeline.js")>();
  return { ...actual, prepareAgentLaunch: pipelineMocks.prepareAgentLaunch };
});

import router from "./hooks.js";
import * as terminalService from "../services/terminal.js";
import * as notificationService from "../services/notification.js";
import * as benchManager from "../services/bench-manager.js";
import {
  _resetRecordServiceForTest,
  isLiveV3DeliveryHost,
  readBenchDeliveryView,
} from "../services/delivery-v3/record-service.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const V3_RECORD = path.resolve(
  here,
  "../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");

function v3Record(): DeliveryV3Record {
  return JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record;
}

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
  };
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

const HTTP_HOOK = {
  kind: "http-hook",
  event: "waiting",
  carrier: {
    workspaceWrite: {
      relPath: ".acme/settings.json",
      format: "json",
      ops: [{ op: "set", path: "hooks.Notification", value: [] }],
    },
  },
  correlation: { field: "session_id", source: "agent-native" },
} as const;

const SPAWNED_NOTIFIER = {
  kind: "spawned-notifier",
  event: "turn-complete",
  carrier: { args: ["--notify", "{{notifier}} {{sessionId}}"] },
  payload: "json-arg",
  correlation: { source: "template", template: "token-{{sessionId}}" },
} as const;

const manifest = { id: "acme-agent", name: "Acme Agent", kind: "agent" } as PluginManifest;

const app = express();
app.use(express.json());
app.use("/", router);

let workspace: string;
let recordFile: string;
let bench: Bench;

async function launchHost(notification: unknown = HTTP_HOOK): Promise<string> {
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
  const { session } = await terminalService.createAgentSession({
    projectId: "demo",
    benchId: 1,
    workspacePath: workspace,
    projectName: "Demo",
    agentPluginId: "acme-agent",
  });
  bench.deliverySessionId = session.id;
  return session.id;
}

function writeRecord(record: unknown): void {
  fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);
}

function attentionInView() {
  const view = readBenchDeliveryView(bench);
  if (view.contract !== "v3") throw new Error(`a ${view.contract} view`);
  return view.session.attention;
}

function notify(sessionId: string, notificationType?: string) {
  return request(app)
    .post("/claude-notification")
    .send({
      session_id: sessionId,
      hook_event_name: "Notification",
      message: "The agent waits",
      ...(notificationType !== undefined && { notification_type: notificationType }),
    });
}

function alerts(): number {
  return vi.mocked(notificationService.createNotification).mock.calls.length;
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-hooks-attention-"));
  const folder = path.join(workspace, ".specifications", "demo-spec");
  fs.mkdirSync(folder, { recursive: true });
  recordFile = path.join(folder, "delivery-observation.json");
  bench = {
    id: 1,
    projectId: "demo",
    workspacePath: workspace,
    focusedSpecPath: ".specifications/demo-spec",
    notifications: [],
  } as unknown as Bench;
  spawnMock.mockReset().mockImplementation(() => createMockPty());
  pipelineMocks.prepareAgentLaunch.mockReset();
  vi.mocked(notificationService.createNotification).mockReset();
  vi.mocked(benchManager.getBench)
    .mockReset()
    .mockImplementation(() => bench);
  _resetRecordServiceForTest();
  // As the server does at start (server/index.ts).
  terminalService.setLiveDeliveryHostCheck(isLiveV3DeliveryHost);
});

afterEach(() => {
  terminalService.destroyAllSessions();
  terminalService.setLiveDeliveryHostCheck(null);
  _resetRecordServiceForTest();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("DCB-TC-101 tell a permission request from an idle session", () => {
  it("dcb_tc_101 a permission request asks with one alert, an answer in the terminal ends it, and an idle host stays quiet", async () => {
    writeRecord(v3Record());
    const sessionId = await launchHost();

    // 1. A notification for a permission request.
    const asked = await notify(sessionId, "permission_prompt");
    expect(asked.status).toBe(200);
    expect(attentionInView()?.kind).toBe("asks");
    expect(alerts()).toBe(1);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      sessionId,
    );

    // 2. An answer typed in the terminal.
    const ws = createMockWs();
    terminalService.handleWebSocket(sessionId, ws as never);
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "y" })));
    expect(attentionInView()).toBeNull();

    // 3. An idle notification.
    const idle = await notify(sessionId, "idle_prompt");
    expect(idle.status).toBe(200);
    expect(attentionInView()?.kind).toBe("idle");
    expect(alerts()).toBe(1);
  });

  it("dcb_tc_101 a typed notifier payload of the host sets the attention as a hook does", async () => {
    writeRecord(v3Record());
    const sessionId = await launchHost(SPAWNED_NOTIFIER);
    const token = `token-${sessionId}`;

    await request(app)
      .post("/agent-notification")
      .send({ token, payload: JSON.stringify({ notification_type: "agent_needs_input" }) })
      .expect(200);
    expect(attentionInView()?.kind).toBe("asks");
    expect(alerts()).toBe(1);

    await request(app)
      .post("/agent-notification")
      .send({ token, payload: JSON.stringify({ notification_type: "agent_completed" }) })
      .expect(200);
    expect(attentionInView()?.kind).toBe("idle");
    expect(alerts()).toBe(1);
  });
});

describe("DCB-TC-102 keep the alerts of today", () => {
  it("dcb_tc_102 a notification with no type for a host of the new core gives no asks and the alert of today", async () => {
    writeRecord(v3Record());
    const sessionId = await launchHost();

    await notify(sessionId).expect(200);
    expect(attentionInView()).toBeNull();
    expect(alerts()).toBe(1);
  });

  it("dcb_tc_102 an idle notification for the session of an old delivery raises the alert of today", async () => {
    fs.writeFileSync(recordFile, fs.readFileSync(OLD_RECORD, "utf8"));
    const sessionId = await launchHost();

    await notify(sessionId, "idle_prompt").expect(200);
    expect(alerts()).toBe(1);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      bench,
      "agent-waiting",
      sessionId,
    );
  });

  it("dcb_tc_102 an idle host of a v3 delivery that is wound down or complete raises the alert of today", async () => {
    const sessionId = await launchHost();
    for (const phase of ["wound_down", "complete"] as const) {
      writeRecord({ ...v3Record(), phase });
      vi.mocked(notificationService.createNotification).mockClear();
      await notify(sessionId, "idle_prompt").expect(200);
      expect(alerts(), phase).toBe(1);
    }
  });

  it("dcb_tc_102 a notifier payload with no type raises the alert of today", async () => {
    writeRecord(v3Record());
    const sessionId = await launchHost(SPAWNED_NOTIFIER);
    for (const payload of [
      "not json",
      JSON.stringify({ type: "agent-turn-complete" }),
      undefined,
    ]) {
      vi.mocked(notificationService.createNotification).mockClear();
      await request(app)
        .post("/agent-notification")
        .send({ token: `token-${sessionId}`, payload })
        .expect(200);
      expect(alerts(), String(payload)).toBe(1);
      expect(attentionInView()).toBeNull();
    }
  });
});

describe("the live host check of the record service", () => {
  it("is true only for the delivery session of the bench while its v3 record is live", async () => {
    const sessionId = await launchHost();
    expect(isLiveV3DeliveryHost(bench, sessionId)).toBe(false);
    writeRecord(v3Record());
    expect(isLiveV3DeliveryHost(bench, sessionId)).toBe(true);
    expect(isLiveV3DeliveryHost(bench, "another-session")).toBe(false);
    fs.writeFileSync(recordFile, "{ half written");
    expect(isLiveV3DeliveryHost(bench, sessionId)).toBe(false);
    expect(isLiveV3DeliveryHost({ ...bench, focusedSpecPath: "/x/.." }, sessionId)).toBe(false);
  });
});
