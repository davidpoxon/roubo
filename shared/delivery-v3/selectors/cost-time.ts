// The cost and the time split of a delivery of contract 3 (DCB-WU-003,
// DCB-TC-017, DCB-TC-018), for the part "Cost and time" of the rail and the
// time of each unit on the `digest` screen.
//
// The cost is `cost.spent_usd` against `cost.soft_budget_usd`. The contract
// gives each record a soft budget, and a budget of 0 is no budget: the plan was
// confirmed with none. A cost above the budget says by how much in words, and
// stops nothing: the budget is soft.
//
// The time split adds the `phase_times` of each unit of the record, part by
// part. The parts add up to the total. A phase time is a count of minutes, as
// each other time of the plan (`est_minutes`). `timings` adds the share of the
// run that no agent worked (`idle_share`) and the median time of a unit from
// its start to its merge (`median_minutes_to_merged`).

import type { DeliveryV3Record, DeliveryV3Unit } from "../contract";

// ── Amounts and durations in words ──

/**
 * An amount in US dollars: `USD 21.40`, and a whole amount `USD 60`. With
 * `cents`, a whole amount keeps its cents too (`USD 1.00`), so the amounts of
 * a column line up.
 */
export function usdText(amount: number, options: { cents?: boolean } = {}): string {
  const cents = Math.round(amount * 100);
  return cents % 100 === 0 && options.cents !== true
    ? `USD ${String(cents / 100)}`
    : `USD ${(cents / 100).toFixed(2)}`;
}

/** A count of minutes in words: `3 h 40 min`, `10 h`, `20 min`, `0 min`. */
export function durationText(minutes: number): string {
  const whole = Math.round(Math.abs(minutes));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return `${String(rest)} min`;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

// ── The cost ──

export interface V3CostModel {
  spentUsd: number;
  // The soft budget, or null when the record sets none (a budget of 0).
  budgetUsd: number | null;
  // How far the cost is above the budget, or null when it is not above it.
  overUsd: number | null;
  // The share of the budget spent, from 0, or null with no budget.
  share: number | null;
  // `USD 21.40 of USD 60`, or `USD 21.40` with no budget.
  text: string;
  // The cost alone: `USD 21.40`.
  spentText: string;
  // The budget beside the cost: `of 60 soft budget`, or `no soft budget`.
  ofBudgetText: string;
  // `USD 4.60 above the soft budget`, or null when the cost is not above it.
  overText: string | null;
}

export function selectCost(record: DeliveryV3Record): V3CostModel {
  const spent = record.cost.spent_usd;
  const budget = record.cost.soft_budget_usd > 0 ? record.cost.soft_budget_usd : null;
  // Whole cents, as the text shows them, so a cost a fraction of a cent above
  // the budget is not above it.
  const overCents = budget === null ? 0 : Math.round((spent - budget) * 100);
  const over = overCents > 0 ? overCents / 100 : null;
  return {
    spentUsd: spent,
    budgetUsd: budget,
    overUsd: over,
    share: budget === null ? null : spent / budget,
    text: budget === null ? usdText(spent) : `${usdText(spent)} of ${usdText(budget)}`,
    spentText: usdText(spent),
    ofBudgetText:
      budget === null ? "no soft budget" : `of ${usdText(budget).slice("USD ".length)} soft budget`,
    overText: over === null ? null : `${usdText(over)} above the soft budget`,
  };
}

// ── The time split ──

export const V3_TIME_PARTS = ["agent", "checks", "operator_merge", "kernel", "other_wait"] as const;
export type V3TimePart = (typeof V3_TIME_PARTS)[number];

export const V3_TIME_PART_LABELS: Record<V3TimePart, string> = {
  agent: "Agent working",
  checks: "Checks",
  operator_merge: "Waiting on your merge",
  kernel: "Kernel",
  other_wait: "Other wait",
};

export type V3TimeParts = Record<V3TimePart, number>;

export interface V3TimeSplit {
  // The minutes of each part, added over the units of the record.
  parts: V3TimeParts;
  // The sum of the parts.
  totalMinutes: number;
  // The share of the run that no agent worked, from 0 to 1, or null.
  idleShare: number | null;
  // The median minutes of a unit from its start to its merge, or null.
  medianMinutesToMerged: number | null;
}

function emptyParts(): V3TimeParts {
  return { agent: 0, checks: 0, operator_merge: 0, kernel: 0, other_wait: 0 };
}

function totalOf(parts: V3TimeParts): number {
  return V3_TIME_PARTS.reduce((sum, part) => sum + parts[part], 0);
}

export function selectTimeSplit(record: DeliveryV3Record): V3TimeSplit {
  const parts = emptyParts();
  for (const unit of record.units) {
    for (const part of V3_TIME_PARTS) parts[part] += unit.phase_times[part];
  }
  return {
    parts,
    totalMinutes: totalOf(parts),
    idleShare: record.timings.idle_share,
    medianMinutesToMerged: record.timings.median_minutes_to_merged,
  };
}

/** A share from 0 to 1 as a whole percent: `20%`. */
export function percentText(share: number): string {
  return `${String(Math.round(share * 100))}%`;
}

// ── The time and the cost of each unit ──

export interface V3UnitTime {
  unit: string;
  // The title of the unit in the plan, or null when the plan has no such unit.
  title: string | null;
  status: DeliveryV3Unit["status"] | null;
  parts: V3TimeParts;
  totalMinutes: number;
  costUsd: number;
  estMinutes: number | null;
  estCostUsd: number | null;
}

/**
 * The time and the cost of each unit, in the order of the plan, then each
 * unit of the record that the plan does not name. A unit of the plan with no
 * entry in `units` has not started: it has no time and no cost yet.
 */
export function selectUnitTimes(record: DeliveryV3Record): V3UnitTime[] {
  const byId = new Map(record.units.map((unit) => [unit.id, unit]));
  const planned = new Set(record.plan.units.map((unit) => unit.id));
  const rows: V3UnitTime[] = record.plan.units.map((planUnit) => {
    const unit = byId.get(planUnit.id);
    const parts = unit === undefined ? emptyParts() : { ...unit.phase_times };
    return {
      unit: planUnit.id,
      title: planUnit.title,
      status: unit?.status ?? null,
      parts,
      totalMinutes: totalOf(parts),
      costUsd: unit?.cost_usd ?? 0,
      estMinutes: planUnit.est_minutes,
      estCostUsd: planUnit.est_cost_usd,
    };
  });
  for (const unit of record.units) {
    if (planned.has(unit.id)) continue;
    const parts = { ...unit.phase_times };
    rows.push({
      unit: unit.id,
      title: null,
      status: unit.status,
      parts,
      totalMinutes: totalOf(parts),
      costUsd: unit.cost_usd,
      estMinutes: null,
      estCostUsd: null,
    });
  }
  return rows;
}
