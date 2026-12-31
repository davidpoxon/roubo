import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunningSession } from "@roubo/shared";
import { refusal, server } from "../test/fake-server";
import {
  makeQueryClient,
  makeRetryingQueryClient,
  renderHookWithProviders,
} from "../test/renderWithProviders";
import { useRunningSessions } from "./useRunningSessions";

afterEach(() => {
  vi.useRealTimers();
});

describe("useRunningSessions", () => {
  it("gives the work that starts while the dialog is open", async () => {
    vi.useFakeTimers();
    const session: RunningSession = {
      projectId: "p1",
      projectName: "Lantern",
      benchId: 2,
      benchName: "Bench 2",
      sessionId: "1",
      kind: "agent",
      label: "fix-port-collision",
    };
    server.answer("GET /running-sessions", [], [session]);
    const { result } = renderHookWithProviders(() => useRunningSessions());
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toEqual({ status: "known", sessions: [] });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(result.current).toEqual({ status: "known", sessions: [session] });
  });

  it("stays failed while it reads the work again after a refusal, until an answer comes", async () => {
    vi.useFakeTimers();
    server.answer("GET /running-sessions", refusal(500, "Internal Server Error"));
    const { result } = renderHookWithProviders(() => useRunningSessions());
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toEqual({ status: "failed" });
    const { release } = server.hold("GET /running-sessions");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(server.requests("GET /running-sessions")).toHaveLength(2);
    expect(result.current).toEqual({ status: "failed" });
    release([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toEqual({ status: "known", sessions: [] });
  });

  it("does not give the old list while it reads the work again", async () => {
    const queryClient = makeQueryClient();
    server.answer("GET /running-sessions", []);
    const first = renderHookWithProviders(() => useRunningSessions(), { queryClient });
    await waitFor(() => expect(first.result.current).toEqual({ status: "known", sessions: [] }));
    first.unmount();
    await waitFor(() => expect(queryClient.getQueryCache().getAll()).toEqual([]));

    server.hold("GET /running-sessions");
    const second = renderHookWithProviders(() => useRunningSessions(), { queryClient });
    expect(second.result.current).toEqual({ status: "pending" });
  });

  it("fails at the first refusal, because the user waits for the answer", async () => {
    server.answer("GET /running-sessions", refusal(500, "Internal Server Error"), []);
    const { result } = renderHookWithProviders(() => useRunningSessions(), {
      queryClient: makeRetryingQueryClient(),
    });
    await waitFor(() => expect(result.current).toEqual({ status: "failed" }));
    expect(server.requests("GET /running-sessions")).toHaveLength(1);
  });
});
