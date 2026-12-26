// The summary of a delivery of contract 3 at its end (DCB-WU-012): what the
// `approval` and the `complete` screens show in place of the stack board.
//
// In the phase `awaiting_approval` each gate has passed and the delivery waits
// for the final approval of the operator; in the phase `complete` the kernel
// applied it. The summary says what the delivery made: the units that
// merged, the cases of each gate, who took the decisions, and the changes of
// the spec. The strip says what the operator does next, and the rail holds
// the cost and the run time. Before the approval the rail also holds the talk.
//
// A complete delivery of contract 3.2.0 also has its actual values beside the
// forecast at two thirds of the units and the range of the confirmation
// (DCP-WU-003): see selectActuals.

import type { DeliveryV3Record } from "../contract";
import { durationText, usdText } from "./cost-time";
import { hasRanges, planCostRange, planRunTimeRange } from "./forecast";
import { NOT_KNOWN, timeRangeText, usdRangeText, waitText, type EstimateValues } from "./range";
import { selectActiveRunTime } from "./run-time";

/** The phases that show the summary in place of the stack board. */
export const SUMMARY_PHASES: readonly DeliveryV3Record["phase"][] = [
  "awaiting_approval",
  "complete",
];

/** Whether the tab shows the summary of the record in place of the board. */
export function showsSummary(record: Pick<DeliveryV3Record, "phase">): boolean {
  return SUMMARY_PHASES.includes(record.phase);
}

export interface SummaryFact {
  // `merged`, `gate:<unit>` for each gate, `decisions` and `spec`.
  key: string;
  label: string;
  text: string;
}

export interface SummaryModel {
  phase: "awaiting_approval" | "complete" | "other";
  // The count of the units, the gates and the stacks: `9 units, 1 gate, 5
  // stacks`.
  countText: string;
  facts: SummaryFact[];
}

function count(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

// The cases of a gate: `48 of 48 cases met, 3 by your answer`. A case that
// the operator answered Met counts as met by their answer. A gate that runs
// again raises a decision for the same case again, so the last answer of a
// case is the one that counts, and a case counts one time. A decision that
// names no case, such as the verdict of a bug, is no case of the gate and does
// not count. A gate with a failed or an undecided case says so.
function gateText(record: DeliveryV3Record, gate: DeliveryV3Record["gates"][number]): string {
  const cases = gate.passed + gate.failed + gate.undecided;
  const lastAnswer = new Map<string, string | null>();
  for (const decision of record.decisions) {
    if (
      decision.kind === "gate_case" &&
      decision.case !== null &&
      decision.unit === gate.unit &&
      decision.by === "operator" &&
      (decision.status === "answered" || decision.status === "overturned")
    ) {
      lastAnswer.set(decision.case, decision.answer);
    }
  }
  const byAnswer = [...lastAnswer.values()].filter((answer) => answer === "Met").length;
  const parts = [`${String(gate.passed)} of ${count(cases, "case", "cases")} met`];
  if (byAnswer > 0) parts.push(`${String(byAnswer)} by your answer`);
  if (gate.failed > 0) parts.push(`${String(gate.failed)} not met`);
  if (gate.undecided > 0) parts.push(`${String(gate.undecided)} not decided`);
  return parts.join(", ");
}

// Who took the decisions: `7 by you, 4 by the judge and reviewed`. A decision
// of the judge or of an agent that still waits for the review says so, and a
// decision with no answer yet is open.
function decisionsText(record: DeliveryV3Record): string {
  const live = record.decisions.filter((decision) => decision.status !== "withdrawn");
  if (live.length === 0) return "none";
  const parts: string[] = [];
  const you = live.filter(
    (decision) => decision.status !== "raised" && decision.by === "operator",
  ).length;
  if (you > 0) parts.push(`${String(you)} by you`);
  for (const [author, name] of [
    ["judge", "the judge"],
    ["agent", "the agent"],
  ] as const) {
    const theirs = live.filter(
      (decision) => decision.status !== "raised" && decision.by === author,
    );
    if (theirs.length === 0) continue;
    const waits = theirs.filter((decision) => decision.status === "taken").length;
    parts.push(
      waits === 0
        ? `${String(theirs.length)} by ${name} and reviewed`
        : `${String(theirs.length)} by ${name}, ${String(waits)} for your review`,
    );
  }
  const open = live.filter((decision) => decision.status === "raised").length;
  if (open > 0) parts.push(`${String(open)} open`);
  return parts.join(", ");
}

// The changes of the spec: the summary of the one change, or their count.
function specText(record: DeliveryV3Record): string {
  const [only] = record.drift;
  if (only === undefined) return "none";
  return record.drift.length === 1 ? only.summary : count(record.drift.length, "change", "changes");
}

/** The summary of the record: what the delivery made. */
export function selectSummary(record: DeliveryV3Record): SummaryModel {
  const units = record.units.length;
  const merged = record.units.filter((unit) => unit.status === "merged").length;
  const dropped = record.units.filter(
    (unit) => unit.status === "skipped" || unit.status === "retired",
  ).length;

  const facts: SummaryFact[] = [
    {
      key: "merged",
      label: "Merged",
      text:
        `${String(merged)} of ${count(units, "unit", "units")}` +
        (dropped > 0 ? `, ${String(dropped)} skipped or retired` : ""),
    },
    ...record.gates.map((gate) => ({
      key: `gate:${gate.unit}`,
      label: `Gate ${gate.unit}`,
      text: gateText(record, gate),
    })),
    { key: "decisions", label: "Decisions", text: decisionsText(record) },
    { key: "spec", label: "Spec changes", text: specText(record) },
  ];

  return {
    phase:
      record.phase === "awaiting_approval" || record.phase === "complete" ? record.phase : "other",
    countText: [
      count(units, "unit", "units"),
      count(record.gates.length, "gate", "gates"),
      count(record.stacks.length, "stack", "stacks"),
    ].join(", "),
    facts,
  };
}

/** One actual value of a complete delivery beside what was expected of it. */
export interface ActualValue {
  key: "cost" | "active_run_time" | "operator_wait";
  label: string;
  actualText: string;
  // The forecast when two thirds of the units had ended, or null for the wait
  // for the operator, which has no forecast.
  forecastText: string | null;
  // The range of the confirmation. For the wait it is the one of the past
  // deliveries.
  rangeText: string;
  // `inside`, `8 min over the range`, `USD 2 under the range`, or null when the
  // actual value or the range is not known.
  resultText: string | null;
}

// Where an actual value is against a range. `whole` rounds a value as its text
// shows it.
function resultOf(
  actual: number | null,
  range: EstimateValues | null | undefined,
  whole: (value: number) => number,
  text: (value: number) => string,
): string | null {
  const low = range?.low ?? null;
  const high = range?.high ?? null;
  if (actual === null || low === null || high === null) return null;
  const over = whole(actual) - whole(high);
  const under = whole(low) - whole(actual);
  if (over > 0) return `${text(over)} over the range`;
  return under > 0 ? `${text(under)} under the range` : "inside";
}

/**
 * The actual values of a complete delivery, or null in another phase and for a
 * record before contract 3.2.0.
 */
export function selectActuals(record: DeliveryV3Record): ActualValue[] | null {
  const { plan } = record;
  if (record.phase !== "complete" || !hasRanges(plan)) return null;
  const run = selectActiveRunTime(record, record.updated_at);
  const active = run?.activeMinutes ?? null;
  const wait = run?.waits.operatorMeasured === true ? run.waits.operatorMinutes : null;
  const kept = plan.forecast_two_thirds;
  const cost = planCostRange(plan);
  const cents = (amount: number) => Math.round(amount * 100);
  return [
    {
      key: "cost",
      label: "Cost",
      actualText: usdText(record.cost.spent_usd),
      forecastText: usdRangeText(cost === null ? null : kept?.cost),
      rangeText: usdRangeText(cost),
      resultText: resultOf(record.cost.spent_usd, cost, cents, (over) => usdText(over / 100)),
    },
    {
      key: "active_run_time",
      label: "Active run time",
      actualText: active === null ? NOT_KNOWN : durationText(active),
      forecastText: timeRangeText(kept?.active_minutes),
      rangeText: timeRangeText(planRunTimeRange(plan)),
      resultText: resultOf(active, planRunTimeRange(plan), Math.round, durationText),
    },
    {
      key: "operator_wait",
      label: "Wait for you",
      actualText: run?.waits.operatorText ?? NOT_KNOWN,
      forecastText: null,
      rangeText: timeRangeText(plan.operator_wait, waitText),
      // An estimate is not good enough to say that the wait was out of the range.
      resultText: resultOf(wait, plan.operator_wait, Math.round, waitText),
    },
  ];
}
