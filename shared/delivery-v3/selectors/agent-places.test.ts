// The panel "Agents" (#2197): the places in use against the limit, what each
// agent does, and why no agent takes a free place.
import { describe, expect, it } from "vitest";
import { deliveryV3Record } from "../../test/delivery.js";
import { screenView, v3Decision, v3RecordOfUnits } from "../../test/delivery-v3.js";
import { secondsAfter } from "../../test/time.js";
import type { DeliveryV3Layer, DeliveryV3Record } from "../contract";
import { selectAgentPlaces, showsAgentPlaces } from "./agent-places";

const base = deliveryV3Record();
const NOW = base.updated_at;

type Agent = DeliveryV3Record["host"]["agents"][number];
type Unit = DeliveryV3Record["units"][number];
type UnitFacts = Pick<Unit, "id" | "status"> & Partial<Pick<Unit, "wait">>;

/** A record whose units have the facts of `units`. */
const withUnits = (units: UnitFacts[]): DeliveryV3Record => {
  const record = v3RecordOfUnits(units.map(({ id }) => ({ id, stack: "s1" })));
  return { ...record, units: record.units.map((unit, index) => ({ ...unit, ...units[index] })) };
};

const agent = (patch: Partial<Agent> = {}): Agent => ({
  dispatch: "d-1",
  unit: "WU-005",
  role: "coder",
  kind: "running",
  since: "2026-12-15T09:28:00Z",
  resumed: false,
  ...patch,
});

const withAgents = (agents: Agent[], patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record => ({
  ...base,
  ...patch,
  host: { ...base.host, agents },
});

/** The record in which the layer of WU-005 owes `owed`. */
const withOwed = (owed: DeliveryV3Layer["owed"]): DeliveryV3Record => ({
  ...withAgents([agent()]),
  stacks: base.stacks.map((stack) => ({
    ...stack,
    layers: stack.layers.map((layer) => (layer.unit === "WU-005" ? { ...layer, owed } : layer)),
  })),
});

const does = (record: DeliveryV3Record) =>
  selectAgentPlaces(record, NOW).used.map((p) => p.work.does);

describe("the places in use", () => {
  it("counts the agents against the limit and gives the facts of each one", () => {
    const places = selectAgentPlaces(withAgents([agent()]), NOW);
    expect(places.text).toBe("1 of 3 in use");
    expect(places.free).toBe(2);
    expect(places.used).toEqual([
      {
        title: base.plan.units.find((unit) => unit.id === "WU-005")?.title,
        gate: false,
        work: {
          dispatch: "d-1",
          unit: "WU-005",
          role: "coder",
          setting: "model-a, medium",
          does: "Writes the code, round 1 of 3",
          since: "2026-12-15T09:28:00Z",
          works: true,
        },
      },
    ]);
  });

  it("gives no place to an agent that ended, because the kernel has freed it", () => {
    const record = withAgents([
      agent(),
      agent({ dispatch: "d-2", kind: "returned" }),
      agent({ dispatch: "d-3", kind: "lost" }),
    ]);
    expect(selectAgentPlaces(record, NOW)).toMatchObject({ text: "1 of 3 in use", free: 2 });
  });

  it("gives an agent of another role the setting of its role", () => {
    const record = withAgents([agent({ role: "verifier" }), agent({ role: "helper" })]);
    expect(selectAgentPlaces(record, NOW).used.map((place) => place.work.setting)).toEqual([
      "model-b, high",
      null,
    ]);
  });

  it("gives no title when the plan names the unit by its id", () => {
    const record = withAgents([agent(), agent({ unit: null, role: null })]);
    record.plan = {
      ...record.plan,
      units: record.plan.units.map((unit) => ({ ...unit, title: unit.id })),
    };
    expect(selectAgentPlaces(record, NOW).used).toMatchObject([
      { title: null, work: { unit: "WU-005" } },
      { title: null, work: { unit: null, role: "agent" } },
    ]);
  });

  it("shows no free place when more agents work than the limit", () => {
    const record = withAgents(["1", "2", "3", "4"].map((id) => agent({ dispatch: id })));
    expect(selectAgentPlaces(record, NOW)).toMatchObject({ text: "4 of 3 in use", free: 0 });
  });
});

describe("what an agent does", () => {
  it.each([
    ["code", 0, "Writes the code"],
    ["code", 1, "Writes the code, round 1 of 3"],
    ["rework", 2, "Fixes the findings, round 2 of 3"],
    ["resolve", 0, "Resolves a conflict"],
    ["rework", 4, "Fixes the findings, round 4"],
  ] as const)("says what the layer owes: %s", (kind, round, text) => {
    expect(does(withOwed({ kind, by: "coder", round, limit: 3 }))).toEqual([text]);
  });

  it.each([
    ["paused", "none"],
    ["dependency", "none"],
    ["move", "kernel"],
  ] as const)("says that the coder works while its layer owes %s by %s", (kind, by) => {
    expect(does(withOwed({ kind, by, round: 0, limit: 3 }))).toEqual(["Works on the unit"]);
  });

  it("says what a role that writes no code does", () => {
    const record = withAgents([
      agent({ role: "verifier" }),
      agent({ role: "judge" }),
      agent({ role: "reviewer", unit: null }),
    ]);
    expect(does(record)).toEqual(["Verifies the gate", "Answers a decision", "Works on the unit"]);
  });

  it("says that an agent works only while it does not wait and its host runs", () => {
    const paused = { kind: "limit" as const, text: "", since: NOW, until: secondsAfter(NOW, 600) };
    const record = withAgents([agent(), agent({ dispatch: "d-2", paused })]);
    const worksAt = (now: string) =>
      selectAgentPlaces(record, now).used.map(({ work }) => work.works);
    expect(worksAt(NOW)).toEqual([true, false]);
    expect(worksAt(secondsAfter(NOW, 600))).toEqual([false, false]);
  });

  it("says that the work is the last known once the host stopped", () => {
    const record = withOwed({ kind: "code", by: "coder", round: 1, limit: 3 });
    expect(selectAgentPlaces(record, secondsAfter(NOW, 600)).used[0]?.work.does).toBe(
      "Host stopped. Last known: writes the code, round 1 of 3",
    );
  });
});

describe("why no agent takes a free place", () => {
  const wait = (reason: string): Unit["wait"] => ({ reason, since: NOW, on: [] });
  const note = (units: UnitFacts[], patch: Partial<DeliveryV3Record> = {}) => {
    const record = withUnits(units);
    return selectAgentPlaces(
      { ...record, ...patch, host: { ...record.host, agents: [], run_seen_at: NOW } },
      NOW,
    ).freeNote;
  };

  it("says nothing while a unit can start", () => {
    expect(note([{ id: "A", status: "planned", wait: null }])).toBeNull();
    expect(note([{ id: "A", status: "planned", wait: wait("slot") }])).toBeNull();
  });

  it("says nothing when each place is in use", () => {
    const record = withAgents(["1", "2", "3"].map((id) => agent({ dispatch: id })));
    expect(selectAgentPlaces(record, NOW).freeNote).toBeNull();
  });

  it.each([
    [
      [{ id: "A", status: "planned", wait: wait("cap") }],
      "The open cap is reached: no new unit starts until a layer merges.",
    ],
    [
      [{ id: "A", status: "planned", wait: wait("dependency") }],
      "The unit that is left waits for the units it depends on.",
    ],
    [
      [
        { id: "A", status: "planned", wait: wait("fault") },
        { id: "B", status: "planned", wait: wait("fault") },
      ],
      "Each unit that is left waits for a fault to clear.",
    ],
    [
      [
        { id: "A", status: "planned", wait: wait("fault") },
        { id: "B", status: "planned", wait: wait("dependency") },
      ],
      "Each unit that is left waits. The map of the dependencies says for what.",
    ],
    [[{ id: "A", status: "merged" }], "Each unit has started."],
  ] satisfies [UnitFacts[], string][])(
    "gives the wait of the units that are left",
    (units, text) => {
      expect(note(units)).toBe(text);
    },
  );

  it("says what the gate that is left waits for", () => {
    const gate = { unit: "G", passed: 0, failed: 0, undecided: 0, status: "pending" as const };
    const started: UnitFacts[] = [{ id: "A", status: "started", wait: null }];
    const done: UnitFacts[] = [{ id: "A", status: "done", wait: wait("operator_merge") }];
    expect(note(started, { gates: [gate] })).toBe(
      "Each unit has started. The gate G waits for the units that work.",
    );
    expect(note(done, { gates: [gate, { ...gate, unit: "H" }] })).toBe(
      "Each unit has started. The gates that are left wait for the layers to merge.",
    );
    const asked = v3Decision({ kind: "gate_case", unit: "G", case: "TC-013", options: [] });
    expect(note(done, { gates: [{ ...gate, status: "provisional" }], decisions: [asked] })).toBe(
      "Each unit has started. A gate waits for your decision.",
    );
    expect(note(done, { gates: [{ ...gate, status: "running" }] })).toBe("Each unit has started.");
    expect(note(done, { gates: [{ ...gate, status: "passed" }] })).toBe("Each unit has started.");
  });

  it.each([
    ["paused", "No agent starts while the delivery is paused."],
    ["winding_down", "No agent starts while the delivery winds down."],
  ] as const)("names the phase that holds each start: %s", (phase, text) => {
    expect(note([{ id: "A", status: "planned", wait: null }], { phase })).toBe(text);
  });

  it("names a changed ledger and a host that stopped", () => {
    const ledger = screenView("ledger-changed").record;
    expect(selectAgentPlaces(ledger, ledger.updated_at).freeNote).toBe(
      "No agent starts until the ledger is settled.",
    );
    expect(selectAgentPlaces(withAgents([]), "2026-12-15T12:00:00Z").freeNote).toBe(
      "No agent starts until the host session runs again.",
    );
  });
});

describe("the progress of the delivery", () => {
  it("counts the units that merged and the gates that passed, with no unit that left the plan", () => {
    const record = withUnits([
      { id: "A", status: "merged" },
      { id: "B", status: "started" },
      { id: "C", status: "retired" },
      { id: "G", status: "done" },
    ]);
    const gate = { unit: "G", passed: 3, failed: 0, undecided: 0 };
    expect(
      selectAgentPlaces({ ...record, gates: [{ ...gate, status: "passed" }] }, NOW).progress,
    ).toBe("1 of 2 units merged, 1 of 1 gate passed");
    expect(selectAgentPlaces({ ...record, gates: [] }, NOW).progress).toBe("1 of 3 units merged");
  });
});

describe("when the tab shows the panel", () => {
  it("shows it only in a phase that has agents", () => {
    const shown = ["running", "verifying", "paused", "winding_down"] as const;
    const hidden = [
      "awaiting_confirmation",
      "awaiting_approval",
      "wound_down",
      "complete",
    ] as const;
    expect(shown.map((phase) => showsAgentPlaces({ phase }))).toEqual(shown.map(() => true));
    expect(hidden.map((phase) => showsAgentPlaces({ phase }))).toEqual(hidden.map(() => false));
  });
});
