import { describe, it, expect, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import { useUpdateProjectBenchOverrides } from "./useProjectBenchOverrides";
import type { RegisteredProject } from "@roubo/shared";
import { makeConfig } from "../../../shared/test/config";
import { refusal, server } from "../test/fake-server";
import { makeProject } from "../test/projects";

const UPDATE_PROJECT_BENCH_OVERRIDES = "PUT /projects/:projectId/benches/overrides";

const project = (id: string, enforceIssueDependencies: boolean) =>
  makeProject({ id, config: makeConfig({ benches: { max: 3, enforceIssueDependencies } }) });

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
    queryClient.setQueryData<RegisteredProject[]>(["projects"], [project("p1", false)]);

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
    queryClient.setQueryData<RegisteredProject[]>(["projects"], [project("p1", true)]);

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

  it("rolls back to previous projects when the API fails", async () => {
    server.answer(UPDATE_PROJECT_BENCH_OVERRIDES, refusal(500, { error: "Network error" }));
    const queryClient = makeQueryClient();
    const original = [project("p1", false)];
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
      [project("p1", false), project("p2", false)],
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
