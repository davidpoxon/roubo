import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { refusal, server } from "../test/fake-server";
import {
  makeQueryClient,
  makeRetryingQueryClient,
  renderHookWithProviders,
} from "../test/renderWithProviders";
import { useRunningSessions } from "./useRunningSessions";

describe("useRunningSessions", () => {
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
