import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useIssues } from "./useIssues";
import type { PaginatedIssues } from "@roubo/shared";
import { makeIssue } from "../../../shared/test/issues";
import { server } from "../test/fake-server";

describe("useIssues", () => {
  it("returns the single page's items and exposes its nextCursor (TC-022)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" }), makeIssue({ externalId: "2" })],
      nextCursor: "c1",
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.issues.map((i) => i.externalId)).toEqual(["1", "2"]);
    expect(result.current.nextCursor).toBe("c1");
  });

  it("reports nextCursor null on the last page (Next disabled, TC-025)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "9" })],
      nextCursor: null,
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.nextCursor).toBeNull();
  });

  it("passes the supplied cursor into the query function and keys on it (TC-024)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "3" })],
      nextCursor: null,
    } as PaginatedIssues);

    renderHookWithProviders(() => useIssues("p1", {}, undefined, "cursor-for-page-2"));
    await waitFor(() => expect(server.requests("GET /projects/:projectId/issues")).toHaveLength(1));
    expect(server.requests("GET /projects/:projectId/issues")).toEqual([
      { path: "/projects/p1/issues?cursor=cursor-for-page-2" },
    ]);
  });

  it("defaults the cursor to null (page 1) when none is supplied", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [],
      nextCursor: null,
    } as PaginatedIssues);
    renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(server.requests("GET /projects/:projectId/issues")).toHaveLength(1));
    expect(server.requests("GET /projects/:projectId/issues")).toEqual([
      { path: "/projects/p1/issues" },
    ]);
  });

  it("forwards the sort selection into the query function call (CLI-FR-009)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [],
      nextCursor: null,
    } as PaginatedIssues);
    renderHookWithProviders(() =>
      useIssues("p1", {}, undefined, null, { sortBy: "created", sortDir: "desc" }),
    );
    await waitFor(() => expect(server.requests("GET /projects/:projectId/issues")).toHaveLength(1));
    expect(server.requests("GET /projects/:projectId/issues")).toEqual([
      { path: "/projects/p1/issues?sortBy=created&sortDir=desc" },
    ]);
  });

  it("exposes stalled when the returned page reports it", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
      stalled: true,
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.stalled).toBe(true);
  });

  it("exposes stale and snapshotCapturedAt from the page (IP-FR-014)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
      stale: true,
      snapshotCapturedAt: "2024-02-02T03:04:05Z",
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.stale).toBe(true);
    expect(result.current.snapshotCapturedAt).toBe("2024-02-02T03:04:05Z");
  });

  it("surfaces cacheStatus from the page for the warm (revalidating) serve (CLI-FR-002)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
      cacheStatus: "revalidating",
      snapshotCapturedAt: "2026-06-01T12:00:00Z",
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.cacheStatus).toBe("revalidating");
  });

  it("defaults cacheStatus to null when the page reports none", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.cacheStatus).toBeNull();
  });

  it("reports the page's excludedCount, treating absence as zero (#436)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: "c1",
      excludedCount: 2,
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.excludedCount).toBe(2);
  });

  it("defaults excludedCount to zero when the page reports none (#436)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.excludedCount).toBe(0);
  });

  it("surfaces dataUpdatedAt once the first fetch succeeds (CLI-TC-016)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
    } as PaginatedIssues);

    const before = Date.now();
    const { result } = renderHookWithProviders(() => useIssues("p1"));
    // Before any successful fetch, dataUpdatedAt is the React Query default of 0.
    expect(result.current.dataUpdatedAt).toBe(0);

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.dataUpdatedAt).toBeGreaterThanOrEqual(before);
  });

  it("exposes isRefetching, false in the idle settled state (CLI-TC-015)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
    } as PaginatedIssues);

    const { result } = renderHookWithProviders(() => useIssues("p1"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isRefetching).toBe(false);
  });

  it("keeps the previous page's items on a cursor change instead of flashing the skeleton (placeholderData, CLI-NFR-002)", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [makeIssue({ externalId: "page1" })],
      nextCursor: "c1",
    } as PaginatedIssues);
    // The next page resolves only after we assert, so the placeholder window is
    // observable: with keepPreviousData the prior items stay rendered and
    // isLoading stays false across the key change (no skeleton flash).

    const { result, rerender } = renderHookWithProviders(
      ({ cursor }: { cursor: string | null }) => useIssues("p1", {}, undefined, cursor),
      { initialProps: { cursor: null as string | null } },
    );
    await waitFor(() => expect(result.current.issues.map((i) => i.externalId)).toEqual(["page1"]));

    const second = server.hold("GET /projects/:projectId/issues");
    rerender({ cursor: "c1" });
    // Mid-flight on the new key: previous page still shown, no loading skeleton.
    expect(result.current.isLoading).toBe(false);
    expect(result.current.issues.map((i) => i.externalId)).toEqual(["page1"]);

    second.release({
      items: [makeIssue({ externalId: "page2" })],
      nextCursor: null,
    } as PaginatedIssues);
    await waitFor(() => expect(result.current.issues.map((i) => i.externalId)).toEqual(["page2"]));
  });

  it("does not fetch when projectId is undefined", () => {
    renderHookWithProviders(() => useIssues(undefined));
    expect(server.requests("GET /projects/:projectId/issues")).toEqual([]);
  });

  it("forwards filters into the query function call", async () => {
    server.answer("GET /projects/:projectId/issues", {
      items: [],
      nextCursor: null,
    } as PaginatedIssues);
    renderHookWithProviders(() => useIssues("p1", { labels: "bug", search: "login" }));
    await waitFor(() => expect(server.requests("GET /projects/:projectId/issues")).toHaveLength(1));
    expect(server.requests("GET /projects/:projectId/issues")).toEqual([
      { path: "/projects/p1/issues?labels=bug&search=login" },
    ]);
  });

  describe("force-refresh wiring (#654)", () => {
    it("normal loads pass refresh=false", async () => {
      server.answer("GET /projects/:projectId/issues", {
        items: [],
        nextCursor: null,
      } as PaginatedIssues);
      renderHookWithProviders(() => useIssues("p1"));
      await waitFor(() =>
        expect(server.requests("GET /projects/:projectId/issues")).toHaveLength(1),
      );
      expect(server.requests("GET /projects/:projectId/issues")).toEqual([
        { path: "/projects/p1/issues" },
      ]);
    });

    it("refresh() triggers exactly one force fetch (refresh=true), then reverts to false", async () => {
      server.answer("GET /projects/:projectId/issues", {
        items: [makeIssue({ externalId: "1" })],
        nextCursor: null,
      } as PaginatedIssues);

      const { result } = renderHookWithProviders(() => useIssues("p1"));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      // Initial load is a normal (non-force) fetch.
      expect(server.requests("GET /projects/:projectId/issues")).toEqual([
        { path: "/projects/p1/issues" },
      ]);

      // The force-refresh callback sets the one-shot flag, then refetches.
      await result.current.refresh();
      await waitFor(() =>
        expect(server.requests("GET /projects/:projectId/issues")).toHaveLength(2),
      );
      // Exactly the refresh-triggered fetch carries refresh=true.
      expect(server.requests("GET /projects/:projectId/issues")[1]).toEqual({
        path: "/projects/p1/issues?refresh=true",
      });
    });

    it("exposes a stable refresh callback across renders", async () => {
      server.answer("GET /projects/:projectId/issues", {
        items: [],
        nextCursor: null,
      } as PaginatedIssues);
      const { result, rerender } = renderHookWithProviders(() => useIssues("p1"));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const first = result.current.refresh;
      rerender();
      expect(result.current.refresh).toBe(first);
    });
  });
});
