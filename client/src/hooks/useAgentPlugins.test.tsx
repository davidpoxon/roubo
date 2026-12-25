import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { CHOICE_PROBE_TIMEOUT_MS } from "@roubo/shared";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { passTime, useFakeClock } from "../test/fake-clock";
import {
  PROBE_POLL_INTERVAL_MS,
  PROBE_POLL_MAX_READS,
  useAgentPlugins,
  useSaveAgentConfig,
} from "./useAgentPlugins";
import { refusal, server } from "../test/fake-server";
import type { AgentPluginsResponse } from "@roubo/shared";

describe("useAgentPlugins", () => {
  it("fetches the agent plugin list under the agent-plugins query key", async () => {
    const payload = {
      agents: [
        {
          id: "claude-code",
          name: "Claude Code",
          version: "1.0.0",
          unavailable: null,
          configSchema: { type: "object", properties: { model: { type: "string" } } },
          config: { model: "opus" },
        },
      ],
    };
    server.answer("GET /agents", payload);

    const queryClient = makeQueryClient();
    const { result } = renderHookWithProviders(() => useAgentPlugins(), { queryClient });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(server.requests("GET /agents")).toHaveLength(1);
    expect(result.current.data).toEqual(payload);
    expect(queryClient.getQueryData(["agent-plugins"])).toEqual(payload);
  });

  it("returns an empty list cleanly when no agent plugins are installed (AP-TC-012)", async () => {
    server.answer("GET /agents", { agents: [] });

    const { result } = renderHookWithProviders(() => useAgentPlugins());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isError).toBe(false);
    expect(result.current.data).toEqual({ agents: [] });
  });
});

describe("useAgentPlugins: choice-probe polling (#1274, APCC-TC-019)", () => {
  // The poll interval passes on a fake clock, so no test waits for it.
  beforeEach(() => {
    useFakeClock();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("leaves one poll's headroom between the host's kill and the 5 s bound at the field (APCC-NFR-002, APCC-TC-019)", () => {
    // The field sees the kill on its next read, up to one poll after it lands,
    // so the two together must fit inside the bound the field is held to.
    expect(CHOICE_PROBE_TIMEOUT_MS + PROBE_POLL_INTERVAL_MS).toBeLessThanOrEqual(5_000);
  });

  function agentWith(state: "loading" | "resolved" | "failed"): AgentPluginsResponse {
    return {
      agents: [
        {
          id: "probed-agent",
          name: "Probed Agent",
          version: "1.0.0",
          unavailable: null,
          configSchema: { type: "object", properties: { model: { type: "string" } } },
          config: {},
          choiceProbes: { model: { state } },
        },
      ],
    };
  }

  it("re-reads the list while a probe is loading and stops once every probe settles", async () => {
    server.answer("GET /agents", agentWith("loading"), agentWith("failed"));

    const { result } = renderHookWithProviders(() => useAgentPlugins());

    await waitFor(() =>
      expect(result.current.data?.agents[0]?.choiceProbes?.model?.state).toBe("loading"),
    );
    expect(server.requests("GET /agents")).toHaveLength(1);
    await passTime(PROBE_POLL_INTERVAL_MS);
    await waitFor(() =>
      expect(result.current.data?.agents[0]?.choiceProbes?.model?.state).toBe("failed"),
    );
    expect(server.requests("GET /agents")).toHaveLength(2);

    await passTime(PROBE_POLL_INTERVAL_MS * 2);
    expect(server.requests("GET /agents")).toHaveLength(2);
  });

  it("still polls a later loading episode after many earlier settled reads", async () => {
    server.answer("GET /agents", agentWith("resolved"));

    const queryClient = makeQueryClient();
    const { result } = renderHookWithProviders(() => useAgentPlugins(), { queryClient });
    // The test reads the list from the start, as a screen that draws it does:
    // a query tells its reader only of a change to a property that was read.
    const probeState = () => result.current.data?.agents[0]?.choiceProbes?.model?.state;
    await waitFor(() => expect(probeState()).toBe("resolved"));

    for (let i = 0; i < PROBE_POLL_MAX_READS + 2; i++) {
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ["agent-plugins"] });
      });
    }
    expect(queryClient.getQueryState(["agent-plugins"])?.dataUpdateCount).toBeGreaterThan(
      PROBE_POLL_MAX_READS,
    );

    server.answer("GET /agents", agentWith("loading"), agentWith("failed"));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["agent-plugins"] });
    });
    await waitFor(() => expect(probeState()).toBe("loading"));
    const readsAtLoading = server.requests("GET /agents").length;

    await passTime(PROBE_POLL_INTERVAL_MS);
    await waitFor(() => expect(probeState()).toBe("failed"));
    expect(server.requests("GET /agents")).toHaveLength(readsAtLoading + 1);
  });

  it("does not poll for an unavailable agent, whose probe the server never warms", async () => {
    const payload = agentWith("loading");
    server.answer("GET /agents", {
      agents: [
        {
          ...payload.agents[0],
          unavailable: { reason: "plugin-unavailable", message: "The plugin is not running." },
        },
      ],
    });

    const { result } = renderHookWithProviders(() => useAgentPlugins());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await passTime(PROBE_POLL_INTERVAL_MS * 2);
    expect(server.requests("GET /agents")).toHaveLength(1);
  });

  it("does not poll when no probe is loading", async () => {
    server.answer("GET /agents", agentWith("resolved"));

    const { result } = renderHookWithProviders(() => useAgentPlugins());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await passTime(PROBE_POLL_INTERVAL_MS * 2);
    expect(server.requests("GET /agents")).toHaveLength(1);
  });
});

describe("useSaveAgentConfig", () => {
  it("saves against the plugin id it was scoped to, and no other (AP-TC-009)", async () => {
    server.answer("PUT /agents/:pluginId/config", {
      pluginId: "claude-code",
      config: { model: "opus" },
    });

    const { result } = renderHookWithProviders(() => useSaveAgentConfig("claude-code"));
    await act(async () => {
      result.current.mutate({ model: "opus" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("PUT /agents/:pluginId/config")).toHaveLength(1);
    expect(server.requests("PUT /agents/:pluginId/config")).toEqual([
      { path: "/agents/claude-code/config", body: { config: { model: "opus" } } },
    ]);
  });

  it("invalidates the agent-plugins query on success so every card re-reads", async () => {
    server.answer("PUT /agents/:pluginId/config", { pluginId: "codex-cli", config: {} });

    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useSaveAgentConfig("codex-cli"), {
      queryClient,
    });
    await act(async () => {
      result.current.mutate({ sandbox: "workspace-write" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["agent-plugins"] });
  });

  it("surfaces a failed save as an error rather than silently succeeding", async () => {
    server.answer(
      "PUT /agents/:pluginId/config",
      refusal(400, {
        error: "Invalid agent configuration",
        fieldErrors: [{ path: "sandbox", message: "Unknown value" }],
      }),
    );

    const { result } = renderHookWithProviders(() => useSaveAgentConfig("codex-cli"));
    await act(async () => {
      result.current.mutate({ sandbox: "nonsense" });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isSuccess).toBe(false);
  });
});
