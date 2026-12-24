import { describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import {
  marketplaceQueryKey,
  useMarketplaceCatalog,
  useMarketplaceInstallConfirm,
  useRegisterMarketplaceSource,
} from "./useMarketplace";
import { useProjectIntegration } from "./useProjectIntegration";
import { useMarketplaceSources } from "./useMarketplaceSources";
import type { MarketplaceCatalogResponse } from "@roubo/shared";
import { refusal, server } from "../test/fake-server";
import { makeIntegration } from "../test/integration";
import { makePluginRecord } from "../../../shared/test/plugins";

// The marketplace catalog query is cached per filter combination, so the key has
// to carry every param that changes the server's answer. #962 added the
// source filter (sourceId): without it in the key, scoping the merged list to one
// source would read back another source's cached listings.

describe("marketplaceQueryKey", () => {
  it("defaults every absent filter to its unscoped sentinel", () => {
    expect(marketplaceQueryKey({})).toEqual(["marketplace", "", "all", "all"]);
  });

  it("carries q, kind, and sourceId", () => {
    expect(
      marketplaceQueryKey({ q: "ghe", kind: "integration", sourceId: "acme-1a2b3c4d" }),
    ).toEqual(["marketplace", "ghe", "integration", "acme-1a2b3c4d"]);
  });

  it("distinguishes two sources that differ only by sourceId", () => {
    const firstParty = marketplaceQueryKey({ sourceId: "first-party" });
    const acme = marketplaceQueryKey({ sourceId: "acme-1a2b3c4d" });
    expect(firstParty).not.toEqual(acme);
  });

  it("distinguishes an unscoped list from a list scoped to one source", () => {
    expect(marketplaceQueryKey({})).not.toEqual(marketplaceQueryKey({ sourceId: "acme-1a2b3c4d" }));
  });
});

// The Browse screen renders the source filter chips from the catalog response
// itself, and sourceId is part of the query key, so a chip click starts a fresh
// query. Without previous data held across that key change the response would go
// undefined mid-flight and the chip row would unmount under the user, taking
// keyboard focus and the "All sources" way back with it (#962).
describe("useMarketplaceCatalog", () => {
  function response(over: Partial<MarketplaceCatalogResponse> = {}): MarketplaceCatalogResponse {
    return {
      curated: true,
      listings: [],
      source: "network",
      fetchedAt: "2026-07-02T00:00:00.000Z",
      sources: [
        {
          id: "first-party",
          url: "https://roubo.dev/catalog.json",
          label: "Roubo first-party",
          source: "network",
          fetchedAt: "2026-07-02T00:00:00.000Z",
          unavailable: false,
        },
      ],
      ...over,
    };
  }

  it("holds the previous response while a newly scoped query is in flight", async () => {
    const merged = response();
    server.answer("GET /marketplace/plugins", merged);
    const { result, rerender } = renderHookWithProviders(
      ({ sourceId }: { sourceId?: string }) => useMarketplaceCatalog({ sourceId }),
      { initialProps: {} as { sourceId?: string } },
    );
    await waitFor(() => expect(result.current.data).toEqual(merged));

    // Scope to one source: a new key, and a request that has not resolved yet.
    const next = server.hold("GET /marketplace/plugins");
    rerender({ sourceId: "acme-1a2b3c4d" });

    // The chips render from data.sources, so data must survive the key change.
    expect(result.current.data).toEqual(merged);

    // Distinguishable from the placeholder, so this can only pass once the scoped
    // response has actually replaced the held data.
    const scoped = response({ fetchedAt: "2026-07-03T00:00:00.000Z", sources: merged.sources });
    next.release(scoped);
    await waitFor(() => expect(result.current.data).toEqual(scoped));
    expect(result.current.data).not.toEqual(merged);
  });
});

// Registering a third-party marketplace source (CPHMTP-FR-002, #975). The
// mutation is the consent write: it must run only when the dialog's container
// fires it, and a new source changes the merged catalog and its `sources` array,
// so the marketplace key tree has to be re-read afterwards.
describe("useRegisterMarketplaceSource", () => {
  const created = {
    id: "marketplace-acme-example-1a2b3c4d",
    url: "https://marketplace.acme.example/catalog.json",
    hasCredential: false,
    registeredAt: "2026-07-02T00:00:00.000Z",
  };

  it("registers nothing until the mutation is fired (CPHMTP-NFR-003)", () => {
    renderHookWithProviders(() => useRegisterMarketplaceSource());
    expect(server.requests("POST /marketplace/sources")).toEqual([]);
  });

  it("passes the consented url, credential, and allow-http opt-in through", async () => {
    server.answer("POST /marketplace/sources", { ...created, hasCredential: true });
    const { result } = renderHookWithProviders(() => useRegisterMarketplaceSource());

    result.current.mutate({ url: created.url, credential: "tok-abc", allowHttp: true });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /marketplace/sources")).toEqual([
      {
        path: "/marketplace/sources",
        body: {
          url: created.url,
          credential: "tok-abc",
          allowHttp: true,
        },
      },
    ]);
    expect(result.current.data).toEqual({ ...created, hasCredential: true });
  });

  it("invalidates the marketplace key tree once a source is registered", async () => {
    server.answer("POST /marketplace/sources", created);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useRegisterMarketplaceSource(), {
      queryClient,
    });

    result.current.mutate({ url: created.url });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["marketplace"] });
  });

  it("refetches the Marketplaces settings list once a source is registered (#976)", async () => {
    // The settings list is keyed ["marketplace-sources"], a sibling of the
    // ["marketplace"] prefix rather than a child, so the key-tree invalidation
    // above does NOT reach it. Assert the real refetch: a spy on invalidateQueries
    // would pass even if the key never matched a live query.
    server.answer("POST /marketplace/sources", created);
    server.answer("GET /marketplace/sources", { sources: [] });

    const { result } = renderHookWithProviders(() => ({
      register: useRegisterMarketplaceSource(),
      list: useMarketplaceSources(),
    }));
    await waitFor(() => expect(result.current.list.data).toEqual({ sources: [] }));

    server.answer("GET /marketplace/sources", { sources: [created] });
    result.current.register.mutate({ url: created.url });

    await waitFor(() => expect(result.current.register.isSuccess).toBe(true));
    await waitFor(() => expect(result.current.list.data).toEqual({ sources: [created] }));
  });

  it("does not invalidate when the registration is refused", async () => {
    server.answer(
      "POST /marketplace/sources",
      refusal(400, { error: "Invalid source URL", code: "invalid-url" }),
    );
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useRegisterMarketplaceSource(), {
      queryClient,
    });

    result.current.mutate({ url: "not-a-url" });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(invalidate).not.toHaveBeenCalled();
  });
});

// The project page reads the status of the plugin from the integration of the
// project, which stays fresh for 30 seconds (#1873).
describe("useMarketplaceInstallConfirm", () => {
  function integrationWith(installed: boolean) {
    return makeIntegration({
      effective: { plugin: "acme-issues" },
      plugin: {
        id: "acme-issues",
        installed,
        status: installed ? "enabled" : null,
        manifest: { name: "Acme Issues" },
      },
    });
  }

  it("after an install from the marketplace, a project has the new status with no wait (#1873)", async () => {
    server.answer("POST /plugins/install/:stagingToken/confirm", {
      plugin: makePluginRecord({ id: "acme-issues" }),
    });
    server.answer("GET /projects/:projectId/integration", integrationWith(false));
    const { result } = renderHookWithProviders(() => ({
      integration: useProjectIntegration("p1"),
      confirm: useMarketplaceInstallConfirm(),
    }));
    await waitFor(() => expect(result.current.integration.data?.plugin?.installed).toBe(false));

    server.answer("GET /projects/:projectId/integration", integrationWith(true));
    result.current.confirm.mutate("staging-token");

    await waitFor(() => expect(result.current.integration.data?.plugin?.installed).toBe(true));
  });
});
