// The run time of a delivery of contract 3 against the run-time estimate of
// its plan (DCB-WU-003, DCB-TC-118, DCB-TC-119).
//
// The run starts at `timings.run_started_at` and ends at
// `timings.run_ended_at`. While the run goes on, the run time is
// `now - run_started_at`, with `now` the time of the server. A pause does not
// stop it: the run time of a paused delivery runs on. The expected finish is
// `now + timings.est_remaining_run_minutes`, and the run is behind the
// estimate `plan.est_run_minutes` by the minutes that the run time and the
// remaining time add above it (ahead by the minutes they add below it).
//
// Once the run ends, the run time is `run_ended_at - run_started_at`, so it no
// longer changes with the time of the server. A complete delivery with no
// `run_ended_at` ends at `updated_at` of its record. A complete delivery says
// how far its run time was over or under the estimate. A wound-down delivery
// shows its run time only: it stopped before its plan was done, so the
// estimate does not measure it.
//
// From contract 3.2.0 the estimate is about the active run time, the time in
// which one agent or more works (DCP-WU-003): see selectActiveRunTime.
//
// The times of day are in UTC, as the times of the record are.

import type { DeliveryV3Phase, DeliveryV3Record } from "../contract";
import { durationText } from "./cost-time";
import { hasRanges, inTotal, planRunTimeRange } from "./forecast";
import { NOT_KNOWN, timeRangeText, waitText } from "./range";

const MINUTE_MS = 60_000;

/** The phases in which the run has ended. */
const ENDED_PHASES: ReadonlySet<DeliveryV3Phase> = new Set(["complete", "wound_down"]);

export type V3RunTime =
  | { state: "not_started"; text: string }
  | {
      state: "running";
      elapsedMinutes: number;
      estimateMinutes: number | null;
      // `3 h 40 min of 9 h 30 min`, or `3 h 40 min` with no estimate.
      text: string;
      // The run time alone (`3 h 40 min`), the estimate beside it (`of 9 h 30
      // min run time`, or `run time` with no estimate), and the share of the
      // estimate that has run, from 0 to 1, or null with no estimate.
      valueText: string;
      ofEstimateText: string;
      share: number | null;
      // The expected finish (ISO 8601), or null when it cannot be told.
      finishAt: string | null;
      // `18:30 UTC`, or null.
      finishText: string | null;
      // The minutes the run is behind the estimate (below 0: ahead), or null.
      behindMinutes: number | null;
      // `20 min behind the estimate`, `20 min ahead of the estimate`, `on the
      // estimate`, `the plan has no run-time estimate`, or `no remaining time
      // in the record`.
      estimateText: string;
      // The same beside the expected finish: `20 min behind`, `20 min ahead`
      // or `on the estimate`, or null when the record cannot tell it.
      behindText: string | null;
    }
  | {
      state: "ended";
      phase: DeliveryV3Phase;
      runMinutes: number;
      estimateMinutes: number | null;
      text: string;
      // As for a run that goes on.
      valueText: string;
      ofEstimateText: string;
      share: number | null;
      // The minutes the run was over the estimate (below 0: under), or null
      // after a wind-down or with no estimate.
      overMinutes: number | null;
      // `30 min over the estimate`, `30 min under the estimate`, `on the
      // estimate`, or null.
      estimateText: string | null;
      // When the run ended (`10:41 UTC`), or null when the record holds no
      // such time and after a wind-down, which shows the run time only; and
      // the same as `estimateText` beside it: `30 min over`, `30 min under`
      // or `on the estimate`, or null.
      finishedText: string | null;
      overText: string | null;
    };

function minutesBetween(from: string, to: string): number {
  return Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / MINUTE_MS));
}

// A difference of minutes in whole minutes, as the text shows it, with no -0.
function wholeMinutes(minutes: number): number {
  return Math.round(minutes) + 0;
}

/**
 * The hour and the minute of a time in the local zone of the reader, with no
 * zone: `09:20`. It is the format of a time beside a message or an event
 * (DESIGN.md Timeline event and Discussion thread).
 */
export function localClockText(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * A time in the local zone of the reader, as it reads at `now`: the hour and
 * the minute alone on the same day (`09:20`), with the day in front on
 * another day (`16 Dec, 09:20`), and with the year too in another year
 * (`16 Dec 2025, 09:20`). So a time that is days old does not read as a time
 * of today.
 */
export function localDayClockText(iso: string, now: string): string {
  const date = new Date(iso);
  const today = new Date(now);
  const clock = localClockText(iso);
  if (Number.isNaN(today.getTime())) return clock;
  const sameYear = date.getFullYear() === today.getFullYear();
  if (sameYear && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
    return clock;
  }
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return sameYear ? `${day}, ${clock}` : `${day} ${date.getFullYear()}, ${clock}`;
}

/** The hour and the minute of a time in UTC: `18:30 UTC`. */
export function utcClockText(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`;
}

// The estimate beside the run time, and the share of it that has run.
function besideEstimate(
  minutes: number,
  estimate: number | null,
): { valueText: string; ofEstimateText: string; share: number | null } {
  return {
    valueText: durationText(minutes),
    ofEstimateText: estimate === null ? "run time" : `of ${durationText(estimate)} run time`,
    share: estimate === null || estimate <= 0 ? null : Math.min(1, minutes / estimate),
  };
}

function ofEstimate(minutes: number, estimate: number | null): string {
  return estimate === null
    ? durationText(minutes)
    : `${durationText(minutes)} of ${durationText(estimate)}`;
}

export function selectRunTime(record: DeliveryV3Record, now: string): V3RunTime {
  const { run_started_at: startedAt, run_ended_at: endedAt } = record.timings;
  if (startedAt === null) return { state: "not_started", text: "The run has not started" };
  const estimate = record.plan.est_run_minutes;

  if (endedAt !== null || ENDED_PHASES.has(record.phase)) {
    const runMinutes = minutesBetween(startedAt, endedAt ?? record.updated_at);
    const measured = record.phase !== "wound_down" && estimate !== null;
    // Whole minutes, as the text shows them: an estimate may hold a fraction.
    const over = measured ? wholeMinutes(runMinutes - estimate) : null;
    return {
      state: "ended",
      phase: record.phase,
      runMinutes,
      estimateMinutes: record.phase === "wound_down" ? null : estimate,
      text:
        record.phase === "wound_down" ? durationText(runMinutes) : ofEstimate(runMinutes, estimate),
      ...besideEstimate(runMinutes, record.phase === "wound_down" ? null : estimate),
      overMinutes: over,
      estimateText:
        over === null
          ? null
          : over === 0
            ? "on the estimate"
            : `${durationText(over)} ${over > 0 ? "over" : "under"} the estimate`,
      finishedText:
        endedAt === null || record.phase === "wound_down" ? null : utcClockText(endedAt),
      overText:
        over === null
          ? null
          : over === 0
            ? "on the estimate"
            : `${durationText(over)} ${over > 0 ? "over" : "under"}`,
    };
  }

  const elapsed = minutesBetween(startedAt, now);
  const remaining = record.timings.est_remaining_run_minutes;
  const finishAt =
    remaining === null
      ? null
      : new Date(Date.parse(now) + Math.round(remaining) * MINUTE_MS).toISOString();
  const behind =
    estimate === null || remaining === null ? null : wholeMinutes(elapsed + remaining - estimate);
  return {
    state: "running",
    elapsedMinutes: elapsed,
    estimateMinutes: estimate,
    text: ofEstimate(elapsed, estimate),
    ...besideEstimate(elapsed, estimate),
    finishAt,
    finishText: finishAt === null ? null : utcClockText(finishAt),
    behindMinutes: behind,
    estimateText:
      estimate === null
        ? "the plan has no run-time estimate"
        : behind === null
          ? "no remaining time in the record"
          : behind === 0
            ? "on the estimate"
            : behind > 0
              ? `${durationText(behind)} behind the estimate`
              : `${durationText(behind)} ahead of the estimate`,
    behindText:
      behind === null
        ? null
        : behind === 0
          ? "on the estimate"
          : `${durationText(behind)} ${behind > 0 ? "behind" : "ahead"}`,
  };
}

// ── The active run time of contract 3.2.0 ──

/** The waits of a run, apart from its active run time. */
export interface V3RunWaits {
  operatorMinutes: number;
  // False when the record has no such time: the minutes are then an estimate
  // from the waits for a merge, and `operatorText` starts with `about`.
  operatorMeasured: boolean;
  operatorText: string;
  // Null while the active run time is not known.
  otherMinutes: number | null;
  otherText: string;
  // The time that the active run time and the two waits split: from the start
  // of the run to the last record.
  splitMinutes: number;
  // From the start of the run to now, or to its end.
  sinceStartMinutes: number;
  sinceStartText: string;
}

export interface V3ActiveRunTime {
  // The time in which one agent or more worked, or null when the record has no
  // idle share yet.
  activeMinutes: number | null;
  valueText: string;
  // `3 h 5 min to 5 h 10 min` or `not known`. Null once the run ended.
  forecastText: string | null;
  // The range of the confirmation, or null after a wind-down.
  confirmationText: string | null;
  // The earliest finish: now plus the low value of the active time left. Null
  // when the run ended or the forecast is not known.
  finishAt: string | null;
  finishText: string | null;
  // When the run ended, or null as for V3RunTime.
  finishedText: string | null;
  waits: V3RunWaits;
}

// A time of day in UTC as it reads at `now`: with the day on another day, so a
// finish after midnight does not read as one of today.
function utcDayClockText(iso: string, now: string): string {
  const date = new Date(iso);
  if (iso.slice(0, 10) === new Date(now).toISOString().slice(0, 10)) return utcClockText(iso);
  return `${String(date.getUTCDate())} ${MONTHS[date.getUTCMonth()] ?? ""}, ${utcClockText(iso)}`;
}

/**
 * The active run time of a record of contract 3.2.0 with its forecast and the
 * waits apart, or null for an older record and for a run that has not started.
 *
 * The active run time is the part of the run that is not in
 * `timings.idle_share`. The share is for the time of the record, so the active
 * run time and the two waits split the time up to `updated_at`: nothing says
 * what the time after it was.
 *
 * The wait for the operator is `timings.operator_wait_minutes`. Without that key
 * it is an estimate: the time that the units waited for a merge, held to the time
 * in which no agent worked. The estimate adds units that waited at the same time,
 * and it has no wait for a decision or an approval. The other waits are the rest.
 */
export function selectActiveRunTime(record: DeliveryV3Record, now: string): V3ActiveRunTime | null {
  const { plan, timings } = record;
  if (!hasRanges(plan)) return null;
  const run = selectRunTime(record, now);
  if (run.state === "not_started" || timings.run_started_at === null) return null;
  const ended = run.state === "ended";
  const since = ended ? run.runMinutes : run.elapsedMinutes;
  const measured = ended
    ? since
    : Math.min(since, minutesBetween(timings.run_started_at, record.updated_at));
  const active =
    timings.idle_share === null ? null : Math.round(measured * (1 - timings.idle_share));
  const merges = record.units.reduce((sum, unit) => sum + unit.phase_times.operator_merge, 0);
  const known = timings.operator_wait_minutes ?? null;
  const operator = Math.min(Math.round(known ?? merges), measured - (active ?? 0));
  const other = active === null ? null : measured - active - operator;

  const left = plan.forecast?.active_minutes_left;
  const low = left?.low ?? null;
  const finishAt =
    ended || low === null
      ? null
      : new Date(Date.parse(now) + Math.round(low) * MINUTE_MS).toISOString();
  return {
    activeMinutes: active,
    valueText: active === null ? NOT_KNOWN : durationText(active),
    forecastText: ended ? null : timeRangeText(inTotal(active, left)),
    confirmationText: record.phase === "wound_down" ? null : timeRangeText(planRunTimeRange(plan)),
    finishAt,
    finishText: finishAt === null ? null : utcDayClockText(finishAt, now),
    finishedText: ended ? run.finishedText : null,
    waits: {
      operatorMinutes: operator,
      operatorMeasured: known !== null,
      operatorText: `${known === null ? "about " : ""}${waitText(operator)}`,
      otherMinutes: other,
      otherText: other === null ? NOT_KNOWN : waitText(other),
      splitMinutes: measured,
      sinceStartMinutes: since,
      sinceStartText: waitText(since),
    },
  };
}
