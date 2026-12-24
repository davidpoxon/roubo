import { describe, it, expect } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import { useProjectSettings } from "./useProjectSettings";
import type { ProjectSettings, ProjectSettingsResponse } from "@roubo/shared";
import { refusal, server } from "../test/fake-server";

const defaultSettings: ProjectSettings = {
  worktreeSource: { branchFromDefault: true, pullLatest: true },
};

describe("useProjectSettings", () => {
  it("returns settings from the API", async () => {
    server.answer("GET /projects/:projectId/settings", defaultSettings);

    const { result } = renderHookWithProviders(() => useProjectSettings("my-project"));

    await waitFor(() => {
      expect(result.current.settings).toEqual(defaultSettings);
    });

    expect(server.requests("GET /projects/:projectId/settings")).toEqual([
      { path: "/projects/my-project/settings" },
    ]);
  });

  it("does not fetch when projectId is empty", () => {
    renderHookWithProviders(() => useProjectSettings(""));

    expect(server.requests("GET /projects/:projectId/settings")).toEqual([]);
  });

  it("calls updateProjectSettings with the new settings", async () => {
    const updated: ProjectSettings = {
      worktreeSource: { branchFromDefault: false, pullLatest: true },
    };
    server.answer("GET /projects/:projectId/settings", defaultSettings);
    server.answer("PUT /projects/:projectId/settings", updated);

    const { result } = renderHookWithProviders(() => useProjectSettings("my-project"));

    await waitFor(() => {
      expect(result.current.settings).toEqual(defaultSettings);
    });

    await act(async () => {
      result.current.updateSettings(updated);
    });

    await waitFor(() => {
      expect(server.requests("PUT /projects/:projectId/settings")).toEqual([
        { path: "/projects/my-project/settings", body: updated },
      ]);
    });
  });

  it("reverts optimistic update when the mutation fails", async () => {
    const updated: ProjectSettings = {
      worktreeSource: { branchFromDefault: false, pullLatest: false },
    };
    server.answer("GET /projects/:projectId/settings", defaultSettings);
    server.answer(
      "PUT /projects/:projectId/settings",
      refusal(404, { error: "Project not found" }),
    );

    const { result } = renderHookWithProviders(() => useProjectSettings("my-project"));

    await waitFor(() => {
      expect(result.current.settings).toEqual(defaultSettings);
    });

    await act(async () => {
      result.current.updateSettings(updated);
    });

    await waitFor(() => {
      expect(result.current.settings).toEqual(defaultSettings);
    });
  });

  it("query key is scoped to projectId: two hooks with different ids do not share cache", async () => {
    const settingsA: ProjectSettings = {
      worktreeSource: { branchFromDefault: true, pullLatest: true },
    };
    const settingsB: ProjectSettings = {
      worktreeSource: { branchFromDefault: false, pullLatest: false },
    };

    server.answer("GET /projects/:projectId/settings", ({ params }) =>
      params.projectId === "project-a" ? settingsA : settingsB,
    );

    const queryClient = makeQueryClient();
    const { result: resultA } = renderHookWithProviders(() => useProjectSettings("project-a"), {
      queryClient,
    });
    const { result: resultB } = renderHookWithProviders(() => useProjectSettings("project-b"), {
      queryClient,
    });

    await waitFor(() => {
      expect(resultA.current.settings).toEqual(settingsA);
      expect(resultB.current.settings).toEqual(settingsB);
    });
  });

  it("preserves server-computed fields (defaultBranch) across optimistic updates", async () => {
    const settingsWithBranch: ProjectSettingsResponse = {
      worktreeSource: { branchFromDefault: true, pullLatest: true },
      defaultBranch: "main",
    };
    const toggled: ProjectSettings = {
      worktreeSource: { branchFromDefault: false, pullLatest: true },
    };
    server.answer("GET /projects/:projectId/settings", settingsWithBranch);
    server.answer("PUT /projects/:projectId/settings", toggled);

    const { result } = renderHookWithProviders(() => useProjectSettings("my-project"));

    await waitFor(() => {
      expect(result.current.settings?.defaultBranch).toBe("main");
    });

    await act(async () => {
      result.current.updateSettings(toggled);
    });

    // Optimistic state must preserve defaultBranch from the previous response
    expect(result.current.settings?.defaultBranch).toBe("main");
  });

  it("invalidates the query after a successful mutation", async () => {
    const updated: ProjectSettings = {
      worktreeSource: { branchFromDefault: false, pullLatest: true },
    };
    server.answer("GET /projects/:projectId/settings", defaultSettings);
    server.answer("PUT /projects/:projectId/settings", updated);

    const { result } = renderHookWithProviders(() => useProjectSettings("my-project"));

    await waitFor(() => {
      expect(result.current.settings).toEqual(defaultSettings);
    });

    const readsBefore = server.requests("GET /projects/:projectId/settings").length;

    await act(async () => {
      result.current.updateSettings(updated);
    });

    await waitFor(() => {
      expect(server.requests("GET /projects/:projectId/settings").length).toBeGreaterThan(
        readsBefore,
      );
    });
  });
});
