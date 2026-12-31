// The v3 delivery routes and the v3 batch of the event endpoint, over a bench
// workspace on disk (DCB-FR-002, DCB-FR-005; DCB-TC-004, DCB-TC-005,
// DCB-TC-007, DCB-TC-008, DCB-TC-010).
//
// The server runs for real, with its state file and git. Only the process of a
// terminal session is a stand-in.
import { openSession, useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import type { DeliveryV3Event, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";

import { getSessionAttention, noteWaitingNotification } from "../services/terminal.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { _resetV3EventLogsForTest } from "../services/delivery-v3/event-log.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import deliveryRouter from "./delivery.js";
import deliveryV3Router from "./delivery-v3.js";
import deliveryV3ControlsRouter from "./delivery-v3-controls.js";
import { at } from "../../shared/test/items.js";
import {
  deliveryV3LayerEvent,
  deliveryV3Record as v3Record,
  retiredDeliveryRecord,
} from "../../shared/test/delivery.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import { useLiveProjects } from "../test/live-projects.js";

const TOKEN = "delivery-token-for-the-v3-routes";

const live = useLiveProjects();
useLiveTerminal();
let specFolder: string;
let bench: Bench;
let app: express.Express;

// A record whose layer WU-002 has the state `state`.
function withLayerState(record: DeliveryV3Record, state: "published" | "ready"): DeliveryV3Record {
  const copy = structuredClone(record);
  at(at(copy.stacks, 0).layers, 0).state = state;
  return copy;
}

const layerEvent = deliveryV3LayerEvent;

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
  specFolder = path.join(live.dir, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = live.addBench({
    projectId: "demo",
    workspacePath: live.dir,
    variant: "specbench",
    focusedSpecPath: specFolder,
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  _resetClientsForTest();
  _resetRecordServiceForTest();
  _resetV3EventLogsForTest();
  app = express();
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  app.use(express.json());
  app.use("/api/projects", deliveryRouter);
  app.use("/api/projects", deliveryV3Router);
  app.use("/api/projects", deliveryV3ControlsRouter);
  app.use("/api/hooks", deliveryHooksRouter);
});

afterEach(() => {
  _resetRecordServiceForTest();
});

describe("GET /view", () => {
  it("answers v3 with now, the record, the controls, the history and the session for a record of contract 3", async () => {
    writeDeliveryRecord(specFolder, v3Record());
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

  it.each([
    ["https://ghe.example.com/acme/app", "https://ghe.example.com"],
    ["acme/app", "https://github.com"],
  ])(
    "dcb_wu_029_gives_the_forge_origin_of_the_project_repo_%s_and_not_of_the_record",
    async (repo, origin) => {
      live.addProject("demo", { project: { name: "demo", displayName: "Demo", repo } });
      writeDeliveryRecord(specFolder, v3Record());
      const body = await view();
      expect(body.contract === "v3" && body.forgeOrigin).toBe(origin);
    },
  );

  it("names the live main session of the bench", async () => {
    const { id } = openSession(bench);
    bench.deliverySessionId = id;
    writeDeliveryRecord(specFolder, v3Record());
    const body = await view();
    expect(body.contract === "v3" && body.session).toEqual({
      id,
      state: "live",
      attention: null,
    });
  });

  it("dcb_tc_101 names what the live main session asks of the operator", async () => {
    const { id } = openSession(bench);
    bench.deliverySessionId = id;
    noteWaitingNotification(bench, id, "permission_prompt");
    writeDeliveryRecord(specFolder, v3Record());
    const body = await view();
    expect(body.contract === "v3" && body.session).toEqual({
      id,
      state: "live",
      attention: { kind: "asks", since: getSessionAttention(id)?.since },
    });
  });

  it("answers invalid for a record with no readable version", async () => {
    writeDeliveryRecord(specFolder, { delivery_id: "x" });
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

describe("a record of the retired major", () => {
  it("answers {contract: none}, as a bench with no delivery does", async () => {
    writeDeliveryRecord(specFolder, retiredDeliveryRecord());
    expect(await view()).toEqual({ contract: "none" });
  });
});

describe("DCB-TC-005: a record of major 4", () => {
  it("dcb_tc_005 names the version and the majors Roubo reads, with no delivery data", async () => {
    writeDeliveryRecord(specFolder, { ...v3Record(), contract: "4.0.0" });
    expect(await view()).toEqual({ contract: "unknown", found: "4.0.0", supported: [3] });
  });

  it("dcb_tc_005 the API refuses a control for the bench, and the control store gets no entry", async () => {
    writeDeliveryRecord(specFolder, { ...v3Record(), contract: "4.0.0" });
    const pause = await request(app)
      .post("/api/projects/demo/benches/1/delivery/v3/controls")
      .send({ kind: "pause", target: null, data: {} });
    expect(pause.status).toBe(409);
    expect(bench.deliveryV3Controls).toBeUndefined();
  });
});

describe("DCB-TC-008: each fact comes from the record and not from an event", () => {
  it("dcb_tc_008 an event that says ready changes no view while the record says published", async () => {
    writeDeliveryRecord(specFolder, withLayerState(v3Record(), "published"));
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

    writeDeliveryRecord(specFolder, withLayerState(v3Record(), "ready"));
    expect(boardState(await view())).toBe("ready");
  });
});

describe("DCB-FR-085: what each agent does right now", () => {
  const ACTIVITY = {
    at: "2026-12-15T09:40:00Z",
    agents: [
      {
        dispatch: "d-9",
        kind: "test",
        label: "Run the delivery tests",
        since: "2026-12-15T09:39:20Z",
        said: "Now I run the tests.",
      },
    ],
  };
  const read = () => request(app).get("/api/projects/demo/benches/1/delivery/v3/activity");
  const activityFile = () =>
    path.join(specFolder, "delivery", v3Record().delivery_id, "activity.jsonl");
  const write = (text: string) => {
    fs.mkdirSync(path.dirname(activityFile()), { recursive: true });
    fs.writeFileSync(activityFile(), text);
  };

  it("gives the activity that the kernel wrote in the folder of the delivery", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    write(`${JSON.stringify(ACTIVITY)}\n`);
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ activity: ACTIVITY });
  });

  it.each([
    ["is cut short", '{"at": "2026-12-15'],
    ["has another shape", '{"at": "2026-12-15T09:40:00Z", "agents": [{"dispatch": 4}]}'],
    ["is too large", JSON.stringify({ ...ACTIVITY, more: "x".repeat(300 * 1024) })],
  ])("gives no activity for a file that %s", async (_name, text) => {
    writeDeliveryRecord(specFolder, v3Record());
    write(text);
    expect((await read()).body).toEqual({ activity: null });
  });

  it("gives no activity with no file, or with a link that leaves the workspace", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    expect((await read()).body).toEqual({ activity: null });
    const outside = path.join(live.dir, "outside.jsonl");
    fs.writeFileSync(outside, JSON.stringify(ACTIVITY));
    fs.mkdirSync(path.dirname(activityFile()), { recursive: true });
    fs.symlinkSync(outside, activityFile());
    expect((await read()).body).toEqual({ activity: null });
  });

  it("answers 409 while the view is not v3", async () => {
    writeDeliveryRecord(specFolder, retiredDeliveryRecord());
    const res = await read();
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "NOT_V3_DELIVERY", contract: "none" });
  });
});

describe("the event endpoint with events of contract 3", () => {
  it("refuses no event because of a gap", async () => {
    writeDeliveryRecord(specFolder, v3Record());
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
    writeDeliveryRecord(specFolder, v3Record());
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
    writeDeliveryRecord(specFolder, retiredDeliveryRecord());
    const res = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline");
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "NOT_V3_DELIVERY", contract: "none" });
    writeDeliveryRecord(specFolder, v3Record());
    const empty = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline?unit=");
    expect(empty.status).toBe(400);
  });
});

describe("DCB-TC-010: a later delivery changes the view", () => {
  it("dcb_tc_010 shows nothing of the earlier delivery after each change of the record file", async () => {
    writeDeliveryRecord(specFolder, v3Record());
    await postEvents(layerEvent(43, "ready"));
    const first = await view();
    expect(first.contract === "v3" && first.record.decisions).toHaveLength(1);

    writeDeliveryRecord(specFolder, retiredDeliveryRecord());
    expect(await view()).toEqual({ contract: "none" });

    const third = { ...v3Record(), delivery_id: "demo-delivery-third", decisions: [], seq: 1 };
    writeDeliveryRecord(specFolder, third);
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
