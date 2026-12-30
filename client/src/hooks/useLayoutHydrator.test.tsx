import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSession } from "@roubo/shared";
import { expectConsole } from "../../../shared/test/console.js";
import { paneSessions, type SplitTree } from "../lib/split-layout";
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

  describe("for a change after the user left the bench", () => {
    /** The app with a store, as the main process has it: it answers in the order of the calls. */
    let store: Record<string, unknown>;
    beforeEach(() => {
      store = { "shop:7": SAVED };
      get.mockImplementation(() => Promise.resolve({ ...store }));
      setSplit.mockImplementation(async (benchKey, tree) => {
        store[benchKey] = tree;
      });
    });
    const add = (sessionId: string) => (tree: SplitTree | null) =>
      treeOf(...(tree ? paneSessions(tree.root) : []), sessionId);

    it("adds each change to the tree that is saved at that moment", async () => {
      const { result, unmount } = render();
      await waitFor(() => expect(result.current.tree).toEqual(SAVED));
      unmount();
      store = { "shop:7": OTHER };
      result.current.changeTree(add("d"));
      result.current.changeTree(add("e"));
      await waitFor(() => expect(store).toEqual({ "shop:7": treeOf("a", "c", "d", "e") }));
    });

    it("makes the change on the page when the user is back, also before the tree is known", async () => {
      const { result, unmount } = render();
      await waitFor(() => expect(result.current.tree).toEqual(SAVED));
      unmount();
      result.current.changeTree(add("d"));
      const { result: back } = render();
      await waitFor(() => expect(back.current.tree).toEqual(treeOf("a", "b", "d")));
      expect(store).toEqual({ "shop:7": treeOf("a", "b", "d") });
    });

    it("keeps a change that waits for the tree when the user leaves again", async () => {
      const { result, unmount } = render();
      await waitFor(() => expect(result.current.tree).toEqual(SAVED));
      unmount();
      // The read of the change gets an answer, and the read of the view after it gets none.
      let answer = () => {};
      get
        .mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(store))))
        .mockReturnValueOnce(new Promise(() => {}));
      result.current.changeTree(add("d"));
      await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
      const back = render();
      await act(async () => answer());
      expect(setSplit).not.toHaveBeenCalled();
      back.unmount();
      await waitFor(() => expect(store).toEqual({ "shop:7": treeOf("a", "b", "d") }));
    });

    it("changes nothing when the app cannot give the tree", async () => {
      expectConsole("warn", "[roubo] split layout not changed:");
      const { result, unmount } = render();
      await waitFor(() => expect(result.current.tree).toEqual(SAVED));
      unmount();
      get.mockRejectedValueOnce(new Error("gone"));
      result.current.changeTree(add("d"));
      result.current.changeTree(add("e"));
      await waitFor(() => expect(store).toEqual({ "shop:7": treeOf("a", "b", "e") }));
    });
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
