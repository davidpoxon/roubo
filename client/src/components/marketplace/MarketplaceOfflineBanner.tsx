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
//   (a) the marketplace is unreachable, or it sent a catalog that Roubo refused
//       (#2083), and the last verified catalog is shown,
//   (b) how stale that catalog is ("fetched 2h ago"). The props
//       are those of the first-party catalog. A null `fetchedAt` means that no copy
//       of it is shown: none is saved, as on a first launch with no network, or
//       Roubo refused the saved one, and (a) says which (#2015, #2083). Plugins of a
//       third-party source can still be on the page,
//   (c) installed plugins remain available, new installs are paused until the
//       marketplace sends a catalog that can be verified again.
// It renders only when `source !== "network"`; on reconnect the source flips back
// to "network" and the banner clears (CPHM-TC-051 S006).

/**
 * Format an ISO fetch timestamp as a coarse "ago" string ("just now", "5m ago",
 * "2h ago", "3d ago"). Returns null when there is no timestamp that can be read,
 * so the caller says that no saved copy is shown.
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
  // (a) what is wrong with the marketplace. One of the three endings below follows it.
  unreachable: "The marketplace is unreachable",
  refused: "The marketplace sent a catalog that Roubo could not verify",
  // The last verified catalog is shown, with its staleness (b), or why it is not.
  savedCopyShown: (ago: string) => `. Showing the last verified catalog, fetched ${ago}.`,
  noSavedCopy: ", and there is no saved copy of its catalog.",
  savedCopyRefused: ", and the saved copy of its catalog could not be verified or read.",
  // (c) installed plugins stay available, new installs paused until reconnect.
  pausedOffline:
    "Installed plugins remain available; new installs are paused until you're back online.",
  pausedRefused:
    "Installed plugins remain available; new installs are paused until the marketplace sends a catalog that Roubo can verify.",
};

export default function MarketplaceOfflineBanner({
  source,
  fetchedAt,
  refused = [],
}: {
  source: MarketplaceCatalogSource;
  fetchedAt: string | null;
  /** The catalogs that Roubo read and could not verify, if any. */
  refused?: MarketplaceCatalogSource[];
}) {
  // Only a degraded source shows the banner; a live "network" catalog clears it.
  if (source === "network") return null;

  const ago = formatFetchedAgo(fetchedAt);
  const answered = refused.includes("network");
  const noCopy = refused.includes("cache") ? STRINGS.savedCopyRefused : STRINGS.noSavedCopy;
  const lead =
    (answered ? STRINGS.refused : STRINGS.unreachable) +
    (ago === null ? noCopy : STRINGS.savedCopyShown(ago));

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
          {answered ? STRINGS.pausedRefused : STRINGS.pausedOffline}
        </p>
      </div>
    </div>
  );
}
