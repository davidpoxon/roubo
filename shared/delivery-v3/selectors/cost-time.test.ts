// The cost and the time split of a delivery of contract 3 (DCB-WU-003,
// DCB-TC-017, DCB-TC-018).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Record } from "../contract";
import {
  V3_TIME_PARTS,
  durationText,
  percentText,
  selectCost,
  selectTimeSplit,
  selectUnitTimes,
  usdText,
} from "./cost-time";

// The item at `index`, which the test knows is there.
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const here = path.dirname(fileURLToPath(import.meta.url));

function running(): DeliveryV3Record {
  const raw: unknown = JSON.parse(
    fs.readFileSync(path.join(here, "../fixtures/delivery-record.running.valid.json"), "utf8"),
  );
  const read = parseDeliveryV3Record(raw);
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

function withCost(spent: number, budget: number): DeliveryV3Record {
  const record = running();
  return { ...record, cost: { ...record.cost, spent_usd: spent, soft_budget_usd: budget } };
}

// A record whose units have these phase times, in minutes.
function withPhaseTimes(
  times: Array<DeliveryV3Record["units"][number]["phase_times"]>,
): DeliveryV3Record {
  const record = running();
  return {
    ...record,
    units: record.units.map((unit, index) => ({
      ...unit,
      phase_times: times[index] ?? {
        agent: 0,
        checks: 0,
        operator_merge: 0,
        kernel: 0,
        other_wait: 0,
      },
    })),
  };
}

describe("usdText and durationText", () => {
  it("writes an amount with its cents, and a whole amount with none", () => {
    expect(usdText(21.4)).toBe("USD 21.40");
    expect(usdText(60)).toBe("USD 60");
    expect(usdText(0.005)).toBe("USD 0.01");
    expect(usdText(0)).toBe("USD 0");
    expect(usdText(1, { cents: true })).toBe("USD 1.00");
  });

  it("writes minutes in hours and minutes", () => {
    expect(durationText(220)).toBe("3 h 40 min");
    expect(durationText(570)).toBe("9 h 30 min");
    expect(durationText(600)).toBe("10 h");
    expect(durationText(20)).toBe("20 min");
    expect(durationText(-20)).toBe("20 min");
    expect(durationText(0)).toBe("0 min");
    expect(percentText(0.2)).toBe("20%");
  });
});

describe("DCB-TC-017: the cost against the soft budget and the time split", () => {
  it("test_dcb_tc_017_shows_usd_21_40_of_the_soft_budget_of_usd_60", () => {
    const cost = selectCost(withCost(21.4, 60));
    expect(cost.text).toBe("USD 21.40 of USD 60");
    expect(cost.spentText).toBe("USD 21.40");
    expect(cost.ofBudgetText).toBe("of 60 soft budget");
    expect(cost.budgetUsd).toBe(60);
    expect(cost.overText).toBeNull();
    expect(cost.share).toBeCloseTo(21.4 / 60);
  });

  it("test_dcb_tc_017_the_time_split_adds_up_to_the_total_of_phase_times", () => {
    const record = withPhaseTimes([
      { agent: 30, checks: 10, operator_merge: 5, kernel: 2, other_wait: 3 },
      { agent: 25, checks: 8, operator_merge: 0, kernel: 1, other_wait: 0 },
      { agent: 40, checks: 0, operator_merge: 12, kernel: 3, other_wait: 7 },
    ]);
    const split = selectTimeSplit(record);
    expect(split.parts).toEqual({
      agent: 95,
      checks: 18,
      operator_merge: 17,
      kernel: 6,
      other_wait: 10,
    });
    expect(split.totalMinutes).toBe(146);
    expect(V3_TIME_PARTS.reduce((sum, part) => sum + split.parts[part], 0)).toBe(
      split.totalMinutes,
    );
    // The timings of the record.
    expect(split.idleShare).toBe(0.2);
    expect(split.medianMinutesToMerged).toBe(34);
  });

  it("test_dcb_tc_017_the_time_of_each_unit_adds_up_to_the_time_split", () => {
    const record = withPhaseTimes([
      { agent: 30, checks: 10, operator_merge: 5, kernel: 2, other_wait: 3 },
      { agent: 25, checks: 8, operator_merge: 0, kernel: 1, other_wait: 0 },
    ]);
    const rows = selectUnitTimes(record);
    expect(rows.map((row) => row.unit)).toEqual(record.plan.units.map((unit) => unit.id));
    expect(rows[0]).toMatchObject({ title: "Read the record", totalMinutes: 50, costUsd: 2.1 });
    expect(rows.reduce((sum, row) => sum + row.totalMinutes, 0)).toBe(
      selectTimeSplit(record).totalMinutes,
    );
  });

  it("lists a unit that the plan does not name after the units of the plan, and a unit with no entry as not started", () => {
    const record = running();
    const extra = { ...at(record.units, 0), id: "WU-099", cost_usd: 1 };
    const rows = selectUnitTimes({
      ...record,
      units: [...record.units.filter((unit) => unit.id !== "WU-006"), extra],
    });
    expect(rows.at(-1)).toMatchObject({ unit: "WU-099", title: null, costUsd: 1 });
    expect(rows.find((row) => row.unit === "WU-006")).toMatchObject({
      status: null,
      totalMinutes: 0,
      costUsd: 0,
    });
  });
});

describe("DCB-TC-018: the cost with no soft budget and with a passed one", () => {
  it("test_dcb_tc_018_with_no_soft_budget_shows_the_cost_and_no_budget", () => {
    const cost = selectCost(withCost(21.4, 0));
    expect(cost.text).toBe("USD 21.40");
    expect(cost.budgetUsd).toBeNull();
    expect(cost.share).toBeNull();
    expect(cost.ofBudgetText).toBe("no soft budget");
    expect(cost.overText).toBeNull();
  });

  it("test_dcb_tc_018_with_a_passed_budget_says_by_how_much_with_text", () => {
    const cost = selectCost(withCost(64.6, 60));
    expect(cost.text).toBe("USD 64.60 of USD 60");
    expect(cost.overUsd).toBeCloseTo(4.6);
    expect(cost.overText).toBe("USD 4.60 above the soft budget");
  });

  it("a cost at the budget is not above it", () => {
    expect(selectCost(withCost(60, 60)).overText).toBeNull();
  });

  it("a cost less than a cent above the budget is not above it", () => {
    expect(selectCost(withCost(60.004, 60))).toMatchObject({ overUsd: null, overText: null });
    expect(selectCost(withCost(60.006, 60)).overText).toBe("USD 0.01 above the soft budget");
  });
});
