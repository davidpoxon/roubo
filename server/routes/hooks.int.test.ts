import { openAgentSession, openSession, useLiveTerminal } from "../test/live-terminal.js";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { NotificationWiring } from "@roubo/shared/agent-launch-descriptor-schema";
import router from "./hooks.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import {
  HTTP_HOOK,
  notifierToken,
  SPAWNED_NOTIFIER,
  useScriptedAgent,
} from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import { whileWriteFails } from "../test/write-fails.js";
import { emitWork } from "../test/terminal.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

const live = useLiveProjects();
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useLiveTerminal();
const app = appWith("/", router);
let bench: Bench;

afterEach(() => void vi.useRealTimers());

interface Way {
  route: string;
  notification: NotificationWiring;
  /** What the agent sends for its session. */
  bodyOf(sessionId: string): object;
  refusal: string;
  unknown: object;
  invalid: object[];
}

/** The two ways in which an agent tells that it waits. */
const WAYS: Way[] = [
  {
    route: "/claude-notification",
    notification: HTTP_HOOK,
    bodyOf: (sessionId) => ({
      session_id: sessionId,
      notification_type: "permission_prompt",
      message: "The agent waits",
    }),
    refusal: "not a live hook-wired agent session",
    unknown: { session_id: "550e8400-e29b-41d4-a716-446655440000" },
    invalid: [{ notification_type: "permission_prompt" }, { session_id: 12345 }],
  },
  {
    route: "/agent-notification",
    notification: SPAWNED_NOTIFIER,
    bodyOf: (sessionId) => ({
      token: notifierToken(sessionId),
      payload: '{"type":"agent-turn-complete"}',
    }),
    refusal: "not a live notifier-wired agent session",
    unknown: { token: notifierToken("550e8400-e29b-41d4-a716-446655440000") },
    invalid: [{ payload: "{}" }, { token: 12345 }],
  },
];

beforeEach(() => {
  // The routine lines of each raise and drop of a waiting notification.
  allowConsole("info", /^\[notifications\] stack-(raise|drop) /);
  live.addProject("project-1");
  bench = live.addBench({ id: 1, projectId: "project-1", workspacePath: live.dir });
});

describe.each(WAYS)("POST $route", ({ route, notification, bodyOf, refusal, unknown, invalid }) => {
  const post = (body: object) => request(app).post(route).send(body);
  const launch = () => {
    agent.launchWith({ capabilities: { notification } });
    return openAgentSession(bench, agent.id);
  };

  it("raises one alert for the session, which the state file keeps, and a repeat adds none", async () => {
    const { session } = await launch();
    const expected = [
      { type: "agent-waiting", sourceSessionId: session.id, metadata: { origin: "hook" } },
    ];
    for (const time of ["first", "second"]) {
      const res = await post(bodyOf(session.id)).expect(200);
      expect(res.body, time).toEqual({ status: "ok" });
      expect(bench.notifications, time).toMatchObject(expected);
      expect(live.persisted("project-1", 1)?.notifications, time).toMatchObject(expected);
    }
  });

  it.each(invalid.map((body) => ({ body })))("returns 400 for $body", async ({ body }) => {
    const res = await post(body).expect(400);
    expect(res.body.error).toMatch(/^Missing or invalid/);
  });

  it("AP-TC-069 returns 404 and logs a session that is not there", async () => {
    const lines = expectConsole("warn", "[hooks] rejected notification for unknown");
    const res = await post(unknown).expect(404);
    expect(res.body.error).toMatch(/not found/);
    expect(lines).toHaveLength(1);
  });

  // An exited session is still addressable by id (its scrollback survives), so
  // the live check, not the lookup, is what rejects the stale token.
  it("AP-TC-084 returns 400 and logs when the session has ended", async () => {
    const { session, pty } = await launch();
    pty._emit("exit", { exitCode: 0 });
    const lines = expectConsole("warn", refusal);
    const res = await post(bodyOf(session.id)).expect(400);
    // The refusal names the mechanism, never an agent.
    expect(res.body.error).toMatch(/live (hook|notifier)-wired agent session$/);
    expect(lines).toHaveLength(1);
    expect(bench.notifications).not.toContainEqual(
      expect.objectContaining({ type: "agent-waiting" }),
    );
  });

  it("returns 404 when the bench of the session is gone", async () => {
    const { session } = await launch();
    state.removeBench("project-1", 1);
    live.addBench({ id: 2, projectId: "project-1", workspacePath: live.dir });
    const res = await post(bodyOf(session.id)).expect(404);
    expect(res.body).toEqual({ error: "Bench not found" });
  });

  it("returns 500 when the alert cannot be saved", async () => {
    const { session } = await launch();
    const res = await whileWriteFails(path.join(state.getRouboDir(), "state.json"), () =>
      post(bodyOf(session.id)).expect(500),
    );
    expect(res.body.error).toMatch(/EISDIR/);
  });
});

describe("POST /claude-notification", () => {
  it("MBI-TC-040 logs one stack raise with the origin and one stack drop with the reason", async () => {
    agent.launchWith({ capabilities: { notification: HTTP_HOOK } });
    const { session, pty } = await openAgentSession(bench, agent.id);
    const lines = expectConsole("info", "[notifications] stack-");
    const post = () =>
      request(app).post("/claude-notification").send({ session_id: session.id }).expect(200);

    await post();
    await post();
    vi.useFakeTimers();
    emitWork(pty);
    pty._emit("data", "still working");

    const entry = `type=agent-waiting bench=project-1:1 session=${session.id}`;
    expect(lines).toEqual([
      `[notifications] stack-raise ${entry} origin=hook`,
      `[notifications] stack-drop ${entry} reason=output`,
    ]);
    expect(bench.notifications).toEqual([]);
  });

  it("AP-TC-069 returns 400 and logs for a session with no hook", async () => {
    const lines = expectConsole("warn", "not a live hook-wired agent session");
    const terminal = openSession(bench);
    const { session } = await openAgentSession(bench, agent.id);
    for (const { id } of [terminal, session]) {
      await request(app).post("/claude-notification").send({ session_id: id }).expect(400);
    }
    expect(lines).toHaveLength(2);
    expect(bench.notifications).toEqual([]);
  });
});
