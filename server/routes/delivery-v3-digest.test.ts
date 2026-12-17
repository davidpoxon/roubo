// The digest routes of a delivery of contract 3 over a bench workspace on disk
// (DCB-WU-003, DCB-TC-017): GET /v3/digest reads the v3 event log of the bench
// above its last view, and POST /v3/digest/seen marks the delivery seen.
//
// What runs for real: the digest routes (routes/delivery-v3-digest.ts), the
// record service, the v3 event log and the
// digest model. The bench manager, the state file write and the terminal
// service are stand-ins.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { DeliveryV3Event, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { deriveV3Digest, v3DigestSubjectOf, type V3Digest } from "@roubo/shared/delivery-v3/digest";

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
}));
vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));

vi.mock("../services/terminal.js", () => ({
  getSession: vi.fn(),
}));

import * as benchManager from "../services/bench-manager.js";
import * as stateService from "../services/state.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { _resetV3EventLogsForTest, ingestV3Events } from "../services/delivery-v3/event-log.js";
import { makeBench } from "../test/fixtures.js";
import deliveryV3DigestRouter from "./delivery-v3-digest.js";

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
const BASE = "/api/projects/demo/benches/1/delivery/v3";

function v3Record(): DeliveryV3Record {
  return JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record;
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

function event(
  seq: number,
  kind: DeliveryV3Event["kind"],
  subject: string | null,
  data: unknown,
): DeliveryV3Event {
  return {
    contract: "3.0.0",
    delivery_id: "demo-delivery-3",
    seq,
    at: `2026-12-15T09:${String(40 + seq - 42).padStart(2, "0")}:00Z`,
    kind,
    subject,
    data,
  } as DeliveryV3Event;
}

function unitStatus(seq: number, unit: string, status: "started" | "done"): DeliveryV3Event {
  const record = v3Record();
  const base = record.units.find((u) => u.id === unit) ?? at(record.units, 0);
  return event(seq, "unit.status", unit, { ...base, id: unit, status });
}

function ingest(events: DeliveryV3Event[]): void {
  const result = ingestV3Events("demo", 1, events);
  if (!result.ok) throw new Error(result.error.error);
}

async function digest(): Promise<V3Digest> {
  const res = await request(app).get(`${BASE}/digest`);
  expect(res.status).toBe(200);
  return res.body as V3Digest;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-digest-"));
  specFolder = path.join(tmp, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = makeBench({
    id: 1,
    projectId: "demo",
    workspacePath: tmp,
    variant: "specbench",
    focusedSpecPath: specFolder,
    deliveryBindMode: "launch",
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, id) =>
    projectId === "demo" && id === 1 ? bench : undefined,
  );
  vi.mocked(benchManager.isBenchLive).mockReturnValue(true);
  vi.mocked(stateService.updateBench).mockReset();
  _resetRecordServiceForTest();
  _resetV3EventLogsForTest();
  app = express();
  app.use(express.json());
  app.use("/api/projects", deliveryV3DigestRouter);
});

afterEach(() => {
  _resetRecordServiceForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("DCB-TC-017: GET /v3/digest lists what changed since the last visit", () => {
  it("test_dcb_tc_017_lists_nothing_before_the_first_view_and_reports_no_last_view", async () => {
    writeRecord(v3Record());
    ingest([unitStatus(43, "WU-005", "done")]);
    expect(await digest()).toEqual({ lastViewedSeq: null, seq: 43, complete: true, entries: [] });
  });

  it("test_dcb_tc_017_lists_each_thing_an_event_above_the_last_view_names_with_its_state_from_the_record", async () => {
    writeRecord(v3Record());
    bench.deliveryLastViewedSeq = 42;
    bench.deliveryLastViewedDeliveryId = "demo-delivery-3";
    const decision = at(v3Record().decisions, 0);
    ingest([
      unitStatus(41, "WU-001", "done"),
      unitStatus(43, "WU-005", "started"),
      event(44, "phase.changed", null, { phase: "running" }),
      event(45, "decision.raised", decision.id, decision),
      unitStatus(46, "WU-005", "done"),
      event(47, "yield.issued", "y-8", { id: "y-8", issued_at: "2026-12-15T09:45:00Z", items: 1 }),
      event(48, "gate.status", "WU-007", v3Record().gates[0]),
    ]);
    const body = await digest();
    expect(body.lastViewedSeq).toBe(42);
    expect(body.seq).toBe(48);
    expect(body.entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "delivery:demo-delivery-3",
      "unit:WU-005",
      "decision:D-1",
      "gate:WU-007",
    ]);
    const unit = body.entries.find((entry) => entry.kind === "unit");
    expect(unit).toMatchObject({
      label: "Show the rail",
      // The status comes from the record, not from the events.
      status: v3Record().units.find((u) => u.id === "WU-005")?.status,
      events: ["unit.status"],
      lastSeq: 46,
    });
    expect(body.entries.find((entry) => entry.kind === "decision")?.label).toBe(decision.question);
    expect(body.entries.find((entry) => entry.kind === "delivery")).toMatchObject({
      label: "The delivery",
      status: "running",
    });
  });

  it("test_dcb_tc_017_post_seen_marks_the_current_seq_and_the_next_digest_lists_nothing", async () => {
    writeRecord(v3Record());
    bench.deliveryLastViewedSeq = 42;
    bench.deliveryLastViewedDeliveryId = "demo-delivery-3";
    ingest([unitStatus(43, "WU-005", "done")]);
    expect((await digest()).entries).toHaveLength(1);
    const res = await request(app).post(`${BASE}/digest/seen`).send({});
    expect(res.status).toBe(204);
    expect(bench.deliveryLastViewedSeq).toBe(43);
    expect(bench.deliveryLastViewedDeliveryId).toBe("demo-delivery-3");
    expect(stateService.updateBench).toHaveBeenCalledTimes(1);
    expect(await digest()).toEqual({ lastViewedSeq: 43, seq: 43, complete: true, entries: [] });
  });

  it("test_dcb_tc_017_after_a_restart_says_the_log_is_not_complete_and_lists_what_waits_for_the_operator", async () => {
    // The last view is at seq 30 and the record stands at 42, but the log of
    // the server holds only the events from 41: those from 31 to 40 are gone.
    writeRecord(v3Record());
    bench.deliveryLastViewedSeq = 30;
    bench.deliveryLastViewedDeliveryId = "demo-delivery-3";
    ingest([unitStatus(41, "WU-004", "started"), unitStatus(42, "WU-004", "done")]);
    const body = await digest();
    expect(body.complete).toBe(false);
    expect(body.lastViewedSeq).toBe(30);
    // The unit that the events name, the layer the operator owes (WU-002 owes
    // a merge) and the raised decision of the record.
    expect(body.entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "unit:WU-004",
      "unit:WU-002",
      "decision:D-1",
    ]);
    expect(body.entries.find((entry) => entry.id === "WU-002")).toMatchObject({
      events: [],
      lastSeq: 42,
    });
  });

  it("is complete while the record is ahead of events that are on their way", async () => {
    // The log holds each event up to 41; the record already covers 42.
    writeRecord(v3Record());
    bench.deliveryLastViewedSeq = 39;
    bench.deliveryLastViewedDeliveryId = "demo-delivery-3";
    ingest([
      unitStatus(39, "WU-004", "started"),
      unitStatus(40, "WU-004", "done"),
      unitStatus(41, "WU-005", "started"),
    ]);
    const body = await digest();
    expect(body.complete).toBe(true);
    // The digest stops at the last event the log holds, so the event of 42
    // that is on its way is still unseen once this digest is marked.
    expect(body.seq).toBe(41);
    expect(body.entries.map((entry) => entry.id)).toEqual(["WU-004", "WU-005"]);
    // The screen marks the later of the digest's seq and the record's; the
    // server stores 41, so the digest lists the event of 42 once it arrives.
    await request(app).post(`${BASE}/digest/seen`).send({ seq: 42 }).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(41);
    ingest([unitStatus(42, "WU-006", "started")]);
    expect((await digest()).entries.map((entry) => entry.id)).toEqual(["WU-006"]);
  });

  it("never moves a saved view of the delivery down as a late batch arrives", async () => {
    // The server started while the event of 42 was on its way: the view is
    // saved at 42, the seq of the record, while the log is empty.
    writeRecord(v3Record());
    await request(app).post(`${BASE}/digest/seen`).send({}).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(42);
    // A late batch brings the log up to 41, and the screen marks seen again.
    ingest([unitStatus(40, "WU-004", "done"), unitStatus(41, "WU-005", "started")]);
    await request(app).post(`${BASE}/digest/seen`).send({ seq: 42 }).expect(204);
    await request(app).post(`${BASE}/digest/seen`).send({}).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(42);
    // The event of 42 arrives: the operator saw it, so the digest lists nothing.
    ingest([unitStatus(42, "WU-005", "done")]);
    expect((await digest()).entries).toEqual([]);
  });

  it("never moves a saved view down while the log is ahead of the record", async () => {
    // The record is at 42, and the log already holds the events up to 45.
    writeRecord(v3Record());
    ingest([unitStatus(43, "WU-004", "done"), unitStatus(44, "WU-005", "started")]);
    ingest([unitStatus(45, "WU-005", "done")]);
    await request(app).post(`${BASE}/digest/seen`).send({}).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(45);
    // A screen that read an older digest marks it seen at the record's seq.
    await request(app).post(`${BASE}/digest/seen`).send({ seq: 42 }).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(45);
    expect((await digest()).entries).toEqual([]);
  });

  it("keeps a last view marked while the log was empty as a late batch arrives", async () => {
    // The server started while the event of 42 was on its way: the log is
    // empty, so the mark stores the seq of the record.
    writeRecord(v3Record());
    await request(app).post(`${BASE}/digest/seen`).send({}).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(42);
    ingest([unitStatus(40, "WU-004", "done"), unitStatus(41, "WU-005", "started")]);
    expect(await digest()).toEqual({ lastViewedSeq: 42, seq: 41, complete: true, entries: [] });
  });

  it("says the log is not complete with no event at all after the last view", async () => {
    writeRecord(v3Record());
    bench.deliveryLastViewedSeq = 40;
    bench.deliveryLastViewedDeliveryId = "demo-delivery-3";
    const body = await digest();
    expect(body.complete).toBe(false);
    expect(body.entries.length).toBeGreaterThan(0);
  });

  it("stores a seen seq below the current one, and never one above it", async () => {
    writeRecord(v3Record());
    ingest([unitStatus(43, "WU-005", "done"), unitStatus(44, "WU-004", "done")]);
    await request(app).post(`${BASE}/digest/seen`).send({ seq: 43 }).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(43);
    expect((await digest()).entries.map((entry) => entry.id)).toEqual(["WU-004"]);
    await request(app).post(`${BASE}/digest/seen`).send({ seq: 900 }).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(44);
  });

  it("keeps the last view in memory only for a bench that is not live", async () => {
    vi.mocked(benchManager.isBenchLive).mockReturnValue(false);
    writeRecord(v3Record());
    await request(app).post(`${BASE}/digest/seen`).send({}).expect(204);
    expect(bench.deliveryLastViewedSeq).toBe(42);
    expect(stateService.updateBench).not.toHaveBeenCalled();
  });

  it("answers 400 for a seq that is not a non-negative integer", async () => {
    writeRecord(v3Record());
    for (const seq of [-1, 1.5, "3", null]) {
      const res = await request(app).post(`${BASE}/digest/seen`).send({ seq });
      expect(res.status, JSON.stringify(seq)).toBe(400);
      expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "seq" });
    }
  });

  it("answers 409 for a bench whose view is not v3, and 404 for a bench that is not a Spec Bench", async () => {
    writeRecord(JSON.parse(fs.readFileSync(OLD_RECORD, "utf8")));
    const read = await request(app).get(`${BASE}/digest`);
    expect(read.status).toBe(409);
    expect(read.body).toMatchObject({ code: "NOT_V3_DELIVERY", contract: "old" });
    const seen = await request(app).post(`${BASE}/digest/seen`).send({});
    expect(seen.status).toBe(409);
    bench.variant = undefined;
    expect((await request(app).get(`${BASE}/digest`)).body.code).toBe("NOT_SPEC_BENCH");
    const none = await request(app).get("/api/projects/demo/benches/9/delivery/v3/digest");
    expect(none.status).toBe(404);
  });
});

describe("the digest model", () => {
  it("treats a last view of another delivery, or above the current seq, as no last view", () => {
    const record = v3Record() as DeliveryV3Record;
    const events = [unitStatus(43, "WU-005", "done")];
    expect(
      deriveV3Digest({
        record,
        events,
        lastViewedSeq: 40,
        lastViewedDeliveryId: "another-delivery",
      }),
    ).toEqual({ lastViewedSeq: null, seq: 43, complete: true, entries: [] });
    expect(
      deriveV3Digest({ record, events, lastViewedSeq: 99, lastViewedDeliveryId: "demo-delivery-3" })
        .lastViewedSeq,
    ).toBeNull();
  });

  it("names the unit of a stack move, the decision of a reply, and leaves a yield out", () => {
    expect(
      v3DigestSubjectOf(event(43, "stack.moved", "s1", { unit: "WU-003", head: "abc" })),
    ).toEqual({ kind: "unit", id: "WU-003" });
    expect(
      v3DigestSubjectOf(
        event(44, "thread.reply", "t-1", {
          id: "t-1",
          decision: "D-1",
          from: "agent",
          text: "Done",
          at: "2026-12-15T09:44:00Z",
        }),
      ),
    ).toEqual({ kind: "decision", id: "D-1" });
    expect(
      v3DigestSubjectOf(
        event(45, "yield.issued", "y-1", {
          id: "y-1",
          issued_at: "2026-12-15T09:45:00Z",
          items: 1,
        }),
      ),
    ).toBeNull();
    expect(v3DigestSubjectOf(event(46, "fault", null, { reason: "lost" }))).toEqual({
      kind: "delivery",
      id: "demo-delivery-3",
    });
  });
});
