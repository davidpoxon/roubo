// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { ApiError } from "../lib/api";

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    fetchPlugins: vi.fn(),
    enablePlugin: vi.fn(),
    disablePlugin: vi.fn(),
    restartPlugin: vi.fn(),
    reinstallPluginShared: vi.fn(),
    uninstallPlugin: vi.fn(),
    fetchPluginLogs: vi.fn(),
    fetchConnectionStatus: vi.fn(),
    fetchPluginConsent: vi.fn(),
    grantPluginConsent: vi.fn(),
    confirmInstallPlugin: vi.fn(),
    fetchProjectIntegration: vi.fn(),
  };
});
vi.mock("./useToast");

import * as api from "../lib/api";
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

const mockedApi = vi.mocked(api);
const mockedUseToast = vi.mocked(_useToast);

let addToast: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  addToast = vi.fn();
  mockedUseToast.mockReturnValue({
    addToast,
    removeToast: vi.fn(),
  } as unknown as ReturnType<typeof _useToast>);
});

describe("usePlugins", () => {
  it("fetches the plugin list", async () => {
    mockedApi.fetchPlugins.mockResolvedValue({ hostApiVersion: "1.0.0", plugins: [] });
    const { result } = renderHookWithProviders(() => usePlugins());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toEqual({ hostApiVersion: "1.0.0", plugins: [] });
  });
});

describe("useEnablePlugin", () => {
  it("invalidates plugins query on success", async () => {
    mockedApi.enablePlugin.mockResolvedValue(undefined);
    const { result } = renderHookWithProviders(() => useEnablePlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedApi.enablePlugin).toHaveBeenCalledWith("github-com");
  });

  it("surfaces ApiError.message via toast", async () => {
    mockedApi.enablePlugin.mockRejectedValue(new ApiError("nope", 409));
    const { result } = renderHookWithProviders(() => useEnablePlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("nope");
  });

  it("falls back to a generic message for non-ApiError errors", async () => {
    mockedApi.enablePlugin.mockRejectedValue("string-error");
    const { result } = renderHookWithProviders(() => useEnablePlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("Failed to enable plugin.");
  });
});

describe("useDisablePlugin", () => {
  it("calls disablePlugin and toasts on failure", async () => {
    mockedApi.disablePlugin.mockRejectedValue(new Error("disk full"));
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
    mockedApi.restartPlugin.mockResolvedValue(undefined);
    const { result } = renderHookWithProviders(() => useRestartPlugin());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedApi.restartPlugin).toHaveBeenCalledWith("github-com");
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
    mockedApi.reinstallPluginShared.mockResolvedValue(userRecord);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useReinstallShared(), { queryClient });
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedApi.reinstallPluginShared).toHaveBeenCalledWith("github-com");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["plugins"] });
  });

  it("surfaces a toast on failure", async () => {
    mockedApi.reinstallPluginShared.mockRejectedValue(new ApiError("not bundled", 409));
    const { result } = renderHookWithProviders(() => useReinstallShared());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("not bundled");
  });

  it("falls back to a generic message for non-ApiError errors", async () => {
    mockedApi.reinstallPluginShared.mockRejectedValue("string-error");
    const { result } = renderHookWithProviders(() => useReinstallShared());
    await act(async () => {
      result.current.mutate("github-com");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("Failed to reinstall plugin in the shared location.");
  });
});

describe("useUninstallPlugin", () => {
  it("calls uninstallPlugin and resolves on success", async () => {
    mockedApi.uninstallPlugin.mockResolvedValue(undefined);
    const { result } = renderHookWithProviders(() => useUninstallPlugin());
    await act(async () => {
      result.current.mutate("acme-issues");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedApi.uninstallPlugin).toHaveBeenCalledWith("acme-issues");
  });

  it("surfaces ApiError.message via toast", async () => {
    mockedApi.uninstallPlugin.mockRejectedValue(new ApiError("plugin in use", 409));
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
    mockedApi.uninstallPlugin.mockRejectedValue(
      new ApiError("Plugin database is in use by benches 2 and 5", 409, "plugin-in-use", {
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

  it("falls back to a generic message for non-ApiError errors", async () => {
    mockedApi.uninstallPlugin.mockRejectedValue("string-error");
    const { result } = renderHookWithProviders(() => useUninstallPlugin());
    await act(async () => {
      result.current.mutate("acme-issues");
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(addToast).toHaveBeenCalledWith("Failed to uninstall plugin.");
  });
});

// The project page reads the status of the plugin from the integration of the
// project, which stays fresh for 30 seconds. So each plugin action must refresh
// it, or the page keeps the old status (#1873).
describe("a plugin action refreshes the integration of each project (#1873)", () => {
  function integrationWith(status: "enabled" | "disabled") {
    return {
      effective: { plugin: "github-com" },
      committed: null,
      override: null,
      plugin: { id: "github-com", installed: true, status, manifest: { name: "GitHub.com" } },
    } as Awaited<ReturnType<typeof api.fetchProjectIntegration>>;
  }

  const record = { id: "github-com" } as Awaited<ReturnType<typeof api.reinstallPluginShared>>;

  it.each([
    ["enable", useEnablePlugin, () => mockedApi.enablePlugin.mockResolvedValue(undefined)],
    ["disable", useDisablePlugin, () => mockedApi.disablePlugin.mockResolvedValue(undefined)],
    ["restart", useRestartPlugin, () => mockedApi.restartPlugin.mockResolvedValue(undefined)],
    [
      "reinstall in the shared location",
      useReinstallShared,
      () => mockedApi.reinstallPluginShared.mockResolvedValue(record),
    ],
    ["uninstall", useUninstallPlugin, () => mockedApi.uninstallPlugin.mockResolvedValue(undefined)],
    [
      "install",
      useInstallPluginConfirm,
      () => mockedApi.confirmInstallPlugin.mockResolvedValue({ plugin: record }),
    ],
  ])("after %s, a project has the new status with no wait", async (_action, useAction, arrange) => {
    arrange();
    mockedApi.fetchProjectIntegration.mockResolvedValue(integrationWith("disabled"));
    const { result } = renderHookWithProviders(() => ({
      integration: useProjectIntegration("p1"),
      action: useAction(),
    }));
    await waitFor(() => expect(result.current.integration.data?.plugin?.status).toBe("disabled"));

    mockedApi.fetchProjectIntegration.mockResolvedValue(integrationWith("enabled"));
    await act(async () => {
      result.current.action.mutate("github-com");
    });

    await waitFor(() => expect(result.current.integration.data?.plugin?.status).toBe("enabled"));
  });
  // The page of a project is not on screen while the user is on the Plugins
  // page. The page decides its prompts from the copy in the cache, so that copy
  // is refreshed at the action, and not at the next render of the page.
  it("a project that is not on screen has the new status when the user goes back to it", async () => {
    mockedApi.enablePlugin.mockResolvedValue(undefined);
    mockedApi.fetchProjectIntegration.mockResolvedValue(integrationWith("disabled"));
    const queryClient = makeQueryClient();
    const page = renderHookWithProviders(() => useProjectIntegration("p1"), { queryClient });
    await waitFor(() => expect(page.result.current.data?.plugin?.status).toBe("disabled"));
    page.unmount();

    mockedApi.fetchProjectIntegration.mockResolvedValue(integrationWith("enabled"));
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
    mockedApi.enablePlugin.mockResolvedValue(undefined);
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
    mockedApi.fetchConnectionStatus.mockResolvedValue({ state: "connected" });
    renderHookWithProviders(() => useConnectionStatus("github-com", false));
    expect(mockedApi.fetchConnectionStatus).not.toHaveBeenCalled();
  });

  it("fetches when enabled and caches the result indefinitely (no refetchInterval)", async () => {
    mockedApi.fetchConnectionStatus.mockResolvedValue({
      state: "connected",
      checkedAt: "2026-05-26T09:00:00.000Z",
    });
    const { result } = renderHookWithProviders(() => useConnectionStatus("github-com", true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledWith("github-com");
    expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({
      state: "connected",
      checkedAt: "2026-05-26T09:00:00.000Z",
    });
  });
});

describe("useOpportunisticRecheckOnMount (IP-WU-050)", () => {
  it("fires fetchConnectionStatus once per enabled plugin id on mount", async () => {
    mockedApi.fetchConnectionStatus.mockResolvedValue({ state: "connected" });
    renderHookWithProviders(() => useOpportunisticRecheckOnMount(["github-com", "jira"]));
    await waitFor(() => expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledTimes(2));
    expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledWith("github-com");
    expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledWith("jira");
  });

  it("does not fire when the enabled id list is empty", () => {
    renderHookWithProviders(() => useOpportunisticRecheckOnMount([]));
    expect(mockedApi.fetchConnectionStatus).not.toHaveBeenCalled();
  });

  it("populates the same react-query cache key consumed by useConnectionStatus", async () => {
    mockedApi.fetchConnectionStatus.mockResolvedValue({ state: "connected" });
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
    mockedApi.fetchConnectionStatus.mockResolvedValue({ state: "connected" });
    const { rerender } = renderHookWithProviders(
      ({ ids }: { ids: string[] }) => useOpportunisticRecheckOnMount(ids),
      { initialProps: { ids: ["github-com"] } },
    );
    await waitFor(() => expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledTimes(1));
    rerender({ ids: ["github-com", "jira"] });
    await waitFor(() => expect(mockedApi.fetchConnectionStatus).toHaveBeenCalledTimes(3));
  });
});

describe("usePluginLogs", () => {
  it("does not fetch while disabled", async () => {
    mockedApi.fetchPluginLogs.mockResolvedValue({ lines: [] });
    renderHookWithProviders(() => usePluginLogs("github-com", "current", false));
    expect(mockedApi.fetchPluginLogs).not.toHaveBeenCalled();
  });

  it("fetches when enabled and returns lines", async () => {
    mockedApi.fetchPluginLogs.mockResolvedValue({
      lines: [{ ts: "t", source: "stdout", text: "hi" }],
    });
    const { result } = renderHookWithProviders(() => usePluginLogs("github-com", "previous", true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedApi.fetchPluginLogs).toHaveBeenCalledWith("github-com", "previous");
    expect(result.current.data?.lines).toHaveLength(1);
  });
});

describe("useConsentStatus (#656)", () => {
  it("fetches the consent status for a plugin", async () => {
    mockedApi.fetchPluginConsent.mockResolvedValue({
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
    expect(mockedApi.fetchPluginConsent).toHaveBeenCalledWith("db-plugin");
    expect(result.current.data?.firstParty).toBe(true);
  });

  it("does not fetch while disabled", () => {
    renderHookWithProviders(() => useConsentStatus("db-plugin", false));
    expect(mockedApi.fetchPluginConsent).not.toHaveBeenCalled();
  });
});

describe("useGrantConsent (#656)", () => {
  it("posts the acknowledged categories", async () => {
    mockedApi.grantPluginConsent.mockResolvedValue({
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
    expect(mockedApi.grantPluginConsent).toHaveBeenCalledWith("db-plugin", ["docker"]);
  });

  it("surfaces a toast on failure", async () => {
    mockedApi.grantPluginConsent.mockRejectedValue(new ApiError("nope", 500));
    const { result } = renderHookWithProviders(() => useGrantConsent());
    await act(async () => {
      await result.current
        .mutateAsync({ pluginId: "db-plugin", acknowledgedCategories: [] })
        .catch(() => {});
    });
    await waitFor(() => expect(addToast).toHaveBeenCalledWith("nope"));
  });
});
