/** `row` puts the children side by side, `column` puts them one above the other. */
export type SplitDirection = "row" | "column";

export type SplitNode =
  | { type: "pane"; sessionId: string }
  /** `sizes` has the share of each child, and adds up to 1. */
  | { type: "split"; dir: SplitDirection; sizes: number[]; children: SplitNode[] };

/** The panes of the terminal area of one bench. */
export interface SplitTree {
  version: 1;
  root: SplitNode;
}

/** The side of a pane on which a split puts the new pane. */
export type SplitSide = "left" | "right" | "up" | "down";

/** A separator does not make a pane smaller than this share of its split. */
export const MIN_PANE_SIZE = 0.1;

/** A place in the area of the layout, as shares of its width and its height. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PanePlace {
  type: "pane";
  sessionId: string;
  rect: Rect;
}

export interface SeparatorPlace {
  type: "separator";
  /** The child index at each level from the root down to the split. */
  path: number[];
  /** The separator is between this child of the split and the next one. */
  index: number;
  dir: SplitDirection;
  /** The size of the child before the separator, and the limits that it can have. */
  size: number;
  min: number;
  max: number;
  /** The area of the whole split. */
  splitRect: Rect;
  /** The line itself: it has no width in a `row`, and no height in a `column`. */
  rect: Rect;
}

export function hasPane(node: SplitNode, sessionId: string): boolean {
  return node.type === "pane"
    ? node.sessionId === sessionId
    : node.children.some((child) => hasPane(child, sessionId));
}

/** The sessions of the panes, from the left and the top. */
export function paneSessions(node: SplitNode): string[] {
  return node.type === "pane" ? [node.sessionId] : node.children.flatMap(paneSessions);
}

/**
 * Put a pane for `newSessionId` beside the pane of `sessionId`, which gives it half of its
 * space. A split of the same direction takes the new pane as one more child, unless the
 * halves would be under the minimum size there. In each other case the split nests.
 */
export function splitPane(
  node: SplitNode,
  sessionId: string,
  side: SplitSide,
  newSessionId: string,
): SplitNode {
  const dir = side === "left" || side === "right" ? "row" : "column";
  const before = side === "left" || side === "up";
  const added: SplitNode = { type: "pane", sessionId: newSessionId };

  if (node.type === "pane") {
    if (node.sessionId !== sessionId) return node;
    return {
      type: "split",
      dir,
      sizes: [0.5, 0.5],
      children: before ? [added, node] : [node, added],
    };
  }
  const at = node.children.findIndex(
    (child) => child.type === "pane" && child.sessionId === sessionId,
  );
  const half = node.sizes[at] / 2;
  if (at === -1 || node.dir !== dir || half < MIN_PANE_SIZE) {
    return {
      ...node,
      children: node.children.map((child) => splitPane(child, sessionId, side, newSessionId)),
    };
  }
  return {
    ...node,
    sizes: node.sizes.flatMap((size, i) => (i === at ? [half, half] : [size])),
    children: node.children.flatMap((child, i) => {
      if (i !== at) return [child];
      return before ? [added, child] : [child, added];
    }),
  };
}

/**
 * The tree with only the panes whose session `keep` accepts, or null when none is left. The
 * other children of a split take the space of a pane that goes, and a split with one child
 * becomes that child. With nothing to remove, it returns `node` itself.
 */
export function keepPanes(node: SplitNode, keep: (sessionId: string) => boolean): SplitNode | null {
  if (node.type === "pane") return keep(node.sessionId) ? node : null;
  const kept = node.children.flatMap((child, i) => {
    const next = keepPanes(child, keep);
    return next ? [{ child: next, size: node.sizes[i], same: next === child }] : [];
  });
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0].child;
  if (kept.length === node.children.length && kept.every(({ same }) => same)) return node;
  const total = kept.reduce((sum, { size }) => sum + size, 0);
  return {
    ...node,
    sizes: kept.map(({ size }) => size / total),
    children: kept.map(({ child }) => child),
  };
}

/**
 * The tree `node` with the sizes of `shown`, which is `node` with only some of its panes, as
 * `keepPanes` gives it. The other panes keep their place and their share. When `shown` does
 * not come from this tree, it returns `node` as it is.
 */
export function resizeShown(node: SplitNode, shown: SplitNode): SplitNode {
  if (node.type === "pane") return node;
  const panes = new Set(paneSessions(shown));
  const at = node.children.flatMap((child, i) =>
    paneSessions(child).some((sessionId) => panes.has(sessionId)) ? [i] : [],
  );
  if (at.length === 1) {
    return {
      ...node,
      children: node.children.map((child, i) => (i === at[0] ? resizeShown(child, shown) : child)),
    };
  }
  if (shown.type === "pane" || shown.dir !== node.dir || shown.children.length !== at.length) {
    return node;
  }
  const total = at.reduce((sum, i) => sum + node.sizes[i], 0);
  return {
    ...node,
    sizes: node.sizes.map((size, i) =>
      at.includes(i) ? shown.sizes[at.indexOf(i)] * total : size,
    ),
    children: node.children.map((child, i) =>
      at.includes(i) ? resizeShown(child, shown.children[at.indexOf(i)]) : child,
    ),
  };
}

/** Give the pane of `sessionId` to another session. */
export function replacePane(node: SplitNode, sessionId: string, newSessionId: string): SplitNode {
  if (node.type === "split") {
    return {
      ...node,
      children: node.children.map((child) => replacePane(child, sessionId, newSessionId)),
    };
  }
  return node.sessionId === sessionId ? { type: "pane", sessionId: newSessionId } : node;
}

/**
 * The limits of the child before the separator `index`. The two children beside a separator
 * share their space, and the others keep theirs.
 */
function sizeLimits(sizes: number[], index: number): { min: number; max: number } {
  const both = sizes[index] + sizes[index + 1];
  const min = Math.min(MIN_PANE_SIZE, both / 2);
  return { min, max: both - min };
}

/** Move the separator `index` of the split at `path`, so that the child before it has `size`. */
export function moveSeparator(
  node: SplitNode,
  path: number[],
  index: number,
  size: number,
): SplitNode {
  if (node.type === "pane") return node;
  if (path.length > 0) {
    const [at, ...rest] = path;
    return {
      ...node,
      children: node.children.map((child, i) =>
        i === at ? moveSeparator(child, rest, index, size) : child,
      ),
    };
  }
  const { min, max } = sizeLimits(node.sizes, index);
  const next = Math.min(Math.max(size, min), max);
  const both = node.sizes[index] + node.sizes[index + 1];
  return {
    ...node,
    sizes: node.sizes.map((old, i) => (i === index ? next : i === index + 1 ? both - next : old)),
  };
}

/** Where each pane and each separator goes, from the left and the top. */
export function placeSplit(
  node: SplitNode,
  rect: Rect = { left: 0, top: 0, width: 1, height: 1 },
  path: number[] = [],
): Array<PanePlace | SeparatorPlace> {
  if (node.type === "pane") return [{ type: "pane", sessionId: node.sessionId, rect }];
  let start = 0;
  return node.children.flatMap((child, index) => {
    const size = node.sizes[index];
    const childRect =
      node.dir === "row"
        ? { ...rect, left: rect.left + start * rect.width, width: size * rect.width }
        : { ...rect, top: rect.top + start * rect.height, height: size * rect.height };
    start += size;
    const places = placeSplit(child, childRect, [...path, index]);
    if (index === node.children.length - 1) return places;
    const line =
      node.dir === "row"
        ? { ...rect, left: rect.left + start * rect.width, width: 0 }
        : { ...rect, top: rect.top + start * rect.height, height: 0 };
    return [
      ...places,
      {
        type: "separator" as const,
        path,
        index,
        dir: node.dir,
        size,
        ...sizeLimits(node.sizes, index),
        splitRect: rect,
        rect: line,
      },
    ];
  });
}
