import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import {
  marketplaceSourcesQueryKey,
  useMarketplaceSources,
  useRemoveMarketplaceSource,
} from "./useMarketplaceSources";
import { useMarketplaceCatalog } from "./useMarketplace";
import type { MarketplaceCatalogResponse, MarketplaceSourceSummary } from "@roubo/shared";
import { refusal, server } from "../test/fake-server";

// The Marketplaces settings section (#976) reads the registry through this
// hook. Removing a source changes which listings the merged Browse catalog
// serves, so the mutation must invalidate the catalog query too, not only the
// source list. Registration is covered in useMarketplace.test.tsx, next to the
// useRegisterMarketplaceSource hook that owns it (#975).

const ACME: MarketplaceSourceSummary = {
  id: "marketplace-acme-example-1a2b3c4d",
  url: "https://marketplace.acme.example/catalog.json",
  hasCredential: true,
  registeredAt: "2026-07-15T09:30:00.000Z",
};

const CATALOG: MarketplaceCatalogResponse = {
  curated: true,
  listings: [],
  source: "network",
  fetchedAt: "2026-07-15T09:30:00.000Z",
  sources: [],
};

describe("marketplaceSourcesQueryKey", () => {
  it("is a stable, unparameterised key (the list is never filtered)", () => {
    expect(marketplaceSourcesQueryKey()).toEqual(["marketplace-sources"]);
  });
});

describe("useMarketplaceSources", () => {
  it("returns the registered sources as the server listed them", async () => {
    const sources = [
      { ...ACME, id: "first-party", url: "https://roubo.dev/catalog.json", hasCredential: false },
      ACME,
    ];
    server.answer("GET /marketplace/sources", { sources });

    const { result } = renderHookWithProviders(() => useMarketplaceSources());
    await waitFor(() => expect(result.current.data).toEqual({ sources }));
  });

  it("surfaces a fetch failure to the caller", async () => {
    server.answer("GET /marketplace/sources", refusal(500, { error: "Internal Server Error" }));

    const { result } = renderHookWithProviders(() => useMarketplaceSources());
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
  });
});

describe("useRemoveMarketplaceSource", () => {
  it("deletes by id and refreshes the source list and the catalog", async () => {
    server.answer("GET /marketplace/sources", { sources: [ACME] });
    server.answer("GET /marketplace/plugins", CATALOG);
    server.answer("DELETE /marketplace/sources/:id");

    const { result } = renderHookWithProviders(() => ({
      remove: useRemoveMarketplaceSource(),
      list: useMarketplaceSources(),
      catalog: useMarketplaceCatalog({}),
    }));
    await waitFor(() => expect(result.current.list.data).toEqual({ sources: [ACME] }));
    await waitFor(() => expect(server.requests("GET /marketplace/plugins")).toHaveLength(1));

    server.answer("GET /marketplace/sources", { sources: [] });
    result.current.remove.mutate(ACME.id);

    await waitFor(() => expect(result.current.remove.isSuccess).toBe(true));
    expect(server.requests("DELETE /marketplace/sources/:id")).toEqual([
      { path: "/marketplace/sources/marketplace-acme-example-1a2b3c4d" },
    ]);
    await waitFor(() => expect(result.current.list.data).toEqual({ sources: [] }));
    // Removing a source drops its listings from Browse, so the catalog must
    // refetch here too, not just the source list.
    await waitFor(() => expect(server.requests("GET /marketplace/plugins")).toHaveLength(2));
  });
});
