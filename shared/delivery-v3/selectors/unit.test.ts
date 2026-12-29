// The unit view selectors (DCB-WU-002): the facts of a unit with its row
// "Owes", its rounds with their results, and the lines of its timeline.
import { describe, expect, it } from "vitest";
import type { DeliveryV3Event, DeliveryV3Record } from "../contract";
import { eventLabel, eventText, selectUnitFacts, selectUnitRounds } from "./unit";
import { at } from "../../test/items.js";
import { deliveryV3Record } from "../../test/delivery.js";
import { screenView } from "../../test/delivery-v3.js";

const NOW = "2026-12-15T09:40:00Z";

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
    const facts = selectUnitFacts(deliveryV3Record(), "WU-005", NOW);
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
    const record = deliveryV3Record();
    expect(selectUnitFacts(record, "WU-003", NOW).mergeFirst?.text).toBe("WU-002 must merge first");
    const lowest = selectUnitFacts(record, "WU-002", NOW);
    expect(lowest.canMerge).toBe(true);
    expect(lowest.owes).toBe("owes merge · you");
    expect(lowest.wait?.text).toBe("waits for you to merge it");
  });

  it("gives what the record holds of a unit with no layer", () => {
    const facts = selectUnitFacts(deliveryV3Record(), "WU-006", NOW);
    expect(facts.layerState).toBeNull();
    expect(facts.owes).toBeNull();
    expect(facts.status).toBe("planned");
    expect(facts.wait?.on).toEqual(["WU-005"]);
  });
});

describe("the estimate of the cost of a unit", () => {
  const estimateIn = (record: DeliveryV3Record) =>
    selectUnitFacts(record, "WU-002", NOW).estCostText;

  it("is the one value of a plan before contract 3.2.0, and the rough range of the plan from it on", () => {
    expect(estimateIn(deliveryV3Record())).toBe("2.50");
    expect(estimateIn(screenView("plan").record)).toBe("USD 5 to 14");
  });

  it("is no zero when the plan does not know it, or when the model has no price", () => {
    expect(estimateIn(screenView("plan-first").record)).toBeNull();
    const { record } = screenView("plan");
    const model = at(record.plan.units, 1).model ?? "";
    const units = record.plan.units.map((unit) => ({
      ...unit,
      est_cost_usd: 0,
      est_cost_usd_low: 0,
      est_cost_usd_high: 0,
    }));
    const plan = { ...record.plan, units, unpriced_models: [model] };
    expect(estimateIn({ ...record, plan })).toBeNull();
  });
});

describe("selectUnitRounds", () => {
  it("lists each round of the unit with the result of its last event", () => {
    const record = deliveryV3Record();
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
      const record = deliveryV3Record();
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
    const record = deliveryV3Record();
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
    const record = deliveryV3Record();
    const units = record.units.map((unit) =>
      unit.id === "WU-003" ? { ...unit, rounds: 2 } : unit,
    );
    expect(selectUnitRounds({ ...record, units }, "WU-003", [])).toEqual([
      { round: 1, result: null, current: false },
      { round: 2, result: null, current: false },
    ]);
  });

  it("counts a round that only an event names, and gives the merge as a result", () => {
    const record = deliveryV3Record();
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
    // It does not say who decides: the operator, or the judge in auto mode.
    const decide = { kind: "decide", by: "operator", round: 0, limit: 3 } as const;
    const raised: DeliveryV3Event = {
      ...HEAD,
      seq: 2,
      kind: "owed.changed",
      subject: "WU-005",
      data: { owed: decide },
    };
    expect(eventText(raised, 3)).toBe("Owes decide");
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

  it.each([
    [null, "Directive: Keep the parser small."],
    ["2026-12-15T09:50:00Z", "Directive withdrawn: Keep the parser small."],
  ])(
    "tells a directive that was withdrawn from a new one: withdrawn_at %s",
    (withdrawnAt, text) => {
      const event: DeliveryV3Event = {
        ...HEAD,
        seq: 5,
        kind: "directive.added",
        subject: "dir-1",
        data: {
          id: "dir-1",
          source: "bench",
          seq: 1,
          text: "Keep the parser small.",
          units: ["WU-003"],
          at: HEAD.at,
          withdrawn_at: withdrawnAt,
        },
      };
      expect(eventText(event, 3)).toBe(text);
    },
  );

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
