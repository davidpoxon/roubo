// The registered marketplace sources, for a test that replaces the module
// `hooks/useMarketplaceSources` with a mock.
import { vi } from "vitest";
import type { MarketplaceSourceSummary } from "@roubo/shared";
import { useMarketplaceSources } from "../hooks/useMarketplaceSources";

/** The settings show these sources. */
export function setSources(sources: MarketplaceSourceSummary[]): void {
  vi.mocked(useMarketplaceSources).mockReturnValue({
    data: { sources },
    isSuccess: true,
    isLoading: false,
    error: null,
  } as unknown as ReturnType<typeof useMarketplaceSources>);
}
