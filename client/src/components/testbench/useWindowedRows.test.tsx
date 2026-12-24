// #466 NFR-002: the windowing hook mounts only the rows intersecting the
// viewport, so a large list stays bounded in the DOM.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderHook } from "@testing-library/react";
import { useWindowedRows } from "./useWindowedRows";

const ROW = 40;
const OVERSCAN = 4;
const rowSize = () => ROW;

/** A scroll element of this height, which jsdom cannot lay out itself. */
function makeScroller(height: number) {
  const element = document.createElement("div");
  const measure = (name: "clientHeight" | "scrollTop", value: number) =>
    Object.defineProperty(element, name, { configurable: true, value });
  measure("clientHeight", height);
  return {
    ref: { current: element },
    setHeight: (value: number) => measure("clientHeight", value),
    scrollTo: (top: number) => {
      measure("scrollTop", top);
      fireEvent.scroll(element);
    },
  };
}

function renderRows(count: number, height = 400, size: (index: number) => number = rowSize) {
  const scroller = makeScroller(height);
  const { result, rerender } = renderHook(
    (props: { count: number }) => useWindowedRows(scroller.ref, props.count, size, OVERSCAN),
    { initialProps: { count } },
  );
  /** The first and the last row that are mounted. */
  const mounted = () => {
    const rows = result.current.virtualRows;
    return [rows[0]?.index, rows[rows.length - 1]?.index];
  };
  return { ...scroller, result, mounted, setCount: (next: number) => rerender({ count: next }) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useWindowedRows", () => {
  it("mounts the rows in view, and the overscan below them", () => {
    const { mounted, result } = renderRows(500);
    expect(mounted()).toEqual([0, 10 + OVERSCAN]);
    expect(result.current.totalSize).toBe(500 * ROW);
  });

  it("moves the window with the scroll position", () => {
    const { mounted, scrollTo, result } = renderRows(500);
    scrollTo(100 * ROW);
    expect(mounted()).toEqual([100 - OVERSCAN, 110 + OVERSCAN]);
    expect(result.current.virtualRows[0]).toEqual({
      index: 100 - OVERSCAN,
      start: (100 - OVERSCAN) * ROW,
      size: ROW,
    });
    scrollTo(490 * ROW);
    expect(mounted()).toEqual([490 - OVERSCAN, 499]);
  });

  it("finds the rows in view when their heights differ", () => {
    // A header of 100 px, then nine cases of 40 px, over and over: 460 px a group.
    const { mounted, scrollTo, result } = renderRows(500, 400, (i) => (i % 10 === 0 ? 100 : ROW));
    scrollTo(3 * 460);
    expect(mounted()).toEqual([30 - OVERSCAN, 39 + OVERSCAN]);
    expect(result.current.virtualRows[OVERSCAN]).toEqual({ index: 30, start: 1380, size: 100 });
  });

  it("mounts more rows when the viewport grows", () => {
    let resize = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(onResize: () => void) {
          resize = onResize;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { mounted, setHeight } = renderRows(500);
    setHeight(800);
    act(() => resize());
    expect(mounted()).toEqual([0, 20 + OVERSCAN]);
  });

  it("mounts a first slice before the viewport has a height", () => {
    const { mounted } = renderRows(500, 0);
    expect(mounted()).toEqual([0, 15 + OVERSCAN]);
  });

  it("keeps rows in view when a filter shortens the list below the scroll position", () => {
    const { mounted, scrollTo, setCount } = renderRows(500);
    scrollTo(100 * ROW);
    setCount(5);
    expect(mounted()).toEqual([0, 4]);
    setCount(0);
    expect(mounted()).toEqual([undefined, undefined]);
  });

  it("gives the top of a row, also after the list grew", () => {
    const { result, setCount } = renderRows(5);
    expect(result.current.offsetForIndex(3)).toBe(3 * ROW);
    setCount(500);
    expect(result.current.offsetForIndex(300)).toBe(300 * ROW);
  });
});
