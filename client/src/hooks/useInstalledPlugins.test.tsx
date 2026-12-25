import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { useInstalledPlugins } from "./useInstalledPlugins";
import { usePlugins } from "./usePlugins";
import { server } from "../test/fake-server";
import { makeGithubRecord } from "../../../shared/test/plugins";

const PLUGINS = { hostApiVersion: "1.0.0", plugins: [makeGithubRecord()] };

describe("useInstalledPlugins", () => {
  it("returns the array shape produced by fetchInstalledPlugins", async () => {
    server.answer("GET /plugins", PLUGINS);
    const { result } = renderHookWithProviders(() => useInstalledPlugins(true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([
      { id: "github-com", name: "GitHub.com", status: "enabled", kind: "integration" },
    ]);
  });

  it("does not fetch while disabled", () => {
    renderHookWithProviders(() => useInstalledPlugins(false));
    expect(server.requests("GET /plugins")).toEqual([]);
  });

  // Regression: usePlugins and useInstalledPlugins previously shared the
  // queryKey ["plugins"] but returned different shapes (object vs array). When
  // usePlugins primed the cache from IssueQueuePanel, opening the Choose
  // integration dialog handed SwitchIntegrationDialog the object and crashed
  // with "(r ?? []).filter is not a function". The two hooks must use
  // distinct cache keys so neither inherits the other's data.
  it("uses a cache key isolated from usePlugins", async () => {
    server.answer("GET /plugins", PLUGINS);
    const queryClient = makeQueryClient();

    const { result: pluginsResult } = renderHookWithProviders(() => usePlugins(), {
      queryClient,
    });
    await waitFor(() => expect(pluginsResult.current.isSuccess).toBe(true));

    const { result: installedResult } = renderHookWithProviders(() => useInstalledPlugins(true), {
      queryClient,
    });
    await waitFor(() => expect(installedResult.current.isSuccess).toBe(true));

    expect(Array.isArray(installedResult.current.data)).toBe(true);
    expect(installedResult.current.data).toEqual([
      { id: "github-com", name: "GitHub.com", status: "enabled", kind: "integration" },
    ]);
    expect(server.requests("GET /plugins")).toHaveLength(2);
  });
});
