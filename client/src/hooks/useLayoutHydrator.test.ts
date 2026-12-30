import { describe, expect, it } from "vitest";
import { readSplitTree } from "./useLayoutHydrator";

const pane = (sessionId: string) => ({ type: "pane", sessionId });
const split = (sizes: unknown[], children: unknown[], dir = "row") => ({
  type: "split",
  dir,
  sizes,
  children,
});

describe("readSplitTree", () => {
  it("gives a saved tree back, also when the sum of its sizes is not exactly 1", () => {
    const right = split([1 / 3, 1 / 3, 1 / 3], [pane("b"), pane("c"), pane("d")], "column");
    const tree = { version: 1, root: split([0.7, 0.2 + 0.1], [pane("a"), right]) };
    expect(readSplitTree(JSON.parse(JSON.stringify(tree)))).toEqual(tree);
  });

  const root = split([0.5, 0.5], [pane("a"), pane("b")]);
  it.each([
    ["nothing", undefined],
    ["a list", [root]],
    ["an unknown version", { version: 2, root }],
    ["no root", { version: 1 }],
    ["an unknown node", { version: 1, root: { type: "tabs", sessionId: "a" } }],
    ["a pane with no session", { version: 1, root: { type: "pane" } }],
    ["an unknown direction", { version: 1, root: { ...root, dir: "diagonal" } }],
    ["a split with one child", { version: 1, root: split([1], [pane("a")]) }],
    ["fewer sizes than children", { version: 1, root: { ...root, sizes: [1] } }],
    ["a size that is not a number", { version: 1, root: { ...root, sizes: ["0.5", 0.5] } }],
    ["a size under zero", { version: 1, root: { ...root, sizes: [-0.5, 1.5] } }],
    ["sizes that do not fill the split", { version: 1, root: { ...root, sizes: [0.5, 0.2] } }],
    ["a bad node below a good one", { version: 1, root: split([0.5, 0.5], [root, {}]) }],
    ["two panes of one session", { version: 1, root: split([0.5, 0.5], [pane("a"), pane("a")]) }],
  ])("refuses %s", (_name, saved) => {
    expect(readSplitTree(saved)).toBeNull();
  });
});
