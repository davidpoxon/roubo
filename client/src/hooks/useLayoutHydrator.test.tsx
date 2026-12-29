import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSession } from "@roubo/shared";
import { expectConsole } from "../../../shared/test/console.js";
import type { SplitTree } from "../lib/split-layout";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { useLayoutHydrator } from "./useLayoutHydrator";

const treeOf = (...sessionIds: string[]): SplitTree => ({
  version: 1,
  root: {
    type: "split",
    dir: "row",
    sizes: sessionIds.map(() => 1 / sessionIds.length),
    children: sessionIds.map((sessionId) => ({ type: "pane", sessionId })),
  },
});
const SAVED = treeOf("a", "b");
const OTHER = treeOf("a", "c");

describe("useLayoutHydrator in the desktop app", () => {
  const get = vi.fn<() => Promise<Record<string, unknown>>>();
  const setSplit = vi.fn<(benchKey: string, tree: unknown) => Promise<void>>();
  let change: (change: { benchKey: string }) => void;

  beforeEach(() => {
    get.mockReset().mockResolvedValue({ "shop:7": SAVED });
    setSplit.mockReset().mockResolvedValue();
    vi.stubGlobal("roubo", {
      layout: { get, setSplit },
      onLayoutChanged: (callback: typeof change) => {
        change = callback;
        return () => {};
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const render = (queryClient = makeQueryClient()) =>
    renderHookWithProviders(() => useLayoutHydrator("shop", 7), { queryClient });

  it("has no tree until the app gives the one of the bench", async () => {
    const { result } = render();
    expect(result.current.tree).toBeUndefined();
    await waitFor(() => expect(result.current.tree).toEqual(SAVED));
  });

  it("keeps a change that the user makes while a read is on its way", async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.tree).toEqual(SAVED));
    let answer = (_splits: Record<string, unknown>) => {};
    get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    act(() => change({ benchKey: "shop:7" }));
    act(() => result.current.changeTree(() => OTHER));
    await act(async () => answer({ "shop:7": SAVED }));
    expect(result.current.tree).toEqual(OTHER);
    expect(setSplit.mock.calls).toEqual([["shop:7", OTHER]]);
  });

  it("reads the tree and the sessions again after a change in another window, but not of another bench", async () => {
    const queryClient = makeQueryClient();
    const key = ["terminals", "shop", 7];
    queryClient.setQueryData<TerminalSession[]>(key, []);
    const { result } = render(queryClient);
    await waitFor(() => expect(result.current.tree).toEqual(SAVED));
    get.mockResolvedValue({ "shop:7": OTHER });

    await act(async () => change({ benchKey: "shop:8" }));
    expect(result.current.tree).toEqual(SAVED);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);

    await act(async () => change({ benchKey: "shop:7" }));
    expect(result.current.tree).toEqual(OTHER);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("goes on with no split when the app cannot give the tree", async () => {
    expectConsole("warn", "[roubo] split layout not read:");
    get.mockRejectedValue(new Error("gone"));
    const { result } = render();
    await waitFor(() => expect(result.current.tree).toBeNull());
  });

  it("keeps the change on the page when the app cannot save it", async () => {
    expectConsole("warn", "[roubo] split layout not saved:");
    setSplit.mockRejectedValue(new Error("gone"));
    const { result } = render();
    await waitFor(() => expect(result.current.tree).toEqual(SAVED));
    await act(async () => result.current.changeTree(() => null));
    expect(result.current.tree).toBeNull();
  });
});
