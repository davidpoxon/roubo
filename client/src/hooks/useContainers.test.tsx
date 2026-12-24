import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useContainers, useAssignContainer, useUnassignContainer } from "./useContainers";
import { server } from "../test/fake-server";
import { makeBench } from "../test/projects";

describe("useContainers", () => {
  it("fetches database containers", async () => {
    const containers = [{ id: "abc", name: "sql1", image: "mssql", port: 1433, status: "running" }];
    server.answer("GET /containers", containers);
    const { result } = renderHookWithProviders(() => useContainers());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /containers")).toHaveLength(1);
    expect(result.current.data).toEqual(containers);
  });
});

describe("useAssignContainer", () => {
  it("calls assignContainer with correct params", async () => {
    const bench = makeBench({ id: 1 });
    server.answer("POST /projects/:projectId/benches/:benchId/assign-container", bench);
    const { result } = renderHookWithProviders(() => useAssignContainer());
    result.current.mutate({
      projectId: "p1",
      benchId: 1,
      containerId: "abc",
      component: "database",
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches/:benchId/assign-container")).toEqual([
      {
        path: "/projects/p1/benches/1/assign-container",
        body: { containerId: "abc", component: "database" },
      },
    ]);
  });
});

describe("useUnassignContainer", () => {
  it("calls unassignContainer with correct params", async () => {
    const bench = makeBench({ id: 1 });
    server.answer(
      "DELETE /projects/:projectId/benches/:benchId/assign-container/:component",
      bench,
    );
    const { result } = renderHookWithProviders(() => useUnassignContainer());
    result.current.mutate({ projectId: "p1", benchId: 1, component: "database" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      server.requests("DELETE /projects/:projectId/benches/:benchId/assign-container/:component"),
    ).toEqual([{ path: "/projects/p1/benches/1/assign-container/database" }]);
  });
});
