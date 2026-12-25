import { describe, it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import {
  makeRetryingQueryClient,
  renderHookWithProviders,
  makeQueryClient,
} from "../test/renderWithProviders";
import {
  useTestbenchPlan,
  useSetTestbenchFocus,
  useSetCaseLifecycle,
  testbenchPlanQueryKey,
} from "./useTestbenchPlan";
import { refusal, server } from "../test/fake-server";
import { makeCase } from "../../../shared/test/testbench";
import { makeBench } from "../test/projects";

const SET_CASE_LIFECYCLE =
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/lifecycle";
const SET_TESTBENCH_FOCUS = "PUT /projects/:projectId/benches/:benchId/testbench/focus";
const FETCH_TESTBENCH_PLAN = "GET /projects/:projectId/benches/:benchId/testbench/plan";

const planResponse = {
  plan: { $schema: "x", schemaVersion: "1.0.0", specSlug: "demo", cases: [] },
  results: null,
  stale: true,
  planHash: "abc123",
  recovered: false,
};

describe("useTestbenchPlan", () => {
  it("fetches the plan for a project and bench and exposes the stale flag", async () => {
    server.answer(FETCH_TESTBENCH_PLAN, planResponse);
    const { result } = renderHookWithProviders(() => useTestbenchPlan("p1", 3));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(FETCH_TESTBENCH_PLAN)).toEqual([
      { path: "/projects/p1/benches/3/testbench/plan" },
    ]);
    expect(result.current.data?.stale).toBe(true);
  });

  it("does not retry on failure", async () => {
    server.answer(FETCH_TESTBENCH_PLAN, refusal(500, { error: "boom" }));
    const { result } = renderHookWithProviders(() => useTestbenchPlan("p1", 3), {
      queryClient: makeRetryingQueryClient(),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(server.requests(FETCH_TESTBENCH_PLAN)).toHaveLength(1);
  });

  it("does not fire while disabled, then fetches once enabled flips true (#503)", async () => {
    server.answer(FETCH_TESTBENCH_PLAN, planResponse);
    const { result, rerender } = renderHookWithProviders(
      ({ enabled }: { enabled: boolean }) => useTestbenchPlan("p1", 3, { enabled }),
      { initialProps: { enabled: false } },
    );

    // Disabled: the query is gated, so no request is made.
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests(FETCH_TESTBENCH_PLAN)).toEqual([]);

    // The bench-detail poller flips status to ready -> enabled becomes true.
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(FETCH_TESTBENCH_PLAN)).toEqual([
      { path: "/projects/p1/benches/3/testbench/plan" },
    ]);
  });
});

describe("testbenchPlanQueryKey", () => {
  it("namespaces the cache by project and bench", () => {
    expect(testbenchPlanQueryKey("p1", 3)).toEqual(["testbenchPlan", "p1", 3]);
  });
});

describe("useSetTestbenchFocus", () => {
  it("PUTs the focus endpoint with the chosen spec path", async () => {
    server.answer(SET_TESTBENCH_FOCUS, makeBench({ id: 3 }));
    const { result } = renderHookWithProviders(() => useSetTestbenchFocus());
    result.current.mutate({
      projectId: "p1",
      benchId: 3,
      focusedSpecPath: "/repo/.specifications/billing/test-cases.json",
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(SET_TESTBENCH_FOCUS)).toEqual([
      {
        path: "/projects/p1/benches/3/testbench/focus",
        body: { focusedSpecPath: "/repo/.specifications/billing/test-cases.json" },
      },
    ]);
  });

  it("invalidates the plan, bench-detail, and bench-list queries on success", async () => {
    server.answer(SET_TESTBENCH_FOCUS, makeBench({ id: 3 }));
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useSetTestbenchFocus(), { queryClient });
    result.current.mutate({
      projectId: "p1",
      benchId: 3,
      focusedSpecPath: "/repo/.specifications/billing/test-cases.json",
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["testbenchPlan", "p1", 3] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["bench", "p1", 3] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["benches"] });
  });
});

// #1167 (SATCA-FR-019/FR-021, SATCA-TC-056): the lifecycle mutation sends the
// fingerprint from the cached plan (the view the reviewer actually acted on) as
// the If-Match precondition, and invalidates the plan on success rather than
// guessing at the new rollup.
describe("useSetCaseLifecycle", () => {
  const lifecycleAnswer = (caseFileFingerprint: string) => ({
    case: makeCase("TC-001"),
    caseFileFingerprint,
    schemaVersion: "2.0.0",
  });
  const cached = { ...planResponse, caseFileFingerprint: "fp-loaded" };

  it("sends the cached plan's fingerprint as the precondition", async () => {
    server.answer(SET_CASE_LIFECYCLE, lifecycleAnswer("fp-after"));
    const queryClient = makeQueryClient();
    queryClient.setQueryData(testbenchPlanQueryKey("p1", 3), cached);

    const { result } = renderHookWithProviders(() => useSetCaseLifecycle(), { queryClient });
    result.current.mutate({
      projectId: "p1",
      benchId: 3,
      caseId: "TC-001",
      lifecycle: { state: "retired", reason: "obsolete" },
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(SET_CASE_LIFECYCLE)).toEqual([
      {
        path: "/projects/p1/benches/3/testbench/cases/TC-001/lifecycle",
        body: { lifecycle: { state: "retired", reason: "obsolete" } },
        ifMatch: "fp-loaded",
      },
    ]);
  });

  it("sends a null lifecycle to restore", async () => {
    server.answer(SET_CASE_LIFECYCLE, lifecycleAnswer("fp-after"));
    const queryClient = makeQueryClient();
    queryClient.setQueryData(testbenchPlanQueryKey("p1", 3), cached);

    const { result } = renderHookWithProviders(() => useSetCaseLifecycle(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 3, caseId: "TC-001", lifecycle: null });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(SET_CASE_LIFECYCLE)).toEqual([
      {
        path: "/projects/p1/benches/3/testbench/cases/TC-001/lifecycle",
        body: { lifecycle: null },
        ifMatch: "fp-loaded",
      },
    ]);
  });

  it("refuses to write when the cached plan carries no fingerprint", async () => {
    const queryClient = makeQueryClient();
    queryClient.setQueryData(testbenchPlanQueryKey("p1", 3), planResponse);

    const { result } = renderHookWithProviders(() => useSetCaseLifecycle(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 3, caseId: "TC-001", lifecycle: null });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(server.requests(SET_CASE_LIFECYCLE)).toEqual([]);
  });

  it("invalidates the plan query on success", async () => {
    server.answer(SET_CASE_LIFECYCLE, lifecycleAnswer("fp-after"));
    const queryClient = makeQueryClient();
    queryClient.setQueryData(testbenchPlanQueryKey("p1", 3), cached);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useSetCaseLifecycle(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 3, caseId: "TC-001", lifecycle: null });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["testbenchPlan", "p1", 3] });
  });

  // The invalidation refetch is asynchronous, so a second action fired in the gap
  // must not re-send the pre-write precondition and be refused with a 409 for the
  // app's own write. Seeding the returned fingerprint closes that window.
  it("seeds the returned fingerprint so a back-to-back action sends the new precondition", async () => {
    server.answer(SET_CASE_LIFECYCLE, lifecycleAnswer("fp-after"));
    const queryClient = makeQueryClient();
    queryClient.setQueryData(testbenchPlanQueryKey("p1", 3), cached);

    const { result } = renderHookWithProviders(() => useSetCaseLifecycle(), { queryClient });
    result.current.mutate({
      projectId: "p1",
      benchId: 3,
      caseId: "TC-001",
      lifecycle: { state: "retired", reason: "obsolete" },
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      queryClient.getQueryData<typeof cached>(testbenchPlanQueryKey("p1", 3))?.caseFileFingerprint,
    ).toBe("fp-after");

    // A second action, before any refetch lands, carries the post-write value.
    result.current.mutate({ projectId: "p1", benchId: 3, caseId: "TC-002", lifecycle: null });
    await waitFor(() =>
      expect(server.requests(SET_CASE_LIFECYCLE)).toContainEqual({
        path: "/projects/p1/benches/3/testbench/cases/TC-002/lifecycle",
        body: { lifecycle: null },
        ifMatch: "fp-after",
      }),
    );
  });
});
