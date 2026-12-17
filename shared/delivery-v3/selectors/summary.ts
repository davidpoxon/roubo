// The summary of a delivery of contract 3 at its end (DCB-WU-012): what the
// `approval` and the `complete` screens show in place of the stack board.
//
// In the phase `awaiting_approval` each gate has passed and the delivery waits
// for the final approval of the operator; in the phase `complete` the kernel
// applied it. The summary counts the units, the merged pull requests, the
// gates and the decisions of the record, with the cost and the run time.

import type { DeliveryV3Record } from "../contract";
import { selectCost } from "./cost-time";
import { selectRunTime } from "./run-time";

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
  key: "units" | "prs" | "gates" | "decisions" | "cost" | "time";
  label: string;
  text: string;
}

export interface SummaryModel {
  phase: "awaiting_approval" | "complete" | "other";
  title: string;
  text: string;
  facts: SummaryFact[];
}

function count(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/** The summary of the record at `now`. */
export function selectSummary(record: DeliveryV3Record, now: string): SummaryModel {
  const units = record.units.length;
  const merged = record.units.filter((unit) => unit.status === "merged").length;
  const dropped = record.units.filter(
    (unit) => unit.status === "skipped" || unit.status === "retired",
  ).length;
  const prs = record.stacks.flatMap((stack) =>
    stack.layers.filter((layer) => layer.state === "merged" && layer.pr !== null),
  ).length;
  const gates = record.gates.length;
  const passed = record.gates.filter((gate) => gate.status === "passed").length;
  const decisions = record.decisions.length;
  const resolved = record.decisions.filter(
    (decision) => decision.status !== "raised" && decision.status !== "taken",
  ).length;
  const run = selectRunTime(record, now);

  const facts: SummaryFact[] = [
    {
      key: "units",
      label: "Units",
      text:
        `${String(merged)} of ${count(units, "unit", "units")} merged` +
        (dropped > 0 ? `, ${String(dropped)} skipped or retired` : ""),
    },
    {
      key: "prs",
      label: "Pull requests",
      text: `${count(prs, "pull request", "pull requests")} merged`,
    },
    {
      key: "gates",
      label: "Gates",
      text: `${String(passed)} of ${count(gates, "gate", "gates")} passed`,
    },
    {
      key: "decisions",
      label: "Decisions",
      text: `${String(resolved)} of ${count(decisions, "decision", "decisions")} resolved`,
    },
    { key: "cost", label: "Cost", text: selectCost(record).text },
    { key: "time", label: "Run time", text: run.text },
  ];

  switch (record.phase) {
    case "awaiting_approval":
      return {
        phase: "awaiting_approval",
        title: "The delivery waits for your final approval",
        text: "Each gate has passed. Give the final approval in the strip to complete the delivery.",
        facts,
      };
    case "complete":
      return {
        phase: "complete",
        title: "The delivery is complete",
        text: "The kernel applied the final approval. The delivery takes no more controls.",
        facts,
      };
    default:
      return { phase: "other", title: "The delivery", text: "", facts };
  }
}
