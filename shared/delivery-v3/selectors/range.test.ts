// The words of a rough range (DCP-WU-002).
import { describe, expect, it } from "vitest";
import { timeRangeText, usdRangeText, waitText } from "./range";

const range = (low: number | null, high: number | null) => ({ low, mid: null, high });

describe("usdRangeText", () => {
  it.each([
    [3, 9, "USD 3 to 9"],
    [3.4, 8.7, "USD 3 to 9"],
    [0.2, 0.6, "USD 0.20 to 0.60"],
    [0, 5, "USD 0 to 5"],
    [1.2, 1.3, "USD 1.20 to 1.30"],
    [4, 4, "USD 4"],
  ])("writes a cost from %s to %s as %s", (low, high, text) => {
    expect(usdRangeText(range(low, high))).toBe(text);
  });

  it("shows the one value of an older record, and no zero for a value that is not known", () => {
    expect(usdRangeText({ mid: 2.5 })).toBe("USD 2.50");
    expect(usdRangeText(range(null, null))).toBe("not known");
    expect(usdRangeText(null)).toBe("not known");
  });
});

describe("timeRangeText", () => {
  it.each([
    [25, 70, "25 to 70 min"],
    [40, 110, "40 to 110 min"],
    [210, 590, "3 h 30 min to 9 h 50 min"],
    [130, 360, "2 h 10 min to 6 h"],
    [30, 30, "30 min"],
  ])("writes a time from %s to %s minutes as %s", (low, high, text) => {
    expect(timeRangeText(range(low, high))).toBe(text);
  });

  it("writes a wait from one day on in days and hours", () => {
    expect(timeRangeText(range(180, 3120), waitText)).toBe("3 h to 2 d 4 h");
    expect(waitText(2880)).toBe("2 d");
  });
});
