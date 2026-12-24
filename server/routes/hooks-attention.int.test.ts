/**
 * The hook handler and the attention of the host session (DCB-FR-054,
 * DCB-FR-055; DCB-TC-101, DCB-TC-102): the record file in the bench workspace
 * says whether the session hosts a live delivery of contract 3, and the view of
 * the Delivery tab shows the attention of the session.
 */
import { openAgentSession, useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import type { NotificationWiring } from "@roubo/shared/agent-launch-descriptor-schema";
import { deliveryV3Record as v3Record } from "../../shared/test/delivery.js";
import router from "./hooks.js";
import {
  _resetRecordServiceForTest,
  isLiveV3DeliveryHost,
  readBenchDeliveryView,
} from "../services/delivery-v3/record-service.js";
import { handleWebSocket, setLiveDeliveryHostCheck } from "../services/terminal.js";
import { appWith } from "../test/app.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import {
  HTTP_HOOK,
  notifierToken,
  SPAWNED_NOTIFIER,
  useScriptedAgent,
} from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import { createMockWs } from "../test/terminal.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");

const live = useLiveProjects();
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useLiveTerminal();
const app = appWith("/", router);

let specFolder: string;
let bench: Bench;

/** Launch the agent as the delivery session of the bench. */
async function launchHost(notification: NotificationWiring = HTTP_HOOK): Promise<string> {
  agent.launchWith({ capabilities: { notification } });
  const { session } = await openAgentSession(bench, agent.id);
  bench.deliverySessionId = session.id;
  return session.id;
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
    })
    .expect(200);
}

/** What the notifier of the app sends for the session. */
function notifyWithPayload(sessionId: string, payload?: string) {
  return request(app)
    .post("/agent-notification")
    .send({ token: notifierToken(sessionId), payload })
    .expect(200);
}

/** Type in the terminal of the session, as an answer to the agent. */
function answer(sessionId: string): void {
  const ws = createMockWs();
  handleWebSocket(sessionId, ws as never);
  ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data: "y" })));
}

/** The session of each alert that the bench shows. */
const alerts = () =>
  bench.notifications.map(({ type, sourceSessionId }) => `${type} ${sourceSessionId}`);

beforeEach(() => {
  live.addProject("demo");
  specFolder = path.join(live.dir, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = live.addBench({
    id: 1,
    projectId: "demo",
    workspacePath: live.dir,
    focusedSpecPath: ".specifications/demo-spec",
  });
  _resetRecordServiceForTest();
  // As the server does at start (server/index.ts).
  setLiveDeliveryHostCheck(isLiveV3DeliveryHost);
});

afterEach(() => {
  setLiveDeliveryHostCheck(null);
  _resetRecordServiceForTest();
});

describe("DCB-TC-101 tell a permission request from an idle session", () => {
  it("dcb_tc_101 a permission request asks with one alert, an answer in the terminal ends it, and an idle host stays quiet", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost();

    // 1. A notification for a permission request.
    await notify(sessionId, "permission_prompt");
    expect(attentionInView()?.kind).toBe("asks");
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);

    // 2. An answer typed in the terminal.
    answer(sessionId);
    expect(attentionInView()).toBeNull();
    expect(alerts()).toEqual([]);

    // 3. An idle notification.
    await notify(sessionId, "idle_prompt");
    expect(attentionInView()?.kind).toBe("idle");
    expect(alerts()).toEqual([]);
  });

  it("dcb_tc_101 a typed notifier payload of the host sets the attention as a hook does", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost(SPAWNED_NOTIFIER);

    await notifyWithPayload(sessionId, '{"notification_type":"agent_needs_input"}');
    expect(attentionInView()?.kind).toBe("asks");
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);

    answer(sessionId);
    await notifyWithPayload(sessionId, '{"notification_type":"agent_completed"}');
    expect(attentionInView()?.kind).toBe("idle");
    expect(alerts()).toEqual([]);
  });
});

describe("DCB-TC-102 keep the alerts of today", () => {
  it("dcb_tc_102 a notification with no type for a host of the new core gives no asks and the alert of today", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost();

    await notify(sessionId);
    expect(attentionInView()).toBeNull();
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
  });

  it("dcb_tc_102 an idle notification for the session of an old delivery raises the alert of today", async () => {
    fs.copyFileSync(OLD_RECORD, path.join(specFolder, "delivery-observation.json"));
    const sessionId = await launchHost();

    await notify(sessionId, "idle_prompt");
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
  });

  it.each(["wound_down", "complete"] as const)(
    "dcb_tc_102 an idle host of a v3 delivery that is %s raises the alert of today",
    async (phase) => {
      writeDeliveryRecord(specFolder, { ...v3Record(), phase });
      const sessionId = await launchHost();
      await notify(sessionId, "idle_prompt");
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
    },
  );

  it.each(["not json", '{"type":"agent-turn-complete"}', undefined])(
    "dcb_tc_102 a notifier payload with no type raises the alert of today: %s",
    async (payload) => {
      writeDeliveryRecord(specFolder, v3Record());
      const sessionId = await launchHost(SPAWNED_NOTIFIER);
      await notifyWithPayload(sessionId, payload);
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
      expect(attentionInView()).toBeNull();
    },
  );
});

describe("the live host check of the record service", () => {
  it("is true only for the delivery session of the bench while its v3 record is live", async () => {
    const sessionId = await launchHost();
    expect(isLiveV3DeliveryHost(bench, sessionId)).toBe(false);
    writeDeliveryRecord(specFolder, v3Record());
    expect(isLiveV3DeliveryHost(bench, sessionId)).toBe(true);
    expect(isLiveV3DeliveryHost(bench, "another-session")).toBe(false);
    fs.writeFileSync(path.join(specFolder, "delivery-observation.json"), "{ half written");
    expect(isLiveV3DeliveryHost(bench, sessionId)).toBe(false);
    expect(isLiveV3DeliveryHost({ ...bench, focusedSpecPath: "/x/.." }, sessionId)).toBe(false);
  });
});
