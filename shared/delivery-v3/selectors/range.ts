// A rough range of an estimate in words (DCP-WU-002, DCP-TC-022): the low and
// the high value that contract 3.2.0 gives beside each middle value.
//
// A record before 3.2.0 has no low and no high value, so its estimate shows as
// its one value. In a record of 3.2.0 a low and a high value of null say that the
// kernel has no past delivery to take the estimate from, or no price: it shows as
// `not known`. Its middle value is a number then too, and it never shows.

import { durationText, usdText } from "./cost-time";

/** The text of an estimate that the kernel cannot give. */
export const NOT_KNOWN = "not known";

export interface EstimateValues {
  // Undefined in a record before contract 3.2.0.
  low?: number | null | undefined;
  mid?: number | null | undefined;
  high?: number | null | undefined;
}

// The low and the high value, the one value of an older record, or null when
// the estimate is not known.
function boundsOf(values: EstimateValues | null | undefined): [number, number] | number | null {
  if (values === null || values === undefined) return null;
  const { low, mid, high } = values;
  if (low === undefined || high === undefined) return mid ?? null;
  return low === null || high === null ? null : [low, high];
}

/** The middle value of an estimate, or null when the estimate is not known. */
export function middleOf(values: EstimateValues): number | null {
  return isKnown(values) ? (values.mid ?? null) : null;
}

/** Whether the estimate has a value to show. */
export function isKnown(values: EstimateValues | null | undefined): boolean {
  return boundsOf(values) !== null;
}

/**
 * A cost as a range: `USD 3 to 9`. The figures are rough, so they are whole
 * dollars, with cents only below one dollar (`USD 0.20 to 0.60`) or when both
 * ends round to the same dollar. `one` writes the one value of an older record.
 */
export function usdRangeText(
  values: EstimateValues | null | undefined,
  one: (amount: number) => string = usdText,
): string {
  const bounds = boundsOf(values);
  if (bounds === null) return NOT_KNOWN;
  if (typeof bounds === "number") return one(bounds);
  const [low, high] = bounds;
  const whole =
    Math.round(low) !== Math.round(high) &&
    (low >= 1 || (Number.isInteger(low) && Number.isInteger(high)));
  const text = (amount: number) => (whole ? String(Math.round(amount)) : amount.toFixed(2));
  return text(low) === text(high) ? usdText(low) : `USD ${text(low)} to ${text(high)}`;
}

const HOUR = 60;
const DAY = 24 * HOUR;

/** A wait in words. From one day on, days and hours: `2 d 4 h`. */
export function waitText(minutes: number): string {
  if (minutes < DAY) return durationText(minutes);
  const hours = Math.round(minutes / HOUR);
  const rest = hours % 24;
  const days = `${String(Math.floor(hours / 24))} d`;
  return rest === 0 ? days : `${days} ${String(rest)} h`;
}

/**
 * A time as a range: `25 to 70 min` below two hours, and `3 h 30 min to
 * 9 h 50 min` from there. `one` writes each end, and the one value of an older
 * record.
 */
export function timeRangeText(
  values: EstimateValues | null | undefined,
  one: (minutes: number) => string = durationText,
): string {
  const bounds = boundsOf(values);
  if (bounds === null) return NOT_KNOWN;
  if (typeof bounds === "number") return one(bounds);
  const [low, high] = bounds;
  if (one(low) === one(high)) return one(low);
  return high < 2 * HOUR
    ? `${String(Math.round(low))} to ${String(Math.round(high))} min`
    : `${one(low)} to ${one(high)}`;
}
