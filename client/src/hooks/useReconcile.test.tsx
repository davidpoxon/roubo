import { describe, it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import { useReconcilePreview, useReconcileApply, useReconcilePurge } from "./useReconcile";
import { server } from "../test/fake-server";

const RECONCILE_TESTBENCH = "POST /projects/:projectId/benches/:benchId/testbench/reconcile";

const outcome = {
  classification: { added: [], unchanged: [], changed: [], removed: ["TC-9"] },
  applied: false,
};

describe("useReconcilePreview", () => {
  it("calls reconcileTestbench with no flags (preview only) and does not invalidate", async () => {
    server.answer(RECONCILE_TESTBENCH, outcome);

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useReconcilePreview(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 3 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(RECONCILE_TESTBENCH)).toEqual([
      { path: "/projects/p1/benches/3/testbench/reconcile", body: {} },
    ]);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});

describe("useReconcileApply", () => {
  it("calls reconcileTestbench with confirm:true and invalidates the plan query", async () => {
    server.answer(RECONCILE_TESTBENCH, {
      ...outcome,
      applied: true,
    });

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useReconcileApply(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 3 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(RECONCILE_TESTBENCH)).toEqual([
      { path: "/projects/p1/benches/3/testbench/reconcile", body: { confirm: true } },
    ]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["testbenchPlan", "p1", 3] });
  });
});

describe("useReconcilePurge", () => {
  it("calls reconcileTestbench with confirm + purgeOrphans and invalidates the plan query", async () => {
    server.answer(RECONCILE_TESTBENCH, {
      ...outcome,
      applied: true,
    });

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useReconcilePurge(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 3 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(RECONCILE_TESTBENCH)).toEqual([
      {
        path: "/projects/p1/benches/3/testbench/reconcile",
        body: { confirm: true, purgeOrphans: true },
      },
    ]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["testbenchPlan", "p1", 3] });
  });
});
