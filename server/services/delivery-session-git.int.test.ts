// A Spec Bench's delivery session, its token and its record end to end against
// a real git repository (SB-FR-002, SB-FR-003, SB-FR-009, SB-FR-040, SB-US-001,
// SB-US-002).
// The record is read from `.specifications/<slug>/` inside the bench workspace,
// so each test writes it there once the workspace exists, or commits it to the
// project so the worktree checks it out. The record goes with the workspace, and
// the bench never reads or writes the record in the checkout's spec folder.
// The create route, the bench manager, the delivery routes, the token registry
// and the record loader are real; the agent launch executor is a recording
// stand-in, so each test sees exactly the launch requests that reached it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import type { Bench, PersistedBench, RegisteredProject } from "@roubo/shared";
import { DEFAULT_PROJECT_SETTINGS } from "@roubo/shared";
import { makeConfig } from "../test/fixtures.js";

const hoisted = vi.hoisted(() => ({
  project: undefined as RegisteredProject | undefined,
  workspaces: "",
  persisted: [] as PersistedBench[],
  // The terminal sessions that are live; any other session id reads as ended.
  liveSessions: new Set<string>(),
  // The agent plugin ids the registry resolves as available; any other id
  // resolves as the real registry answers it, which is not installed.
  availableAgents: new Set<string>(),
  // Agent manifests the registry lists beside the real ones (DCB-WU-008).
  agentManifests: [] as Array<Record<string, unknown>>,
}));

vi.mock("./agent-plugin-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent-plugin-registry.js")>();
  return {
    ...actual,
    resolveAgent: vi.fn((pluginId: string) =>
      hoisted.availableAgents.has(pluginId)
        ? { pluginId, manifest: { id: pluginId, kind: "agent" }, connection: {} }
        : actual.resolveAgent(pluginId),
    ),
    // The plugin manager mock of this file has no agent list, so the registry
    // lists the manifests a test gives it (DCB-WU-008).
    listAgents: vi.fn(
      () => hoisted.agentManifests as unknown as ReturnType<typeof actual.listAgents>,
    ),
  };
});

vi.mock("./state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./state.js")>();
  return {
    ...actual,
    loadState: vi.fn(() => ({ benches: hoisted.persisted })),
    // The real one writes state.json under the home directory (#1838).
    saveState: vi.fn(),
    addBench: vi.fn(),
    updateBench: vi.fn(),
    removeBench: vi.fn(),
    getPersistedBenches: vi.fn(() => []),
    loadSettings: vi.fn(() => ({ benches: {} })),
    getProjectPermissions: vi.fn(() => ({ allow: [], deny: [], ask: [] })),
    setProjectPermissions: vi.fn(),
    getProjectWorkspacesDir: vi.fn(() => hoisted.workspaces),
    getWorkspacePath: vi.fn((_name: string, n: number) =>
      path.join(hoisted.workspaces, `bench-${n}`),
    ),
  };
});

vi.mock("./project-registry.js", () => ({
  getProject: vi.fn(() => hoisted.project),
  getProjects: vi.fn(() => (hoisted.project ? [hoisted.project] : [])),
  resolveEnforceIssueDependencies: vi.fn(() => false),
}));

vi.mock("./port-allocator.js", () => ({
  allocatePorts: vi.fn((_c: unknown, n: number) => ({ backend: 5000 + n })),
}));

vi.mock("./plugin-manager.js", () => ({
  getRecord: vi.fn(() => undefined),
  invoke: vi.fn(),
  unregisterBrokerContextsOfBench: vi.fn(),
  getComponentManifests: vi.fn(() => []),
}));

vi.mock("./terminal.js", () => ({
  destroyBenchSessions: vi.fn(),
  destroySession: vi.fn(() => true),
  createAgentSession: vi.fn(),
  getSession: vi.fn((id: string) => ({
    id,
    status: hoisted.liveSessions.has(id) ? "live" : "ended",
  })),
}));

vi.mock("./notification.js", () => ({
  createNotification: vi.fn(),
  getNotifications: vi.fn(() => []),
  dismissStoppedSetup: vi.fn(),
  noteStoppedSetup: vi.fn(),
  stoppedSetup: vi.fn(() => null),
}));

vi.mock("./sse.js", () => ({
  broadcast: vi.fn(),
  broadcastDeliveryFrame: vi.fn(),
  broadcastBenchStatus: vi.fn(),
  broadcastComponentStatusChange: vi.fn(),
  clearComponentStatusForBench: vi.fn(),
}));

vi.mock("./claude-settings-local.js", () => ({ injectPermissions: vi.fn() }));

import * as state from "./state.js";
import * as terminal from "./terminal.js";
import * as notification from "./notification.js";
import * as benchManager from "./bench-manager.js";
import benchesRouter from "../routes/benches.js";
import deliveryRouter from "../routes/delivery.js";
import deliveryV3Router from "../routes/delivery-v3.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "../routes/delivery-hooks.js";
import * as sse from "./sse.js";
import { registerSpecbenchVariantHost } from "../lib/specbench-variant-host.js";
import { unregisterVariantHost } from "./variant-host-registry.js";
import {
  resetDeliveryLaunchExecutor,
  setDeliveryLaunchExecutor,
  whenDeliveryBound,
  type DeliveryLaunchRequest,
} from "./delivery-session-launcher.js";
import { hashDeliveryToken } from "./delivery-token-registry.js";
import { DELIVERY_EVENT_HOOK_PATH, DELIVERY_EVENT_LOG_MAX } from "@roubo/shared/delivery-bench";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import { _resetV3EventLogsForTest, v3AcceptedSeq } from "./delivery-v3/event-log.js";
import { _resetRecordServiceForTest } from "./delivery-v3/record-service.js";
import { git } from "../../shared/test/git.js";
import { deliveryV3LayerEvent, deliveryV3Record } from "../../shared/test/delivery.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import { cleared, lastPersisted } from "../test/benches.js";
import { expectConsole } from "../../shared/test/console.js";

// A running delivery of contract 3.
const v3Record = () => deliveryV3Record({ delivery_id: "demo-delivery-1" });

let tmp: string;
let repo: string;
let specFolder: string;
let app: express.Express;
let launches: DeliveryLaunchRequest[];

// The record's place: `.specifications/fixture-spec/` inside the bench workspace.
function workspaceRecordPath(bench: Bench): string {
  return path.join(
    bench.workspacePath,
    ".specifications",
    "fixture-spec",
    "delivery-observation.json",
  );
}

const writeRecord = (bench: Bench, record: unknown) =>
  writeDeliveryRecord(path.dirname(workspaceRecordPath(bench)), record);

// Places the record in the project's spec folder and commits it, so a bench
// created after this checks it out into its workspace.
function commitRecordToProject(record: unknown): void {
  writeDeliveryRecord(specFolder, record);
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "record");
}

const event = (seq: number) => deliveryV3LayerEvent(seq, "ready", "demo-delivery-1");

// What the Delivery tab of the bench reads.
async function viewOf(bench: Bench): Promise<DeliveryView> {
  const read = await request(app).get(`/demo/benches/${bench.id}/delivery/view`);
  expect(read.status).toBe(200);
  return read.body as DeliveryView;
}

// The event endpoint of a bench, as its launch descriptor names it.
function eventPath(bench: Bench): string {
  return `/api/hooks/delivery-event?projectId=demo&benchId=${bench.id}`;
}

// Posts one envelope as it is, or a list of them as a batch { events: [...] }.
function postEvents(bench: Bench, token: string | undefined, body: unknown) {
  const req = request(app).post(eventPath(bench));
  if (token !== undefined) req.set("Authorization", `Bearer ${token}`);
  return req.send((Array.isArray(body) ? { events: body } : body) as object);
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-delivery-")));
  repo = path.join(tmp, "repo");
  hoisted.workspaces = path.join(tmp, "workspaces");
  hoisted.persisted = [];
  fs.mkdirSync(repo);
  fs.mkdirSync(hoisted.workspaces);

  specFolder = path.join(repo, ".specifications", "fixture-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  fs.writeFileSync(path.join(specFolder, "test-cases.json"), '{"cases":[]}\n');
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c");

  hoisted.project = {
    id: "demo",
    repoPath: repo,
    config: makeConfig(),
    configValid: true,
    settings: {
      ...DEFAULT_PROJECT_SETTINGS,
      worktreeSource: { branchFromDefault: false, pullLatest: false },
    },
  } as RegisteredProject;

  launches = [];
  hoisted.liveSessions.clear();
  hoisted.availableAgents.clear();
  setDeliveryLaunchExecutor({
    launch: async (req) => {
      launches.push(req);
      const sessionId = `session-${launches.length}`;
      hoisted.liveSessions.add(sessionId);
      return { sessionId };
    },
  });
  vi.mocked(state.updateBench).mockClear();
  vi.mocked(notification.createNotification).mockClear();
  registerSpecbenchVariantHost();
  app = express();
  app.use(express.json());
  app.use("/", benchesRouter);
  app.use("/", deliveryRouter);
  app.use("/", deliveryV3Router);
  app.use("/api/hooks", deliveryHooksRouter);
  vi.mocked(sse.broadcastDeliveryFrame).mockClear();
});

afterEach(() => {
  benchManager.dropProjectBenches("demo");
  unregisterVariantHost("specbench");
  resetDeliveryLaunchExecutor();
  _resetV3EventLogsForTest();
  _resetRecordServiceForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function createSpecBench(
  mode: "launch" | "attach",
): Promise<{ status: number; bench: Bench }> {
  const res = await request(app).post("/demo/benches").send({
    variant: "specbench",
    focusedSpecPath: ".specifications/fixture-spec",
    delivery: { mode },
  });
  const created = res.body as Bench;
  if (res.status !== 201) return { status: res.status, bench: created };
  await benchManager.whenWorkspaceProvisioned("demo", created.id);
  await whenDeliveryBound("demo", created.id);
  const live = benchManager.getBench("demo", created.id);
  if (!live) throw new Error("bench vanished");
  return { status: res.status, bench: live };
}

describe("Launch mode", () => {
  it("SB-TC-003: Set up launches the main delivery session with the event endpoint and token", async () => {
    // Step 1: set up in launch mode and capture the descriptor.
    const { status, bench } = await createSpecBench("launch");
    expect(status).toBe(201);
    expect(launches).toHaveLength(1);
    const [launch] = launches;
    const { descriptor } = launch;
    expect(descriptor.eventUrl).toMatch(
      new RegExp(
        `^http://127\\.0\\.0\\.1:\\d+/api/hooks/delivery-event\\?projectId=demo&benchId=${bench.id}$`,
      ),
    );
    expect(descriptor.controlsUrl).toMatch(
      new RegExp(
        `^http://127\\.0\\.0\\.1:\\d+/api/hooks/delivery-controls\\?projectId=demo&benchId=${bench.id}$`,
      ),
    );
    expect(typeof descriptor.token).toBe("string");
    expect(descriptor.token.length).toBeGreaterThanOrEqual(32);
    expect(descriptor).not.toHaveProperty("resume");
    expect(launch.workspacePath).toBe(bench.workspacePath);
    expect(fs.existsSync(launch.workspacePath)).toBe(true);
    expect(launch.specSlug).toBe("fixture-spec");
    expect(terminal.createAgentSession).not.toHaveBeenCalled();
    expect(bench.deliverySessionId).toBe("session-1");

    // Step 2: the persisted bench carries the hash and never the plain token.
    const persisted = lastPersisted(bench.id);
    expect(persisted?.deliveryTokenHash).toBe(hashDeliveryToken(descriptor.token));
    expect(JSON.stringify(persisted)).not.toContain(descriptor.token);
    expect(JSON.stringify(state.toPersistedBench(bench))).not.toContain(descriptor.token);
    expect(JSON.stringify(bench)).not.toContain(descriptor.token);

    // Step 3: one event posted to the descriptor's URL with its token is
    // accepted, once the session has written the record.
    writeRecord(bench, v3Record());
    const url = new URL(descriptor.eventUrl);
    const posted = await request(app)
      .post(`${url.pathname}${url.search}`)
      .set("Authorization", `Bearer ${descriptor.token}`)
      .send(event(8));
    expect(posted.status).toBe(202);
    expect(posted.body).toEqual({ acceptedSeq: 8 });
  });

  it("refuses an event without the token, with another token, or with a malformed body", async () => {
    const { bench } = await createSpecBench("launch");

    const bare = await postEvents(bench, undefined, event(8));
    expect(bare.status).toBe(401);
    const other = await postEvents(bench, "not-the-token", event(8));
    expect(other.status).toBe(401);

    const token = launches[0].descriptor.token;
    const malformed = await postEvents(bench, token, { ...event(8), seq: 0 });
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe("INVALID_EVENT");
    expect(malformed.body.error).toMatch(/seq/);
  });

  it("revokes the delivery token when the bench is cleared", async () => {
    const { bench } = await createSpecBench("launch");
    const token = launches[0].descriptor.token;
    expect(bench.deliveryTokenHash).toBeDefined();

    benchManager.teardownBench("demo", bench.id, true);
    await cleared("demo", bench.id);

    expect(bench.deliveryTokenHash).toBeUndefined();
    const persisted = lastPersisted(bench.id);
    expect(persisted).toBeDefined();
    expect(persisted).not.toHaveProperty("deliveryTokenHash");
    expect(JSON.stringify(persisted)).not.toContain(token);
  });
});

describe("Attach mode", () => {
  it("SB-TC-004: Attach adopts an existing delivery record without launching a session", async () => {
    // Step 1: the record is committed to the project's spec folder, so the
    // bench workspace checks it out; attach answers 201 and launches nothing.
    commitRecordToProject(v3Record());
    const { status, bench } = await createSpecBench("attach");
    expect(fs.existsSync(workspaceRecordPath(bench))).toBe(true);
    expect(status).toBe(201);
    expect(bench.deliveryBindMode).toBe("attach");
    expect(launches).toHaveLength(0);
    expect(terminal.createAgentSession).not.toHaveBeenCalled();

    // Step 2: the view holds the record.
    expect(await viewOf(bench)).toMatchObject({ contract: "v3", record: v3Record() });

    // Step 3: resume launches with the resume argument of the record, on a token
    // that replaces the one the attach handout gave out.
    const handout = await request(app).post(`/demo/benches/${bench.id}/delivery/attach`).send({});
    expect(handout.status).toBe(201);
    const hashBefore = bench.deliveryTokenHash;
    expect(hashBefore).toMatch(/^[0-9a-f]{64}$/);
    const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
    expect(resumed.status).toBe(202);
    expect(launches).toHaveLength(1);
    expect(launches[0].descriptor.resume).toBe("demo-delivery-1");
    expect(launches[0].workspacePath).toBe(bench.workspacePath);
    // Resume mints a fresh token.
    expect(bench.deliveryTokenHash).toBe(hashDeliveryToken(launches[0].descriptor.token));
    expect(bench.deliveryTokenHash).not.toBe(hashBefore);
  });

  it("the attach handout gives the attached session a token it can post events with, and launches nothing", async () => {
    const { bench } = await createSpecBench("attach");
    writeRecord(bench, v3Record());
    // Nothing is minted until the handout: no one would hold the token.
    expect(bench.deliveryTokenHash).toBeUndefined();

    const handout = await request(app).post(`/demo/benches/${bench.id}/delivery/attach`).send({});
    expect(handout.status).toBe(201);
    expect(handout.headers["cache-control"]).toBe("no-store");
    expect(handout.body.eventUrl).toMatch(
      new RegExp(`/api/hooks/delivery-event\\?projectId=demo&benchId=${bench.id}$`),
    );
    expect(handout.body.controlsUrl).toMatch(/\/api\/hooks\/delivery-controls\?/);
    expect(handout.body).not.toHaveProperty("resume");
    const token = handout.body.token as string;
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(launches).toHaveLength(0);

    // Only the hash is on the bench and in its persisted record.
    expect(bench.deliveryTokenHash).toBe(hashDeliveryToken(token));
    expect(JSON.stringify(lastPersisted(bench.id))).not.toContain(token);
    expect(JSON.stringify(bench)).not.toContain(token);

    const posted = await postEvents(bench, token, event(8));
    expect(posted.status).toBe(202);
  });

  it("reads the committed record in the workspace and leaves a newer uncommitted checkout record untouched on Clear bench", async () => {
    // A is committed; the checkout then holds B, uncommitted.
    const committed = v3Record();
    commitRecordToProject(committed);
    const committedText = `${JSON.stringify(committed, null, 2)}\n`;
    const edited = { ...committed, phase: "paused" as const };
    const editedText = `${JSON.stringify(edited, null, 2)}\n`;
    const checkoutRecord = path.join(specFolder, "delivery-observation.json");
    fs.writeFileSync(checkoutRecord, editedText);

    const { status, bench } = await createSpecBench("attach");
    expect(status).toBe(201);
    expect(fs.readFileSync(workspaceRecordPath(bench), "utf8")).toBe(committedText);
    expect(await viewOf(bench)).toMatchObject({ contract: "v3", record: { phase: "running" } });

    benchManager.teardownBench("demo", bench.id, true);
    await cleared("demo", bench.id);

    expect(fs.existsSync(bench.workspacePath)).toBe(false);
    expect(fs.readFileSync(checkoutRecord, "utf8")).toBe(editedText);
  });

  it("refuses resume while the record does not conform, and launches nothing", async () => {
    const { bench } = await createSpecBench("attach");
    writeRecord(bench, { ...v3Record(), units: { A: {} } });

    const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
    expect(resumed.status).toBe(409);
    expect(resumed.body.code).toBe("DELIVERY_INVALID");
    expect(resumed.body.error).toMatch(/units/);
    expect(launches).toHaveLength(0);
  });
});

describe("One delivery session per bench", () => {
  it("answers 409 DELIVERY_SESSION_LIVE to a resume while the launched session still runs", async () => {
    const { bench } = await createSpecBench("launch");
    writeRecord(bench, v3Record());
    expect(launches).toHaveLength(1);
    const token = launches[0].descriptor.token;
    const hashBefore = bench.deliveryTokenHash;

    const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
    expect(resumed.status).toBe(409);
    expect(resumed.body).toMatchObject({ code: "DELIVERY_SESSION_LIVE", sessionId: "session-1" });
    // No second session, and the running session keeps its token.
    expect(launches).toHaveLength(1);
    expect(bench.deliveryTokenHash).toBe(hashBefore);
    const posted = await postEvents(bench, token, event(8));
    expect(posted.status).toBe(202);
  });

  it("resumes once the launched session has ended, and records the new session", async () => {
    const { bench } = await createSpecBench("launch");
    writeRecord(bench, v3Record());
    hoisted.liveSessions.delete("session-1");

    const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
    expect(resumed.status).toBe(202);
    expect(resumed.body).toMatchObject({ resume: "demo-delivery-1", sessionId: "session-2" });
    expect(launches).toHaveLength(2);
    expect(bench.deliverySessionId).toBe("session-2");
  });

  it("launches one session when two resumes arrive together", async () => {
    const { bench } = await createSpecBench("attach");
    writeRecord(bench, v3Record());
    const url = `/demo/benches/${bench.id}/delivery/resume`;

    const answers = await Promise.all([
      request(app).post(url).send({}),
      request(app).post(url).send({}),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([202, 409]);
    expect(launches).toHaveLength(1);
  });

  it.each(["clearing", "error"] as const)(
    "answers 409 BENCH_UNAVAILABLE to a resume while the bench is %s, and mints nothing",
    async (status) => {
      const { bench } = await createSpecBench("attach");
      writeRecord(bench, v3Record());
      bench.status = status;

      const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
      expect(resumed.status).toBe(409);
      expect(resumed.body).toMatchObject({ code: "BENCH_UNAVAILABLE", status });
      expect(launches).toHaveLength(0);
      expect(bench.deliveryTokenHash).toBeUndefined();
    },
  );

  it("refuses the attach handout while the launched session runs or the bench is clearing", async () => {
    const { bench } = await createSpecBench("launch");
    const hashBefore = bench.deliveryTokenHash;

    const live = await request(app).post(`/demo/benches/${bench.id}/delivery/attach`).send({});
    expect(live.status).toBe(409);
    expect(live.body.code).toBe("DELIVERY_SESSION_LIVE");
    expect(live.body).not.toHaveProperty("token");

    hoisted.liveSessions.clear();
    const statusBefore = bench.status;
    bench.status = "clearing";
    const clearing = await request(app).post(`/demo/benches/${bench.id}/delivery/attach`).send({});
    expect(clearing.status).toBe(409);
    expect(clearing.body).toMatchObject({ code: "BENCH_UNAVAILABLE", status: "clearing" });
    expect(bench.deliveryTokenHash).toBe(hashBefore);
    bench.status = statusBefore;
  });
});

describe("Record loading", () => {
  it("keeps the token over a restart", async () => {
    const { bench } = await createSpecBench("launch");
    writeRecord(bench, v3Record());
    const token = launches[0].descriptor.token;

    // The restart: the bench comes back from its persisted record only.
    hoisted.persisted = [state.toPersistedBench(bench)];
    benchManager.dropProjectBenches("demo");
    benchManager.initialize();
    expect(benchManager.getBench("demo", bench.id)?.deliveryTokenHash).toBe(
      hashDeliveryToken(token),
    );
    const posted = await postEvents(bench, token, event(8));
    expect(posted.status).toBe(202);
    expect(posted.body).toEqual({ acceptedSeq: 8 });
  });

  it("reads the record from the bench workspace, not from the spec folder of the project checkout", async () => {
    const { bench } = await createSpecBench("attach");
    // A record written to the checkout after the workspace exists never reaches it.
    writeDeliveryRecord(specFolder, v3Record());
    expect(await viewOf(bench)).toEqual({ contract: "none" });

    writeRecord(bench, v3Record());
    expect(await viewOf(bench)).toMatchObject({ contract: "v3" });
  });
});

describe("Launching again without a record", () => {
  function failFirstLaunch(): void {
    let calls = 0;
    setDeliveryLaunchExecutor({
      launch: async (req) => {
        calls += 1;
        if (calls === 1) throw new Error("no agent plugin is installed");
        launches.push(req);
        const sessionId = `session-${launches.length}`;
        hoisted.liveSessions.add(sessionId);
        return { sessionId };
      },
    });
  }

  it("launches a launch-mode bench whose create-time launch failed, with no resume argument", async () => {
    failFirstLaunch();
    const logged = expectConsole("warn", "did not start: Error: no agent plugin is installed");
    const { bench } = await createSpecBench("launch");
    expect(launches).toHaveLength(0);
    expect(logged[0]).toContain(`the delivery session of bench ${bench.id} `);
    expect(notification.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: bench.id }),
      "agent-launch-failed",
      undefined,
      expect.objectContaining({ message: expect.stringMatching(/no agent plugin/) }),
    );
    expect(await viewOf(bench)).toEqual({ contract: "none" });

    const launched = await request(app).post(`/demo/benches/${bench.id}/delivery/launch`).send({});
    expect(launched.status).toBe(202);
    expect(launched.body).toEqual({ sessionId: "session-1" });
    expect(launches).toHaveLength(1);
    expect(launches[0].descriptor).not.toHaveProperty("resume");
    expect(launches[0].workspacePath).toBe(bench.workspacePath);
    expect(bench.deliverySessionId).toBe("session-1");
    expect(bench.deliveryTokenHash).toBe(hashDeliveryToken(launches[0].descriptor.token));
  });

  it("refuses a launch while the launched session runs, once a record exists, and on an attached bench", async () => {
    const { bench } = await createSpecBench("launch");
    expect(launches).toHaveLength(1);
    const url = `/demo/benches/${bench.id}/delivery/launch`;

    const live = await request(app).post(url).send({});
    expect(live.status).toBe(409);
    expect(live.body).toMatchObject({ code: "DELIVERY_SESSION_LIVE", sessionId: "session-1" });

    hoisted.liveSessions.clear();
    writeRecord(bench, v3Record());
    const present = await request(app).post(url).send({});
    expect(present.status).toBe(409);
    expect(present.body.code).toBe("DELIVERY_RECORD_PRESENT");

    writeRecord(bench, { ...v3Record(), units: { A: {} } });
    const invalid = await request(app).post(url).send({});
    expect(invalid.status).toBe(409);
    expect(invalid.body.code).toBe("DELIVERY_INVALID");

    const { bench: attached } = await createSpecBench("attach");
    const refused = await request(app)
      .post(`/demo/benches/${attached.id}/delivery/launch`)
      .send({});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("DELIVERY_NOT_LAUNCH_MODE");
    expect(launches).toHaveLength(1);
  });

  it("launches the session again once Cleanup & Retry re-provisions a launch-mode bench", async () => {
    const { bench } = await createSpecBench("launch");
    expect(launches).toHaveLength(1);
    // The bench ends in error, and its session with it.
    hoisted.liveSessions.clear();
    bench.status = "error";
    bench.error = "provisioning failed";

    const retried = await request(app).post(`/demo/benches/${bench.id}/cleanup-and-retry`).send({});
    expect(retried.status).toBe(200);
    await benchManager.whenWorkspaceProvisioned("demo", bench.id);
    await whenDeliveryBound("demo", bench.id);

    const live = benchManager.getBench("demo", bench.id);
    expect(live?.status).not.toBe("error");
    expect(launches).toHaveLength(2);
    expect(launches[1].descriptor).not.toHaveProperty("resume");
    expect(live?.deliverySessionId).toBe("session-2");
    expect(live?.deliveryTokenHash).toBe(hashDeliveryToken(launches[1].descriptor.token));
  });

  it("removes the record with the workspace on Cleanup & Retry, never copies it into the checkout, and launches with no resume argument", async () => {
    const { bench } = await createSpecBench("launch");
    expect(launches).toHaveLength(1);
    // The session wrote its record in the workspace, then the bench ended in error.
    writeRecord(bench, v3Record());
    hoisted.liveSessions.clear();
    bench.status = "error";
    bench.error = "provisioning failed";

    const retried = await request(app).post(`/demo/benches/${bench.id}/cleanup-and-retry`).send({});
    expect(retried.status).toBe(200);
    await benchManager.whenWorkspaceProvisioned("demo", bench.id);
    await whenDeliveryBound("demo", bench.id);

    expect(fs.existsSync(path.join(specFolder, "delivery-observation.json"))).toBe(false);
    const live = benchManager.getBench("demo", bench.id);
    if (!live) throw new Error("bench vanished");
    expect(fs.existsSync(workspaceRecordPath(live))).toBe(false);
    expect(launches).toHaveLength(2);
    expect(launches[1].descriptor).not.toHaveProperty("resume");
    expect(await viewOf(bench)).toEqual({ contract: "none" });
  });

  it("launches nothing after Cleanup & Retry of an attached bench", async () => {
    const { bench } = await createSpecBench("attach");
    bench.status = "error";
    bench.error = "provisioning failed";

    const retried = await request(app).post(`/demo/benches/${bench.id}/cleanup-and-retry`).send({});
    expect(retried.status).toBe(200);
    await benchManager.whenWorkspaceProvisioned("demo", bench.id);
    await whenDeliveryBound("demo", bench.id);
    expect(launches).toHaveLength(0);
  });

  it("checks the committed record out again on Cleanup & Retry of an attached bench and leaves a newer uncommitted checkout record untouched", async () => {
    // A is committed; the checkout then holds B, uncommitted.
    const committed = v3Record();
    commitRecordToProject(committed);
    const committedText = `${JSON.stringify(committed, null, 2)}\n`;
    const edited = { ...committed, phase: "paused" as const };
    const editedText = `${JSON.stringify(edited, null, 2)}\n`;
    const checkoutRecord = path.join(specFolder, "delivery-observation.json");
    fs.writeFileSync(checkoutRecord, editedText);

    const { bench } = await createSpecBench("attach");
    bench.status = "error";
    bench.error = "provisioning failed";

    const retried = await request(app).post(`/demo/benches/${bench.id}/cleanup-and-retry`).send({});
    expect(retried.status).toBe(200);
    await benchManager.whenWorkspaceProvisioned("demo", bench.id);
    await whenDeliveryBound("demo", bench.id);

    const live = benchManager.getBench("demo", bench.id);
    if (!live) throw new Error("bench vanished");
    expect(fs.readFileSync(workspaceRecordPath(live), "utf8")).toBe(committedText);
    expect(fs.readFileSync(checkoutRecord, "utf8")).toBe(editedText);
    expect(await viewOf(bench)).toMatchObject({ contract: "v3", record: { phase: "running" } });
    expect(launches).toHaveLength(0);
  });
});

describe("Event ingest", () => {
  // A launch-mode bench whose session has written the record, and its token.
  async function benchWithRecord(): Promise<{ bench: Bench; token: string }> {
    const { bench } = await createSpecBench("launch");
    writeRecord(bench, v3Record());
    const token = launches.at(-1)?.descriptor.token;
    if (token === undefined) throw new Error("no launch");
    return { bench, token };
  }

  const acceptedSeq = (bench: Bench) => v3AcceptedSeq("demo", bench.id);

  it("SB-TC-012: Events are accepted only with the bench's token, and a repeat changes nothing", async () => {
    const { bench, token } = await benchWithRecord();
    const { token: otherToken } = await benchWithRecord();

    // Step 1: no bearer token, and nothing is applied.
    const bare = await postEvents(bench, undefined, [event(8)]);
    expect(bare.status).toBe(401);
    expect(acceptedSeq(bench)).toBe(0);

    // Step 2: the token of another bench.
    const other = await postEvents(bench, otherToken, [event(8)]);
    expect(other.status).toBe(401);
    expect(acceptedSeq(bench)).toBe(0);
    expect(sse.broadcastDeliveryFrame).not.toHaveBeenCalled();

    // Step 3: a valid batch with the right token.
    const batch = [event(8), event(9)];
    const accepted = await postEvents(bench, token, batch);
    expect(accepted.status).toBe(202);
    expect(accepted.body).toEqual({ acceptedSeq: 9 });

    // Step 4: the same batch again.
    const replay = await postEvents(bench, token, batch);
    expect(replay.status).toBe(202);
    expect(replay.body).toEqual({ acceptedSeq: 9 });
  });

  it("SB-TC-013: A malformed event is rejected with a 400 that names the field", async () => {
    const { bench, token } = await benchWithRecord();

    // Step 1: no kind.
    const noKind = await postEvents(bench, token, { ...event(8), kind: undefined });
    expect(noKind.status).toBe(400);
    expect(noKind.body).toMatchObject({ code: "INVALID_EVENT", index: 0 });
    expect(noKind.body.error).toMatch(/kind/);

    // Step 2: seq as a string.
    const stringSeq = await postEvents(bench, token, { ...event(8), seq: "8" });
    expect(stringSeq.status).toBe(400);
    expect(stringSeq.body).toMatchObject({ code: "INVALID_EVENT", field: "seq" });

    // Step 3: the third event of a batch is malformed; the whole batch goes.
    const third = await postEvents(bench, token, [event(8), event(9), { ...event(10), at: 5 }]);
    expect(third.status).toBe(400);
    expect(third.body).toMatchObject({ code: "INVALID_EVENT", field: "at", index: 2 });
    expect(acceptedSeq(bench)).toBe(0);
    expect(sse.broadcastDeliveryFrame).not.toHaveBeenCalled();
    const next = await postEvents(bench, token, event(8));
    expect(next.body).toEqual({ acceptedSeq: 8 });
  });

  it("broadcasts a delivery frame with the accepted seq for each accepted batch", async () => {
    const { bench, token } = await benchWithRecord();
    await postEvents(bench, token, [event(8), event(9)]);
    await postEvents(bench, token, event(10));
    expect(vi.mocked(sse.broadcastDeliveryFrame).mock.calls).toEqual([
      ["demo", bench.id, 9],
      ["demo", bench.id, 10],
    ]);
  });

  it("refuses a batch with no event, and an event of the retired contract", async () => {
    const { bench, token } = await benchWithRecord();
    const empty = await postEvents(bench, token, []);
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe("INVALID_EVENT");

    const retired = await postEvents(bench, token, {
      $schema: "https://roubo.dev/schema/delivery-event/v2.2.0.json",
      schemaVersion: "2.2.0",
      delivery_id: "demo-delivery-1",
      type: "unit.changed",
      seq: 8,
      ts: "2026-10-16T10:00:00Z",
      unit_id: "A",
      payload: { status: "running" },
    });
    expect(retired.status).toBe(400);
    expect(retired.body.code).toBe("INVALID_EVENT");
    expect(acceptedSeq(bench)).toBe(0);
  });

  it("takes a batch only in an events wrapper, and refuses a bare array or a non-array events", async () => {
    const { bench, token } = await benchWithRecord();
    const bare = await request(app)
      .post(eventPath(bench))
      .set("Authorization", `Bearer ${token}`)
      .send([event(8)]);
    expect(bare.status).toBe(400);
    expect(bare.body).toMatchObject({ code: "INVALID_EVENT", field: "events" });

    const notArray = await postEvents(bench, token, { events: event(8) });
    expect(notArray.status).toBe(400);
    expect(notArray.body).toMatchObject({ code: "INVALID_EVENT", field: "events" });
    expect(acceptedSeq(bench)).toBe(0);

    const wrapped = await postEvents(bench, token, { events: [event(8), event(9)] });
    expect(wrapped.status).toBe(202);
    expect(wrapped.body).toEqual({ acceptedSeq: 9 });
  });

  it("answers 401 for a query that names no Spec Bench", async () => {
    const { token } = await benchWithRecord();
    const none = await request(app)
      .post("/api/hooks/delivery-event?projectId=demo&benchId=99")
      .set("Authorization", `Bearer ${token}`)
      .send(event(8));
    expect(none.status).toBe(401);
    const bare = await request(app)
      .post("/api/hooks/delivery-event")
      .set("Authorization", `Bearer ${token}`)
      .send(event(8));
    expect(bare.status).toBe(401);
  });

  // The body parsers as server/index.ts mounts them: the event route's own
  // parser first, then the global 210 KB one every other route reads with.
  function productionBodyLimitApp(withEventParser = true): express.Express {
    const prod = express();
    if (withEventParser) prod.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
    prod.use(express.json({ limit: "210kb" }));
    prod.use("/api/hooks", deliveryHooksRouter);
    return prod;
  }

  // The largest batch that one post may carry.
  const fullBatch = () => Array.from({ length: DELIVERY_EVENT_LOG_MAX }, (_, i) => event(i + 1));

  it(`accepts a batch of ${DELIVERY_EVENT_LOG_MAX} events under the production body limit`, async () => {
    const { bench, token } = await benchWithRecord();
    const batch = fullBatch();
    // The batch is over the global limit, so the route's own parser is what
    // lets it through.
    expect(Buffer.byteLength(JSON.stringify(batch))).toBeGreaterThan(210 * 1024);

    const globalOnly = await request(productionBodyLimitApp(false))
      .post(eventPath(bench))
      .set("Authorization", `Bearer ${token}`)
      .send({ events: batch });
    expect(globalOnly.status).toBe(413);
    expect(acceptedSeq(bench)).toBe(0);

    const accepted = await request(productionBodyLimitApp())
      .post(eventPath(bench))
      .set("Authorization", `Bearer ${token}`)
      .send({ events: batch });
    expect(accepted.status).toBe(202);
    expect(accepted.body).toEqual({ acceptedSeq: DELIVERY_EVENT_LOG_MAX });
  });

  it("answers a JSON 413 for an event body over the route's limit, and applies nothing", async () => {
    const { bench, token } = await benchWithRecord();
    const huge = { ...event(8), blob: "x".repeat(3 * 1024 * 1024) };
    const res = await request(productionBodyLimitApp())
      .post(eventPath(bench))
      .set("Authorization", `Bearer ${token}`)
      .send(huge);
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(acceptedSeq(bench)).toBe(0);
  });

  it("drops the bench's events when the bench is cleared", async () => {
    const { bench, token } = await benchWithRecord();
    await postEvents(bench, token, event(8));
    expect(acceptedSeq(bench)).toBe(8);
    benchManager.teardownBench("demo", bench.id, true);
    await cleared("demo", bench.id);
    expect(acceptedSeq(bench)).toBe(0);
  });
});

describe("Decision mode at set-up", () => {
  async function createWithDelivery(delivery: Record<string, unknown>) {
    const res = await request(app).post("/demo/benches").send({
      variant: "specbench",
      focusedSpecPath: ".specifications/fixture-spec",
      delivery,
    });
    if (res.status !== 201) return { res, bench: undefined };
    await benchManager.whenWorkspaceProvisioned("demo", res.body.id);
    await whenDeliveryBound("demo", res.body.id);
    return { res, bench: benchManager.getBench("demo", res.body.id) };
  }

  it("SB-TC-079: a launch in auto mode carries the decision mode as data in the launch descriptor", async () => {
    const { res, bench } = await createWithDelivery({ mode: "launch", decisionMode: "auto" });
    expect(res.status).toBe(201);
    expect(res.body.deliveryDecisionMode).toBe("auto");
    expect(launches).toHaveLength(1);
    const { descriptor } = launches[0];
    expect(descriptor.decisionMode).toBe("auto");
    expect(Object.keys(descriptor).sort()).toEqual(
      ["controlsUrl", "decisionMode", "eventUrl", "token"].sort(),
    );
    expect(bench?.deliveryDecisionMode).toBe("auto");
    expect(lastPersisted(res.body.id)?.deliveryDecisionMode).toBe("auto");
  });

  it("SB-TC-079: a launch with no decision mode starts in attended mode", async () => {
    const { res } = await createWithDelivery({ mode: "launch" });
    expect(res.status).toBe(201);
    expect(res.body.deliveryDecisionMode).toBe("attended");
    expect(launches).toHaveLength(1);
    expect(launches[0].descriptor.decisionMode).toBe("attended");
  });

  it("SB-TC-079: a decision mode of other is answered 400 INVALID_DECISION_MODE and creates no bench", async () => {
    const { res } = await createWithDelivery({ mode: "launch", decisionMode: "other" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_DECISION_MODE");
    expect(res.body.error).toMatch(/delivery\.decisionMode/);
    expect(benchManager.getBenches("demo")).toEqual([]);
    expect(fs.readdirSync(hoisted.workspaces)).toEqual([]);
    expect(launches).toHaveLength(0);
  });

  it("SB-TC-079: attach ignores the decision mode and keeps none", async () => {
    const { res, bench } = await createWithDelivery({ mode: "attach", decisionMode: "other" });
    expect(res.status).toBe(201);
    expect(res.body).not.toHaveProperty("deliveryDecisionMode");
    expect(bench).not.toHaveProperty("deliveryDecisionMode");
    expect(launches).toHaveLength(0);
  });

  it("SB-TC-079: a resume passes no decision mode, because the record holds the mode", async () => {
    const { bench } = await createWithDelivery({ mode: "launch", decisionMode: "auto" });
    if (!bench) throw new Error("bench not created");
    writeRecord(bench, v3Record());
    hoisted.liveSessions.delete("session-1");

    const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
    expect(resumed.status).toBe(202);
    expect(launches).toHaveLength(2);
    expect(launches[1].descriptor.resume).toBe("demo-delivery-1");
    expect(launches[1].descriptor).not.toHaveProperty("decisionMode");
  });
});

describe("Delivery agent at set-up", () => {
  async function createWithDelivery(delivery: Record<string, unknown>) {
    const res = await request(app).post("/demo/benches").send({
      variant: "specbench",
      focusedSpecPath: ".specifications/fixture-spec",
      delivery,
    });
    if (res.status !== 201) return { res, bench: undefined };
    await benchManager.whenWorkspaceProvisioned("demo", res.body.id);
    await whenDeliveryBound("demo", res.body.id);
    return { res, bench: benchManager.getBench("demo", res.body.id) };
  }

  it("a launch with a chosen agent plugin launches with it, and keeps it on the bench", async () => {
    hoisted.availableAgents.add("agent-two");
    const { res, bench } = await createWithDelivery({ mode: "launch", agentPluginId: "agent-two" });
    expect(res.status).toBe(201);
    expect(res.body.deliveryAgentPluginId).toBe("agent-two");
    expect(launches).toHaveLength(1);
    expect(launches[0].agentPluginId).toBe("agent-two");
    expect(bench?.deliveryAgentPluginId).toBe("agent-two");
    expect(lastPersisted(res.body.id)?.deliveryAgentPluginId).toBe("agent-two");
  });

  it("a launch with no chosen agent plugin names none, so the launch resolves the default", async () => {
    const { res, bench } = await createWithDelivery({ mode: "launch" });
    expect(res.status).toBe(201);
    expect(res.body).not.toHaveProperty("deliveryAgentPluginId");
    expect(bench).not.toHaveProperty("deliveryAgentPluginId");
    expect(state.toPersistedBench(bench as Bench)).not.toHaveProperty("deliveryAgentPluginId");
    expect(launches).toHaveLength(1);
    expect(launches[0]).not.toHaveProperty("agentPluginId");
  });

  for (const [label, agentPluginId] of [
    ["an agent plugin that is not available", "agent-gone"],
    ["an empty agent plugin id", ""],
    ["a non-string agent plugin id", 7],
  ] as const) {
    it(`answers ${label} with 400 INVALID_AGENT and creates no bench`, async () => {
      const { res } = await createWithDelivery({ mode: "launch", agentPluginId });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_AGENT");
      expect(benchManager.getBenches("demo")).toEqual([]);
      expect(fs.readdirSync(hoisted.workspaces)).toEqual([]);
      expect(launches).toHaveLength(0);
    });
  }

  it("attach ignores the agent plugin and keeps none", async () => {
    const { res, bench } = await createWithDelivery({
      mode: "attach",
      agentPluginId: "agent-gone",
    });
    expect(res.status).toBe(201);
    expect(res.body).not.toHaveProperty("deliveryAgentPluginId");
    expect(bench).not.toHaveProperty("deliveryAgentPluginId");
    expect(launches).toHaveLength(0);
  });

  it("a resume after a restart launches with the chosen agent plugin", async () => {
    hoisted.availableAgents.add("agent-two");
    const { bench } = await createWithDelivery({ mode: "launch", agentPluginId: "agent-two" });
    if (!bench) throw new Error("bench not created");
    writeRecord(bench, v3Record());
    hoisted.liveSessions.delete("session-1");

    // The restart: the bench comes back from its persisted record only.
    hoisted.persisted = [state.toPersistedBench(bench)];
    benchManager.dropProjectBenches("demo");
    benchManager.initialize();
    expect(benchManager.getBench("demo", bench.id)?.deliveryAgentPluginId).toBe("agent-two");

    const resumed = await request(app).post(`/demo/benches/${bench.id}/delivery/resume`).send({});
    expect(resumed.status).toBe(202);
    expect(launches).toHaveLength(2);
    expect(launches[1].descriptor.resume).toBe("demo-delivery-1");
    expect(launches[1].agentPluginId).toBe("agent-two");
  });

  // DCB-WU-008: the model and the effort chosen at set-up.
  describe("the model and the effort", () => {
    beforeEach(() => {
      hoisted.availableAgents.add("agent-two");
      hoisted.agentManifests = [
        {
          id: "agent-two",
          name: "Agent Two",
          kind: "agent",
          configSchema: {
            type: "object",
            properties: {
              model: { type: "string", enum: ["model-a", "model-b"] },
              effort: { type: "string", enum: ["low", "medium"] },
            },
          },
        },
      ];
    });

    afterEach(() => {
      hoisted.agentManifests = [];
    });

    it("dcb_tc_112 answers a model that the agent does not declare with 400 INVALID_AGENT_PARAMS", async () => {
      const { res } = await createWithDelivery({
        mode: "launch",
        agentPluginId: "agent-two",
        agentParams: { model: "model-z" },
      });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "INVALID_AGENT_PARAMS", field: "model" });
      expect(benchManager.getBenches("demo")).toEqual([]);
      expect(launches).toHaveLength(0);
    });

    it("dcb_tc_113 a declared model is kept and launched with, and no choice stores no key", async () => {
      const chose = await createWithDelivery({
        mode: "launch",
        agentPluginId: "agent-two",
        agentParams: { model: "model-b" },
      });
      expect(chose.res.status).toBe(201);
      expect(chose.bench?.deliveryAgentParams).toEqual({ model: "model-b" });
      expect(launches[0].agentParams).toEqual({ model: "model-b" });
      expect(lastPersisted(chose.res.body.id)?.deliveryAgentParams).toEqual({ model: "model-b" });

      const none = await createWithDelivery({ mode: "launch", agentPluginId: "agent-two" });
      expect(none.res.status).toBe(201);
      expect(none.bench).not.toHaveProperty("deliveryAgentParams");
      expect(launches[1]).not.toHaveProperty("agentParams");
    });

    it("attach keeps no model", async () => {
      const { res, bench } = await createWithDelivery({
        mode: "attach",
        agentParams: { model: "model-z" },
      });
      expect(res.status).toBe(201);
      expect(bench).not.toHaveProperty("deliveryAgentParams");
    });
  });
});
