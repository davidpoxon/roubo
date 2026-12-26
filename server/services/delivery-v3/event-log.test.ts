// The v3 event log (DCB-FR-005): it keeps the events for the timeline and
// refuses no event because of a gap.
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";
import {
  DELIVERY_V3_EVENT_LOG_DELIVERIES,
  DELIVERY_V3_EVENT_LOG_MAX,
  _resetV3EventLogsForTest,
  forgetV3EventLog,
  ingestV3Events,
  v3AcceptedSeq,
  v3Timeline,
} from "./event-log.js";
import { at } from "../../../shared/test/items.js";

function phaseEvent(seq: number, deliveryId = "demo-delivery-3"): DeliveryV3Event {
  return {
    contract: "3.0.0",
    delivery_id: deliveryId,
    seq,
    at: "2026-12-15T09:40:00Z",
    kind: "phase.changed",
    subject: null,
    data: { phase: "running" },
  };
}

function stackMoved(seq: number, unit: string): DeliveryV3Event {
  return {
    contract: "3.0.0",
    delivery_id: "demo-delivery-3",
    seq,
    at: "2026-12-15T09:40:00Z",
    kind: "stack.moved",
    subject: "s1",
    data: { unit, head: "abc1234" },
  };
}

function directive(seq: number, units: string[], withdrawnAt: string | null): DeliveryV3Event {
  return {
    contract: "3.1.0",
    delivery_id: "demo-delivery-3",
    seq,
    at: "2026-12-15T09:40:00Z",
    kind: "directive.added",
    subject: "dir-1",
    data: {
      id: "dir-1",
      source: "bench",
      seq: 1,
      text: "Keep the parser small.",
      units,
      at: "2026-12-15T09:40:00Z",
      withdrawn_at: withdrawnAt,
    },
  };
}

beforeEach(() => {
  _resetV3EventLogsForTest();
});

describe("ingestV3Events", () => {
  it("accepts events across a gap and answers the highest seq", () => {
    expect(ingestV3Events("demo", 1, [phaseEvent(1), phaseEvent(5)])).toMatchObject({
      ok: true,
      acceptedSeq: 5,
    });
    expect(ingestV3Events("demo", 1, [phaseEvent(3)])).toMatchObject({ ok: true, acceptedSeq: 5 });
    expect(v3Timeline("demo", 1, "demo-delivery-3").map((e) => e.seq)).toEqual([1, 3, 5]);
  });

  it("drops a repeat and keeps the first", () => {
    ingestV3Events("demo", 1, [phaseEvent(2)]);
    const again = ingestV3Events("demo", 1, [{ ...phaseEvent(2), at: "2026-12-15T10:00:00Z" }]);
    expect(again).toMatchObject({ ok: true, acceptedSeq: 2, accepted: [] });
    expect(at(v3Timeline("demo", 1, "demo-delivery-3"), 0).at).toBe("2026-12-15T09:40:00Z");
  });

  it("keeps a log of its own for a batch of another delivery", () => {
    ingestV3Events("demo", 1, [phaseEvent(9)]);
    expect(ingestV3Events("demo", 1, [phaseEvent(1, "next")])).toMatchObject({ acceptedSeq: 1 });
    expect(v3Timeline("demo", 1, "next").map((e) => e.seq)).toEqual([1]);
    expect(v3AcceptedSeq("demo", 1)).toBe(1);
    expect(v3AcceptedSeq("demo", 1, "demo-delivery-3")).toBe(9);
  });

  it("keeps the log of the current delivery through a late batch of an earlier one", () => {
    ingestV3Events("demo", 1, [phaseEvent(40)]);
    ingestV3Events("demo", 1, [phaseEvent(1, "next"), phaseEvent(2, "next")]);
    // A late retry of the earlier delivery.
    expect(ingestV3Events("demo", 1, [phaseEvent(41)])).toMatchObject({ acceptedSeq: 41 });
    expect(ingestV3Events("demo", 1, [phaseEvent(3, "next")])).toMatchObject({ acceptedSeq: 3 });
    expect(v3Timeline("demo", 1, "next").map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("never drops the log of the delivery of the record for late batches of earlier ones", () => {
    // The logs of B and of C, the delivery of the record.
    ingestV3Events("demo", 1, [phaseEvent(1, "B")], "C");
    ingestV3Events("demo", 1, [phaseEvent(1, "C")], "C");
    // Late batches of B, then of an older delivery A.
    ingestV3Events("demo", 1, [phaseEvent(2, "B")], "C");
    ingestV3Events("demo", 1, [phaseEvent(1, "A")], "C");
    expect(v3Timeline("demo", 1, "C").map((e) => e.seq)).toEqual([1]);
    expect(v3Timeline("demo", 1, "A").map((e) => e.seq)).toEqual([1]);
    expect(v3Timeline("demo", 1, "B")).toEqual([]);
  });

  it("keeps the logs of the deliveries that sent a batch last, up to its limit", () => {
    const ids = Array.from({ length: DELIVERY_V3_EVENT_LOG_DELIVERIES + 1 }, (_, i) => `d${i}`);
    for (const id of ids) ingestV3Events("demo", 1, [phaseEvent(1, id)]);
    expect(v3Timeline("demo", 1, "d0")).toEqual([]);
    for (const id of ids.slice(1)) expect(v3Timeline("demo", 1, id)).toHaveLength(1);
  });

  it("refuses a batch that names two deliveries whole", () => {
    const result = ingestV3Events("demo", 1, [phaseEvent(1), phaseEvent(2, "other")]);
    expect(result).toMatchObject({ ok: false, error: { field: "delivery_id", index: 1 } });
    expect(v3AcceptedSeq("demo", 1)).toBe(0);
  });

  it("keeps the newest events up to its limit", () => {
    const events = Array.from({ length: DELIVERY_V3_EVENT_LOG_MAX + 5 }, (_, i) =>
      phaseEvent(i + 1),
    );
    ingestV3Events("demo", 1, events);
    const timeline = v3Timeline("demo", 1, "demo-delivery-3");
    expect(timeline).toHaveLength(DELIVERY_V3_EVENT_LOG_MAX);
    expect(at(timeline, 0).seq).toBe(6);
  });

  it("answers the accepted seq for an empty batch", () => {
    expect(ingestV3Events("demo", 1, [])).toMatchObject({ ok: true, acceptedSeq: 0 });
  });
});

describe("v3Timeline", () => {
  it("gives the events of a unit, by subject or by the unit its data names, newest last", () => {
    ingestV3Events("demo", 1, [stackMoved(4, "WU-002"), phaseEvent(2), stackMoved(3, "WU-003")]);
    expect(v3Timeline("demo", 1, "demo-delivery-3", "WU-002").map((e) => e.seq)).toEqual([4]);
    expect(v3Timeline("demo", 1, "demo-delivery-3", "s1").map((e) => e.seq)).toEqual([3, 4]);
  });

  it("gives a directive, new or withdrawn, to each unit that it names", () => {
    ingestV3Events("demo", 1, [
      directive(1, ["WU-002", "WU-003"], null),
      directive(2, ["WU-003"], "2026-12-15T09:50:00Z"),
    ]);
    expect(v3Timeline("demo", 1, "demo-delivery-3", "WU-003").map((e) => e.seq)).toEqual([1, 2]);
    expect(v3Timeline("demo", 1, "demo-delivery-3", "WU-002").map((e) => e.seq)).toEqual([1]);
  });

  it("gives a directive that names no unit to each unit", () => {
    ingestV3Events("demo", 1, [directive(1, [], null)]);
    expect(v3Timeline("demo", 1, "demo-delivery-3", "WU-002").map((e) => e.seq)).toEqual([1]);
  });

  it("leaves the open pull requests of a cap out of the timeline of their units", () => {
    ingestV3Events("demo", 1, [
      {
        contract: "3.1.0",
        delivery_id: "demo-delivery-3",
        seq: 1,
        at: "2026-12-15T09:40:00Z",
        kind: "cap.reached",
        subject: null,
        data: { count: 1, cap: 1, units: ["WU-003"], ready_units: [] },
      },
    ]);
    expect(v3Timeline("demo", 1, "demo-delivery-3", "WU-003")).toEqual([]);
  });

  it("gives none after the bench goes", () => {
    ingestV3Events("demo", 1, [phaseEvent(1)]);
    forgetV3EventLog("demo", 1);
    expect(v3Timeline("demo", 1, "demo-delivery-3")).toEqual([]);
  });
});
