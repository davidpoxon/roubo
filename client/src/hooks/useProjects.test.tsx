import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import {
  useProjects,
  useCheckConfig,
  useRegisterProject,
  useUnregisterProject,
  useReloadProjectConfig,
} from "./useProjects";
import { server } from "../test/fake-server";
import { makeProject } from "../test/projects";

describe("useProjects", () => {
  it("calls fetchProjects and returns data", async () => {
    const projects = [makeProject({ id: "p1", repoPath: "/path" })];
    server.answer("GET /projects", projects);
    const { result } = renderHookWithProviders(() => useProjects());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects")).toHaveLength(1);
    expect(result.current.data).toEqual(projects);
  });
});

describe("useCheckConfig", () => {
  it("is disabled when repoPath is empty", () => {
    const { result } = renderHookWithProviders(() => useCheckConfig(""));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("POST /projects/check-config")).toEqual([]);
  });

  it("is disabled when repoPath is whitespace only", () => {
    const { result } = renderHookWithProviders(() => useCheckConfig("   "));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("POST /projects/check-config")).toEqual([]);
  });

  it("calls checkConfig with trimmed path when enabled", async () => {
    const configResult = { hasConfig: true, configValid: true, alreadyRegistered: false };
    server.answer("POST /projects/check-config", configResult);
    const { result } = renderHookWithProviders(() => useCheckConfig("  /my/repo  "));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/check-config")).toEqual([
      { path: "/projects/check-config", body: { repoPath: "/my/repo" } },
    ]);
  });
});

describe("useRegisterProject", () => {
  it("calls registerProject with repoPath", async () => {
    const project = makeProject({ id: "p1", repoPath: "/path" });
    server.answer("POST /projects", project);
    const { result } = renderHookWithProviders(() => useRegisterProject());
    result.current.mutate("/path");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects")).toEqual([
      { path: "/projects", body: { repoPath: "/path" } },
    ]);
  });
});

describe("useUnregisterProject", () => {
  it("calls unregisterProject with projectId", async () => {
    server.answer("DELETE /projects/:projectId");
    const { result } = renderHookWithProviders(() => useUnregisterProject());
    result.current.mutate({ projectId: "p1" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("DELETE /projects/:projectId")).toEqual([{ path: "/projects/p1" }]);
  });

  it("forwards force=true to the API client", async () => {
    server.answer("DELETE /projects/:projectId");
    const { result } = renderHookWithProviders(() => useUnregisterProject());
    result.current.mutate({ projectId: "p1", force: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("DELETE /projects/:projectId")).toEqual([
      { path: "/projects/p1?force=true" },
    ]);
  });
});

describe("useReloadProjectConfig", () => {
  it("HR-TC-009 calls the manual reload route with projectId", async () => {
    const project = makeProject({ id: "p1", repoPath: "/path" });
    server.answer("POST /projects/:projectId/reload-config", project);
    const { result } = renderHookWithProviders(() => useReloadProjectConfig());
    result.current.mutate("p1");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/reload-config")).toEqual([
      { path: "/projects/p1/reload-config" },
    ]);
  });
});
