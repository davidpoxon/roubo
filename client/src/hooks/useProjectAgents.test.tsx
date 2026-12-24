import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { passTime, useFakeClock } from "../test/fake-clock";
import { useProjectAgents, useSaveProjectAgentOverride } from "./useProjectAgents";
import { PROBE_POLL_INTERVAL_MS } from "./useAgentPlugins";
import { refusal, server } from "../test/fake-server";
import type { ProjectAgentsResponse, ProjectAgentState } from "@roubo/shared";

const SAVE_PROJECT_AGENT_OVERRIDE = "PUT /projects/:projectId/agents/:pluginId/config";

const PAYLOAD: ProjectAgentsResponse = {
  agents: [
    {
      id: "claude-code",
      name: "Claude Code",
      configSchema: { type: "object", properties: { model: { type: "string" } } },
      appDefaults: { model: "opus" },
      overrides: { model: "sonnet" },
      effective: { model: "sonnet" },
      unavailable: null,
      misconfigured: null,
    },
  ],
  orphanedOverrides: [],
};

describe("useProjectAgents", () => {
  it("fetches under a query key scoped to the project id", async () => {
    server.answer("GET /projects/:projectId/agents", PAYLOAD);

    const queryClient = makeQueryClient();
    const { result } = renderHookWithProviders(() => useProjectAgents("demo"), {
      queryClient,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(server.requests("GET /projects/:projectId/agents")).toEqual([
      { path: "/projects/demo/agents" },
    ]);
    expect(queryClient.getQueryData(["project-agents", "demo"])).toEqual(PAYLOAD);
  });

  it("returns an empty list cleanly when no agent plugin is installed", async () => {
    server.answer("GET /projects/:projectId/agents", {
      agents: [],
      orphanedOverrides: [],
    });

    const { result } = renderHookWithProviders(() => useProjectAgents("demo"));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isError).toBe(false);
    expect(result.current.data).toEqual({ agents: [], orphanedOverrides: [] });
  });

  it("surfaces orphaned overrides alongside the agents (AP-TC-008)", async () => {
    server.answer("GET /projects/:projectId/agents", {
      agents: [],
      orphanedOverrides: [{ pluginId: "ghost-agent", reason: "not-installed" }],
    });

    const { result } = renderHookWithProviders(() => useProjectAgents("demo"));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data?.orphanedOverrides).toEqual([
      { pluginId: "ghost-agent", reason: "not-installed" },
    ]);
  });
});

describe("useProjectAgents: choice-probe polling (APCC-TC-024)", () => {
  // The poll interval passes on a fake clock, so no test waits for it.
  beforeEach(() => {
    useFakeClock();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function withProbe(
    state: "loading" | "resolved" | "failed",
    unavailable: ProjectAgentState["unavailable"] = null,
  ) {
    return {
      ...PAYLOAD,
      agents: [{ ...PAYLOAD.agents[0], unavailable, choiceProbes: { model: { state } } }],
    };
  }

  it("re-reads while a probe is loading and stops once every probe settles", async () => {
    server.answer("GET /projects/:projectId/agents", withProbe("loading"), withProbe("resolved"));

    const { result } = renderHookWithProviders(() => useProjectAgents("demo"));

    await waitFor(() =>
      expect(result.current.data?.agents[0]?.choiceProbes?.model?.state).toBe("loading"),
    );
    expect(server.requests("GET /projects/:projectId/agents")).toHaveLength(1);
    await passTime(PROBE_POLL_INTERVAL_MS);
    await waitFor(() =>
      expect(result.current.data?.agents[0]?.choiceProbes?.model?.state).toBe("resolved"),
    );
    expect(server.requests("GET /projects/:projectId/agents")).toHaveLength(2);

    await passTime(PROBE_POLL_INTERVAL_MS * 2);
    expect(server.requests("GET /projects/:projectId/agents")).toHaveLength(2);
  });

  it("does not poll for an unavailable agent, whose probe the server never warms", async () => {
    server.answer(
      "GET /projects/:projectId/agents",
      withProbe("loading", { reason: "not-consented", message: "x" }),
    );

    const { result } = renderHookWithProviders(() => useProjectAgents("demo"));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await passTime(PROBE_POLL_INTERVAL_MS * 2);
    expect(server.requests("GET /projects/:projectId/agents")).toHaveLength(1);
  });
});

describe("useSaveProjectAgentOverride", () => {
  it("saves against the project and plugin it was scoped to", async () => {
    server.answer(SAVE_PROJECT_AGENT_OVERRIDE, {
      projectId: "demo",
      pluginId: "claude-code",
      overrides: {},
      effective: {},
    });

    const { result } = renderHookWithProviders(() =>
      useSaveProjectAgentOverride("demo", "claude-code"),
    );
    await act(async () => {
      result.current.mutate({ model: "sonnet" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(SAVE_PROJECT_AGENT_OVERRIDE)).toEqual([
      { path: "/projects/demo/agents/claude-code/config", body: { config: { model: "sonnet" } } },
    ]);
  });

  it("invalidates only its own project's query on success", async () => {
    server.answer(SAVE_PROJECT_AGENT_OVERRIDE, {
      projectId: "demo",
      pluginId: "claude-code",
      overrides: {},
      effective: {},
    });

    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(
      () => useSaveProjectAgentOverride("demo", "claude-code"),
      { queryClient },
    );
    await act(async () => {
      result.current.mutate({});
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["project-agents", "demo"],
    });
  });

  it("surfaces a rejected override as an error rather than silently succeeding", async () => {
    server.answer(
      SAVE_PROJECT_AGENT_OVERRIDE,
      refusal(400, {
        error: "Invalid agent configuration",
        fieldErrors: [{ path: "model", message: "Unknown value" }],
      }),
    );

    const { result } = renderHookWithProviders(() =>
      useSaveProjectAgentOverride("demo", "claude-code"),
    );
    await act(async () => {
      result.current.mutate({ model: "nonsense" });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isSuccess).toBe(false);
  });
});
