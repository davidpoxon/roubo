import type { Screen } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { onScreen, restoreBenchWindows } from "./window-restore.js";

const SERVER = "http://127.0.0.1:4711";

describe("onScreen", () => {
  // The menu bar takes 25 px of the laptop, and the monitor stands to the right of it.
  const laptop = {
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 25, width: 1440, height: 800 },
  };
  const monitor = {
    bounds: { x: 1440, y: 0, width: 1920, height: 1080 },
    workArea: { x: 1440, y: 0, width: 1920, height: 1080 },
  };
  /** The displays now. Electron gives the first one for a window that is on none of them. */
  const screenOf = (...displays: Array<typeof laptop>) =>
    ({
      getAllDisplays: () => displays,
      getDisplayMatching: () => displays[0],
    }) as unknown as Screen;

  it.each([
    ["on the second display", { x: 1600, y: 100, width: 1280, height: 820 }],
    ["on two displays", { x: 1000, y: 100, width: 900, height: 700 }],
    ["as large as its display", laptop.bounds],
  ])("keeps the bounds of a window %s", (_where, bounds) => {
    expect(onScreen(bounds, screenOf(laptop, monitor))).toEqual(bounds);
  });

  it.each([
    [
      "on a display that is gone",
      { x: 1600, y: 100, width: 1280, height: 700 },
      { x: 160, y: 100, width: 1280, height: 700 },
    ],
    [
      "above and left of each display",
      { x: -900, y: -500, width: 800, height: 600 },
      { x: 0, y: 25, width: 800, height: 600 },
    ],
    [
      "larger than the display that is left",
      { x: 1500, y: 50, width: 1800, height: 1000 },
      { x: 0, y: 25, width: 1440, height: 800 },
    ],
  ])("moves a window onto the display when it is %s", (_where, bounds, shown) => {
    expect(onScreen(bounds, screenOf(laptop))).toEqual(shown);
  });
});

describe("restoreBenchWindows", () => {
  /** Restore the windows of `keys`, with the answer of the server for the benches. */
  async function restore(keys: string[], answer: () => Promise<Response>) {
    const request = vi.fn((_url: URL) => answer());
    vi.stubGlobal("fetch", request);
    const opened: string[] = [];
    const removeWindow = vi.fn();
    const bounds = { x: 0, y: 0, width: 800, height: 600 };
    await restoreBenchWindows({
      serverUrl: SERVER,
      layout: { get: () => ({ windows: keys.map((key) => ({ key, bounds })) }), removeWindow },
      open: (key, url) => opened.push(`${key} ${url}`),
    });
    return {
      opened,
      removed: removeWindow.mock.calls.flat(),
      requests: request.mock.calls.map(([url]) => url.href),
    };
  }

  const benches = async () =>
    Response.json([
      { projectId: "shop", id: 7 },
      { projectId: "shop", id: 8 },
    ]);
  const SHOP_7 = `bench:shop:7 ${SERVER}/projects/shop/benches/7`;

  afterEach(() => void vi.unstubAllGlobals());

  it("opens the window of each bench that is there, and forgets the one of a bench that is gone", async () => {
    const { opened, removed, requests } = await restore(
      ["main", "bench:shop:7", "bench:shop:9", "bench:shop:8"],
      benches,
    );
    expect(opened).toEqual([SHOP_7, `bench:shop:8 ${SERVER}/projects/shop/benches/8`]);
    expect(removed).toEqual(["bench:shop:9"]);
    expect(requests).toEqual([`${SERVER}/api/benches`]);
  });

  it.each([
    ["does not answer", () => Promise.reject(new Error("refused"))],
    ["answers with an error", async () => new Response("", { status: 502 })],
  ])("opens each window, and forgets none, when the server %s", async (_what, answer) => {
    expectConsole("warn", "benches not read");
    const { opened, removed } = await restore(["bench:shop:7"], answer);
    expect(opened).toEqual([SHOP_7]);
    expect(removed).toEqual([]);
  });

  it("opens the window of a terminal again, and forgets the one of a bench that is gone", async () => {
    const facet = (benchId: number) => `facet:shop:${benchId}:0b0f6a3e-7a55-4c1e-9d43-1f6f1b1f0a01`;
    const { opened, removed } = await restore([facet(7), facet(9)], benches);
    // The window of a terminal has the address of its bench.
    expect(opened).toEqual([`${facet(7)} ${SERVER}/projects/shop/benches/7`]);
    expect(removed).toEqual([facet(9)]);
  });

  it("leaves alone each record that is not a window of a bench", async () => {
    const keys = [
      "main",
      "facet:shop:7:s1",
      "facet:shop:7",
      "bench:../shop:7",
      "bench:shop:07",
      "bench:shop:",
    ];
    expect(await restore(keys, benches)).toEqual({ opened: [], removed: [], requests: [] });
  });
});
