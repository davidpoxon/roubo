// The v3 delivery routes and the v3 batch of the event endpoint, over a bench
// workspace on disk (DCB-FR-002, DCB-FR-005; DCB-TC-004, DCB-TC-005,
// DCB-TC-007, DCB-TC-008, DCB-TC-010).
//
// What runs for real: GET /view and GET /v3/timeline (routes/delivery-v3.ts),
// the old delivery routes (routes/delivery.ts) for the controls of the old
// contract, the event endpoint with its body parser (routes/delivery-hooks.ts),
// the record service, the v3 event log, the old control outbox and the record
// loader. The bench manager, the state file write, the terminal service and the
// operator's git identity are stand-ins.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import type { DeliveryV3Event, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));
vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));
vi.mock("../services/delivery-session-launcher.js", () => ({
  DeliveryLaunchBlockedError: class extends Error {},
  deliveryLaunchBlock: vi.fn(),
  handOutDeliveryToken: vi.fn(),
  launchDeliverySession: vi.fn(),
  whenDeliveryBound: vi.fn(async () => undefined),
}));
vi.mock("../services/terminal.js", () => ({
  getSession: vi.fn(),
  getSessionAttention: vi.fn(() => null),
}));
vi.mock("../services/git-helpers.js", () => ({
  resolveGitIdentity: vi.fn(),
}));
vi.mock("../services/project-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/project-registry.js")>();
  return { ...actual, getProject: vi.fn(actual.getProject) };
});

import * as benchManager from "../services/bench-manager.js";
import { getSession, getSessionAttention } from "../services/terminal.js";
import { resolveGitIdentity } from "../services/git-helpers.js";
import * as projectRegistry from "../services/project-registry.js";
import {
  deliveryControlsOf,
  forgetDeliveryControlMemory,
} from "../services/delivery-control-outbox.js";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { _resetV3EventLogsForTest } from "../services/delivery-v3/event-log.js";
import { makeBench } from "../test/fixtures.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import deliveryRouter from "./delivery.js";
import deliveryV3Router from "./delivery-v3.js";

// The item at `index`, which the test knows is there.
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const V3_RECORD = path.resolve(
  here,
  "../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");

const TOKEN = "delivery-token-for-the-v3-routes";

function v3Record(): DeliveryV3Record {
  return JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record;
}

function oldRecord(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(OLD_RECORD, "utf8")) as Record<string, unknown>;
}

let tmp: string;
let specFolder: string;
let bench: Bench;
let app: express.Express;

function writeRecord(record: unknown): void {
  fs.writeFileSync(
    path.join(specFolder, "delivery-observation.json"),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}

// A record whose layer WU-002 has the state `state`.
function withLayerState(record: DeliveryV3Record, state: "published" | "ready"): DeliveryV3Record {
  const copy = structuredClone(record);
  at(at(copy.stacks, 0).layers, 0).state = state;
  return copy;
}

function layerEvent(seq: number, state: "published" | "ready"): DeliveryV3Event {
  const layer = { ...at(at(v3Record().stacks, 0).layers, 0), state };
  return {
    contract: "3.0.0",
    delivery_id: "demo-delivery-3",
    seq,
    at: "2026-12-15T09:41:00Z",
    kind: "layer.state",
    subject: "WU-002",
    data: { stack: "s1", layer },
  };
}

async function view(): Promise<DeliveryView> {
  const res = await request(app).get("/api/projects/demo/benches/1/delivery/view");
  expect(res.status).toBe(200);
  return res.body as DeliveryView;
}

function postEvents(body: unknown) {
  return request(app)
    .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=demo&benchId=1`)
    .set("Authorization", `Bearer ${TOKEN}`)
    .send(body as object);
}

// The state of WU-002 on the board of a v3 view.
function boardState(body: DeliveryView): string | undefined {
  return body.contract === "v3"
    ? body.record.stacks.flatMap((stack) => stack.layers).find((l) => l.unit === "WU-002")?.state
    : undefined;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-routes-"));
  specFolder = path.join(tmp, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = makeBench({
    id: 1,
    projectId: "demo",
    workspacePath: tmp,
    variant: "specbench",
    focusedSpecPath: path.join(tmp, ".specifications", "demo-spec"),
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, id) =>
    projectId === "demo" && id === 1 ? bench : undefined,
  );
  vi.mocked(getSession).mockReturnValue(undefined);
  vi.mocked(resolveGitIdentity).mockResolvedValue({
    name: "Ada Operator",
    email: "ada@example.test",
  });
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
  _resetClientsForTest();
  _resetRecordServiceForTest();
  _resetV3EventLogsForTest();
  app = express();
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  app.use(express.json());
  app.use("/api/projects", deliveryRouter);
  app.use("/api/projects", deliveryV3Router);
  app.use("/api/hooks", deliveryHooksRouter);
});

afterEach(() => {
  _resetRecordServiceForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("GET /view", () => {
  it("answers v3 with now, the record, the controls, the history and the session for a record of contract 3", async () => {
    writeRecord(v3Record());
    const body = await view();
    expect(body.contract).toBe("v3");
    if (body.contract !== "v3") return;
    expect(Object.keys(body).sort()).toEqual([
      "contract",
      "controls",
      "forgeOrigin",
      "history",
      "now",
      "record",
      "session",
    ]);
    // A project with no repo in its config has the forge origin of github.com.
    expect(body.forgeOrigin).toBe("https://github.com");
    expect(body.record).toEqual(v3Record());
    expect(body.controls).toEqual([]);
    expect(body.history).toEqual([]);
    expect(body.session).toEqual({ id: null, state: "none", attention: null });
    expect(Number.isNaN(Date.parse(body.now))).toBe(false);
  });

  it("dcb_wu_029_gives_the_forge_origin_of_the_project_from_its_repo_and_not_from_the_record", async () => {
    const config = { project: { repo: "https://ghe.example.com/acme/app" } };
    vi.mocked(projectRegistry.getProject).mockImplementation(
      (projectId) =>
        (projectId === "demo" ? { config } : undefined) as ReturnType<
          typeof projectRegistry.getProject
        >,
    );
    try {
      writeRecord(v3Record());
      const body = await view();
      expect(body.contract === "v3" && body.forgeOrigin).toBe("https://ghe.example.com");

      config.project.repo = "acme/app";
      _resetRecordServiceForTest();
      const next = await view();
      expect(next.contract === "v3" && next.forgeOrigin).toBe("https://github.com");
    } finally {
      vi.mocked(projectRegistry.getProject).mockRestore();
    }
  });

  it("names the live main session of the bench", async () => {
    bench.deliverySessionId = "s-1";
    vi.mocked(getSession).mockReturnValue({ id: "s-1", status: "live" } as ReturnType<
      typeof getSession
    >);
    writeRecord(v3Record());
    const body = await view();
    expect(body.contract === "v3" && body.session).toEqual({
      id: "s-1",
      state: "live",
      attention: null,
    });
  });

  it("dcb_tc_101 names what the live main session asks of the operator", async () => {
    bench.deliverySessionId = "s-1";
    vi.mocked(getSession).mockReturnValue({ id: "s-1", status: "live" } as ReturnType<
      typeof getSession
    >);
    const attention = { kind: "asks" as const, since: "2026-12-15T09:00:00.000Z" };
    vi.mocked(getSessionAttention).mockReturnValueOnce(attention);
    writeRecord(v3Record());
    const body = await view();
    expect(getSessionAttention).toHaveBeenCalledWith("s-1");
    expect(body.contract === "v3" && body.session).toEqual({ id: "s-1", state: "live", attention });
  });

  it("answers invalid for a record with no readable version", async () => {
    writeRecord({ delivery_id: "x" });
    const body = await view();
    expect(body.contract).toBe("invalid");
  });

  it("answers 404 for a bench that is not a Spec Bench", async () => {
    bench.variant = undefined;
    const res = await request(app).get("/api/projects/demo/benches/1/delivery/view");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_SPEC_BENCH");
    const none = await request(app).get("/api/projects/demo/benches/9/delivery/view");
    expect(none.status).toBe(404);
  });
});

describe("DCB-TC-007: a bench with no delivery", () => {
  it("dcb_tc_007 answers {contract: none} with no record file and no delivery state", async () => {
    expect(await view()).toEqual({ contract: "none" });
  });
});

describe("DCB-TC-004: a record of the old contract is read by its major version", () => {
  it("dcb_tc_004 answers old for a record of version 1.4.0, and the old routes read it as today", async () => {
    writeRecord(oldRecord());
    expect(await view()).toEqual({ contract: "old" });
    const snapshot = await request(app).get("/api/projects/demo/benches/1/delivery");
    expect(snapshot.status).toBe(200);
    expect(snapshot.body.deliveryId).toBe("demo-delivery-1");
    expect(Object.keys(snapshot.body.decisionsById)).toContain("decision-1");
  });

  it("dcb_tc_004 an answer to the decision has the shape of the old contract and lands in the old control store only", async () => {
    writeRecord(oldRecord());
    const res = await request(app)
      .post("/api/projects/demo/benches/1/delivery/decisions/decision-1/answer")
      .send({ option: "one file per stack" });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      kind: "decision-answer",
      target_id: "decision-1",
      body: { option: "one file per stack" },
    });
    expect(res.body).not.toHaveProperty("contract");
    expect(deliveryControlsOf(bench).map((control) => control.control_seq)).toEqual([
      res.body.control_seq,
    ]);
    // The v3 view holds no control: the view is not v3, and no v3 store holds one.
    expect(await view()).toEqual({ contract: "old" });
  });
});

describe("DCB-TC-005: a record of major 4", () => {
  it("dcb_tc_005 names the version and the majors Roubo reads, with no delivery data", async () => {
    writeRecord({ ...v3Record(), contract: "4.0.0" });
    expect(await view()).toEqual({ contract: "unknown", found: "4.0.0", supported: [1, 3] });
  });

  it("dcb_tc_005 the API refuses a control for the bench, and the control store gets no entry", async () => {
    writeRecord({ ...v3Record(), contract: "4.0.0" });
    const pause = await request(app).post("/api/projects/demo/benches/1/delivery/pause").send({});
    expect(pause.status).toBe(409);
    expect(pause.body.code).toBe("DELIVERY_VERSION_MISMATCH");
    const answer = await request(app)
      .post("/api/projects/demo/benches/1/delivery/decisions/D-1/answer")
      .send({ option: "On the control" });
    expect(answer.status).toBe(409);
    expect(deliveryControlsOf(bench)).toEqual([]);
    expect(bench.deliveryControlQueue ?? []).toEqual([]);
  });

  it("the old routes refuse a record of contract 3 the same way", async () => {
    writeRecord(v3Record());
    const res = await request(app).get("/api/projects/demo/benches/1/delivery");
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "DELIVERY_VERSION_MISMATCH", found: "3.0.0" });
  });
});

describe("DCB-TC-008: each fact comes from the record and not from an event", () => {
  it("dcb_tc_008 an event that says ready changes no view while the record says published", async () => {
    writeRecord(withLayerState(v3Record(), "published"));
    expect(boardState(await view())).toBe("published");

    const posted = await postEvents(layerEvent(43, "ready"));
    expect(posted.status).toBe(202);
    expect(posted.body).toEqual({ acceptedSeq: 43 });

    const timeline = await request(app).get(
      "/api/projects/demo/benches/1/delivery/v3/timeline?unit=WU-002",
    );
    expect(timeline.status).toBe(200);
    expect(timeline.body.events.map((e: DeliveryV3Event) => [e.seq, e.kind])).toEqual([
      [43, "layer.state"],
    ]);
    expect(boardState(await view())).toBe("published");

    writeRecord(withLayerState(v3Record(), "ready"));
    expect(boardState(await view())).toBe("ready");
  });
});

describe("the event endpoint with events of contract 3", () => {
  it("selects the v3 log by the version of the events and refuses no event because of a gap", async () => {
    writeRecord(v3Record());
    expect((await postEvents({ events: [layerEvent(50, "ready")] })).body).toEqual({
      acceptedSeq: 50,
    });
    // 51 to 59 never came: 60 is accepted all the same.
    expect((await postEvents(layerEvent(60, "ready"))).body).toEqual({ acceptedSeq: 60 });
    // An event below the highest seq fills its place; a repeat is dropped.
    expect(
      (await postEvents({ events: [layerEvent(55, "ready"), layerEvent(50, "ready")] })).body,
    ).toEqual({ acceptedSeq: 60 });
    const timeline = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline");
    expect(timeline.body.events.map((e: DeliveryV3Event) => e.seq)).toEqual([50, 55, 60]);
  });

  it("gives the events of one unit, newest last", async () => {
    writeRecord(v3Record());
    const decision = { ...at(v3Record().decisions, 0) };
    await postEvents({
      events: [
        layerEvent(43, "ready"),
        {
          contract: "3.0.0",
          delivery_id: "demo-delivery-3",
          seq: 44,
          at: "2026-12-15T09:42:00Z",
          kind: "decision.raised",
          subject: "D-1",
          data: decision,
        },
        {
          contract: "3.0.0",
          delivery_id: "demo-delivery-3",
          seq: 45,
          at: "2026-12-15T09:43:00Z",
          kind: "phase.changed",
          subject: null,
          data: { phase: "paused" },
        },
      ],
    });
    const wu5 = await request(app).get(
      "/api/projects/demo/benches/1/delivery/v3/timeline?unit=WU-005",
    );
    expect(wu5.body.events.map((e: DeliveryV3Event) => e.seq)).toEqual([44]);
    const all = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline");
    expect(all.body.events.map((e: DeliveryV3Event) => e.seq)).toEqual([43, 44, 45]);
  });

  it("refuses a v3 event that fails the v3 type, and names the field", async () => {
    const res = await postEvents({ ...layerEvent(43, "ready"), subject: null });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_EVENT", index: 0 });
  });

  it("refuses a batch that names two deliveries", async () => {
    const res = await postEvents({
      events: [layerEvent(43, "ready"), { ...layerEvent(44, "ready"), delivery_id: "other" }],
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_EVENT", field: "delivery_id", index: 1 });
  });

  it("still needs the delivery token", async () => {
    const res = await request(app)
      .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=demo&benchId=1`)
      .send(layerEvent(43, "ready"));
    expect(res.status).toBe(401);
  });

  it("answers 409 for a timeline while the view is not v3, and 400 for an empty unit", async () => {
    writeRecord(oldRecord());
    const res = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline");
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "NOT_V3_DELIVERY", contract: "old" });
    writeRecord(v3Record());
    const empty = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline?unit=");
    expect(empty.status).toBe(400);
  });
});

describe("DCB-TC-010: a later delivery with another contract changes the reader", () => {
  it("dcb_tc_010 shows nothing of the earlier delivery after each change of the record file", async () => {
    writeRecord(v3Record());
    await postEvents(layerEvent(43, "ready"));
    const first = await view();
    expect(first.contract === "v3" && first.record.decisions).toHaveLength(1);

    writeRecord({ ...oldRecord(), delivery_id: "demo-delivery-old" });
    expect(await view()).toEqual({ contract: "old" });

    const third = { ...v3Record(), delivery_id: "demo-delivery-third", decisions: [], seq: 1 };
    writeRecord(third);
    const body = await view();
    expect(body.contract).toBe("v3");
    if (body.contract !== "v3") return;
    expect(body.record.delivery_id).toBe("demo-delivery-third");
    expect(body.record.decisions).toEqual([]);
    expect(body.controls).toEqual([]);
    // The events of the earlier delivery are not on the timeline of this one.
    const timeline = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline");
    expect(timeline.body.events).toEqual([]);
  });
});
