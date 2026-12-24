// The unit view selectors (DCB-WU-002): the facts of a unit with its row
// "Owes", its rounds with their results, and the lines of its timeline.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Event, type DeliveryV3Record } from "../contract";
import { eventLabel, eventText, selectUnitFacts, selectUnitRounds } from "./unit";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);
const NOW = "2026-12-15T09:40:00Z";

function fixture(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

const HEAD = { contract: "3.0.0", delivery_id: "demo-delivery-3", at: "2026-12-15T09:20:00Z" };

function owedEvent(seq: number, unit: string, round: number): DeliveryV3Event {
  return {
    ...HEAD,
    seq,
    kind: "owed.changed",
    subject: unit,
    data: { owed: { kind: round > 1 ? "rework" : "code", by: "coder", round, limit: 3 } },
  };
}

function returned(seq: number, unit: string, state: "returned" | "failed"): DeliveryV3Event {
  return {
    ...HEAD,
    seq,
    kind: "agent.returned",
    subject: `dispatch-${seq}`,
    data: { unit, role: "coder", state },
  } as DeliveryV3Event;
}

describe("selectUnitFacts", () => {
  it("gives the facts of a unit of the record fixture, with its obligation in the row Owes", () => {
    const facts = selectUnitFacts(fixture(), "WU-005", NOW);
    expect(facts).toMatchObject({
      unit: "WU-005",
      title: "Show the rail",
      stack: "s2",
      status: "started",
      layerState: "open",
      base: "WU-004",
      rounds: 1,
      owes: "owes code · coder, round 1 of 3",
      canMerge: false,
      mergeFirst: null,
    });
  });

  it("names the layer that must merge first and the merge the operator owes", () => {
    const record = fixture();
    expect(selectUnitFacts(record, "WU-003", NOW).mergeFirst?.text).toBe("WU-002 must merge first");
    const lowest = selectUnitFacts(record, "WU-002", NOW);
    expect(lowest.canMerge).toBe(true);
    expect(lowest.owes).toBe("owes merge · you");
    expect(lowest.wait?.text).toBe("waits for you to merge it");
  });

  it("gives what the record holds of a unit with no layer", () => {
    const facts = selectUnitFacts(fixture(), "WU-006", NOW);
    expect(facts.layerState).toBeNull();
    expect(facts.owes).toBeNull();
    expect(facts.status).toBe("planned");
    expect(facts.wait?.on).toEqual(["WU-005"]);
  });
});

describe("selectUnitRounds", () => {
  it("lists each round of the unit with the result of its last event", () => {
    const record = fixture();
    const units = record.units.map((unit) =>
      unit.id === "WU-005" ? { ...unit, rounds: 3 } : unit,
    );
    const events = [
      owedEvent(1, "WU-005", 1),
      returned(2, "WU-005", "returned"),
      owedEvent(3, "WU-005", 2),
      returned(4, "WU-005", "failed"),
      owedEvent(5, "WU-005", 3),
      // An event of another unit changes no round of this one.
      returned(6, "WU-004", "failed"),
    ];
    expect(selectUnitRounds({ ...record, units }, "WU-005", events)).toEqual([
      { round: 1, result: "agent returned", current: false },
      { round: 2, result: "agent failed", current: false },
      { round: 3, result: null, current: true },
    ]);
  });

  it.each(["passed", "failed"] as const)(
    "gives the checks of the layer as the result of a round when they %s",
    (checks) => {
      const record = fixture();
      const layer = record.stacks.flatMap((stack) => stack.layers)[0];
      if (layer === undefined) throw new Error("no layer");
      const events = [
        owedEvent(1, "WU-005", 1),
        {
          ...HEAD,
          seq: 2,
          kind: "layer.state",
          subject: "WU-005",
          data: { stack: "s2", layer: { ...layer, unit: "WU-005", checks } },
        } as DeliveryV3Event,
      ];
      expect(selectUnitRounds(record, "WU-005", events)[0]?.result).toBe(`checks ${checks}`);
    },
  );

  it("keeps each round of the record when its events are missing", () => {
    const record = fixture();
    const units = record.units.map((unit) =>
      unit.id === "WU-005" ? { ...unit, rounds: 2 } : unit,
    );
    expect(selectUnitRounds({ ...record, units }, "WU-005", [])).toEqual([
      { round: 1, result: null, current: false },
      { round: 2, result: null, current: true },
    ]);
    expect(selectUnitRounds(record, "WU-002", [])).toEqual([]);
  });

  it("shows no current round for a unit that is not started, so a finished round never reads as running", () => {
    const record = fixture();
    const units = record.units.map((unit) =>
      unit.id === "WU-003" ? { ...unit, rounds: 2 } : unit,
    );
    expect(selectUnitRounds({ ...record, units }, "WU-003", [])).toEqual([
      { round: 1, result: null, current: false },
      { round: 2, result: null, current: false },
    ]);
  });

  it("counts a round that only an event names, and gives the merge as a result", () => {
    const record = fixture();
    const events: DeliveryV3Event[] = [
      owedEvent(1, "WU-002", 1),
      {
        ...HEAD,
        seq: 2,
        kind: "trunk.merged",
        subject: null,
        data: { repo: "roubo", head: "abc", unit: "WU-002" },
      },
    ];
    // WU-002 is done, so no round of it is current.
    expect(selectUnitRounds(record, "WU-002", events)).toEqual([
      { round: 1, result: "merged", current: false },
    ]);
  });
});

describe("eventText", () => {
  it("gives a sentence for each event of the timeline", () => {
    expect(eventText(owedEvent(1, "WU-005", 2), 3)).toBe("Owes rework · coder, round 2 of 3");
    expect(eventText(returned(2, "WU-005", "failed"), 3)).toBe("The coder failed");
    expect(
      eventText(
        { ...HEAD, seq: 3, kind: "completed", subject: null, data: {} } as DeliveryV3Event,
        3,
      ),
    ).toBe("Completed");
    expect(
      eventText(
        {
          ...HEAD,
          seq: 4,
          kind: "stack.moved",
          subject: "s1",
          data: { unit: "WU-003", head: "f00ba44" },
        },
        3,
      ),
    ).toBe("Moved to f00ba44");
  });

  it("gives each event the short word of its row", () => {
    expect(eventLabel(owedEvent(1, "WU-005", 2))).toBe("owes");
    expect(eventLabel(returned(2, "WU-005", "failed"))).toBe("session");
    expect(
      eventLabel({
        ...HEAD,
        seq: 3,
        kind: "completed",
        subject: null,
        data: {},
      } as DeliveryV3Event),
    ).toBe("completed");
    expect(
      eventLabel({
        ...HEAD,
        seq: 4,
        kind: "stack.moved",
        subject: "s1",
        data: { unit: "WU-003", head: "f00ba44" },
      }),
    ).toBe("stack");
    expect(
      eventLabel({
        ...HEAD,
        seq: 5,
        kind: "agent.started",
        subject: "d-1",
        data: { unit: "WU-005", role: "coder", state: "running" },
      }),
    ).toBe("start");
  });
});
