import { beforeEach, describe, it, expect } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useProjectPermissions } from "./useProjectPermissions";
import type { ProjectPermissions } from "@roubo/shared";
import { refusal, server } from "../test/fake-server";

describe("useProjectPermissions", () => {
  beforeEach(() => {
    server.answer("GET /projects/:projectId/permissions/capabilities", {
      agentPluginId: null,
      agentName: null,
      postures: [],
      rules: false,
      ruleTiers: [],
      resync: false,
    });
  });

  it("returns permissions from the API", async () => {
    const permissions: ProjectPermissions = {
      allow: ["Bash(npm test:*)"],
      deny: [],
      ask: [],
    };
    server.answer("GET /projects/:projectId/permissions", permissions);

    const { result } = renderHookWithProviders(() => useProjectPermissions("my-project"));

    await waitFor(() => {
      expect(result.current.permissions).toEqual(permissions);
    });

    expect(server.requests("GET /projects/:projectId/permissions")).toEqual([
      { path: "/projects/my-project/permissions" },
    ]);
  });

  it("returns empty permissions when none are saved", async () => {
    const permissions: ProjectPermissions = { allow: [], deny: [], ask: [] };
    server.answer("GET /projects/:projectId/permissions", permissions);

    const { result } = renderHookWithProviders(() => useProjectPermissions("my-project"));

    await waitFor(() => {
      expect(result.current.permissions).toEqual({ allow: [], deny: [], ask: [] });
    });
  });

  it("does not fetch when projectId is empty", () => {
    renderHookWithProviders(() => useProjectPermissions(""));

    expect(server.requests("GET /projects/:projectId/permissions")).toEqual([]);
  });

  it("calls updateProjectPermissions with the new permissions", async () => {
    const initial: ProjectPermissions = {
      allow: ["Bash(npm test:*)"],
      deny: [],
      ask: [],
    };
    const updated: ProjectPermissions = {
      allow: ["Bash(npm test:*)", "Bash(git push:*)"],
      deny: [],
      ask: [],
    };
    server.answer("GET /projects/:projectId/permissions", initial);
    server.answer("PUT /projects/:projectId/permissions", updated);

    const { result } = renderHookWithProviders(() => useProjectPermissions("my-project"));

    await waitFor(() => {
      expect(result.current.permissions).toEqual(initial);
    });

    await act(async () => {
      result.current.updatePermissions(updated);
    });

    await waitFor(() => {
      expect(server.requests("PUT /projects/:projectId/permissions")).toEqual([
        { path: "/projects/my-project/permissions", body: updated },
      ]);
    });
  });

  it("surfaces isError and error when the initial fetch fails", async () => {
    server.answer(
      "GET /projects/:projectId/permissions",
      refusal(404, { error: "Project not found" }),
    );

    const { result } = renderHookWithProviders(() => useProjectPermissions("my-project"));

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    expect(result.current.error?.message).toBe("Project not found");
  });

  it("reverts optimistic update when the mutation fails", async () => {
    const initial: ProjectPermissions = {
      allow: ["Bash(npm test:*)"],
      deny: [],
      ask: [],
    };
    const updated: ProjectPermissions = {
      allow: ["Bash(npm test:*)", "Bash(git push:*)"],
      deny: [],
      ask: [],
    };
    server.answer("GET /projects/:projectId/permissions", initial);
    server.answer(
      "PUT /projects/:projectId/permissions",
      refusal(404, { error: "Project not found" }),
    );

    const { result } = renderHookWithProviders(() => useProjectPermissions("my-project"));

    await waitFor(() => {
      expect(result.current.permissions).toEqual(initial);
    });

    await act(async () => {
      result.current.updatePermissions(updated);
    });

    await waitFor(() => {
      expect(result.current.permissions).toEqual(initial);
    });
  });

  // The page lets nobody edit after a failed load, but a refused save keeps the
  // editor, so the two must stay apart.
  it.each([
    ["only the save fails", false, "Rule rejected"],
    ["the load after it fails too", true, "The permissions file is broken"],
  ])("tells a failed load from a refused save when %s", async (_case, loadFails, message) => {
    const initial: ProjectPermissions = { allow: [], deny: ["Bash(rm:*)"], ask: [] };
    server.answer("GET /projects/:projectId/permissions", initial);
    server.answer("PUT /projects/:projectId/permissions", refusal(400, { error: "Rule rejected" }));
    const { result } = renderHookWithProviders(() => useProjectPermissions("my-project"));
    await waitFor(() => expect(result.current.permissions).toEqual(initial));

    if (loadFails) {
      server.answer(
        "GET /projects/:projectId/permissions",
        refusal(500, { error: "The permissions file is broken" }),
      );
    }
    act(() => result.current.updatePermissions({ allow: ["Read"], deny: [], ask: [] }));

    await waitFor(() => expect(result.current.error?.message).toBe(message));
    await waitFor(() =>
      expect(server.requests("GET /projects/:projectId/permissions")).toHaveLength(2),
    );
    expect(result.current).toMatchObject({ isError: true, loadFailed: loadFails });
    expect(result.current.permissions).toEqual(initial);
  });
});
