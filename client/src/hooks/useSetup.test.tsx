import { describe, it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import {
  useScanRepo,
  useSaveConfig,
  useRawConfig,
  useValidateConfig,
  useEnvKeys,
} from "./useSetup";
import { server } from "../test/fake-server";
import { makeConfig } from "../../../shared/test/config";
import type { RepoScanResult } from "@roubo/shared";

describe("useScanRepo", () => {
  it("is disabled when enabled is false", () => {
    const { result } = renderHookWithProviders(() => useScanRepo("/repo", false));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("POST /projects/scan")).toEqual([]);
  });

  it("is disabled when repoPath is empty even if enabled is true", () => {
    const { result } = renderHookWithProviders(() => useScanRepo("", true));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("POST /projects/scan")).toEqual([]);
  });

  it("calls scanRepo when enabled and repoPath is non-empty", async () => {
    const scanResult: RepoScanResult = {
      detected: {
        hasGit: true,
        submodules: {},
        structureType: "single-repo",
        dockerComposeFiles: [],
        dockerComposeServiceNames: {},
        dockerComposePortVars: {},
        dockerComposeVars: {},
        dotnetProjects: [],
        solutionFiles: [],
        viteProjects: [],
        envFiles: [],
        suggestedName: "repo",
        suggestedRepo: null,
        suggestedComponents: [],
        suggestedTools: [],
      },
      existingConfig: null,
    };
    server.answer("POST /projects/scan", scanResult);
    const { result } = renderHookWithProviders(() => useScanRepo("/my/repo", true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/scan")).toEqual([
      { path: "/projects/scan", body: { repoPath: "/my/repo" } },
    ]);
    expect(result.current.data).toEqual(scanResult);
  });
});

describe("useSaveConfig", () => {
  it("calls saveConfig with repoPath and config", async () => {
    const saveResult = { path: "/repo/roubo.yaml", config: makeConfig() };
    server.answer("POST /projects/save-config", saveResult);
    const { result } = renderHookWithProviders(() => useSaveConfig());
    const config = makeConfig();
    result.current.mutate({ repoPath: "/repo", config });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/save-config")).toEqual([
      { path: "/projects/save-config", body: { repoPath: "/repo", config: config } },
    ]);
  });

  it("HR-TC-041 refreshes projects and the project's raw config after a save in edit mode", async () => {
    server.answer("POST /projects/save-config", {
      path: "/repo/roubo.yaml",
      config: makeConfig(),
    });
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useSaveConfig("lantern"), { queryClient });
    result.current.mutate({ repoPath: "/repo", config: makeConfig() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate.mock.calls.map(([arg]) => arg?.queryKey)).toEqual([
      ["projects"],
      ["raw-config", "lantern"],
    ]);
  });
});

describe("useValidateConfig", () => {
  it("calls validateConfig with config and currentProjectId", async () => {
    const validationResult = { valid: true, errors: [], portConflicts: [] };
    server.answer("POST /projects/validate-config", validationResult);
    const { result } = renderHookWithProviders(() => useValidateConfig());
    const config = makeConfig();
    result.current.mutate({ config, currentProjectId: "project1" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/validate-config")).toEqual([
      { path: "/projects/validate-config", body: { config: config, currentProjectId: "project1" } },
    ]);
  });
});

describe("useEnvKeys", () => {
  it("calls fetchEnvKeys", async () => {
    server.answer("GET /settings/env-keys", { keys: ["DB_URL", "API_KEY"] });
    const { result } = renderHookWithProviders(() => useEnvKeys());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /settings/env-keys")).toHaveLength(1);
    expect(result.current.data).toEqual({ keys: ["DB_URL", "API_KEY"] });
  });
});

describe("useRawConfig", () => {
  it("is disabled when projectId is undefined", () => {
    const { result } = renderHookWithProviders(() => useRawConfig(undefined));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("GET /projects/:projectId/config/raw")).toEqual([]);
  });

  it("calls fetchRawConfig when projectId is provided", async () => {
    const rawResult = { yaml: "project:\n  name: test" };
    server.answer("GET /projects/:projectId/config/raw", rawResult);
    const { result } = renderHookWithProviders(() => useRawConfig("project1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/config/raw")).toEqual([
      { path: "/projects/project1/config/raw" },
    ]);
    expect(result.current.data).toEqual(rawResult);
  });
});
