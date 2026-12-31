// What the tab says of a delivery in auto mode: who its decisions wait for, which
// agents wait, and what is no sign of a stall there.
import { describe, expect, it } from "vitest";
import { at } from "../../test/items.js";
import { deliveryV3Record } from "../../test/delivery.js";
import { v3Decision, v3Layer, v3RecordWithStacks } from "../../test/delivery-v3.js";
import type { DeliveryV3Decision, DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { selectAgentPlaces } from "./agent-places";
import { selectBoard } from "./board";
import { decisionMarkText, selectDecisionCards } from "./decisions";
import { selectSessionLine } from "./session-line";
import { selectNothingNote, selectStrip } from "./strip";
import { capIsUnused, type AgentPause } from "./unattended";

const NOW = "2026-12-15T10:00:00.000Z";
const NO_SESSION: DeliveryV3SessionView = { id: null, state: "none", attention: null };

type Agent = DeliveryV3Record["host"]["agents"][number];

const pause = (kind: AgentPause["kind"], until = "2026-12-15T10:10:00Z"): AgentPause => ({
  kind,
  text: "You've hit your limit",
  since: "2026-12-15T05:00:00Z",
  until,
});

const agent = (unit: string, paused: AgentPause | null = null): Agent => ({
  dispatch: `${unit}-d1`,
  unit,
  role: "coder",
  kind: "running",
  since: paused === null ? "2026-12-15T09:50:00Z" : "2026-12-15T05:00:00Z",
  resumed: false,
  paused,
});

/** A quiet delivery in auto mode with these agents and decisions. */
function autoRecord(
  { agents = [], decisions = [] }: { agents?: Agent[]; decisions?: DeliveryV3Decision[] },
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  const base = deliveryV3Record();
  return {
    ...base,
    contract: "3.3.0",
    mode: "auto",
    stacks: [],
    decisions,
    host: { ...base.host, run_seen_at: NOW, yield: null, agents },
    ...patch,
  };
}

const line = (record: DeliveryV3Record) => selectSessionLine(record, NO_SESSION, NOW);
const strip = (record: DeliveryV3Record) => selectStrip(record, NO_SESSION, NOW);

describe("a decision that the judge answers", () => {
  const judged = v3Decision({ id: "D-1", waits_for: "judge" });
  const given = v3Decision({ id: "D-2", waits_for: "operator" });

  it("is not in the strip, and one that comes back to the operator is", () => {
    expect(strip(autoRecord({ decisions: [judged] }))).toEqual([]);
    const items = strip(autoRecord({ decisions: [judged, given] }));
    expect(items.map((item) => item.title)).toEqual(["1 decision waits for you"]);
    expect(at(items, 0).decisions.map((card) => card.id)).toEqual(["D-2"]);
  });

  it("shows a raised one that the record gives to nobody as one for the operator", () => {
    const cards = selectDecisionCards(
      autoRecord({ decisions: [v3Decision({ id: "D-3", waits_for: null })] }),
    );
    expect(cards.waiting.map((card) => card.id)).toEqual(["D-3"]);
  });

  it("is on the decisions screen with a mark of its own, and the operator can still answer it", () => {
    const cards = selectDecisionCards(autoRecord({ decisions: [judged, given] }));
    expect(cards.waiting.map((card) => card.id)).toEqual(["D-2"]);
    expect(cards.decided).toEqual([]);
    const card = at(cards.judging, 0);
    expect([card.id, decisionMarkText(card), card.answerMode]).toEqual([
      "D-1",
      "the judge decides",
      "options",
    ]);
  });

  it("gives the layer that it holds the words of the judge, and one that comes back those of the operator", () => {
    const board = (on: string[]) =>
      at(
        at(
          selectBoard(
            v3RecordWithStacks(
              [
                {
                  id: "s1",
                  layers: [
                    v3Layer("WU-005", "open", {
                      owed: { kind: "decide", by: "operator", round: 0, limit: 3 },
                      wait: { reason: "operator_decision", since: NOW, on },
                    }),
                  ],
                },
              ],
              { decisions: [judged, given] },
            ),
            NOW,
          ).stacks,
          0,
        ).layers,
        0,
      );
    expect([board(["D-1"]).wait?.text, board(["D-1"]).owed]).toEqual([
      "waits for the answer of the judge",
      "owes decide · the judge",
    ]);
    expect([board(["D-1", "D-2"]).wait?.text, board(["D-1", "D-2"]).owed]).toEqual([
      "waits for your decision",
      "owes decide · you",
    ]);
  });

  it("holds nothing when the record says so, whatever the state of its gate", () => {
    const met = v3Decision({ kind: "gate_case", case: "C-1", status: "taken", answer: "Met" });
    const gates = [{ unit: "WU-005", status: "provisional", passed: 0, failed: 0, undecided: 1 }];
    const of = (waits_for?: null) =>
      strip(
        autoRecord(
          { decisions: [{ ...met, waits_for }] },
          { gates: gates as DeliveryV3Record["gates"] },
        ),
      ).length;
    expect([of(), of(null)]).toEqual([1, 0]);
  });
});

describe("an agent that waits", () => {
  it("is no long work: the line says what it waits for and when the kernel tries again", () => {
    const found = line(autoRecord({ agents: [agent("WU-005", pause("limit"))] }));
    expect([found.stateText, found.note]).toEqual([
      "Waits for the end of a usage limit",
      "Tries again at 10:10 UTC",
    ]);
    expect(at(found.work, 0).waits).toBe(true);
  });

  it("is counted beside the agents that work", () => {
    const record = autoRecord({
      agents: [agent("WU-005", pause("limit")), agent("WU-006"), agent("WU-007", pause("outage"))],
    });
    expect([line(record).stateText, line(record).note]).toEqual([
      "Runs 1 piece of work",
      "1 agent waits for the end of a usage limit, 1 agent waits for the end of an outage",
    ]);
    expect(selectNothingNote(record)).toBe(
      "1 agent works, 1 agent waits for the end of a usage limit, 1 agent waits for the end of an outage",
    );
  });

  it("keeps its place, and its card says what it waits for", () => {
    const places = selectAgentPlaces(
      autoRecord({ agents: [agent("WU-005", pause("limit"))] }),
      NOW,
    );
    expect(places.used.map((place) => place.work.does)).toEqual([
      "Waits for the end of a usage limit. Tries again at 10:10 UTC.",
    ]);
    const stopped = selectAgentPlaces(
      autoRecord({ agents: [agent("WU-005", pause("limit"))] }),
      "2026-12-15T12:00:00.000Z",
    );
    expect(stopped.used.map((place) => place.work.does)).toEqual([
      "Waits for the end of a usage limit",
    ]);
  });

  it("needs the operator for a login only, while the kernel runs", () => {
    const record = autoRecord({
      agents: [
        agent("WU-005", pause("login", "2026-12-15T10:12:00Z")),
        agent("WU-006", pause("limit")),
        agent("WU-007", pause("login")),
      ],
    });
    expect(strip(record).map((item) => [item.title, item.lines])).toEqual([
      [
        "The login of the agents expired",
        [
          "2 agents wait for you to log in again. Log in again where the host session runs, and the work goes on by itself. Tries again at 10:10 UTC.",
        ],
      ],
    ]);
    expect(line(record).stateText).toBe("Waits for you to log in again");
    expect(strip({ ...record, phase: "wound_down" }).map((item) => item.kind)).toEqual([
      "wound_down",
    ]);
  });
});

describe("a delivery that goes on alone", () => {
  const held = { id: "y-9", issued_at: "2026-12-15T08:00:00Z", items: 2 };

  it("gives an old yield no warning in auto mode of contract 3.3.0 only", () => {
    const state = (patch: Partial<DeliveryV3Record>) => {
      const record = autoRecord({}, patch);
      return line({ ...record, host: { ...record.host, yield: held } }).stateText;
    };
    expect(state({})).toBe("No agent runs");
    expect(state({ mode: "attended" })).toBe("Same yield for 2 h");
    expect(state({ contract: "3.2.0" })).toBe("Same yield for 2 h");
  });

  it("does not use the open cap in auto mode of contract 3.3.0 only", () => {
    const record = autoRecord({});
    expect(capIsUnused(record)).toBe(true);
    expect(capIsUnused(record, "attended")).toBe(false);
    expect(capIsUnused({ ...record, contract: "3.2.0" })).toBe(false);
    expect(capIsUnused({ ...record, settings: { ...record.settings, open_cap: 0 } })).toBe(false);
  });
});
