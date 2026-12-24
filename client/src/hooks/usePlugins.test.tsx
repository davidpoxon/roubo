import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
vi.mock("./useToast");
import { useToast as _useToast } from "./useToast";
import {
  usePlugins,
  useEnablePlugin,
  useDisablePlugin,
  useRestartPlugin,
  useReinstallShared,
  useUninstallPlugin,
  usePluginLogs,
  useConnectionStatus,
  useOpportunisticRecheckOnMount,
  connectionStatusQueryKey,
  useConsentStatus,
  useGrantConsent,
  useInstallPluginConfirm,
} from "./usePlugins";
import { useProjectIntegration } from "./useProjectIntegration";
import { refusal, server } from "../test/fake-server";
import { integrationWith } from "../test/integration";
import { makeGithubRecord } from "../../../shared/test/plugins";
const mockedUseToast = vi.mocked(_useToast);

let addToast: ReturnType<typeof vi.fn>;
beforeEach(() => {
  addToast = vi.fn();
  mockedUseToast.mockReturnValue({
    addToast,
    removeToast: vi.fn(),
  } as unknown as ReturnType<typeof _useToast>);
});

describe("usePlugins", () => {
  it("fetches the plugin list", async () => {
    server.answer("GET /plugins", { hostApiVersion: "1.0.0", plugins: [] });
    const { result } = renderHookWithProviders(() => usePlugins());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toEqual({ hostApiVersion: "1.0.0", plugins: [] });
  });
});

describe("useEnablePlugin", () => {
  it("invalidates plugins query on success", async () => {
    server.answer("POST /plugins/:pluginId/enable");
    const { result } = renderHookWithProviders(() => useEnablePlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /plugins/:pluginId/enable")).toEqual([
      { path: "/plugins/github-com/enable" },
    ]);
  });

  it("surfaces ApiError.message via toast", async () => {
    server.answer("POST /plugins/:pluginId/enable", refusal(409, { error: "nope" }));
    const { result } = renderHookWithProviders(() => useEnablePlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("nope");
  });
});

describe("useDisablePlugin", () => {
  it("calls disablePlugin and toasts on failure", async () => {
    server.answer("POST /plugins/:pluginId/disable", refusal(409, { error: "disk full" }));
    const { result } = renderHookWithProviders(() => useDisablePlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("disk full");
  });
});

describe("useRestartPlugin", () => {
  it("calls restartPlugin", async () => {
    server.answer("POST /plugins/:pluginId/restart");
    const { result } = renderHookWithProviders(() => useRestartPlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /plugins/:pluginId/restart")).toEqual([
      { path: "/plugins/github-com/restart" },
    ]);
  });
});

describe("useReinstallShared (#758)", () => {
  const userRecord = {
    id: "github-com",
    manifest: null,
    manifestPath: "/u/.roubo/plugins/github-com/roubo-plugin.yaml",
    pluginDir: "/u/.roubo/plugins/github-com",
    source: "user" as const,
    status: "enabled" as const,
    lastError: null,
    restartHistory: [],
    pid: 99,
  };

  it("calls reinstallPluginShared and invalidates the plugins query on success", async () => {
    server.answer("POST /plugins/:pluginId/reinstall-shared", userRecord);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useReinstallShared(), { queryClient });
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /plugins/:pluginId/reinstall-shared")).toEqual([
      { path: "/plugins/github-com/reinstall-shared" },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["plugins"] });
  });

  it("surfaces a toast on failure", async () => {
    server.answer(
      "POST /plugins/:pluginId/reinstall-shared",
      refusal(409, { error: "not bundled" }),
    );
    const { result } = renderHookWithProviders(() => useReinstallShared());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("not bundled");
  });
});

describe("useUninstallPlugin", () => {
  it("calls uninstallPlugin and resolves on success", async () => {
    server.answer("DELETE /plugins/:pluginId");
    const { result } = renderHookWithProviders(() => useUninstallPlugin());
    await act(async () => {
      result.current.mutate("acme-issues");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("DELETE /plugins/:pluginId")).toEqual([
      { path: "/plugins/acme-issues" },
    ]);
  });

  it("surfaces ApiError.message via toast", async () => {
    server.answer("DELETE /plugins/:pluginId", refusal(409, { error: "plugin in use" }));
    const { result } = renderHookWithProviders(() => useUninstallPlugin());
    await act(async () => {
      result.current.mutate("acme-issues");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("plugin in use");
  });

  it("HR-TC-017 shows the notice that names each bench when the plugin is in use", async () => {
    const notice =
      "Plugin database not removed. Benches 2 and 5 use it. Clear those benches first.";
    server.answer(
      "DELETE /plugins/:pluginId",
      refusal(409, {
        error: "Plugin database is in use by benches 2 and 5",
        code: "plugin-in-use",
        benchIds: [2, 5],
        notice,
      }),
    );
    const { result } = renderHookWithProviders(() => useUninstallPlugin());
    await act(async () => {
      result.current.mutate("database");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith(notice);
  });
});

// The project page reads the status of the plugin from the integration of the
// project, which stays fresh for 30 seconds. So each plugin action must refresh
// it, or the page keeps the old status (#1873).
describe("a plugin action refreshes the integration of each project (#1873)", () => {
  it.each([
    ["enable", useEnablePlugin, () => server.answer("POST /plugins/:pluginId/enable")],
    ["disable", useDisablePlugin, () => server.answer("POST /plugins/:pluginId/disable")],
    ["restart", useRestartPlugin, () => server.answer("POST /plugins/:pluginId/restart")],
    [
      "reinstall in the shared location",
      useReinstallShared,
      () => server.answer("POST /plugins/:pluginId/reinstall-shared", makeGithubRecord()),
    ],
    ["uninstall", useUninstallPlugin, () => server.answer("DELETE /plugins/:pluginId")],
    [
      "install",
      useInstallPluginConfirm,
      () =>
        server.answer("POST /plugins/install/:stagingToken/confirm", {
          plugin: makeGithubRecord(),
        }),
    ],
  ])("after %s, a project has the new status with no wait", async (_action, useAction, arrange) => {
    arrange();
    server.answer("GET /projects/:projectId/integration", integrationWith("disabled"));
    const { result } = renderHookWithProviders(() => ({
      integration: useProjectIntegration("p1"),
      action: useAction(),
    }));
    await waitFor(() => expect(result.current.integration.data?.plugin?.status).toBe("disabled"));

    server.answer("GET /projects/:projectId/integration", integrationWith("enabled"));
    await act(async () => {
      result.current.action.mutate("github-com");
    });

    await waitFor(() => expect(result.current.integration.data?.plugin?.status).toBe("enabled"));
  });

  // #1889: the server leaves a plugin that does not start at the status errored.
  it("after an enable that fails, a project has the status errored with no wait", async () => {
    server.answer("POST /plugins/:pluginId/enable", refusal(409, { error: "does not start" }));
    server.answer("GET /projects/:projectId/integration", integrationWith("disabled"));
    const { result } = renderHookWithProviders(() => ({
      integration: useProjectIntegration("p1"),
      action: useEnablePlugin(),
    }));
    await waitFor(() => expect(result.current.integration.data?.plugin?.status).toBe("disabled"));

    server.answer("GET /projects/:projectId/integration", integrationWith("errored"));
    await act(async () => {
      result.current.action.mutate("github-com");
    });

    await waitFor(() => expect(result.current.integration.data?.plugin?.status).toBe("errored"));
  });

  // The page of a project is not on screen while the user is on the Plugins
  // page. The page decides its prompts from the copy in the cache, so that copy
  // is refreshed at the action, and not at the next render of the page.
  it("a project that is not on screen has the new status when the user goes back to it", async () => {
    server.answer("POST /plugins/:pluginId/enable");
    server.answer("GET /projects/:projectId/integration", integrationWith("disabled"));
    const queryClient = makeQueryClient();
    const page = renderHookWithProviders(() => useProjectIntegration("p1"), { queryClient });
    await waitFor(() => expect(page.result.current.data?.plugin?.status).toBe("disabled"));
    page.unmount();

    server.answer("GET /projects/:projectId/integration", integrationWith("enabled"));
    const action = renderHookWithProviders(() => useEnablePlugin(), { queryClient });
    await act(async () => {
      action.result.current.mutate("github-com");
    });
    await waitFor(() =>
      expect(queryClient.getQueryData(["project-integration", "p1"])).toEqual(
        integrationWith("enabled"),
      ),
    );

    const back = renderHookWithProviders(() => useProjectIntegration("p1"), { queryClient });
    expect(back.result.current.data?.plugin?.status).toBe("enabled");
  });

  it("refreshes each query that a project gets from its integration plugin", async () => {
    server.answer("POST /plugins/:pluginId/enable");
    const queryClient = makeQueryClient();
    const keys = [
      ["issues", "p1", {}],
      ["filter-facets", "p1", "github-com"],
      ["sort-fields", "p1", "github-com"],
      ["facet-options", "p1", "label"],
      ["issue-types", "p1"],
      ["integration-source-candidates", "p1"],
      ["integration-status-categories", "p1"],
      ["github-derived-sources", "p1"],
      ["source-options", "p1"],
      ["bench-issue", "p1", 1],
    ];
    for (const key of keys) queryClient.setQueryData(key, { items: [] });
    const { result } = renderHookWithProviders(() => useEnablePlugin(), { queryClient });

    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const refreshed = keys.filter((key) => queryClient.getQueryState(key)?.isInvalidated);
    expect(refreshed).toEqual(keys);
  });
});

describe("useConnectionStatus (IP-WU-050)", () => {
  it("does not fetch while disabled (skips disabled plugins)", () => {
    renderHookWithProviders(() => useConnectionStatus("github-com", false));
    expect(server.requests("GET /plugins/:pluginId/connection-status")).toEqual([]);
  });

  it("fetches when enabled and caches the result indefinitely (no refetchInterval)", async () => {
    server.answer("GET /plugins/:pluginId/connection-status", {
      state: "connected",
      checkedAt: "2026-05-26T09:00:00.000Z",
    });
    const { result } = renderHookWithProviders(() => useConnectionStatus("github-com", true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /plugins/:pluginId/connection-status")).toEqual([
      { path: "/plugins/github-com/connection-status" },
    ]);
    expect(result.current.data).toEqual({
      state: "connected",
      checkedAt: "2026-05-26T09:00:00.000Z",
    });
  });
});

describe("useOpportunisticRecheckOnMount (IP-WU-050)", () => {
  it("fires fetchConnectionStatus once per enabled plugin id on mount", async () => {
    server.answer("GET /plugins/:pluginId/connection-status", { state: "connected" });
    renderHookWithProviders(() => useOpportunisticRecheckOnMount(["github-com", "jira"]));
    await waitFor(() =>
      expect(server.requests("GET /plugins/:pluginId/connection-status")).toHaveLength(2),
    );
    expect(server.requests("GET /plugins/:pluginId/connection-status")).toEqual([
      { path: "/plugins/github-com/connection-status" },
      { path: "/plugins/jira/connection-status" },
    ]);
  });

  it("does not fire when the enabled id list is empty", () => {
    renderHookWithProviders(() => useOpportunisticRecheckOnMount([]));
    expect(server.requests("GET /plugins/:pluginId/connection-status")).toEqual([]);
  });

  it("populates the same react-query cache key consumed by useConnectionStatus", async () => {
    server.answer("GET /plugins/:pluginId/connection-status", { state: "connected" });
    const queryClient = makeQueryClient();
    renderHookWithProviders(() => useOpportunisticRecheckOnMount(["github-com"]), {
      queryClient,
    });
    await waitFor(() =>
      expect(queryClient.getQueryData(connectionStatusQueryKey("github-com"))).toEqual({
        state: "connected",
      }),
    );
  });

  it("re-fires when the enabled id set changes", async () => {
    server.answer("GET /plugins/:pluginId/connection-status", { state: "connected" });
    const { rerender } = renderHookWithProviders(
      ({ ids }: { ids: string[] }) => useOpportunisticRecheckOnMount(ids),
      { initialProps: { ids: ["github-com"] } },
    );
    await waitFor(() =>
      expect(server.requests("GET /plugins/:pluginId/connection-status")).toHaveLength(1),
    );
    rerender({ ids: ["github-com", "jira"] });
    await waitFor(() =>
      expect(server.requests("GET /plugins/:pluginId/connection-status")).toHaveLength(3),
    );
  });
});

describe("usePluginLogs", () => {
  it("does not fetch while disabled", async () => {
    renderHookWithProviders(() => usePluginLogs("github-com", "current", false));
    expect(server.requests("GET /plugins/:pluginId/logs")).toEqual([]);
  });

  it("fetches when enabled and returns lines", async () => {
    server.answer("GET /plugins/:pluginId/logs", {
      lines: [{ ts: "t", source: "stdout", text: "hi" }],
    });
    const { result } = renderHookWithProviders(() => usePluginLogs("github-com", "previous", true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /plugins/:pluginId/logs")).toEqual([
      { path: "/plugins/github-com/logs?file=previous" },
    ]);
    expect(result.current.data?.lines).toHaveLength(1);
  });
});

describe("useConsentStatus (#656)", () => {
  it("fetches the consent status for a plugin", async () => {
    server.answer("GET /plugins/:pluginId/consent", {
      declared: {
        network: { hosts: [] },
        credentials: { slots: [] },
        filesystem: { paths: [] },
        processes: false,
      },
      firstParty: true,
    });
    const { result } = renderHookWithProviders(() => useConsentStatus("db-plugin"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /plugins/:pluginId/consent")).toEqual([
      { path: "/plugins/db-plugin/consent" },
    ]);
    expect(result.current.data?.firstParty).toBe(true);
  });

  it("does not fetch while disabled", () => {
    renderHookWithProviders(() => useConsentStatus("db-plugin", false));
    expect(server.requests("GET /plugins/:pluginId/consent")).toEqual([]);
  });
});

describe("useGrantConsent (#656)", () => {
  it("posts the acknowledged categories", async () => {
    server.answer("POST /plugins/:pluginId/consent", {
      pluginId: "db-plugin",
      acknowledgedCategories: ["docker"],
      consentedAt: "2026-06-21T00:00:00.000Z",
    });
    const { result } = renderHookWithProviders(() => useGrantConsent());
    await act(async () => {
      await result.current.mutateAsync({
        pluginId: "db-plugin",
        acknowledgedCategories: ["docker"],
      });
    });
    expect(server.requests("POST /plugins/:pluginId/consent")).toEqual([
      { path: "/plugins/db-plugin/consent", body: { acknowledgedCategories: ["docker"] } },
    ]);
  });

  it("surfaces a toast on failure", async () => {
    server.answer(
      "POST /plugins/:pluginId/consent",
      refusal(400, {
        error: "All declared permission categories must be acknowledged",
        declared: ["docker"],
      }),
    );
    const { result } = renderHookWithProviders(() => useGrantConsent());
    await act(async () => {
      await result.current
        .mutateAsync({ pluginId: "db-plugin", acknowledgedCategories: [] })
        .catch(() => {});
    });
    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(
        "All declared permission categories must be acknowledged",
      ),
    );
  });
});
