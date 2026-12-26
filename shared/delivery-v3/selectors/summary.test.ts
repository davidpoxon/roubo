// The summary of a delivery at its end (DCB-WU-012): the `approval` and the
// `complete` screens.
import { describe, expect, it } from "vitest";
import { V3_PHASES, type DeliveryV3Decision } from "../contract";
import { selectActuals, selectSummary, showsSummary } from "./summary";
import { screenView } from "../../test/delivery-v3.js";

// A `gate_case` decision of the gate WU-007 that the operator answered.
function asked(id: string, caseId: string | null, answer: string): DeliveryV3Decision {
  const [decision] = screenView("approval").record.decisions;
  if (decision === undefined) throw new Error("no decision");
  return {
    ...decision,
    id,
    kind: "gate_case",
    unit: "WU-007",
    case: caseId,
    options: ["Met", "Not met"],
    answer,
    by: "operator",
    status: "answered",
  };
}

describe("the summary of a delivery", () => {
  it("test_dcb_tc_092_shows_in_awaiting_approval_and_complete_only", () => {
    expect(V3_PHASES.filter((phase) => showsSummary({ phase }))).toEqual([
      "awaiting_approval",
      "complete",
    ]);
  });

  it("dcb_wu_012_says_what_the_delivery_of_the_approval_screen_made", () => {
    const summary = selectSummary(screenView("approval").record);
    expect(summary.phase).toBe("awaiting_approval");
    expect(summary.countText).toBe("6 units, 1 gate, 2 stacks");
    expect(summary.facts).toEqual([
      { key: "merged", label: "Merged", text: "6 of 6 units" },
      { key: "gate:WU-007", label: "Gate WU-007", text: "4 of 4 cases met" },
      { key: "decisions", label: "Decisions", text: "1 by you" },
      { key: "spec", label: "Spec changes", text: "none" },
    ]);
    expect(selectSummary(screenView("complete").record).phase).toBe("complete");
  });

  it("counts the cases that the operator answered, and says who took each decision", () => {
    const base = screenView("approval").record;
    const [decision] = base.decisions;
    const [drift] = screenView("digest").record.drift;
    if (decision === undefined || drift === undefined) throw new Error("no decision or no drift");
    const gateCase = {
      ...decision,
      kind: "gate_case" as const,
      unit: "WU-007",
      case: "TC-001",
      options: ["Met", "Not met"],
    };
    const summary = selectSummary({
      ...base,
      units: base.units.map((unit, index) =>
        index === 0 ? { ...unit, status: "skipped" as const } : unit,
      ),
      gates: [{ unit: "WU-007", status: "failed", passed: 45, failed: 2, undecided: 1 }],
      decisions: [
        { ...gateCase, id: "D-2", answer: "Met", by: "operator", status: "answered" },
        {
          ...gateCase,
          id: "D-3",
          case: "TC-002",
          answer: "Not met",
          by: "operator",
          status: "answered",
        },
        // A case of another gate, and a case that the judge answered.
        {
          ...gateCase,
          id: "D-4",
          unit: "WU-099",
          case: "TC-003",
          answer: "Met",
          by: "operator",
          status: "answered",
        },
        { ...gateCase, id: "D-5", case: "TC-004", answer: "Met", by: "judge", status: "answered" },
        { ...decision, id: "D-6", by: "judge", status: "taken" },
        { ...decision, id: "D-7", by: "agent", status: "answered" },
        { ...decision, id: "D-8", by: null, answer: null, status: "raised" },
        { ...decision, id: "D-9", by: null, answer: null, status: "withdrawn" },
      ],
      drift: [drift, { ...drift, id: "drift-2" }],
    });
    expect(Object.fromEntries(summary.facts.map((fact) => [fact.key, fact.text]))).toEqual({
      merged: "5 of 6 units, 1 skipped or retired",
      "gate:WU-007": "45 of 48 cases met, 1 by your answer, 2 not met, 1 not decided",
      decisions: "3 by you, 2 by the judge, 1 for your review, 1 by the agent and reviewed, 1 open",
      spec: "2 changes",
    });
    // One change of the spec shows its own summary.
    expect(selectSummary({ ...base, drift: [drift] }).facts.at(-1)?.text).toBe(drift.summary);
    // A delivery with no decision says so.
    expect(selectSummary({ ...base, decisions: [] }).facts.at(-2)?.text).toBe("none");
  });

  it("counts a case one time when its gate asked about it again, with its last answer", () => {
    const base = screenView("approval").record;
    const summary = selectSummary({
      ...base,
      decisions: [
        // The gate ran three times and asked about TC-001 each time.
        asked("D-1", "TC-001", "Met"),
        asked("D-2", "TC-001", "Met"),
        asked("D-3", "TC-001", "Met"),
        // The last answer of TC-002 is Not met.
        asked("D-4", "TC-002", "Met"),
        asked("D-5", "TC-002", "Not met"),
      ],
    });
    expect(summary.facts.find((fact) => fact.key === "gate:WU-007")?.text).toBe(
      "4 of 4 cases met, 1 by your answer",
    );
  });

  it("does not count a Met answer on a bug, which names no case, as a case of the gate", () => {
    const base = screenView("approval").record;
    const gateFact = (decisions: DeliveryV3Decision[]) =>
      selectSummary({ ...base, decisions }).facts.find((fact) => fact.key === "gate:WU-007")?.text;
    const bug = asked("D-1", null, "Met");
    expect(gateFact([bug])).toBe("4 of 4 cases met");
    expect(gateFact([bug, asked("D-2", "TC-001", "Met")])).toBe(
      "4 of 4 cases met, 1 by your answer",
    );
  });
});

describe("the actual values of a complete delivery", () => {
  const complete = () => screenView("complete").record;
  const resultsOf = (record: ReturnType<typeof complete>) =>
    selectActuals(record)?.map((value) => value.resultText);

  it("says how far each value is over or under the range, and that a bound is inside", () => {
    const record = complete();
    expect(resultsOf(record)).toEqual(["inside", "8 min over the range", "inside"]);
    const plan = { ...record.plan, est_run_minutes_low: 368, operator_wait: null };
    const cost = (spent: number) => ({ ...record.cost, spent_usd: spent });
    expect(resultsOf({ ...record, plan, cost: cost(68) })).toEqual([
      "inside",
      "8 min over the range",
      null,
    ]);
    const high = { ...plan, est_run_minutes_low: 380, est_run_minutes_high: 400 };
    expect(resultsOf({ ...record, plan: high, cost: cost(28.5) })).toEqual([
      "USD 2.50 under the range",
      "12 min under the range",
      null,
    ]);
  });

  it("shows not known, and no zero, for a value that the record does not give", () => {
    const record = complete();
    const [cost, active] =
      selectActuals({
        ...record,
        plan: { ...record.plan, forecast_two_thirds: undefined },
        timings: { ...record.timings, idle_share: null },
      }) ?? [];
    expect(cost).toMatchObject({ forecastText: "not known", resultText: "inside" });
    expect(active).toMatchObject({
      actualText: "not known",
      forecastText: "not known",
      resultText: null,
    });
  });

  it("shows no forecast of zero for a plan whose models have no price", () => {
    const record = complete();
    const zero = { low: 0, mid: 0, high: 0 };
    const plan = {
      ...record.plan,
      est_cost_usd: 0,
      est_cost_usd_low: 0,
      est_cost_usd_high: 0,
      unpriced_models: ["model-a"],
      forecast_two_thirds: {
        cost: zero,
        active_minutes: null,
        units_ended: 4,
        at: record.updated_at,
      },
    };
    expect(selectActuals({ ...record, plan })?.[0]).toMatchObject({
      forecastText: "not known",
      rangeText: "not known",
      resultText: null,
    });
  });

  it("gives no verdict on a wait that is only an estimate", () => {
    const record = complete();
    const timings = { ...record.timings, operator_wait_minutes: null };
    expect(selectActuals({ ...record, timings })?.at(-1)).toMatchObject({
      actualText: "about 9 h",
      resultText: null,
    });
  });

  it("gives none before the end", () => {
    expect(selectActuals({ ...complete(), phase: "awaiting_approval" })).toBeNull();
  });
});
