/**
 * The hook handler and the attention of the host session (DCB-FR-054,
 * DCB-FR-055; DCB-TC-101, DCB-TC-102): the record file in the bench workspace
 * says whether the session hosts a live delivery of contract 3, and the view of
 * the Delivery tab shows the attention of the session.
 */
import { openAgentSession, useLiveTerminal } from "../test/live-terminal.js";
import { lastPty } from "../test/fake-pty.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { NotificationWiring } from "@roubo/shared/agent-launch-descriptor-schema";
import { allowConsole } from "../../shared/test/console.js";
import { deliveryV3Record as v3Record, retiredDeliveryRecord } from "../../shared/test/delivery.js";
import router from "./hooks.js";
import {
  _resetRecordServiceForTest,
  isLiveV3DeliveryHost,
  readBenchDeliveryView,
} from "../services/delivery-v3/record-service.js";
import { dismissOne } from "../services/notification.js";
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

/** What the terminal of one viewer sends to the session. */
function fromTerminal(sessionId: string, ...chunks: string[]): void {
  const ws = createMockWs();
  handleWebSocket(sessionId, ws as never);
  for (const data of chunks) {
    ws._trigger("message", Buffer.from(JSON.stringify({ type: "input", data })));
  }
}

/** Type in the terminal of the session, as an answer to the agent. */
const answer = (sessionId: string) => fromTerminal(sessionId, "y");

/** The session of each alert that the bench shows. */
const alerts = () =>
  bench.notifications.map(({ type, sourceSessionId }) => `${type} ${sourceSessionId}`);

beforeEach(() => {
  allowConsole("info", /^\{"event":"terminal\.socket-(attached|detached)"/);
  // The routine lines of each raise and drop of a waiting notification.
  allowConsole("info", /^\[notifications\] stack-(raise|drop) /);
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
  vi.useRealTimers();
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

describe("the origin of an alert after a report that raised none", () => {
  it("is hook when the terminal then goes quiet", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost(SPAWNED_NOTIFIER);
    await notifyWithPayload(sessionId, '{"notification_type":"agent_completed"}');
    expect(alerts()).toEqual([]);

    vi.useFakeTimers();
    lastPty()._emit("data", "a repaint");
    vi.advanceTimersByTime(8_000);
    expect(bench.notifications).toMatchObject([
      { sourceSessionId: sessionId, metadata: { origin: "hook" } },
    ]);
  });
});

describe("the report of the end of a turn that lists the work of the session", () => {
  const SHELL = {
    id: "b9dckx8y1",
    type: "shell",
    status: "running",
    description: "Watch the checks",
    command: "gh pr checks --watch",
  };
  const WAKEUP = { id: "cron-001", schedule: "*/5 * * * *", recurring: true, prompt: "check" };

  /** The event that the agent sends when a turn ends, with these fields. */
  const turnEnd = (sessionId: string, fields: object) => ({
    session_id: sessionId,
    hook_event_name: "Stop",
    stop_hook_active: false,
    ...fields,
  });
  const endTurn = (sessionId: string, fields: object) =>
    request(app).post("/claude-notification").send(turnEnd(sessionId, fields)).expect(200);

  it.each([
    ["a running task", { background_tasks: [SHELL], session_crons: [] }],
    ["a scheduled wakeup", { background_tasks: [], session_crons: [WAKEUP] }],
  ])("raises no alert with %s, until a turn ends with none", async (_name, fields) => {
    const sessionId = await launchHost();
    await endTurn(sessionId, fields);
    await notify(sessionId, "idle_prompt");
    expect(alerts()).toEqual([]);

    await endTurn(sessionId, { background_tasks: [], session_crons: [] });
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
  });

  it("raises no alert with a running task in a notifier payload", async () => {
    const sessionId = await launchHost(SPAWNED_NOTIFIER);
    const payload = JSON.stringify(turnEnd(sessionId, { background_tasks: [SHELL] }));
    await notifyWithPayload(sessionId, payload);
    expect(alerts()).toEqual([]);
  });

  it.each([
    ["no such field", {}],
    ["a field that is no list", { background_tasks: "none", session_crons: null }],
    ["entries with no id", { background_tasks: [null, "shell", { type: "shell" }] }],
  ])("raises the alert with %s", async (_name, fields) => {
    const sessionId = await launchHost();
    await endTurn(sessionId, fields);
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
  });
});

describe("the output of an agent after it reported a wait", () => {
  const SHELL = { id: "b9dckx8y1", type: "shell", status: "running" };
  let sessionId: string;

  const endTurn = (work: object[] = []) =>
    request(app)
      .post("/claude-notification")
      .send({ session_id: sessionId, hook_event_name: "Stop", background_tasks: work })
      .expect(200);

  /** Output after each of these pauses, in ms. */
  function draw(...pauses: number[]): void {
    for (const pause of pauses) {
      vi.advanceTimersByTime(pause);
      lastPty()._emit("data", "a part of the screen");
    }
  }

  // The pauses of a real agent after its report: the summary of the turn, the title, the
  // status line, the suggestion for the next prompt, and the line that leaves the footer.
  const REPAINT = [26, 6, 392, 2276, 7985];
  /** An agent that works, with a pause of this length between two parts of its output. */
  const work = (pause: number, ms: number) => draw(...Array<number>(ms / pause).fill(pause));

  const QUIET = 60_000;

  beforeEach(async () => {
    sessionId = await launchHost();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  });

  it.each<[string, () => Promise<unknown>]>([
    ["the end of a turn", () => endTurn()],
    ["a permission request", () => notify(sessionId, "permission_prompt")],
  ])(
    "raises one alert for %s, which stays through the repaint and the quiet",
    async (_, report) => {
      lastPty()._emit("data", "the last words of the turn");
      await report();
      const raised = structuredClone(bench.notifications);
      expect(raised).toMatchObject([{ type: "agent-waiting", metadata: { origin: "hook" } }]);

      draw(...REPAINT);
      vi.advanceTimersByTime(QUIET);
      expect(bench.notifications).toEqual(raised);
    },
  );

  it("raises no second alert for a repaint after the user dismissed the first one", async () => {
    await endTurn();
    draw(26);
    dismissOne(bench, bench.notifications[0].id);
    draw(400, 2276);
    vi.advanceTimersByTime(QUIET);
    expect(alerts()).toEqual([]);
  });

  it.each([
    ["animates its screen", 100],
    ["only counts the seconds", 1_000],
  ])("ends the wait with no input when the agent works again and %s", async (_, pause) => {
    await endTurn();
    draw(...REPAINT);
    vi.advanceTimersByTime(QUIET);

    work(pause, 2_000);
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
    work(pause, 2_000);
    expect(alerts()).toEqual([]);

    // A turn that ends with no report is a new wait.
    vi.advanceTimersByTime(8_000);
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
  });

  it("marks the repaint for the view, and not the work that ends the wait", async () => {
    await endTurn();
    const ws = createMockWs();
    handleWebSocket(sessionId, ws as never);
    /** Whether each output frame since the last call is marked as a redraw. */
    const marks = () => {
      const frames = ws.send.mock.calls.splice(0).map(([frame]) => JSON.parse(frame));
      return frames.flatMap(({ type, redraw }) => (type === "output" ? [redraw === true] : []));
    };

    draw(26, 400);
    expect(marks()).toEqual([true, true]);
    vi.advanceTimersByTime(QUIET);
    work(1_000, 4_000);
    expect(marks()).toEqual([true, true, true, false]);

    // Input ends the wait, and so does a report that raises no alert.
    await endTurn();
    draw(26);
    answer(sessionId);
    draw(26);
    expect(marks()).toEqual([true, false]);
    await endTurn();
    draw(26);
    await endTurn([SHELL]);
    draw(26);
    expect(marks()).toEqual([true, false]);
  });

  describe("of the host of a live delivery, whose agent sends the type of its notifications", () => {
    beforeEach(async () => {
      writeDeliveryRecord(specFolder, v3Record());
      await notify(sessionId, "idle_prompt");
      answer(sessionId);
      work(100, 4_000);
    });

    it("raises no alert when a turn ends, and none later", async () => {
      await endTurn();
      expect(alerts()).toEqual([]);
      draw(...REPAINT);
      vi.advanceTimersByTime(QUIET);
      await notify(sessionId, "idle_prompt");
      expect(alerts()).toEqual([]);
    });

    it("drops the alert of a report with no type and no list of work at the repaint", async () => {
      await notify(sessionId);
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
      draw(...REPAINT);
      vi.advanceTimersByTime(QUIET);
      expect(alerts()).toEqual([]);
    });

    it("keeps the alert of a permission request through the repaint, until the turn ends", async () => {
      await notify(sessionId, "permission_prompt");
      draw(...REPAINT);
      vi.advanceTimersByTime(QUIET);
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
      await endTurn();
      expect(alerts()).toEqual([]);
    });

    it("keeps the alert of an open permission request when a turn ends beside work in flight", async () => {
      await notify(sessionId, "permission_prompt");
      await endTurn([SHELL]);
      draw(...REPAINT);
      vi.advanceTimersByTime(QUIET);
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
    });

    it("keeps the alert of an open permission request when a turn ends beside work with no id", async () => {
      await notify(sessionId, "permission_prompt");
      await endTurn([{ type: "shell" }]);
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
    });
  });

  it.each<[string, () => void]>([
    ["input", () => answer(sessionId)],
    ["the exit", () => lastPty()._emit("exit", { exitCode: 0 })],
  ])("ends the wait with %s, also during the repaint", async (_, end) => {
    await endTurn();
    draw(26);
    end();
    expect(alerts()).not.toContain(`agent-waiting ${sessionId}`);
  });

  it.each<[string, () => void]>([
    ["still shows", () => {}],
    ["was dismissed", () => dismissOne(bench, bench.notifications[0].id)],
  ])(
    "starts the wait for work in flight after a short turn, when the alert before it %s",
    async (_, look) => {
      await endTurn();
      vi.advanceTimersByTime(QUIET);
      look();
      work(100, 1_000);
      await endTurn([SHELL]);
      expect(alerts()).toEqual([]);

      // The limit of that work raises it.
      vi.advanceTimersByTime(15 * 60_000 + 8_000);
      expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
    },
  );

  it("drops a wait that no report told of at the first output", () => {
    draw(0);
    vi.advanceTimersByTime(8_000);
    expect(bench.notifications).toMatchObject([{ metadata: { origin: "quiescence" } }]);
    draw(0);
    expect(alerts()).toEqual([]);
  });
});

describe("a look at the terminal of an agent that asks for focus and mouse reports", () => {
  it("passes each report on, and keeps the alert, its origin and the attention", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost();
    await notify(sessionId, "permission_prompt");

    // The mouse moves over the terminal, clicks to give it the focus and scrolls.
    const look = [
      "\x1b[<35;10;5M",
      "\x1b[I",
      "\x1b[<0;10;5M",
      "\x1b[<0;10;5m",
      "\x1b[<65;10;5M",
      "\x1b[O",
    ];
    fromTerminal(sessionId, ...look);

    expect(lastPty().write.mock.calls).toEqual(look.map((data) => [data]));
    expect(attentionInView()?.kind).toBe("asks");
    expect(bench.notifications).toMatchObject([
      { type: "agent-waiting", sourceSessionId: sessionId, metadata: { origin: "hook" } },
    ]);
  });

  it("takes a click in a terminal that has the focus as an answer", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost();
    await notify(sessionId, "permission_prompt");

    fromTerminal(sessionId, "\x1b[I", "\x1b[<0;10;5M", "\x1b[<0;10;5m");
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);
    fromTerminal(sessionId, "\x1b[O", "\x1b[<0;10;5M");

    expect(attentionInView()).toBeNull();
    expect(alerts()).toEqual([]);
  });

  it("takes a click with no focus report before it as an answer once the agent goes on", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    const sessionId = await launchHost();
    await notify(sessionId, "permission_prompt");

    vi.useFakeTimers();
    fromTerminal(sessionId, "\x1b[<0;10;5M", "\x1b[<0;10;5m");
    lastPty()._emit("data", "the screen drawn again");
    expect(attentionInView()?.kind).toBe("asks");
    expect(alerts()).toEqual([`agent-waiting ${sessionId}`]);

    vi.advanceTimersByTime(1_000);
    lastPty()._emit("data", "the next step");
    expect(attentionInView()).toBeNull();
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

  it("dcb_tc_102 an idle notification of a bench with a record of the retired major raises the alert of today", async () => {
    writeDeliveryRecord(specFolder, retiredDeliveryRecord());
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
