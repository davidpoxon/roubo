import { afterEach, describe, it, expect, vi } from "vitest";
import { waitFor, act } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useSourceOptions } from "./useSourceOptions";
import type { SourceCandidateItem, SourceOptionsResult } from "@roubo/shared";
import { passTime } from "../test/fake-clock";
import { server } from "../test/fake-server";

function item(externalId: string): SourceCandidateItem {
  return { externalId, label: externalId, icon: "project" };
}

const ROUTE = "GET /projects/:projectId/integration/source-options";
const PATH = "/projects/p1/integration/source-options";
const ONE_PAGE: SourceOptionsResult = { items: [item("A")], nextCursor: null };

describe("useSourceOptions", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the first page and reports hasNextPage from nextCursor", async () => {
    server.answer(ROUTE, {
      items: [item("PLAT"), item("PAY")],
      nextCursor: "c1",
    });

    const { result } = renderHookWithProviders(() =>
      useSourceOptions({ projectId: "p1", category: "project" }),
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.items.map((i) => i.externalId)).toEqual(["PLAT", "PAY"]);
    expect(result.current.hasNextPage).toBe(true);
  });

  it("walks pages via fetchNextPage, flattening items in order with no duplicates", async () => {
    server.answer(
      ROUTE,
      { items: [item("A")], nextCursor: "c1" },
      { items: [item("B")], nextCursor: "c2" },
      { items: [item("C")], nextCursor: null },
    );

    const { result } = renderHookWithProviders(() =>
      useSourceOptions({ projectId: "p1", category: "project" }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.items).toHaveLength(2));

    await act(async () => {
      result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.items).toHaveLength(3));

    expect(result.current.items.map((i) => i.externalId)).toEqual(["A", "B", "C"]);
    expect(result.current.hasNextPage).toBe(false);
    // The cursor advanced each page (no page refetched / duplicated).
    expect(server.requests(ROUTE).map((r) => r.path)).toEqual([
      `${PATH}?category=project`,
      `${PATH}?category=project&cursor=c1`,
      `${PATH}?category=project&cursor=c2`,
    ]);
  });

  it("debounces rapid search changes into a single request for the latest term", async () => {
    server.answer(ROUTE, ONE_PAGE);
    const { rerender, result } = renderHookWithProviders(
      (props: { search: string }) =>
        useSourceOptions({ projectId: "p1", category: "project", search: props.search }),
      { initialProps: { search: "" } },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(server.requests(ROUTE)).toHaveLength(1);

    // A clock that stands still, so a slow run cannot let the window pass.
    vi.useFakeTimers();
    act(() => {
      rerender({ search: "a" });
      rerender({ search: "ab" });
      rerender({ search: "abc" });
    });

    // Within the debounce window, no request has gone out yet.
    await passTime(249);
    expect(server.requests(ROUTE)).toHaveLength(1);

    await passTime(1);
    expect(server.requests(ROUTE)).toHaveLength(2);
    // Only the final term was queried; the intermediate keystrokes were dropped.
    expect(server.requests(ROUTE)[1].path).toBe(`${PATH}?category=project&search=abc`);
  });

  it("does not query while disabled (scoped-category cascade gate)", async () => {
    server.answer(ROUTE, ONE_PAGE);
    const { rerender } = renderHookWithProviders(
      (props: { enabled: boolean }) =>
        useSourceOptions({ projectId: "p1", category: "board", enabled: props.enabled }),
      { initialProps: { enabled: false } },
    );
    expect(server.requests(ROUTE)).toEqual([]);

    // The gate opens: the one query is the one that the open gate sends.
    rerender({ enabled: true });
    await waitFor(() => expect(server.requests(ROUTE)).toHaveLength(1));
  });

  it("exposes null durationMs before any page resolves", () => {
    server.hold(ROUTE);
    const { result } = renderHookWithProviders(() =>
      useSourceOptions({ projectId: "p1", category: "board", search: "scrum" }),
    );
    expect(result.current.durationMs).toBeNull();
  });

  it("exposes the measured round-trip latency of the resolved page (#451)", async () => {
    // Drive a controlled clock that only advances while the fetch is in flight,
    // so the measured delta is deterministic regardless of other `now()` reads.
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    server.answer(ROUTE, () => {
      clock += 141.6;
      return { items: [item("board:482")], nextCursor: null };
    });

    const { result } = renderHookWithProviders(() =>
      useSourceOptions({ projectId: "p1", category: "board", search: "scrum" }),
    );

    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.durationMs).toBe(142);
  });
});
