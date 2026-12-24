import { describe, it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import { useTerminalSessions, useCreateTerminal, useDestroyTerminal } from "./useTerminal";
import { server } from "../test/fake-server";

const FETCH_TERMINALS = "GET /projects/:projectId/benches/:benchId/terminals";
const CREATE_TERMINAL = "POST /projects/:projectId/benches/:benchId/terminals";

describe("useTerminalSessions", () => {
  it("fetches terminal sessions for project and bench", async () => {
    const sessions = [
      {
        id: "sess-1",
        benchKey: "p1:1",
        label: "Terminal 1",
        createdAt: "2026-06-01T12:00:00.000Z",
        command: "bash",
        status: "live" as const,
      },
    ];
    server.answer(FETCH_TERMINALS, sessions);
    const { result } = renderHookWithProviders(() => useTerminalSessions("p1", 1));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(FETCH_TERMINALS)).toEqual([
      { path: "/projects/p1/benches/1/terminals" },
    ]);
    expect(result.current.data).toEqual(sessions);
  });
});

describe("useCreateTerminal", () => {
  const created = (sessionId: string) => ({
    sessionId,
    label: "Terminal 1",
    wsUrl: `/ws/terminals/${sessionId}`,
  });

  it("calls createTerminal and invalidates sessions query", async () => {
    const session = created("sess-new");
    server.answer(CREATE_TERMINAL, session);
    server.answer(FETCH_TERMINALS, []);

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useCreateTerminal(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 1 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(CREATE_TERMINAL)).toEqual([
      { path: "/projects/p1/benches/1/terminals", body: { appTheme: "light" } },
    ]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["terminals", "p1", 1] });
  });

  it("passes command to createTerminal", async () => {
    server.answer(CREATE_TERMINAL, created("sess-2"));
    const { result } = renderHookWithProviders(() => useCreateTerminal());
    result.current.mutate({ projectId: "p2", benchId: 3, command: "npm run dev" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(CREATE_TERMINAL)).toEqual([
      {
        path: "/projects/p2/benches/3/terminals",
        body: { command: "npm run dev", appTheme: "light" },
      },
    ]);
  });

  it("passes jigId to createTerminal", async () => {
    server.answer(CREATE_TERMINAL, created("sess-3"));
    const { result } = renderHookWithProviders(() => useCreateTerminal());
    result.current.mutate({ projectId: "p3", benchId: 2, command: "claude", jigId: "push" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(CREATE_TERMINAL)).toEqual([
      {
        path: "/projects/p3/benches/2/terminals",
        body: { command: "claude", jigId: "push", appTheme: "light" },
      },
    ]);
  });

  it("forwards agentPluginId and presetOverrides to the agent launch path", async () => {
    server.answer(CREATE_TERMINAL, created("sess-4"));
    const { result } = renderHookWithProviders(() => useCreateTerminal());
    result.current.mutate({
      projectId: "p4",
      benchId: 5,
      jigId: "feature-dev",
      agentPluginId: "claude-code",
      presetOverrides: { mode: "plan" },
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(CREATE_TERMINAL)).toEqual([
      {
        path: "/projects/p4/benches/5/terminals",
        body: {
          jigId: "feature-dev",
          agentPluginId: "claude-code",
          presetOverrides: { mode: "plan" },
          appTheme: "light",
        },
      },
    ]);
  });
});

describe("useDestroyTerminal", () => {
  it("calls destroyTerminal and invalidates sessions query", async () => {
    server.answer("DELETE /projects/:projectId/benches/:benchId/terminals/:sessionId", undefined);

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useDestroyTerminal(), { queryClient });
    result.current.mutate({ projectId: "p1", benchId: 1, sessionId: "sess-1" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      server.requests("DELETE /projects/:projectId/benches/:benchId/terminals/:sessionId"),
    ).toEqual([{ path: "/projects/p1/benches/1/terminals/sess-1" }]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["terminals", "p1", 1] });
  });
});
