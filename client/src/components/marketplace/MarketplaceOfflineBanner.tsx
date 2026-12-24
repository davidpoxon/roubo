import { AlertTriangle } from "lucide-react";
import type { MarketplaceCatalogSource } from "@roubo/shared";

// Marketplace offline / staleness banner (CPHM-FR-009 / CPHM-NFR-003, issue
// #851; verifies CPHM-TC-043 S002 and CPHM-TC-051 S003). The catalog-client
// degrades NETWORK -> CACHE (bottoming out at an empty listing), and the route
// surfaces the served catalog's `source` / `fetchedAt`, so the Plugins view can
// tell the user it is offline and how stale the served catalog is.
//
// An attention banner: the accent-muted ground, accent-border edge, and
// accent-text message, with an AlertTriangle marker (matching the testbench
// StalenessBanner) signalling "needs attention".
// Distinct from that component's shared `staleness-banner` testid: this carries
// its own `marketplace-offline-banner` id so the two never collide.
//
// The banner states three things (the CPHM-TC-043 S002 observations):
//   (a) the marketplace is unreachable and the last verified catalog is shown,
//       or, when no catalog was ever fetched (first launch with no network, #2015),
//       that the marketplace is unreachable and no catalog was fetched yet. No text
//       may claim a catalog is shown when there is none,
//   (b) how stale that catalog is ("fetched 2h ago"); a listing with no fetch has
//       a null `fetchedAt` and the staleness clause is omitted,
//   (c) installed plugins remain available, new installs are paused until the
//       marketplace is reachable again.
// It renders only when `source !== "network"`; on reconnect the source flips back
// to "network" and the banner clears (CPHM-TC-051 S006).

/**
 * Format an ISO fetch timestamp as a coarse "ago" string ("just now", "5m ago",
 * "2h ago", "3d ago"). Returns null for a missing or unparseable timestamp (a
 * listing with no fetch), so the caller omits the staleness clause.
 */
function formatFetchedAgo(fetchedAt: string | null): string | null {
  if (fetchedAt === null) return null;
  const then = new Date(fetchedAt).getTime();
  if (Number.isNaN(then)) return null;
  const diffMs = Date.now() - then;
  if (diffMs < 60_000) return "just now";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const STRINGS = {
  // (a) unreachable + last verified catalog shown. The staleness clause (b) is
  // appended when a fetch timestamp is known (cache), omitted when there was none.
  unreachableWithFetch: (ago: string) =>
    `The marketplace is unreachable. Showing the last verified catalog, fetched ${ago}.`,
  unreachableNoCatalog: "The marketplace is unreachable. No catalog was fetched yet.",
  unreachableNoFetch: "The marketplace is unreachable. Showing the last verified catalog.",
  // (c) installed plugins stay available, new installs paused until reconnect.
  availability:
    "Installed plugins remain available; new installs are paused until you're back online.",
};

export default function MarketplaceOfflineBanner({
  source,
  fetchedAt,
  hasCatalog,
}: {
  source: MarketplaceCatalogSource;
  fetchedAt: string | null;
  // False when no catalog was ever fetched (no network and no cache): the served
  // listing is empty, so the banner must not say a catalog is shown.
  hasCatalog: boolean;
}) {
  // Only degraded sources (the marketplace was unreachable) show the banner; a
  // live "network" catalog clears it.
  if (source === "network") return null;

  const ago = formatFetchedAgo(fetchedAt);
  let lead: string;
  if (!hasCatalog) lead = STRINGS.unreachableNoCatalog;
  else if (ago === null) lead = STRINGS.unreachableNoFetch;
  else lead = STRINGS.unreachableWithFetch(ago);

  return (
    <div
      role="status"
      data-testid="marketplace-offline-banner"
      className="flex items-start gap-3 px-4 py-3 rounded-lg border border-accent-border bg-accent-muted"
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-accent-text" aria-hidden />
      <div className="flex-1 min-w-0 space-y-1">
        <p data-testid="marketplace-offline-banner-status" className="text-13 text-accent-text">
          {lead}
        </p>
        <p
          data-testid="marketplace-offline-banner-availability"
          className="text-13 text-accent-text"
        >
          {STRINGS.availability}
        </p>
      </div>
    </div>
  );
}
