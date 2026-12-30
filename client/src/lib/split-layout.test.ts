import { describe, expect, it } from "vitest";
import {
  hasPane,
  keepPanes,
  moveSeparator,
  paneSessions,
  placeSplit,
  replacePane,
  resizeShown,
  splitPane,
  type SplitDirection,
  type SplitNode,
} from "./split-layout";

const pane = (sessionId: string): SplitNode => ({ type: "pane", sessionId });
const split = (dir: SplitDirection, sizes: number[], ...children: SplitNode[]): SplitNode => ({
  type: "split",
  dir,
  sizes,
  children,
});

/** `a` on the left, and `b` above `c` on the right. */
const THREE = split(
  "row",
  [0.4, 0.6],
  pane("a"),
  split("column", [0.3, 0.7], pane("b"), pane("c")),
);

describe("splitPane", () => {
  it.each([
    ["left", "row", ["new", "a"]],
    ["right", "row", ["a", "new"]],
    ["up", "column", ["new", "a"]],
    ["down", "column", ["a", "new"]],
  ] as const)("puts the new pane %s of the pane", (side, dir, [first, second]) => {
    expect(splitPane(pane("a"), "a", side, "new")).toEqual(
      split(dir, [0.5, 0.5], pane(first), pane(second)),
    );
  });

  it("nests a split of the other direction", () => {
    expect(splitPane(split("row", [0.4, 0.6], pane("a"), pane("b")), "b", "down", "new")).toEqual(
      split("row", [0.4, 0.6], pane("a"), split("column", [0.5, 0.5], pane("b"), pane("new"))),
    );
  });

  it("adds a pane to a split of the same direction, which takes no space from the others", () => {
    const row = split("row", [0.4, 0.6], pane("a"), pane("b"));
    expect(splitPane(row, "a", "left", "new")).toEqual(
      split("row", [0.2, 0.2, 0.6], pane("new"), pane("a"), pane("b")),
    );
    expect(splitPane(row, "a", "right", "new")).toEqual(
      split("row", [0.2, 0.2, 0.6], pane("a"), pane("new"), pane("b")),
    );
  });

  it("nests when half of the pane is under the minimum size of the split", () => {
    expect(splitPane(split("row", [0.15, 0.85], pane("a"), pane("b")), "a", "right", "c")).toEqual(
      split("row", [0.15, 0.85], split("row", [0.5, 0.5], pane("a"), pane("c")), pane("b")),
    );
  });
});

describe("keepPanes", () => {
  it("gives the space of a pane that goes to the rest of its split", () => {
    const columns = split("row", [0.5, 0.2, 0.3], pane("a"), pane("b"), pane("c"));
    expect(keepPanes(columns, (id) => id !== "a")).toEqual(
      split("row", [0.4, 0.6], pane("b"), pane("c")),
    );
  });

  it("replaces a split that has one child left with that child", () => {
    expect(keepPanes(THREE, (id) => id !== "b")).toEqual(
      split("row", [0.4, 0.6], pane("a"), pane("c")),
    );
    expect(keepPanes(THREE, (id) => id === "c")).toEqual(pane("c"));
  });

  it("returns null with no pane left, and the same tree with nothing to remove", () => {
    expect(keepPanes(THREE, () => false)).toBeNull();
    expect(keepPanes(THREE, () => true)).toBe(THREE);
  });
});

describe("moveSeparator", () => {
  it("moves space between the two children beside the separator, at any depth", () => {
    expect(moveSeparator(THREE, [1], 0, 0.5)).toEqual(
      split("row", [0.4, 0.6], pane("a"), split("column", [0.5, 0.5], pane("b"), pane("c"))),
    );
    const columns = split("row", [0.25, 0.25, 0.5], pane("a"), pane("b"), pane("c"));
    expect(moveSeparator(columns, [], 1, 0.5)).toEqual(
      split("row", [0.25, 0.5, 0.25], pane("a"), pane("b"), pane("c")),
    );
  });

  it("keeps the minimum size on both sides (compare MBI-TC-027)", () => {
    const sizes = (size: number) => {
      const row = moveSeparator(split("row", [0.4, 0.6], pane("a"), pane("b")), [], 0, size);
      return row.type === "split" ? row.sizes : [];
    };
    expect(sizes(-3)).toEqual([0.1, 0.9]);
    expect(sizes(3)[1]).toBeCloseTo(0.1);
  });
});

describe("resizeShown", () => {
  /** Move the first separator of the panes of `node` that are in `shown`, and keep the rest. */
  const resize = (node: SplitNode, shown: string, size: number) => {
    const kept = keepPanes(node, (id) => shown.includes(id));
    return kept && resizeShown(node, moveSeparator(kept, [], 0, size));
  };

  it("keeps the place and the share of a pane that is not shown", () => {
    const row = split("row", [0.5, 0.125, 0.375], pane("a"), pane("b"), pane("c"));
    expect(resize(row, "bc", 0.5)).toEqual(
      split("row", [0.5, 0.25, 0.25], pane("a"), pane("b"), pane("c")),
    );
  });

  it("finds a split that shows alone below its parent", () => {
    expect(resize(THREE, "bc", 0.5)).toEqual(
      split("row", [0.4, 0.6], pane("a"), split("column", [0.5, 0.5], pane("b"), pane("c"))),
    );
  });

  it("changes nothing for the panes of another tree", () => {
    const other = split("row", [0.2, 0.8], pane("x"), pane("y"));
    expect(resizeShown(THREE, other)).toBe(THREE);
  });
});

describe("placeSplit", () => {
  it("places the panes and the separators of a nested split from the left and the top", () => {
    const right = { left: 0.4, top: 0, width: 0.6, height: 1 };
    expect(placeSplit(THREE)).toEqual([
      { type: "pane", sessionId: "a", rect: { left: 0, top: 0, width: 0.4, height: 1 } },
      expect.objectContaining({
        type: "separator",
        dir: "row",
        path: [],
        index: 0,
        size: 0.4,
        min: 0.1,
        max: 0.9,
        rect: { left: 0.4, top: 0, width: 0, height: 1 },
      }),
      { type: "pane", sessionId: "b", rect: { ...right, height: 0.3 } },
      expect.objectContaining({
        type: "separator",
        dir: "column",
        path: [1],
        index: 0,
        size: 0.3,
        splitRect: right,
        rect: { ...right, top: 0.3, height: 0 },
      }),
      { type: "pane", sessionId: "c", rect: { ...right, top: 0.3, height: 0.7 } },
    ]);
  });
});

it("finds, lists and replaces the panes of a nested split", () => {
  expect(hasPane(THREE, "c")).toBe(true);
  expect(hasPane(THREE, "d")).toBe(false);
  expect(paneSessions(replacePane(THREE, "b", "d"))).toEqual(["a", "d", "c"]);
});
