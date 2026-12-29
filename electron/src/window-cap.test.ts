import { describe, expect, it } from "vitest";
import { admitWindow } from "./window-cap.js";
import type { WindowKey } from "./window-registry.js";

const SESSION = "0b0f3c1e-5a52-4d7e-9a43-6d1f0e7c2b11";

/** The keys of `count` open windows, of benches and of terminal sessions by turns. */
const openWindows = (count: number): WindowKey[] =>
  Array.from({ length: count }, (_, id): WindowKey =>
    id % 2 ? `facet:shop:${id}:${SESSION}` : `bench:shop:${id}`,
  );

describe("admitWindow", () => {
  it("warns for the fourth window only, and refuses each one after the eighth", () => {
    const answers = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((count) => admitWindow(openWindows(count)));
    expect(answers.map(({ status, open }) => `${open} ${status}`)).toEqual([
      "1 opened",
      "2 opened",
      "3 opened",
      "4 warned",
      "5 opened",
      "6 opened",
      "7 opened",
      "8 opened",
      "8 refused",
      "9 refused",
    ]);
    expect(answers.every(({ cap }) => cap === 8)).toBe(true);
  });

  it("does not count the main window", () => {
    expect(admitWindow(["main", ...openWindows(2)])).toMatchObject({ status: "opened", open: 3 });
    expect(admitWindow(["main", ...openWindows(7)])).toMatchObject({ status: "opened", open: 8 });
  });
});
