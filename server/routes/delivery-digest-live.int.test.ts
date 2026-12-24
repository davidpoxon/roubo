// The since-you-left digest over the live event path (SB-TC-023, SB-FR-012,
// SB-US-012).
//
// What runs for real: an HTTP server on a loopback port with the delivery
// event route (routes/delivery-hooks.ts) and its body parser, the delivery
// routes (routes/delivery.ts), the delivery token check, the bench's event log
// with its spill file, the record loader over a record in a bench workspace on
// disk, and the shared reducer the digest is derived from. The tooling posts
// events with the token, and the test reads the digest and marks it seen as the
// Delivery tab does.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DeliveryDigest } from "@roubo/shared/delivery-digest";
import type { DeliverySnapshot } from "@roubo/shared/delivery-reducer";

import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { benchDeliveryEventSpillPath } from "../lib/delivery-record-loader.js";
import deliveryRouter from "./delivery.js";
import {
  deliveryRecord as fixtureRecord,
  deliveryEventNow as event,
} from "../../shared/test/delivery.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import { useLiveDelivery } from "../test/live-delivery.js";

const PROJECT_ID = "demo";
const BENCH_ID = 1;

const live = useLiveDelivery({ "/api/projects": deliveryRouter });

const BASE = () => `${live.origin}/api/projects/${PROJECT_ID}/benches/${BENCH_ID}/delivery`;

async function readSnapshot(): Promise<DeliverySnapshot> {
  const res = await fetch(BASE());
  expect(res.status).toBe(200);
  return (await res.json()) as DeliverySnapshot;
}

async function readDigest(): Promise<DeliveryDigest> {
  const res = await fetch(`${BASE()}/digest`);
  expect(res.status).toBe(200);
  return (await res.json()) as DeliveryDigest;
}

async function markSeen(body: Record<string, unknown> = {}): Promise<Response> {
  return fetch(`${BASE()}/digest/seen`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Since-you-left digest over the live event path", () => {
  it("SB-TC-023 the since-you-left digest summarises changes since the last view, linking each to its unit, decision or gate, and a dismissed digest stays away until new events arrive", async () => {
    // Before the first view the digest lists nothing.
    const first = await readDigest();
    expect(first.lastViewedSeq).toBeNull();
    expect(first.entries).toEqual([]);

    // Step 1: view the bench, then mark it seen.
    const viewed = await readSnapshot();
    const seen = await markSeen();
    expect(seen.status).toBe(204);
    expect(live.bench.deliveryLastViewedSeq).toBe(viewed.seq);
    expect(live.persisted()?.deliveryLastViewedSeq).toBe(viewed.seq);

    // Step 2: a unit done, a decision raised and a gate reached, then reopen.
    const next = viewed.seq + 1;
    const accepted = await live.post([
      event(next, "unit.changed", { status: "done" }, "B"),
      event(next + 1, "decision.raised", {
        decision_id: "decision-3",
        question: "Keep the cache per unit or per stack?",
        options: ["per unit", "per stack"],
        default: "per unit",
        status: "open",
      }),
      event(next + 2, "gate.reached", { gate_id: "gate-after-b" }),
    ]);
    expect(accepted.status).toBe(202);

    const digest = await readDigest();
    expect(digest).toMatchObject({
      lastViewedSeq: viewed.seq,
      seq: next + 2,
      source: "events",
    });
    expect(digest.entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "unit:B",
      "decision:decision-3",
      "gate:gate-after-b",
    ]);
    expect(digest.entries[0]).toMatchObject({
      label: "Second layer",
      status: "done",
      previousStatus: "running",
      events: ["unit.changed"],
    });
    expect(digest.entries[1]).toMatchObject({
      label: "Keep the cache per unit or per stack?",
      previousStatus: null,
      events: ["decision.raised"],
    });
    expect(digest.entries[2]).toMatchObject({ events: ["gate.reached"] });

    // Step 3: dismiss the digest; it lists nothing until new events arrive.
    expect((await markSeen({ seq: digest.seq })).status).toBe(204);
    expect(live.bench.deliveryLastViewedSeq).toBe(next + 2);
    expect((await readDigest()).entries).toEqual([]);
    expect((await readDigest()).entries).toEqual([]);

    expect(
      (await live.post([event(next + 3, "unit.changed", { status: "running" }, "C")])).status,
    ).toBe(202);
    const again = await readDigest();
    expect(again.entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual(["unit:C"]);
  });

  it("SB-TC-023 falls back to the record once the log has rolled past the last view", async () => {
    await readSnapshot();
    expect((await markSeen()).status).toBe(204);
    const viewedSeq = live.bench.deliveryLastViewedSeq ?? 0;

    // The session folds two events into the record, so they leave the log.
    const record = fixtureRecord();
    const units = record.units.map((unit) =>
      unit.id === "B" ? { ...unit, status: "done" } : unit,
    );
    writeDeliveryRecord(live.specFolder, { ...record, units, last_event_seq: viewedSeq + 2 });
    expect(
      (
        await live.post([
          event(viewedSeq + 3, "gate.changed", { gate_id: "gate-after-b", status: "passed" }),
        ])
      ).status,
    ).toBe(202);

    const digest = await readDigest();
    expect(digest.source).toBe("record");
    const keys = digest.entries.map((entry) => `${entry.kind}:${entry.id}`);
    // The gate the log still holds an event for, and what awaits the
    // operator; the two rolled events are in no spill file, so the record's B,
    // which moved on without awaiting the operator, is not told apart.
    expect(keys).toEqual([
      "decision:decision-1",
      "decision:decision-2",
      "gate:gate-after-b",
      "gate:gate-after-c",
    ]);
  });

  it("SB-TC-023 reads the rolled events of the spill file once the record has moved past the last view", async () => {
    await readSnapshot();
    expect((await markSeen()).status).toBe(204);
    const viewedSeq = live.bench.deliveryLastViewedSeq ?? 0;

    // The two events between the last view and the record were spilled
    // before the record folded them in.
    const spillPath = benchDeliveryEventSpillPath(live.bench);
    const record = fixtureRecord();
    const units = record.units.map((unit) =>
      unit.id === "B" ? { ...unit, status: "done" } : unit,
    );
    writeDeliveryRecord(live.specFolder, { ...record, units, last_event_seq: viewedSeq + 2 });
    fs.writeFileSync(
      spillPath,
      [
        event(viewedSeq + 1, "unit.changed", { status: "done" }, "B"),
        event(viewedSeq + 2, "seam.ran", { seam: "plan", status: "ok" }),
      ]
        .map((spilled) => `${JSON.stringify(spilled)}\n`)
        .join(""),
    );

    const digest = await readDigest();
    expect(digest.source).toBe("record");
    expect(digest.entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual(["unit:B"]);
  });

  it("SB-TC-023 a last view of an earlier delivery of the bench is no prior view of a new one", async () => {
    live.bench.deliveryLastViewedSeq = 120;
    live.bench.deliveryLastViewedDeliveryId = fixtureRecord().delivery_id;
    // The bench's delivery started its seq again, and reached seq 9.
    expect(
      (
        await live.post([
          event(8, "unit.changed", { status: "done" }, "B"),
          event(9, "seam.ran", { seam: "plan", status: "ok" }),
        ])
      ).status,
    ).toBe(202);
    const restarted = await readDigest();
    expect(restarted).toMatchObject({ lastViewedSeq: null, seq: 9, entries: [] });

    // A record of another delivery replaces the old one, with a seq above the
    // stored view: that view is of the old delivery.
    forgetDeliveryEventLog();
    live.bench.deliveryLastViewedSeq = 3;
    writeDeliveryRecord(live.specFolder, {
      ...fixtureRecord(),
      delivery_id: "demo-delivery-2",
      last_event_seq: 40,
    });
    const replaced = await readDigest();
    expect(replaced).toMatchObject({ lastViewedSeq: null, seq: 40, entries: [] });

    // Marking it seen stores the new delivery's id with its seq.
    expect((await markSeen()).status).toBe(204);
    expect(live.bench.deliveryLastViewedSeq).toBe(40);
    expect(live.bench.deliveryLastViewedDeliveryId).toBe("demo-delivery-2");
    expect(live.persisted()).toMatchObject({
      deliveryLastViewedSeq: 40,
      deliveryLastViewedDeliveryId: "demo-delivery-2",
    });
  });

  it("SB-TC-023 the digest read and the seen mark answer 409 on a record the bench cannot read", async () => {
    const folder = live.specFolder;
    fs.rmSync(path.join(folder, "delivery-observation.json"));
    const missing = await fetch(`${BASE()}/digest`);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ code: "DELIVERY_RECORD_MISSING" });

    fs.writeFileSync(path.join(folder, "delivery-observation.json"), "{ not json");
    const unreadable = await fetch(`${BASE()}/digest`);
    expect(unreadable.status).toBe(409);
    const seen = await markSeen();
    expect(seen.status).toBe(409);
    expect(live.bench.deliveryLastViewedSeq).toBeUndefined();
    expect(live.persisted()?.deliveryLastViewedSeq).toBeUndefined();
  });

  it("SB-TC-023 refuses a seen seq that is not a non-negative integer, and stores no seq above the current one", async () => {
    const bad = await markSeen({ seq: -1 });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "INVALID_BODY", field: "seq" });
    expect(live.bench.deliveryLastViewedSeq).toBeUndefined();

    const viewed = await readSnapshot();
    expect((await markSeen({ seq: viewed.seq + 50 })).status).toBe(204);
    expect(live.bench.deliveryLastViewedSeq).toBe(viewed.seq);
  });
});
