import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  READABLE_ZOOM,
  clampPan,
  clampScroll,
  fitView,
  initialView,
  revealBox,
  sameView,
  zoomAt,
  type GraphBounds,
  type GraphView,
} from "./graph-viewport";

const viewport = { width: 800, height: 600 };

function toScreen(view: GraphView, point: { x: number; y: number }) {
  return { x: point.x * view.k + view.x, y: point.y * view.k + view.y };
}

describe("graph viewport", () => {
  it("fits a small graph at 100%, centred", () => {
    const bounds: GraphBounds = { x: -100, y: 50, width: 200, height: 100 };
    const view = fitView(bounds, viewport);
    expect(view.k).toBe(1);
    expect(toScreen(view, { x: 0, y: 100 })).toEqual({ x: 400, y: 300 });
  });

  it("fits a large graph by its tighter axis, centred, and never below the least zoom", () => {
    expect(fitView({ x: 0, y: 0, width: 1536, height: 100 }, viewport).k).toBeCloseTo(0.5);
    const tall = fitView({ x: 100, y: -50, width: 200, height: 1136 }, viewport);
    expect(tall.k).toBeCloseTo(0.5);
    expect(toScreen(tall, { x: 200, y: 518 }).x).toBeCloseTo(400);
    expect(toScreen(tall, { x: 200, y: 518 }).y).toBeCloseTo(300);
    expect(fitView({ x: 0, y: 0, width: 100_000, height: 100 }, viewport).k).toBe(MIN_ZOOM);
  });

  it("opens on the focus at the readable zoom when a fit is too small to read", () => {
    const bounds: GraphBounds = { x: 0, y: 0, width: 4000, height: 3000 };
    const view = initialView(bounds, viewport, { x: 2000, y: 1000 });
    expect(view.k).toBe(READABLE_ZOOM);
    expect(toScreen(view, { x: 2000, y: 1000 })).toEqual({ x: 400, y: 300 });
    // Without a focus, the middle of the graph.
    const middle = initialView(bounds, viewport, null);
    expect(toScreen(middle, { x: 2000, y: 1500 })).toEqual({ x: 400, y: 300 });
  });

  it("zooms about a point, which stays where it is, within the zoom range", () => {
    const view = { k: 0.5, x: 10, y: 20 };
    const point = { x: 300, y: 200 };
    const zoomed = zoomAt(view, 1.5, point);
    expect(zoomed.k).toBe(0.75);
    const graphPoint = { x: (point.x - view.x) / view.k, y: (point.y - view.y) / view.k };
    expect(toScreen(zoomed, graphPoint).x).toBeCloseTo(300);
    expect(toScreen(zoomed, graphPoint).y).toBeCloseTo(200);
    expect(zoomAt(view, 100, point).k).toBe(MAX_ZOOM);
    expect(zoomAt(view, 0.001, point).k).toBe(MIN_ZOOM);
  });

  it("keeps some of the graph in view however far a drag pans", () => {
    // On the screen the graph is 500 by 50, so a pan leaves 64 px of its width
    // and half of its height.
    const bounds: GraphBounds = { x: 100, y: 100, width: 1000, height: 100 };
    const pannedTo = (offset: number) =>
      toScreen(clampPan({ k: 0.5, x: offset, y: offset }, bounds, viewport), bounds);
    expect(pannedTo(700)).toEqual({ x: 800 - 64, y: 600 - 25 });
    expect(pannedTo(-5000)).toEqual({ x: 64 - 500, y: 25 - 50 });
    expect(pannedTo(200)).toEqual({ x: 250, y: 250 });
  });

  it("scrolls by the wheel only where the graph is larger than the viewport, up to its edge", () => {
    const wide: GraphBounds = { x: 0, y: 0, width: 2000, height: 200 };
    const view = fitView({ x: 0, y: 0, width: 600, height: 200 }, viewport);
    const at = { ...view, k: 1 };
    // Down: the graph fits vertically, so the view does not move.
    expect(clampScroll({ ...at, y: at.y - 50 }, at, wide, viewport).y).toBe(at.y);
    // Right: up to the graph's right edge, plus the padding.
    const far = clampScroll({ ...at, x: -10_000 }, at, wide, viewport);
    expect(far.x + 2000).toBe(viewport.width - 16);
    // A drag moved the graph down. It still fits, so the wheel leaves it there.
    const dragged = { ...at, y: 500 };
    expect(clampScroll({ ...dragged, y: 450 }, dragged, wide, viewport).y).toBe(500);
  });

  it("scrolls up to both edges of the graph at any zoom", () => {
    const scrolled = (bounds: GraphBounds, x: number) =>
      clampScroll({ k: 0.5, x, y: 0 }, { k: 0.5, x: 10, y: 0 }, bounds, viewport).x;
    const far: GraphBounds = { x: -40, y: 0, width: 4000, height: 200 };
    expect(scrolled(far, 10_000) - 20).toBe(16);
    expect(scrolled(far, -10_000) + 1980).toBe(800 - 16);
    // 780 px wide on the screen: it fits, but not with its padding.
    const close: GraphBounds = { x: 0, y: 0, width: 1560, height: 200 };
    expect(scrolled(close, 10_000)).toBe(16);
    expect(scrolled(close, -10_000)).toBe(4);
  });

  it("does not pull back a view a drag left past the graph's edge", () => {
    const bounds: GraphBounds = { x: 0, y: 0, width: 2000, height: 2000 };
    const past = { k: 1, x: 300, y: 0 };
    expect(clampScroll({ ...past, x: 290 }, past, bounds, viewport).x).toBe(290);
    expect(clampScroll({ ...past, x: 320 }, past, bounds, viewport).x).toBe(300);
  });

  it("reveals a box by the least pan, inside a margin", () => {
    const view = { k: 1, x: 0, y: 0 };
    expect(revealBox(view, { x: 100, y: 100, width: 50, height: 50 }, viewport)).toEqual(view);
    const right = revealBox(view, { x: 900, y: 100, width: 100, height: 50 }, viewport);
    expect(right).toEqual({ k: 1, x: -(1000 - (800 - 24)), y: 0 });
    const above = revealBox(view, { x: 100, y: -200, width: 50, height: 50 }, viewport);
    expect(above).toEqual({ k: 1, x: 0, y: 224 });
    // In view, but inside the margin of the right edge.
    const close = revealBox(view, { x: 700, y: 100, width: 90, height: 50 }, viewport);
    expect(close).toEqual({ k: 1, x: -14, y: 0 });
    const half = { k: 0.5, x: 0, y: 0 };
    const zoomed = revealBox(half, { x: 1800, y: 100, width: 200, height: 50 }, viewport);
    expect(zoomed).toEqual({ k: 0.5, x: -(1000 - (800 - 24)), y: 0 });
  });

  it("reveals the top left of a box that is larger than the viewport", () => {
    const box = { x: 300, y: 200, width: 2000, height: 1000 };
    const revealed = revealBox({ k: 1, x: 0, y: 0 }, box, viewport);
    expect(toScreen(revealed, box)).toEqual({ x: 24, y: 24 });
  });

  it("does not take a change of zoom alone for the same view", () => {
    expect(sameView({ k: 1, x: 5, y: 5 }, { k: 1, x: 5.2, y: 5.2 })).toBe(true);
    expect(sameView({ k: 1, x: 5, y: 5 }, { k: 1.25, x: 5, y: 5 })).toBe(false);
  });
});
