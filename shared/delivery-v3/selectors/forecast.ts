// The forecast of a delivery of contract 3.2.0 against the range of its
// confirmation (DCP-WU-003, DCP-TC-024).
//
// The kernel gives what is left of the delivery (`plan.forecast`) and corrects
// it when a unit ends. The forecast in total is what the delivery has used plus
// what is left. The range of the confirmation is the range of the plan. A
// record before 3.2.0 has neither, so each selector here gives null for it and
// the views show the single values that they always had.

import type { DeliveryV3Plan, DeliveryV3Record } from "../contract";
import { type EstimateValues, usdRangeText } from "./range";

/** Whether the plan is of contract 3.2.0 or later, whose estimates are ranges. */
export function hasRanges(plan: DeliveryV3Plan): boolean {
  return plan.ledgers_used !== undefined;
}

/** The cost range of the plan, or null when no unit of the plan has a price. */
export function planCostRange(plan: DeliveryV3Plan): EstimateValues | null {
  // A total of zero while a model has no price is no cost of zero: each unit
  // of the plan runs on such a model. A high value of null is no zero: it says
  // that the total is not known, and the plan can hold a forecast all the same.
  const noCost = (plan.unpriced_models ?? []).length > 0 && plan.est_cost_usd_high === 0;
  return noCost
    ? null
    : { low: plan.est_cost_usd_low, mid: plan.est_cost_usd, high: plan.est_cost_usd_high };
}

/** The range of the plan for the run time: the active run time from contract 3.2.0. */
export function planRunTimeRange(plan: DeliveryV3Plan): EstimateValues {
  return {
    low: plan.est_run_minutes_low,
    mid: plan.est_run_minutes,
    high: plan.est_run_minutes_high,
  };
}

/** What is used plus the range of what is left, or null when either is not known. */
export function inTotal(
  used: number | null,
  left: EstimateValues | null | undefined,
): EstimateValues | null {
  if (used === null || left === null || left === undefined) return null;
  const add = (value: number | null | undefined) =>
    value === null || value === undefined ? null : used + value;
  return { low: add(left.low), mid: add(left.mid), high: add(left.high) };
}

export interface V3CostForecast {
  // `USD 38 to 61`, `not known`, or null once the delivery is complete: the
  // cost is then the actual one.
  totalText: string | null;
  confirmationText: string;
}

/**
 * The forecast of the cost, or null for a record before contract 3.2.0 and
 * after a wind-down, which stopped the delivery before its plan was done.
 */
export function selectCostForecast(record: DeliveryV3Record): V3CostForecast | null {
  const { plan, phase } = record;
  const confirmation = planCostRange(plan);
  if (!hasRanges(plan) || phase === "wound_down") return null;
  return {
    totalText:
      phase === "complete"
        ? null
        : usdRangeText(
            // When no unit of the plan has a price, what is left has none either.
            confirmation === null ? null : inTotal(record.cost.spent_usd, plan.forecast?.cost_left),
          ),
    confirmationText: usdRangeText(confirmation),
  };
}
