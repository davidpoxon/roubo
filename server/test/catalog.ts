// Marketplace sources, and the entries and keys of their catalogs.
import type { KeyObject } from "node:crypto";
import type { MarketplaceCatalogEntry, MarketplaceSource } from "@roubo/shared";

/** An unsigned third-party source with no credential. */
export function makeSource(overrides: Partial<MarketplaceSource> = {}): MarketplaceSource {
  return {
    id: "acme",
    url: "https://example.invalid/acme/catalog.json",
    unsigned: true,
    hasCredential: false,
    allowHttp: false,
    registeredAt: "2026-06-28T00:00:00.000Z",
    ...overrides,
  };
}

/** The entry of a third-party component that a git source gives. */
export function catalogEntry(
  id: string,
  overrides: Partial<MarketplaceCatalogEntry> = {},
): MarketplaceCatalogEntry {
  return {
    id,
    name: id,
    kind: "component",
    version: "1.0.0",
    summary: `The plugin ${id}`,
    source: { type: "git", url: `https://example.invalid/${id}.git`, directory: `plugins/${id}` },
    provenance: `acme/plugins@${id}`,
    integrity: `sha256-${id}`,
    verified: false,
    ...overrides,
  };
}

/** `count` valid entries like `entry`, which together are over a small size cap. */
export function oversizedEntries(
  entry: MarketplaceCatalogEntry,
  count = 200,
): MarketplaceCatalogEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    ...entry,
    id: `padded-${i}`,
    summary: "x".repeat(512),
  }));
}

/** The public key as a catalog and a key ring carry it. */
export function spkiPem(publicKey: KeyObject): string {
  return publicKey.export({ type: "spki", format: "pem" }).toString();
}
