// What the marketplace serves: the built-in first-party source, the registered
// third-party source `ACME workplace`, and their plugins.
import {
  FIRST_PARTY_SOURCE_ID,
  type MarketplaceListing,
  type MarketplaceSourceStatus,
  type MarketplaceSourceSummary,
  type PluginManifest,
} from "@roubo/shared";
import { makeManifest, makePermissions } from "../../../shared/test/plugins";
import {
  FIRST_PARTY_LABEL,
  type PluginProvenance,
} from "../components/marketplace/plugin-provenance";
import { ApiError } from "../lib/api";

export const ACME_SOURCE_ID = "marketplace-acme-example-1a2b3c4d";
export const ACME_LABEL = "ACME workplace";

const FIRST_PARTY = {
  id: FIRST_PARTY_SOURCE_ID,
  url: "https://davidpoxon.github.io/roubo-plugins/catalog.json",
};
const ACME = { id: ACME_SOURCE_ID, url: "https://marketplace.acme.example/catalog.json" };

/** The sources as the settings list them. */
export const FIRST_PARTY_SUMMARY: MarketplaceSourceSummary = {
  ...FIRST_PARTY,
  hasCredential: false,
  registeredAt: "1970-01-01T00:00:00.000Z",
};
export const ACME_SUMMARY: MarketplaceSourceSummary = {
  ...ACME,
  hasCredential: true,
  registeredAt: "2026-07-15T09:30:00.000Z",
};

/** The sources as a catalog reports them, both read from the network. */
export const FIRST_PARTY_STATUS: MarketplaceSourceStatus = {
  ...FIRST_PARTY,
  label: "Roubo first-party",
  source: "network",
  fetchedAt: null,
  unavailable: false,
};
export const ACME_STATUS: MarketplaceSourceStatus = {
  ...ACME,
  label: ACME_LABEL,
  source: "network",
  fetchedAt: "2026-07-02T00:00:00.000Z",
  unavailable: false,
};

/** The component plugin `redis` of the first-party source, which is not installed. */
export function listing(over: Partial<MarketplaceListing> = {}): MarketplaceListing {
  return {
    id: "redis",
    name: "Redis",
    kind: "component",
    version: "1.3.0",
    summary: "A Redis cache component.",
    source: { type: "git", url: "https://example.com/redis.git" },
    provenance: "roubo/plugins@redis",
    integrity: "sha256-redis",
    verified: true,
    installed: false,
    installedVersion: null,
    updateAvailable: false,
    declaredPermissions: null,
    lifecycle: null,
    agentCompatibility: null,
    hostCompatibility: null,
    sourceId: FIRST_PARTY_SOURCE_ID,
    ...over,
  };
}

/** The manifest of the plugin `redis`, which asks for a port and for Docker. */
export const redisManifest = (version = "1.3.0"): PluginManifest =>
  makeManifest({
    id: "redis",
    name: "Redis",
    version,
    description: "A Redis cache component.",
    kind: "component",
    permissions: makePermissions({ ports: { names: ["redis"] }, docker: {} }),
  });

/** The integration plugin `ghe` of the source `ACME workplace`, which is not verified. */
export function acmeListing(over: Partial<MarketplaceListing> = {}): MarketplaceListing {
  return listing({
    id: "ghe",
    name: "GitHub Enterprise",
    kind: "integration",
    version: "1.0.0",
    summary: "Connect a self-hosted GitHub Enterprise instance.",
    source: { type: "git", url: "https://example.com/ghe.git" },
    provenance: "acme/plugins@ghe",
    integrity: "sha256-ghe",
    verified: false,
    sourceId: ACME_SOURCE_ID,
    ...over,
  });
}

/** The provenance of a plugin that the first-party source serves. */
export function provenance(over: Partial<PluginProvenance> = {}): PluginProvenance {
  return {
    sourceId: FIRST_PARTY_SOURCE_ID,
    sourceLabel: FIRST_PARTY_LABEL,
    curated: true,
    orphaned: false,
    ...over,
  };
}

/** The refusal of an install of `process` that names none of the `sourceIds` that serve it. */
export function ambiguousSourceError(sourceIds: string[]): ApiError {
  const message = `Plugin "process" is served by ${sourceIds.length} sources. Choose which source to install it from.`;
  const code = "ambiguous-source";
  return new ApiError(message, 409, code, { error: message, code, sourceIds });
}
