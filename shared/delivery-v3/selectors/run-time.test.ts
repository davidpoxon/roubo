// The run time of a delivery of contract 3 against the run-time estimate
// (DCB-WU-003, DCB-TC-118, DCB-TC-119).
import { describe, expect, it } from "vitest";
import { type DeliveryV3Record } from "../contract";
import { localClockText, selectActiveRunTime, selectRunTime, utcClockText } from "./run-time";
import { deliveryV3Record } from "../../test/delivery.js";
import { screenView } from "../../test/delivery-v3.js";

type Timings = DeliveryV3Record["timings"];

function record(
  phase: DeliveryV3Record["phase"],
  estRunMinutes: number | null,
  timings: Partial<Timings>,
): DeliveryV3Record {
  const base = deliveryV3Record();
  return {
    ...base,
    phase,
    updated_at: "2026-12-15T12:20:00Z",
    plan: { ...base.plan, est_run_minutes: estRunMinutes },
    timings: {
      ...base.timings,
      run_started_at: "2026-12-15T08:40:00Z",
      run_ended_at: null,
      est_remaining_run_minutes: null,
      ...timings,
    },
  };
}

const AT_12_20 = "2026-12-15T12:20:00Z";
const AT_12_30 = "2026-12-15T12:30:00Z";

describe("DCB-TC-118: the run time against the run-time estimate while the delivery runs", () => {
  it("test_dcb_tc_118_shows_3_h_40_min_of_9_h_30_min_a_finish_at_18_30_and_20_min_behind", () => {
    const run = selectRunTime(record("running", 570, { est_remaining_run_minutes: 370 }), AT_12_20);
    expect(run.state).toBe("running");
    if (run.state !== "running") return;
    expect(run.text).toBe("3 h 40 min of 9 h 30 min");
    expect(run.finishAt).toBe("2026-12-15T18:30:00.000Z");
    expect(run.finishText).toBe("18:30 UTC");
    expect(run.behindMinutes).toBe(20);
    expect(run.estimateText).toBe("20 min behind the estimate");
    // The same facts as the rail shows them: the run time, the estimate
    // beside it with its share, and the finish with how far the run is behind.
    expect(run.valueText).toBe("3 h 40 min");
    expect(run.ofEstimateText).toBe("of 9 h 30 min run time");
    expect(run.share).toBeCloseTo(220 / 570);
    expect(run.behindText).toBe("20 min behind");
  });

  it("test_dcb_tc_118_the_run_time_runs_on_while_the_delivery_is_paused", () => {
    const run = selectRunTime(record("paused", 570, { est_remaining_run_minutes: 370 }), AT_12_30);
    expect(run.state).toBe("running");
    if (run.state !== "running") return;
    expect(run.elapsedMinutes).toBe(230);
    expect(run.text).toBe("3 h 50 min of 9 h 30 min");
  });

  it("test_dcb_tc_118_with_290_min_left_shows_a_finish_at_17_20_and_the_run_ahead_of_the_estimate", () => {
    // The time of the server stays at 12:30 from step 2. The run time 3 h 50
    // min and the 290 min left add up to 8 h 40 min, 50 min under the
    // estimate of 9 h 30 min (the case text says 20 min: see the finding of
    // the unit).
    const run = selectRunTime(record("running", 570, { est_remaining_run_minutes: 290 }), AT_12_30);
    expect(run.state).toBe("running");
    if (run.state !== "running") return;
    expect(run.finishText).toBe("17:20 UTC");
    expect(run.behindMinutes).toBe(-50);
    expect(run.estimateText).toBe("50 min ahead of the estimate");
    expect(run.behindText).toBe("50 min ahead");
  });

  it("is on the estimate when the run time and the time left add up to it", () => {
    const run = selectRunTime(record("running", 570, { est_remaining_run_minutes: 350 }), AT_12_20);
    expect(run.state === "running" && run.estimateText).toBe("on the estimate");
  });

  it("writes the time of day in UTC", () => {
    expect(utcClockText("2026-12-15T20:30:00+02:00")).toBe("18:30 UTC");
  });

  it("writes the time of day in the local zone with no zone", () => {
    // Built from local calendar parts, so the case holds in any time zone.
    const local = new Date(2026, 11, 15, 9, 5);
    expect(localClockText(local.toISOString())).toBe("09:05");
  });
});

describe("DCB-TC-119: the run time with no estimate and after the end", () => {
  it("test_dcb_tc_119_with_no_estimate_shows_the_run_time_says_so_and_shows_no_finish", () => {
    const run = selectRunTime(
      record("running", null, { est_remaining_run_minutes: null }),
      AT_12_20,
    );
    expect(run.state).toBe("running");
    if (run.state !== "running") return;
    expect(run.text).toBe("3 h 40 min");
    expect(run.estimateText).toBe("the plan has no run-time estimate");
    expect(run.finishAt).toBeNull();
    expect(run.finishText).toBeNull();
    // With no estimate the rail has no share to show and no word on behind.
    expect(run).toMatchObject({
      valueText: "3 h 40 min",
      ofEstimateText: "run time",
      share: null,
      behindText: null,
    });
  });

  it("test_dcb_tc_119_after_completion_shows_10_h_of_9_h_30_min_and_30_min_over", () => {
    const complete = record("complete", 570, { run_ended_at: "2026-12-15T18:40:00Z" });
    const run = selectRunTime(complete, "2026-12-15T19:00:00Z");
    expect(run).toMatchObject({
      state: "ended",
      runMinutes: 600,
      text: "10 h of 9 h 30 min",
      overMinutes: 30,
      estimateText: "30 min over the estimate",
      // The time of the end, and the same beside it.
      finishedText: "18:40 UTC",
      overText: "30 min over",
      // The share stops at the whole estimate.
      valueText: "10 h",
      ofEstimateText: "of 9 h 30 min run time",
      share: 1,
    });
    // The run time does not change when the time of the server moves on.
    expect(selectRunTime(complete, "2026-12-16T09:00:00Z")).toEqual(run);
  });

  it("test_dcb_tc_119_after_a_wind_down_shows_the_run_time_only", () => {
    const run = selectRunTime(
      record("wound_down", 570, { run_ended_at: "2026-12-15T18:40:00Z" }),
      "2026-12-15T19:00:00Z",
    );
    expect(run).toMatchObject({
      state: "ended",
      text: "10 h",
      overMinutes: null,
      estimateText: null,
      estimateMinutes: null,
      valueText: "10 h",
      ofEstimateText: "run time",
      share: null,
      finishedText: null,
      overText: null,
    });
  });

  it("says by how much a complete run was under the estimate", () => {
    const run = selectRunTime(
      record("complete", 570, { run_ended_at: "2026-12-15T17:40:00Z" }),
      AT_12_20,
    );
    expect(run.state === "ended" && run.estimateText).toBe("30 min under the estimate");
    expect(run.state === "ended" && run.overText).toBe("30 min under");
  });

  it("ends a complete run with no end time at the time of its record", () => {
    const run = selectRunTime(record("complete", 570, {}), "2026-12-16T09:00:00Z");
    expect(run).toMatchObject({ state: "ended", runMinutes: 220, finishedText: null });
  });

  it("rounds to whole minutes before it says behind, ahead, over or under", () => {
    // 220 min run plus 349.6 or 350.4 min left, against an estimate of 570.
    for (const left of [349.6, 350.4]) {
      const run = selectRunTime(
        record("running", 570, { est_remaining_run_minutes: left }),
        AT_12_20,
      );
      expect(run).toMatchObject({
        behindMinutes: 0,
        estimateText: "on the estimate",
        behindText: "on the estimate",
      });
    }
    const late = selectRunTime(
      record("running", 570, { est_remaining_run_minutes: 351 }),
      AT_12_20,
    );
    expect(late.state === "running" && late.estimateText).toBe("1 min behind the estimate");
    // A complete run of 600 min against an estimate of 599.6 min.
    const ended = selectRunTime(
      record("complete", 599.6, { run_ended_at: "2026-12-15T18:40:00Z" }),
      AT_12_20,
    );
    expect(ended).toMatchObject({ overMinutes: 0, estimateText: "on the estimate" });
  });

  it("names a run that has not started", () => {
    expect(selectRunTime(record("planning", 570, { run_started_at: null }), AT_12_20)).toEqual({
      state: "not_started",
      text: "The run has not started",
    });
  });
});

describe("the active run time of contract 3.2.0", () => {
  const NOW = "2026-12-15T12:00:00Z";
  const running = () => screenView("run-time").record;

  it("splits the time since the start in the active run time, the wait for you and the rest", () => {
    const run = selectActiveRunTime(running(), NOW);
    expect(run).toMatchObject({
      valueText: "1 h 50 min",
      forecastText: "2 h 45 min to 4 h 40 min",
      confirmationText: "2 h 10 min to 6 h",
      finishText: "12:55 UTC",
      waits: { operatorText: "1 h 12 min", otherText: "18 min", sinceStartText: "3 h 20 min" },
    });
  });

  it("splits the time up to the last record, and counts no later time as a wait", () => {
    const run = selectActiveRunTime(running(), "2026-12-15T13:00:00Z");
    expect(run?.valueText).toBe("1 h 50 min");
    expect(run?.waits).toMatchObject({
      otherMinutes: 18,
      splitMinutes: 200,
      sinceStartMinutes: 260,
    });
  });

  it("estimates the wait from the merges when the record has none, within the time with no agent", () => {
    const base = running();
    const timings = { ...base.timings, operator_wait_minutes: undefined };
    const waited = (minutes: number) => ({
      ...base,
      timings,
      units: base.units.map((unit, index) => ({
        ...unit,
        phase_times: { ...unit.phase_times, operator_merge: index < 3 ? minutes : 0 },
      })),
    });
    expect(selectActiveRunTime(waited(10), NOW)?.waits).toMatchObject({
      operatorMeasured: false,
      operatorText: "about 30 min",
      otherMinutes: 60,
    });
    expect(selectActiveRunTime(waited(60), NOW)?.waits).toMatchObject({
      operatorText: "about 1 h 30 min",
      otherMinutes: 0,
    });
  });

  it("names the day of an earliest finish that is not today", () => {
    expect(selectActiveRunTime(running(), "2026-12-15T23:30:00Z")?.finishText).toBe(
      "16 Dec, 00:25 UTC",
    );
  });

  it("shows not known before the first forecast and the first idle share", () => {
    const base = running();
    const early = {
      ...base,
      plan: { ...base.plan, forecast: null },
      timings: { ...base.timings, idle_share: null },
    };
    expect(selectActiveRunTime(early, NOW)).toMatchObject({
      valueText: "not known",
      forecastText: "not known",
      finishText: null,
      waits: { otherText: "not known", sinceStartText: "3 h 20 min" },
    });
  });

  it("has no forecast and no finish to come after the end, and no range after a wind-down", () => {
    const complete = screenView("complete").record;
    const later = "2026-12-16T09:00:00Z";
    expect(selectActiveRunTime(complete, later)).toMatchObject({
      valueText: "6 h 8 min",
      forecastText: null,
      confirmationText: "2 h 10 min to 6 h",
      finishText: null,
      finishedText: "09:40 UTC",
      waits: { operatorText: "9 h", sinceStartText: "16 h" },
    });
    expect(
      selectActiveRunTime({ ...complete, phase: "wound_down" }, later)?.confirmationText,
    ).toBeNull();
  });
});
