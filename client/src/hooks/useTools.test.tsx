import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useTools, useExecuteTool } from "./useTools";
import { server } from "../test/fake-server";

const EXECUTE_TOOL = "POST /projects/:projectId/benches/:benchId/tools/:index/execute";

describe("useTools", () => {
  it("calls fetchTools with projectId and benchId", async () => {
    const tools = [
      {
        name: "Open Project",
        icon: "globe",
        type: "browser" as const,
        url: "http://localhost:3000",
        enabled: true,
        requiresUserPicker: false,
      },
    ];
    server.answer("GET /projects/:projectId/benches/:benchId/tools", tools);
    const { result } = renderHookWithProviders(() => useTools("a1", 1));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/benches/:benchId/tools")).toEqual([
      { path: "/projects/a1/benches/1/tools" },
    ]);
    expect(result.current.data).toEqual(tools);
  });
});

describe("useExecuteTool", () => {
  it("calls executeTool with projectId, benchId, and index", async () => {
    const launchResult = { success: true };
    server.answer(EXECUTE_TOOL, launchResult);
    const { result } = renderHookWithProviders(() => useExecuteTool());
    result.current.mutate({ projectId: "a1", benchId: 1, index: 0 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(EXECUTE_TOOL)).toEqual([
      { path: "/projects/a1/benches/1/tools/0/execute", body: {} },
    ]);
  });

  it("forwards userName when provided", async () => {
    const launchResult = { success: true };
    server.answer(EXECUTE_TOOL, launchResult);
    const { result } = renderHookWithProviders(() => useExecuteTool());
    result.current.mutate({ projectId: "a1", benchId: 1, index: 0, userName: "Alice" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(EXECUTE_TOOL)).toEqual([
      { path: "/projects/a1/benches/1/tools/0/execute", body: { userName: "Alice" } },
    ]);
  });
});
