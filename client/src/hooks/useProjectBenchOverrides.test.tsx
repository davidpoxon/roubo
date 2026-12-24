import { describe, it, expect, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import { useUpdateProjectBenchOverrides } from "./useProjectBenchOverrides";
import type { RegisteredProject } from "@roubo/shared";
import { refusal, server } from "../test/fake-server";

const UPDATE_PROJECT_BENCH_OVERRIDES = "PUT /projects/:projectId/benches/overrides";

const makeProject = (
  id: string,
  benches?: Partial<{
    enforceIssueDependencies: boolean;
  }>,
): RegisteredProject => ({
  id,
  repoPath: "/repo",
  configValid: true,
  settings: { worktreeSource: { branchFromDefault: true, pullLatest: true } },
  config: {
    project: id,
    components: [],
    benches,
  } as unknown as RegisteredProject["config"],
});

const fullOverrides = {
  enforceIssueDependencies: null,
};

describe("useUpdateProjectBenchOverrides", () => {
  it("applies optimistic enforceIssueDependencies update to project cache before API resolves", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, {
      ...fullOverrides,
      enforceIssueDependencies: true,
    });
    const queryClient = makeQueryClient();
    queryClient.setQueryData<RegisteredProject[]>(
      ["projects"],
      [makeProject("p1", { enforceIssueDependencies: false })],
    );

    const { result } = renderHookWithProviders(() => useUpdateProjectBenchOverrides("p1"), {
      queryClient,
    });

    act(() => {
      result.current.mutate({ enforceIssueDependencies: true });
    });

    await waitFor(() => {
      const projects = queryClient.getQueryData<RegisteredProject[]>(["projects"]);
      expect(projects?.[0].config?.benches?.enforceIssueDependencies).toBe(true);
    });
  });

  it("removes enforceIssueDependencies from cache when null is passed", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, fullOverrides);
    const queryClient = makeQueryClient();
    queryClient.setQueryData<RegisteredProject[]>(
      ["projects"],
      [makeProject("p1", { enforceIssueDependencies: true })],
    );

    const { result } = renderHookWithProviders(() => useUpdateProjectBenchOverrides("p1"), {
      queryClient,
    });

    act(() => {
      result.current.mutate({ enforceIssueDependencies: null });
    });

    await waitFor(() => {
      const projects = queryClient.getQueryData<RegisteredProject[]>(["projects"]);
      expect(projects?.[0].config?.benches?.enforceIssueDependencies).toBeUndefined();
    });
  });

  it("applies optimistic enforceIssueDependencies update", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, {
      ...fullOverrides,
      enforceIssueDependencies: true,
    });
    const queryClient = makeQueryClient();
    queryClient.setQueryData<RegisteredProject[]>(
      ["projects"],
      [makeProject("p1", { enforceIssueDependencies: false })],
    );

    const { result } = renderHookWithProviders(() => useUpdateProjectBenchOverrides("p1"), {
      queryClient,
    });

    act(() => {
      result.current.mutate({ enforceIssueDependencies: true });
    });

    await waitFor(() => {
      const projects = queryClient.getQueryData<RegisteredProject[]>(["projects"]);
      expect(projects?.[0].config?.benches?.enforceIssueDependencies).toBe(true);
    });
  });

  it("rolls back to previous projects when the API fails", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, refusal(500, { error: "Network error" }));
    const queryClient = makeQueryClient();
    const original = [makeProject("p1", { enforceIssueDependencies: false })];
    queryClient.setQueryData<RegisteredProject[]>(["projects"], original);

    const { result } = renderHookWithProviders(() => useUpdateProjectBenchOverrides("p1"), {
      queryClient,
    });

    await act(async () => {
      result.current.mutate({ enforceIssueDependencies: true });
    });

    await waitFor(() => {
      const projects = queryClient.getQueryData<RegisteredProject[]>(["projects"]);
      expect(projects?.[0].config?.benches?.enforceIssueDependencies).toBe(false);
    });
  });

  it("does not mutate projects for other project ids", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, {
      ...fullOverrides,
      enforceIssueDependencies: true,
    });
    const queryClient = makeQueryClient();
    queryClient.setQueryData<RegisteredProject[]>(
      ["projects"],
      [
        makeProject("p1", { enforceIssueDependencies: false }),
        makeProject("p2", { enforceIssueDependencies: false }),
      ],
    );

    const { result } = renderHookWithProviders(() => useUpdateProjectBenchOverrides("p1"), {
      queryClient,
    });

    act(() => {
      result.current.mutate({ enforceIssueDependencies: true });
    });

    await waitFor(() => {
      const projects = queryClient.getQueryData<RegisteredProject[]>(["projects"]);
      expect(projects?.[1].config?.benches?.enforceIssueDependencies).toBe(false);
    });
  });

  it("invalidates the projects query after settling", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, fullOverrides);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useUpdateProjectBenchOverrides("p1"), {
      queryClient,
    });

    await act(async () => {
      result.current.mutate({ enforceIssueDependencies: true });
    });

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["projects"] }));
    });
  });
});
