import { openAgentSession, openSession, useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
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
import { consoleLines } from "../test/output.js";

const live = useLiveProjects();
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useLiveTerminal();
const app = appWith("/", router);
let bench: Bench;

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
  live.addProject("project-1");
  bench = live.addBench({ id: 1, projectId: "project-1", workspacePath: live.dir });
});

describe.each(WAYS)("POST $route", ({ route, notification, bodyOf, refusal, unknown, invalid }) => {
  const post = (body: object) => request(app).post(route).send(body);
  const launch = () => {
    agent.launchWith({ capabilities: { notification } });
    return openAgentSession(bench, agent.id);
  };

  it("raises one alert for the session, which a restart keeps, and a repeat adds none", async () => {
    const { session } = await launch();
    const expected = [{ type: "agent-waiting", sourceSessionId: session.id }];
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
    const lines = consoleLines();
    const res = await post(unknown).expect(404);
    expect(res.body.error).toMatch(/not found/);
    expect(lines).toEqual([expect.stringMatching(/\[hooks\] rejected notification for unknown/)]);
  });

  // An exited session is still addressable by id (its scrollback survives), so
  // the live check, not the lookup, is what rejects the stale token.
  it("AP-TC-084 returns 400 and logs when the session has ended", async () => {
    const { session, pty } = await launch();
    pty._emit("exit", { exitCode: 0 });
    const lines = consoleLines();
    const res = await post(bodyOf(session.id)).expect(400);
    // The refusal names the mechanism, never an agent.
    expect(res.body.error).toMatch(/live (hook|notifier)-wired agent session$/);
    expect(lines).toEqual([expect.stringContaining(refusal)]);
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
    fs.mkdirSync(path.join(state.getRouboDir(), "state.json.tmp"));
    try {
      const res = await post(bodyOf(session.id)).expect(500);
      expect(res.body.error).toMatch(/EISDIR/);
    } finally {
      fs.rmdirSync(path.join(state.getRouboDir(), "state.json.tmp"));
    }
  });
});

describe("POST /claude-notification", () => {
  it("AP-TC-069 returns 400 and logs for a session with no hook", async () => {
    const lines = consoleLines();
    const terminal = openSession(bench);
    const { session } = await openAgentSession(bench, agent.id);
    for (const { id } of [terminal, session]) {
      await request(app).post("/claude-notification").send({ session_id: id }).expect(400);
    }
    expect(lines.filter((line) => line.includes("hook-wired"))).toHaveLength(2);
    expect(bench.notifications).toEqual([]);
  });
});
