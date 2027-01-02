// ── roubo.yaml configuration types (derived from Zod schema in config-schema.ts) ──

import type {
  RouboConfig,
  ComponentConfig,
  ConfigFieldError,
  LoginConfig,
  ToolConfig,
} from "./config-schema.js";
import type { AgentPosture } from "./agent-launch-descriptor-schema.js";
import type {
  AgentCliStep,
  AgentInstallGuidance,
  PermissionRuleTier,
} from "./plugin-manifest-schema.js";

export type { AgentPosture };
export type { AgentCliStep, AgentInstallGuidance, PermissionRuleTier };

export type {
  RouboConfig,
  ProjectConfig,
  LayoutConfig,
  ComponentType,
  ComponentConfig,
  ComponentBinding,
  DockerComponentConfig,
  MigrationConfig,
  ConnectionConfig,
  PortConfig,
  LoginStep,
  LoginConfig,
  ToolConfig,
  BenchesConfig,
  JigsConfig,
  UserConfig,
  IntegrationConfig,
  IntegrationAdvanced,
  IntegrationOverride,
  AgentConfig,
  AgentOverride,
  AgentProjectOverride,
  CapturedUserId,
  ConfigFieldError,
  JigSettings,
  SourceEntry,
  MarketplaceDeclaration,
} from "./config-schema.js";

export {
  RouboConfigSchema,
  ProjectConfigSchema,
  LayoutConfigSchema,
  ComponentConfigSchema,
  ComponentBindingSchema,
  PortConfigSchema,
  ToolConfigSchema,
  BenchesConfigSchema,
  UserConfigSchema,
  IntegrationConfigSchema,
  IntegrationAdvancedSchema,
  IntegrationOverrideSchema,
  AgentConfigSchema,
  AgentOverrideSchema,
  AgentProjectOverrideSchema,
  CapturedUserIdSchema,
  SourceEntrySchema,
  MarketplaceDeclarationSchema,
  zodIssuesToValidationErrors,
  zodIssuesToFieldMap,
  AGENT_TOOL_DEFAULT_AGENT,
  AGENT_TOOL_JIG_INHERIT,
  AGENT_TOOL_JIG_NONE,
} from "./config-schema.js";

export { deepMergeIntegration } from "./deep-merge.js";

// ── State file types (derived from the Zod schemas in state-model/) ──

export {
  BENCH_VARIANTS,
  SPEC_BENCH_BIND_MODES,
  SPEC_BENCH_DECISION_MODES,
} from "./state-model/bench-record.js";
export type {
  AssignedContainer,
  AssignedIssue,
  BenchVariant,
  ComponentSnapshot,
  DeliveryAgentParams,
  DeliveryV3ControlStore,
  JigDefaultSource,
  PersistedBench,
  SpecBenchBindMode,
  SpecBenchDecisionMode,
} from "./state-model/bench-record.js";
export type {
  AgentLaunchFailure,
  AgentLaunchFailureAction,
  AgentLaunchFailureClass,
  BenchNotification,
  NotificationPriority,
  NotificationType,
  SessionUnexpectedExit,
} from "./state-model/bench-notification.js";
export type {
  MigrationRecord,
  PersistedState,
  ResourceOwnershipEntry,
} from "./state-model/state-file.js";
export type {
  PersistedProjectEntry,
  PersistedProjects,
  ProjectSettings,
} from "./state-model/projects-file.js";
export { DEFAULT_PROJECT_SETTINGS } from "./state-model/projects-file.js";
export {
  DEFAULT_BENCH_SETTINGS,
  DEFAULT_GITHUB_SETTINGS,
  DEFAULT_JIG_SETTINGS,
  DEFAULT_TESTBENCH_SETTINGS,
  THEME_MODES,
} from "./state-model/settings-file.js";
export type {
  AgentToolPreset,
  BenchSettings,
  GitHubSettings,
  TestBenchSettings,
  ThemeMode,
  UserPreferences,
} from "./state-model/settings-file.js";
export type { PersistedAuth } from "./state-model/auth-file.js";
export type { ProjectPermissions } from "./state-model/permissions-file.js";
export type { WindowBounds, WindowLayout } from "./state-model/window-layout-file.js";

// ── roubo-plugin.yaml manifest types (derived from Zod schema in plugin-manifest-schema.ts) ──

export {
  PluginManifestSchema,
  CredentialSlotSchema,
  NetworkPermissionsSchema,
  CredentialsPermissionsSchema,
  FilesystemPermissionsSchema,
  ProcessesPermissionSchema,
  PluginPermissionsSchema,
  PluginCapabilitiesSchema,
  PluginDefaultIntegrationConfigSchema,
  PluginIconSchema,
  PluginLifecycleSchema,
} from "./plugin-manifest-schema.js";

export type {
  PluginManifest,
  CredentialSlot,
  NetworkPermissions,
  CredentialsPermissions,
  FilesystemPermissions,
  ProcessesPermission,
  PluginPermissions,
  PluginCapabilities,
  PluginDefaultIntegrationConfig,
  PluginIcon,
  PluginLifecycle,
  AgentCompatibility,
  AgentVersionProbeDirective,
  ChoiceProbeDirective,
  ChoiceProbeParseMode,
  ChoiceProbes,
} from "./plugin-manifest-schema.js";

export { parseManifest } from "./plugin-manifest.js";
export type { ParseManifestResult } from "./plugin-manifest.js";

export {
  PLUGIN_ENABLE_STATE_SCHEMA_VERSION,
  BUNDLED_PLUGIN_IDS,
  PluginEnableStateSchema,
  PluginEnableStateValueSchema,
} from "./plugin-enable-state-schema.js";
export type {
  PluginEnableState,
  PluginEnableStateValue,
  BundledPluginId,
} from "./plugin-enable-state-schema.js";

export {
  PLUGIN_CONSENT_STATE_SCHEMA_VERSION,
  PERMISSION_CATEGORIES,
  ConsentRecordSchema,
  PluginConsentStateSchema,
  declaredCategories,
  isConsentGatedKind,
  isFullyAcknowledged,
} from "./plugin-consent-schema.js";
export type {
  PermissionCategory,
  ConsentRecord,
  PluginConsentState,
} from "./plugin-consent-schema.js";

export {
  PLUGIN_PROVENANCE_STATE_SCHEMA_VERSION,
  PluginProvenanceRecordSchema,
  PluginProvenanceStateSchema,
} from "./plugin-provenance-schema.js";
export type { PluginProvenanceRecord, PluginProvenanceState } from "./plugin-provenance-schema.js";

export {
  FIRST_PARTY_SOURCE_ID,
  MARKETPLACE_SOURCES_STATE_SCHEMA_VERSION,
  MarketplaceSourceSchema,
  MarketplaceSourcesStateSchema,
} from "./marketplace-sources-schema.js";
export type {
  MarketplaceSource,
  MarketplaceSourcesState,
  MarketplaceSourceSummary,
} from "./marketplace-sources-schema.js";
export { normalizeSourceUrl } from "./normalize-source-url.js";

export {
  REDRAW_WINDOW_MS,
  createTerminalDataReader,
  type TerminalDataKind,
} from "./terminal-reply.js";

export type {
  SourceCandidateIcon,
  SourceCandidateItem,
  SourceCandidateCategory,
  SourceCandidatesShape,
  SourceCandidatesResponse,
  SearchableSourceCategory,
  SourceCategoryOption,
  GetSourceOptionsParams,
  SourceOptionsResult,
  SourceSelection,
  SourceSelectionEntry,
} from "./integration-types.js";

export type {
  PluginStatus,
  PluginSource,
  RestartEvent,
  PluginError,
  LogLine,
  IsolationNotice,
  PluginRecord,
} from "./plugin-runtime-types.js";

import { BENCH_VARIANTS, SPEC_BENCH_DECISION_MODES } from "./state-model/bench-record.js";
import type {
  AssignedContainer,
  AssignedIssue,
  BenchVariant,
  ComponentSnapshot,
  DeliveryAgentParams,
  DeliveryV3ControlStore,
  JigDefaultSource,
  SpecBenchBindMode,
  SpecBenchDecisionMode,
} from "./state-model/bench-record.js";
import type {
  AgentLaunchFailure,
  BenchNotification,
  SessionUnexpectedExit,
} from "./state-model/bench-notification.js";
import type { ProjectSettings } from "./state-model/projects-file.js";
import type { AgentToolPreset, ThemeMode, UserPreferences } from "./state-model/settings-file.js";
import type { CapturedUserId, IntegrationConfig } from "./config-schema.js";
import type {
  AgentCompatibility,
  PluginPermissions,
  PluginDefaultIntegrationConfig,
  PluginLifecycle,
} from "./plugin-manifest-schema.js";
import type { IsolationNotice, PluginSource, PluginStatus } from "./plugin-runtime-types.js";
import type { PluginKind, PluginManifest } from "./plugin-manifest-schema.js";

/**
 * Result of the first stage of the plugin install flow
 * (`POST /api/plugins/install`). The host has cloned (Git URL flow) or copied
 * (local directory flow) the candidate plugin into a staging directory under
 * `~/.roubo/plugins/.staging/<stagingToken>/`, parsed and validated its
 * `roubo-plugin.yaml`, and is now waiting for the user to either accept the
 * declared permissions (`POST /install/:token/confirm`) or cancel
 * (`POST /install/:token/cancel`, which removes the staging directory).
 */
export interface InstallPreview {
  stagingToken: string;
  manifest: PluginManifest;
  source: InstallSource;
}

export type InstallSource =
  | { type: "git"; url: string; directory?: string }
  // A built-artifact install: the installer streams the Release asset tarball
  // named by `assetUrl`, unpacks it under containment + size limits, and
  // verifies the unpacked artifact's digest before commit (#849). No git
  // clone and no build step run on the user's machine.
  | { type: "release"; assetUrl: string }
  | { type: "local"; path: string };

/**
 * Stable error codes emitted by the install pipeline. Routes map these to
 * HTTP status codes; the client surfaces the human-readable message in an
 * inline red banner.
 */
export type InstallErrorCode =
  | "invalid-input"
  | "clone-failed"
  | "missing-manifest"
  | "invalid-manifest"
  | "incompatible-host"
  | "duplicate-id"
  | "unknown-token"
  | "update-target-missing"
  // An update of a plugin that a bench uses would break a binding the bench
  // relies on (an imperative plugin, or a change of kind, contract version or a
  // component config the bench uses), so it was refused before the old process
  // stopped (HR-FR-009). Nothing was changed.
  | "plugin-swap-refused"
  // The Release asset could not be downloaded (non-200 response, network error,
  // or it exceeded the maximum download size) on the built-artifact install path
  // (#849). Nothing is written or executed.
  | "download-failed"
  // The downloaded tarball could not be safely unpacked: a path-escaping
  // (zip-slip) entry, a symlink/hardlink/device entry, or an over-size /
  // over-entry-count tarball (#849). Fails closed: nothing is written
  // outside staging.
  | "unpack-failed"
  // The staged package's content digest did not match the digest published for
  // the artifact (CP-FR-021): a tampered or substituted package. Reachable from
  // the signed first-party catalog and, since #961, from an unsigned
  // third-party source, whose per-artifact digest is its only integrity anchor.
  | "integrity-failed"
  // A third-party (unsigned) catalog entry carries no usable per-artifact sha256
  // digest: absent, empty, or malformed (CPHMTP-NFR-004, #961). An unsigned
  // source offers no signature chain, so the per-artifact digest is the only
  // integrity anchor and is therefore mandatory. Rejected fail-closed BEFORE the
  // artifact is fetched: nothing is downloaded, written, or executed. Distinct
  // from integrity-failed, which means an artifact WAS fetched and its recomputed
  // digest did not match.
  | "missing-integrity"
  // The catalog entry has been revoked / taken down (CP-FR-021): it cannot be
  // installed or updated.
  | "revoked"
  // The marketplace answered with a first-party catalog that Roubo refused: a
  // tampered, unsigned, unreadable or oversized one (CP-FR-021, #2083). A new
  // install/update is paused, as for `marketplace-unreachable`.
  | "catalog-unverified"
  // The hosted marketplace could not be reached, so the catalog is
  // being served from the on-disk cache (CPHM-FR-009). A new install/update is
  // paused with a clear message until the marketplace is reachable again;
  // already-installed plugins keep working.
  | "marketplace-unreachable"
  | "internal";

export interface InstallErrorBody {
  error: string;
  code: InstallErrorCode;
}

// --- Marketplace catalog (CP-FR-020 / CP-NFR-007 / CP-US-010, #688) ----
//
// The marketplace lists the first-party catalog of plugins, and the catalogs of
// the sources that the user adds. The server fetches each catalog and keeps a
// saved copy. It compares each entry with the installed plugins to annotate its
// install / update state.
//
// Channel integrity (CP-FR-021, #690): the first-party catalog is wrapped in a
// signed envelope (a detached ed25519 signature over the canonical payload bytes,
// verified with the operational key that the signed key-ring names) and each of
// its entries carries an expected content `integrity` digest plus an optional
// `revoked` flag. The `verified` flag is a display-only first-party curation
// marker, distinct from the cryptographic signature: a card shows "Verified" when
// `verified` is true AND the catalog signature validated. The catalog of an added
// source has no signature, and none of its entries is `verified`.

/**
 * Plugin kinds surfaced by the marketplace. Mirrors the host's plugin-manifest
 * `kind` discriminator (PluginKindSchema in plugin-manifest-schema.ts) in
 * lockstep; restated here so `shared` consumers don't reach into the manifest
 * schema for the marketplace UI. Widens alongside PluginKindSchema: `agent`
 * lands with the agent-plugin work (AP-FR-001).
 */
export type MarketplaceKind = "component" | "integration" | "agent";

/**
 * One catalog entry, as the catalog of a source gives it. The `source`
 * is a discriminated union (mirroring the installer's InstallSource) naming where
 * the install/update flow stages the plugin from: a `git` source is cloned (its
 * optional `directory` names the subdirectory of the cloned repository that holds
 * the plugin package, the monorepo-subdir source model, #751, so a component
 * published inside a monorepo, e.g. `plugins/process`, stages and installs just
 * that subdirectory rather than the whole repo); a `release` source is a built
 * artifact whose tarball is downloaded from `assetUrl` and unpacked (its optional
 * `sha256` is the reproducible asset digest the publish gate self-checks, issue
 * #849). `verified` is the display-only first-party curation flag.
 *
 * `integrity` is the expected content digest of the staged package
 * (`sha256-<hex>`); after staging and before commit, the installer recomputes
 * the staged package digest and rejects a mismatch (CP-FR-021). `provenance` is
 * the registry path shown in the detail drawer. `revoked` marks a withdrawn /
 * taken-down entry: it is filtered out of `listCatalog` and rejected by
 * install / update.
 *
 * `agentCompatibility` is the AUTHOR-DECLARED agent-CLI window an `agent`-kind
 * entry may carry (#1133), so a not-yet-installed, `release`-sourced agent
 * listing can render its floor and tested ceiling before anything is downloaded:
 * `readEntryManifest()` reaches a manifest only for an installed record or a
 * `git` source with a local `directory`, which a genuinely published plugin is
 * neither. Optional throughout, so an entry omitting it behaves exactly as
 * before. Unlike `verified` it is deliberately NOT force-false'd for third-party
 * sources: a published third-party agent is precisely the case this exists for,
 * and it is display-only metadata in the same trust class as `name` / `summary`
 * (a hostile source can already lie about those). Nothing gates on it, and the
 * manifest-derived window wins post-install (`annotate()`), so the card and the
 * installed state can never disagree.
 *
 * A catalog build omits the key entirely rather than writing `null` (so a
 * non-agent entry's canonical bytes are unchanged). `null` is admitted only so
 * `MarketplaceListing` can narrow the same property to its always-present
 * `MarketplaceAgentCompatibility | null` projection and stay assignable here.
 *
 * `roubo` is the AUTHOR-DECLARED host semver range the plugin's manifest carries
 * (#1134), so a listing this host is out of range for can be marked
 * incompatible and have its install action refused BEFORE any artifact is
 * downloaded. Same trust class and same optionality as `agentCompatibility`: it
 * rides on the (unsigned, for a third-party source) payload, so a hostile source
 * can declare a trivially-satisfied range, which is accepted because this gate
 * only ever ADDS a refusal and the post-download check (#1118) remains
 * authoritative. A catalog build emits the key only when the manifest declares
 * one, so an entry without it behaves exactly as before.
 */
export interface MarketplaceCatalogEntry {
  id: string;
  name: string;
  kind: MarketplaceKind;
  version: string;
  summary: string;
  source:
    | { type: "git"; url: string; directory?: string }
    | { type: "release"; assetUrl: string; sha256?: string };
  provenance: string;
  integrity: string;
  revoked?: boolean;
  verified: boolean;
  agentCompatibility?: MarketplaceAgentCompatibility | null;
  roubo?: string;
}

/**
 * The signed catalog payload. The hosted-marketplace catalog carries
 * `schemaVersion` / `generatedAt` / `keyId` (the `keyId` resolves the
 * operational signing key through the signed key-ring, CPHM-FR-007). They are
 * optional here because the catalog client reads the payload before
 * it verifies the signature.
 */
export interface SignedMarketplaceCatalogPayload {
  entries: MarketplaceCatalogEntry[];
  schemaVersion?: number;
  generatedAt?: string;
  keyId?: string;
}

/**
 * The signed envelope of the first-party catalog, as the server fetches it. `signature`
 * is a base64-encoded detached ed25519 signature over the canonical bytes of
 * `payload` (see the server's marketplace-integrity service). The server
 * verifies the signature against the operational key that the key-ring resolves,
 * and fails closed on any mismatch.
 */
export interface SignedMarketplaceCatalog {
  payload: SignedMarketplaceCatalogPayload;
  signature: string;
}

/**
 * One operational signing key as listed in the signed key-ring. `keyId` is the
 * stable fingerprint of `publicKeyPem` (`ed25519-<sha256(spki der) first 16
 * hex>`); `status` distinguishes a currently-active operational key from a
 * rotated-out (revoked) one. A catalog's `payload.keyId` resolves to one of
 * these entries.
 */
export interface KeyRingEntry {
  keyId: string;
  publicKeyPem: string;
  status: "active" | "revoked";
}

/**
 * The signed key-ring envelope served alongside the hosted catalog.
 * `signature` is a base64 detached ed25519 signature over the canonical bytes
 * of `payload`, made by the long-lived bootstrap ROOT key the app embeds. The
 * app verifies the ring against the root key, then resolves a catalog's `keyId`
 * to an `active` ring entry and verifies the catalog against that operational
 * key, so operational keys rotate and revoke without an app release
 * (CPHM-FR-007 / CPHM-NFR-004).
 */
export interface SignedKeyRing {
  payload: { keys: KeyRingEntry[]; generatedAt?: string };
  signature: string;
}

/**
 * The agent-CLI compatibility window a marketplace listing renders PRE-INSTALL
 * (AP-FR-022, #1112): the declared version floor and tested ceiling, and
 * nothing else. Since #1133 the same shape types both sources of that
 * window, the manifest-derived one and the author-declared one a catalog entry
 * may carry, so a not-yet-installed release listing can render bounds before any
 * manifest is in reach.
 *
 * Deliberately NOT `AgentCompatibilityState` (the AI Agents screen's shape): a
 * marketplace listing describes a plugin that has not been installed, so nothing
 * has been probed and there is no `detectedVersion` and no verdict `status` to
 * report. It also drops the manifest's `probe` directive, which is a host
 * instruction rather than something a consumer reads. What remains is exactly
 * the declared window, so the card can say "floor x, tested <= y" and nothing it
 * cannot know.
 */
export type MarketplaceAgentCompatibility = Pick<
  AgentCompatibility,
  "minVersion" | "testedCeiling"
>;

/**
 * A listing whose declared `roubo` range EXCLUDES the running host (#1134).
 * Carries just enough to say so without the client re-implementing semver: the
 * range the plugin declared and the host version it was evaluated against.
 *
 * Its presence is the verdict. `MarketplaceListing.hostCompatibility` is null in
 * every other case (compatible, undeclared, or a range node-semver cannot parse),
 * so the card and the drawer have one branch to render and cannot disagree with
 * the server-side install gate that shares the derivation.
 */
export interface MarketplaceHostIncompatibility {
  declaredRange: string;
  hostVersion: string;
}

/**
 * A catalog entry annotated with the consumer's local install state. Returned
 * by `GET /api/marketplace/plugins`. `installed` reflects whether a plugin with
 * this id is present in `listInstalled()`; `installedVersion` is its on-disk
 * manifest version (null when the manifest is unreadable); `updateAvailable` is
 * true when the catalog version is strictly newer than the installed version.
 */
export interface MarketplaceListing extends MarketplaceCatalogEntry {
  installed: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
  // Derived, PRE-INSTALL provenance the detail drawer renders (#883).
  // `declaredPermissions` and `lifecycle` are NOT part of the signed catalog
  // `payload` (putting them there requires the out-of-band signing key and would
  // trip the marketplace drift guard); the server derives them in `annotate()` by
  // reading the plugin's declared manifest (the installed record, or the folder of
  // the source tree that a git entry names, which only the e2e catalog does), the
  // same way `installed` / `updateAvailable` are derived.
  //
  // `declaredPermissions` is the plugin's declared permission set (the drawer
  // runs `declaredCategories()` over it to list each requested category with a
  // human-readable label + detail); `null` when the manifest is unavailable
  // pre-install (an entry that is not installed, in the packaged app).
  // `lifecycle` is the component lifecycle shape (long-running / one-shot), or
  // `null` for integration plugins and when the manifest is unavailable.
  // `agentCompatibility` is the agent-CLI window an AGENT-kind entry declared
  // (AP-FR-022, #1112), gated on the kind here on the server so a component
  // or integration listing can never render CLI compatibility metadata
  // (AP-TC-125). It narrows the OPTIONAL entry field of the same name to a
  // required, always-present projection, and it is the one field here with two
  // sources: `annotate()` answers from the MANIFEST whenever one is readable
  // (authoritative for what is on the machine, empty answer included) and only
  // falls back to the entry's own declaration when no manifest is in reach, so a
  // not-yet-installed release listing still shows what its author declared
  // (#1133) while an installed plugin's card can never contradict its own
  // on-disk manifest. `null` for every other kind, and whenever the answering
  // source yields no bound (a readable manifest declaring none, or no readable
  // manifest and no entry declaration): the one null branch the card renders its
  // "compatibility not declared" fallback from (AP-TC-121), so an unreachable
  // manifest and an undeclared window read the same rather than one of them
  // rendering an empty row.
  //
  // `hostCompatibility` is the HOST-range verdict (#1134), derived here on
  // the server from the entry's declared `roubo` range against this host's API
  // version. Non-null means this host is out of range, so the card and the drawer
  // mark the listing incompatible and render no install affordance; null means
  // compatible, undeclared, or a range node-semver cannot parse, all of which
  // behave exactly as they did before the field existed. The evaluation lives
  // server-side deliberately: it shares one derivation with the pre-download
  // install refusal, so the UI mark and the API gate can never disagree, and the
  // client never re-implements range logic.
  declaredPermissions: PluginPermissions | null;
  lifecycle: PluginLifecycle | null;
  agentCompatibility: MarketplaceAgentCompatibility | null;
  hostCompatibility: MarketplaceHostIncompatibility | null;
  // The id of the marketplace source this entry came from: `FIRST_PARTY_SOURCE_ID`
  // for the built-in catalog, otherwise the registered source's generated id
  // (CPHMTP-FR-004, #962). Every listing carries exactly one, so the card
  // renders exactly one provenance chip and the source filter chips can scope the
  // merged list to a single source.
  //
  // Derived server-side in `annotate()` from which client returned the entry, and
  // deliberately NOT a field of the signed `MarketplaceCatalogEntry`: adding it
  // there would need the out-of-band signing key and would trip the marketplace
  // drift guard. Same precedent as `declaredPermissions` / `lifecycle` above.
  //
  // Not to be confused with `MarketplaceCatalogEntry.source` (the artifact fetch
  // descriptor) or `.provenance` (the registry path string the drawer shows).
  // Neither means "originating marketplace source".
  sourceId: string;
  // Set when this plugin id is served by MORE THAN ONE source (CPHMTP-FR-005,
  // #582). `sourceIds` names every source serving the id, in fan-out order
  // (first-party first, then registered sources in registration order), and always
  // includes this listing's own `sourceId`.
  //
  // Deliberately NOT resolved by precedence: there is no shadowing and no silent
  // winner, so EVERY colliding listing renders (one card per source) and each is
  // marked. Install/update of a colliding id is refused with an `ambiguous-source`
  // 409 until the caller names a source explicitly.
  //
  // Derived in `listCatalog` over the UNFILTERED merged list, so a kind / query /
  // source-scoped view still marks the collision rather than presenting the one
  // surviving listing as unambiguous (CPHMTP-TC-044). Absent (undefined) for the
  // overwhelmingly common single-source id.
  collision?: { sourceIds: string[] };
}

/**
 * The health and provenance of ONE marketplace source in a merged multi-source
 * listing (CPHMTP-FR-004 / CPHMTP-NFR-007, #962). `MarketplaceCatalogResponse`
 * carries one of these per source alongside the merged listings, so a single dead
 * source can show as unavailable while every healthy source lists normally, rather
 * than one catalog-wide scalar forcing an all-or-nothing degrade.
 *
 * `label` is a display name derived from the source URL's host (a registered
 * source row carries no display name). `source` / `fetchedAt` are this source's own
 * degrade-chain provenance. `unavailable` is true when the source could serve
 * nothing at all: unreachable with no usable cache (a cold offline source is
 * empty; no channel has a bundled floor).
 *
 * `skippedEntries` is the number of malformed entries in the catalog of the source,
 * which are not listed (#2005). It is absent when there is none.
 *
 * `refused` names the catalogs that are there and not served, because Roubo could
 * not verify or read them (#2083): `network` for the one that the marketplace sent, `cache`
 * for the saved copy. Only the first-party row has it. It is absent when there is
 * none, so a `cache` listing without `network` here means an unreachable marketplace.
 */
export interface MarketplaceSourceStatus {
  id: string;
  url: string;
  label: string;
  source: MarketplaceCatalogSource;
  fetchedAt: string | null;
  unavailable: boolean;
  skippedEntries?: number;
  refused?: MarketplaceCatalogSource[];
}

/**
 * Where the served catalog came from, surfaced so the Plugins view can render an
 * offline / staleness banner (CPHM-FR-009 / CPHM-NFR-003, #851). The
 * catalog-client degrades NETWORK -> CACHE (bottoming out at an empty listing);
 * `cache` means the hosted marketplace was unreachable, or that Roubo refused the
 * catalog that it sent, and the last verified catalog is being shown. The server-side `CatalogSource` (catalog-client.ts)
 * aliases this single definition so the value behaviour stays identical.
 */
export type MarketplaceCatalogSource = "network" | "cache";

/**
 * Response shape for `GET /api/marketplace/plugins`. `listings` is the merged
 * multi-source catalog: the first-party entries plus every registered source's
 * entries, each stamped with its own `sourceId` (CPHMTP-FR-004, #962).
 *
 * `source` and `fetchedAt` carry the FIRST-PARTY catalog's provenance to the
 * client: when `source !== "network"` the first-party marketplace gave no catalog
 * that Roubo could verify, and the Plugins view shows the offline / staleness banner. `fetchedAt` is the ISO
 * timestamp the served envelope was fetched (network / cache), or `null` when the
 * chain bottomed out at an empty listing (nothing fetched or saved was served). They stay
 * first-party-scoped so the existing banner keeps meaning exactly what it always meant.
 *
 * `sources` carries the per-source status of every source in the fan-out (the
 * first-party row first), so one dead source renders as unavailable while the
 * others list normally (CPHMTP-NFR-007), and so the Browse screen can render one
 * filter chip per source.
 */
export interface MarketplaceCatalogResponse {
  curated: true;
  listings: MarketplaceListing[];
  source: MarketplaceCatalogSource;
  fetchedAt: string | null;
  sources: MarketplaceSourceStatus[];
}

/**
 * Error body returned by `GET /api/marketplace/plugins` when the first-party
 * catalog fails signature verification (CP-FR-021). The server fails closed: it returns
 * this typed error (HTTP 502) with zero listings rather than a silent empty
 * success, so the client can render an unverified-catalog error and render no
 * plugin cards (CP-TC-118). Distinct from a transport / registry-unavailable
 * failure, which surfaces as a generic load error (CP-TC-106).
 */
export interface MarketplaceCatalogErrorBody {
  error: string;
  code: "catalog-unverified";
}

/**
 * Error body returned by `POST /api/marketplace/plugins/:id/install` and
 * `/update` (HTTP 409) when the id is served by more than one registered source
 * and the request named none (CPHMTP-FR-005, #582).
 *
 * The refusal is deliberate and happens BEFORE any artifact is fetched: with no
 * precedence order, picking a source for the caller would silently choose whose
 * code to run. `sourceIds` names every source serving the id so the client can
 * offer one explicit install-from-<source> choice per source; re-issuing the
 * request with a `sourceId` resolves it.
 *
 * Deliberately NOT an `InstallErrorCode`: that union is carried by `InstallError`,
 * which conveys only a code plus a message, and this body must carry the
 * `sourceIds` payload. It follows the `catalog-unverified` precedent, a typed body
 * with its own sender, rather than widening the install-error channel.
 */
export interface MarketplaceAmbiguousSourceErrorBody {
  error: string;
  code: "ambiguous-source";
  sourceIds: string[];
}

/**
 * ONE marketplace source that serves a bound-but-uninstalled plugin id, as named
 * by a `COMPONENT_NOT_BOUND` error's `resolution` payload (CPHMTP-FR-008, issue
 * #978).
 *
 * `label` is the source's display name (the first-party catalog's own label, or a
 * registered source's URL host), so the error and its actions can name the source
 * the consumer would be installing from rather than an opaque generated id.
 * `registered` distinguishes a registered third-party source from the built-in
 * first-party catalog, which is what the error message's "(registered)" suffix
 * keys off. It is derived from the source id, never from the entry payload, on the
 * same reasoning as `provenanceOf`: only the first-party signed chain is built-in,
 * so every other serving source is a source the consumer registered.
 */
export interface MissingPluginSourceOffer {
  sourceId: string;
  label: string;
  registered: boolean;
}

/**
 * How a bound-but-uninstalled component plugin id resolves against the merged
 * multi-source catalog, attached to the `COMPONENT_NOT_BOUND` bench-start error so
 * the missing-plugin surface can be actionable (CPHMTP-FR-008, #978).
 *
 * The three states are the three honest outcomes of the FR-005 no-precedence rule,
 * and each one fixes what the surface may offer:
 *
 * - `unresolvable`: no source serves the id, so there is nothing to install from
 *   and the plain dead-end message stands with NO install affordance
 *   (CPHMTP-TC-082). This is also the best-effort fallback when resolution itself
 *   fails: an error surface must not depend on a reachable catalog.
 * - `single-source`: exactly one source serves the id, so a one-click
 *   install-from-<source> is unambiguous and offered (CPHMTP-TC-077 / TC-083).
 * - `ambiguous`: two or more sources serve the id, so NO single install action is
 *   offered; the consumer picks a source explicitly (CPHMTP-TC-081). Resolving it
 *   for them would silently choose whose code to run, which is exactly what
 *   CPHMTP-FR-005 refuses.
 *
 * Deliberately NOT a new `BenchError` code: the code union conveys only a string,
 * and this payload must carry source ids and labels. It follows the
 * `MarketplaceAmbiguousSourceErrorBody` precedent, a typed body carried alongside
 * the existing code, rather than widening the error-code channel.
 */
export type MissingPluginResolution =
  | { pluginId: string; state: "unresolvable" }
  | { pluginId: string; state: "single-source"; source: MissingPluginSourceOffer }
  | { pluginId: string; state: "ambiguous"; sources: MissingPluginSourceOffer[] };

/**
 * Tells the Issue source tile which caption to render under the configured
 * variant. Derived server-side from the committed roubo.yaml integration block
 * and the per-user override.
 */
export type IntegrationCaptionKey = "yaml-only" | "override-only" | "yaml-and-override" | "none";

/**
 * Snapshot of a project's effective integration state, returned by
 * `GET /api/projects/:projectId/integration`. The tile consumes this directly
 * and routes to one of three variants:
 *   - `plugin == null`                       → unconfigured
 *   - `plugin != null && !plugin.installed`  → missing-plugin
 *   - otherwise                              → configured
 */
export interface ProjectIntegrationState {
  effective: IntegrationConfig;
  committed: IntegrationConfig | null;
  override: IntegrationConfig | null;
  plugin: {
    id: string;
    installed: boolean;
    status: PluginStatus | null;
    /** Where the plugin is on this machine. Absent when it is not installed. */
    source?: PluginSource;
    manifest: {
      name: string;
      icon?: string;
      /**
       * JSON-Schema-derived shape describing the per-project config form.
       * Opaque to roubo; rendered by the client's ConfigSchemaForm.
       */
      configSchema?: Record<string, unknown>;
      /**
       * Full declared permissions for the plugin. The Configure dialog reads
       * `credentials.slots[*].description` to label password fields.
       */
      permissions?: PluginPermissions;
      /**
       * Plugin-global default integration config (FR-064). The Configure dialog
       * reads `excludedStatusCategories` to seed and gate the status-category
       * exclusion control without a second fetch.
       */
      defaultIntegrationConfig?: PluginDefaultIntegrationConfig;
    } | null;
  } | null;
  captionKey: IntegrationCaptionKey;
  /**
   * Set when the committed roubo.yaml resolves to a different integration than
   * the effective (override-resolved) one, along either axis that changes which
   * host a teammate would reach: the `plugin` id, or (for multi-instance
   * plugins like `ghe`) the `instance`. The integration works locally because
   * the per-user override wins, but a teammate cloning the repo would resolve
   * the committed values instead, against a host they likely cannot reach. The
   * tile surfaces this and offers to promote the effective integration into the
   * committed config. `null` when committed and effective agree, or the
   * committed config names no plugin.
   */
  integrationMismatch?: {
    committedPlugin: string;
    effectivePlugin: string;
    committedInstance: string | null;
    effectiveInstance: string | null;
  } | null;
}

/**
 * Result of GET /api/plugins/:pluginId/integration: the global-defaults
 * read used by the Plugins settings page's Configure dialog. Mirrors the
 * `plugin` and `effective` shape of `ProjectIntegrationState` so the
 * existing dialog can seed itself the same way, but omits the
 * committed/override/captionKey fields that only make sense in a project
 * scope.
 */
export interface GlobalPluginIntegrationState {
  effective: IntegrationConfig;
  plugin: NonNullable<ProjectIntegrationState["plugin"]>;
}

/**
 * One installed `agent`-kind plugin as the AI Agents settings screen sees it
 * (AP-FR-002, AP-FR-003, #1032).
 *
 * `configSchema` is the plugin's own manifest schema, rendered verbatim by the
 * schema-driven form, which is what makes two agent plugins produce two
 * different forms (AP-TC-004). `config` is that plugin's saved app-level
 * defaults, empty when nothing has been saved yet. `unavailable` mirrors the
 * `AgentNotAvailable` chain from the agent plugin registry: `null` means the
 * agent resolves to a live connection, anything else names the blocker so an
 * incompatible or unconsented agent stays visible rather than vanishing.
 */
export interface AgentPluginState {
  id: string;
  name: string;
  version?: string;
  description?: string;
  configSchema?: Record<string, unknown>;
  config: Record<string, unknown>;
  unavailable: { reason: string; message: string } | null;
  /**
   * The agent-CLI compatibility window this plugin declares plus whatever the
   * host has detected (AP-FR-014, AP-NFR-006). Absent only for a plugin whose
   * manifest declares no window and for which no probe has ever run.
   */
  compatibility?: AgentCompatibilityState;
  /**
   * How to install and update this plugin's agent CLI, verbatim from its
   * manifest `agentInstallGuidance` (APCC-NFR-003). The card shows the install step when
   * the CLI is not detected and the update step when it is below the floor.
   * Absent when the manifest declares none.
   */
  installGuidance?: AgentInstallGuidance;
  /**
   * Each probed configuration field's state, keyed by field name (#1268,
   * APCC-FR-002). A resolved field's choices are already merged into
   * `configSchema` as `oneOf` const/title branches, so the form reads them like
   * any static choice list; this map only says which fields are still loading or
   * failed. Absent when the manifest declares no choice probes.
   */
  choiceProbes?: Record<string, AgentChoiceProbeState>;
}

/**
 * Why a configuration choice probe produced no choices. Mirrors the host probe
 * runner's failure causes: `command-not-found` (nothing ran), `probe-error` (the
 * CLI ran and failed, or was refused), `parse-error` (its output did not read),
 * `timeout` (killed at the time bound).
 */
export type AgentChoiceProbeFailureCause =
  "command-not-found" | "probe-error" | "parse-error" | "timeout";

/**
 * How long the host lets a configuration choice probe run before it kills it.
 *
 * Deliberately under APCC-NFR-002's 5 s, because that bound is held at the
 * field, not at the host: the field learns of the kill only on its next read of
 * the list, up to one client poll later (APCC-TC-019). The failure copy names this
 * value, so it cannot drift from what the host does.
 */
export const CHOICE_PROBE_TIMEOUT_MS = 4_000;

/**
 * One probed configuration field's state as the settings response serves it
 * (#1268). `loading` means no probe outcome exists yet, `resolved` means the
 * field's choices are in the schema, `failed` carries the cause and reason.
 */
export interface AgentChoiceProbeState {
  state: "loading" | "resolved" | "failed";
  /** Present only when `state` is `failed`. */
  cause?: AgentChoiceProbeFailureCause;
  /** Present only when `state` is `failed`. */
  reason?: string;
}

/**
 * How a detected agent-CLI version sits against a plugin's declared window
 * (launch-failure spike AC3). `unknown` is the honest fourth state the host reports before
 * any probe has run: it is not a verdict, so no surface may render it as one.
 */
export type AgentVersionStatus =
  "within-tested-range" | "above-tested-ceiling" | "below-floor" | "probe-failed";

/**
 * WHY a `probe-failed` probe could not decide (AP-TC-122, #1112).
 *
 * `probe-failed` on its own conflates two states that need different words and
 * different guidance: `command-not-found` means the agent's CLI could not be
 * resolved at all (install it, or put it on `PATH`), while `probe-error` means
 * the CLI WAS resolved and run but its output could not be read (it exited
 * nonzero, or printed no recognisable version). Telling someone whose CLI works
 * to install it is wrong, so surfaces branch on this rather than on `status`.
 */
export type AgentVersionProbeFailureCause = "command-not-found" | "probe-error";

/**
 * Compatibility metadata as the AI Agents screen renders it: the declared floor
 * and tested ceiling come from the plugin manifest (so a card shows them without
 * ever launching), and `detectedVersion` / `status` come from the host's cached
 * version probe, which only runs at launch time.
 */
export interface AgentCompatibilityState {
  minVersion?: string;
  testedCeiling?: string;
  detectedVersion?: string;
  status: AgentVersionStatus | "unknown";
  /** Why the probe could not decide, present only when `status` is probe-failed. */
  reason?: string;
  /**
   * WHICH kind of failure it was, present only when `status` is probe-failed
   * (AP-TC-122, #1112). The screen branches on this, not on `status`, so a
   * user whose CLI is merely misbehaving is not told to install it.
   */
  cause?: AgentVersionProbeFailureCause;
}

/**
 * Result of GET /api/agents. `agents` is empty (not an error) when no agent
 * plugin is installed, which is what lets every agent surface render a usable
 * empty state and config resolution return cleanly (AP-TC-012).
 */
export interface AgentPluginsResponse {
  agents: AgentPluginState[];
}

/** Result of GET /api/agents/:id/config and PUT /api/agents/:id/config. */
export interface AgentConfigResponse {
  pluginId: string;
  config: Record<string, unknown>;
}

/**
 * One installed agent plugin as a project's Agent overrides section sees it
 * (AP-FR-004, #1044).
 *
 * The three config records are the whole two-layer story. `appDefaults` is what
 * the AI Agents screen saved, `overrides` holds ONLY the fields this project
 * overrides (a key absent means that field inherits), and `effective` is the
 * per-field overlay of the two. Sending all three lets the UI render each row's
 * inherit/override state, the app default beside it, and the effective preview
 * without re-deriving anything the host already resolved.
 */
export interface ProjectAgentState {
  id: string;
  name: string;
  version?: string;
  description?: string;
  configSchema?: Record<string, unknown>;
  appDefaults: Record<string, unknown>;
  overrides: Record<string, unknown>;
  effective: Record<string, unknown>;
  unavailable: { reason: string; message: string } | null;
  /**
   * The configured-ness gate every launch surface reads (AP-FR-007, AP-TC-038):
   * `null` when the effective config validates against the plugin's
   * `configSchema`, otherwise a message naming the offending field.
   *
   * Deliberately distinct from `unavailable`, which is a registry blocker (not
   * installed, not consented, incompatible) rather than a configuration one. An
   * installed-but-unconfigured agent resolves fine in the registry and would
   * otherwise look launchable, so the check is derived host-side: config
   * validation is Ajv against the plugin manifest, and the client has neither.
   */
  misconfigured: { message: string } | null;
  /**
   * Each probed configuration field's state, keyed by field name (#1273), the
   * same map `AgentPluginState.choiceProbes` carries. A resolved field's choices
   * are already merged into `configSchema` as `oneOf` const/title branches; this
   * map only says which fields are still loading or failed. Absent when the
   * manifest declares no choice probes. `misconfigured` is still derived from
   * the manifest's declared schema, not the probed one.
   */
  choiceProbes?: Record<string, AgentChoiceProbeState>;
}

/**
 * A stored project override whose plugin id matches no installed agent plugin
 * (AP-TC-008). Carried alongside the resolvable agents rather than dropped, so
 * the project screen can say which plugin is missing. No effective config is
 * ever synthesised for one: resolution must not fabricate defaults for a plugin
 * that is not installed.
 */
export interface OrphanedAgentOverride {
  pluginId: string;
  reason: "not-installed";
}

/**
 * Result of GET /api/projects/:projectId/agents. `agents` is empty (not an
 * error) when no agent plugin is installed, mirroring GET /api/agents.
 */
export interface ProjectAgentsResponse {
  agents: ProjectAgentState[];
  orphanedOverrides: OrphanedAgentOverride[];
}

/** Result of PUT /api/projects/:projectId/agents/:pluginId/config. */
export interface ProjectAgentConfigResponse {
  projectId: string;
  pluginId: string;
  overrides: Record<string, unknown>;
  effective: Record<string, unknown>;
}

/**
 * Classifier for plugin-reported test-connection failures. The host
 * translates raw plugin error strings into one of these kinds so the
 * Configure dialog can render the right result-strip variant and the
 * inline "Enable self-signed TLS" recovery affordance (TC-060/061/062).
 */
export type IntegrationTestErrorKind = "auth" | "network" | "tls" | "other";

export interface IntegrationTestErrorPayload {
  kind: IntegrationTestErrorKind;
  message: string;
}

/**
 * Stable identifier for a row in the Test Connection result strip. `"issues"`
 * is always present on a successful test; the three alert categories appear
 * only when the project has at least one source with that category enabled.
 */
export type IntegrationCategoryId = "issues" | "code-scanning" | "secret-scanning" | "dependabot";

/**
 * Per-row status in the Test Connection result strip (FR-047, WU-041, WU-034).
 *
 * - `ok`: probe succeeded
 * - `scope-missing`: token lacks the required scope (401/403)
 * - `not-enabled`: feature is not enabled for the probed repo (404/410/451)
 * - `timed-out`: probe exceeded the per-probe cap (rendered amber; does not
 *   fail the overall test)
 * - `error`: probe returned an unexpected status or threw a non-timeout error
 */
export type IntegrationCategoryStatus =
  "ok" | "scope-missing" | "not-enabled" | "timed-out" | "error";

/**
 * One row in the Test Connection result strip. `label` is the human-facing
 * string the strip renders (sourced from `INTEGRATION_CATEGORY_LABELS` below).
 * `detail` is rendered verbatim
 * underneath the row when present (e.g. "Timed out", "Token missing
 * `security_events` scope"). `httpStatus` is included for diagnostics and
 * tests; the UI does not render it directly.
 */
export interface IntegrationCategoryReport {
  category: IntegrationCategoryId;
  label: string;
  status: IntegrationCategoryStatus;
  detail?: string;
  httpStatus?: number;
}

/**
 * Response shape for `POST /api/projects/:projectId/integration/test` and
 * `POST /api/plugins/:pluginId/integration/test`. On `ok: true`, `identity`
 * carries the value returned by `plugin.getCurrentUser`, which the dialog
 * stashes and submits as `capturedUserId` when the user saves. `categories`
 * drives the per-row Test Connection result strip (WU-041); the host always
 * emits at least an Issues row on success, and adds alert-category rows for
 * each category enabled by at least one saved source. Omitted on the failure
 * variant.
 */
export type IntegrationTestResult =
  | { ok: true; identity: CapturedUserId; categories?: IntegrationCategoryReport[] }
  | { ok: false; error: IntegrationTestErrorPayload };

/**
 * Human-facing labels for each Test Connection result-strip row. Kept in
 * `shared/` so client, server, and plugin code all read from one place.
 */
export const INTEGRATION_CATEGORY_LABELS: Record<IntegrationCategoryId, string> = {
  issues: "Issues",
  "code-scanning": "Code Scanning alerts",
  "secret-scanning": "Secret Scanning alerts",
  dependabot: "Dependabot alerts",
};

/**
 * Discrete states a plugin's connection can be in. Drives the
 * `ConnectionStatusPill` taxonomy (mockups §21) and will back the
 * `getConnectionStatus()` plugin RPC (FR-055) when that lands in a later WU.
 *
 * - `connected`: healthy, last check succeeded
 * - `disconnected`: plugin is enabled but no credentials are configured
 * - `auth-problem`: token expired / 401 / re-auth needed
 * - `errored`: rate-limited, unreachable, crashed, or never-checked
 * - `disabled`: plugin not enabled; never reflects connectivity
 */
export type ConnectionState =
  "connected" | "disconnected" | "auth-problem" | "errored" | "disabled";

/**
 * Cached connection-status snapshot for a plugin. `detail` is surfaced in the
 * pill's tooltip on `auth-problem` and `errored`. `checkedAt` is an ISO
 * timestamp the pill renders as an "as of HH:MM" suffix; omit for the
 * `disabled` variant (which never carries a timestamp).
 */
export interface ConnectionStatus {
  state: ConnectionState;
  detail?: string;
  checkedAt?: string;
  // Present on `connected` when the plugin can cheaply resolve the
  // authenticated account (e.g. from the same `GET /user` probe). Drives the
  // "Connected as <login>" label in the Configure dialog; omitted otherwise.
  account?: { login: string };
}

/**
 * Body shape for `PUT /api/projects/:projectId/integration/config`. Every key
 * is optional; provided keys replace their counterpart in the existing
 * override (per FR-023's "arrays REPLACE" rule, which extends to objects
 * here since the override is shallow per top-level key).
 */
export interface IntegrationConfigUpdate {
  instance?: string;
  sources?: Record<string, Array<string | number>>;
  advanced?: Record<string, unknown>;
  capturedUserId?: CapturedUserId;
  /**
   * Root-level status-category exclusion (JSS-FR-010), editable from the Configure
   * dialog. Shallow-replaces the committed value in the per-project override;
   * an empty array means "exclude nothing", distinct from omitting the key
   * (which leaves the existing override untouched).
   */
  excludedStatusCategories?: string[];
}

/**
 * Response of `GET /integration/status-categories` (#461). `supported` is
 * true only when the active plugin's discovery RPC returned; on any failure
 * (no active plugin, discovery unimplemented, network / auth error) the host
 * returns `{ supported: false, categories: [] }` so the Configure dialog falls
 * back to its canonical status-category set.
 */
export interface StatusCategoriesResponse {
  supported: boolean;
  categories: string[];
}

/**
 * Project-scoped fields owned by the active integration plugin (FR-070).
 * Returned by `GET /api/projects/:projectId/integration/fields`. Stored
 * canonically in roubo.yaml; the plugin's Configure modal is the edit
 * surface and the legacy config/raw PUT shims forward into the setter.
 */
export interface IntegrationFields {
  repo?: string;
  githubProject?: number;
  submodules?: Record<string, string>;
  /** Echoed so the client can hide meta-repo-only controls without a second fetch. */
  layoutType?: "meta-repo" | "monorepo" | "single-repo";
}

/**
 * Body shape for `PUT /api/projects/:projectId/integration/fields`. Each key
 * is optional; provided keys overwrite their counterpart, `undefined` keys
 * are left alone, and an explicit `null` clears the field in roubo.yaml.
 */
export interface IntegrationFieldsUpdate {
  repo?: string | null;
  githubProject?: number | null;
  submodules?: Record<string, string> | null;
}

/**
 * Serializable subset of `PluginRecord` returned by `GET /api/plugins`. Drives
 * the radio list inside the Switch integration dialog, which lists the
 * plugins of the kind `integration` only.
 */
export interface InstalledPluginSummary {
  id: string;
  name: string;
  kind: PluginKind;
  status: PluginStatus;
  lastError?: string;
  isolationNotices?: IsolationNotice[];
}

export const DONE_STATUSES = new Set(["done", "closed", "archived", "cancelled"]);

// ── Project registry types ──

/**
 * GET /:projectId/settings response: persisted ProjectSettings plus the
 * server-computed default branch (or the R1 error if detection fails).
 * These two extras are read-only: never persisted, never accepted by PUT.
 */
export interface ProjectSettingsResponse extends ProjectSettings {
  defaultBranch?: string;
  defaultBranchError?: string;
}

export interface RegisteredProject {
  id: string;
  repoPath: string;
  config?: RouboConfig;
  configValid: boolean;
  configError?: string;
  // Path-keyed config errors when the config is invalid. Populated from the zod
  // parse pass and from the plugin-aware component-binding second pass so
  // invalid component config surfaces as path-keyed errors at config-load
  // (#884, CP-TC-005).
  fieldErrors?: ConfigFieldError[];
  settings: ProjectSettings;
}

// ── Bench types ──

export type BenchStatus = "idle" | "preparing" | "active" | "error" | "clearing";
export type ComponentStatusValue =
  "stopped" | "starting" | "running" | "error" | "stopping" | "completed";

export type ProvisioningStepStatus = "pending" | "running" | "done" | "error" | "cancelled";

export interface ProvisioningStep {
  id: string;
  label: string;
  status: ProvisioningStepStatus;
  error?: string;
  phases?: ComponentPhase[];
}

export type ComponentPhaseStatus = "pending" | "running" | "done" | "error";

export interface ComponentPhase {
  label: string;
  status: ComponentPhaseStatus;
}

/**
 * A component's observable lifecycle state, pushed by the host (never polled,
 * NFR-002). Most components rest in `running` or `stopped`; `completed` is the
 * one-shot terminal state (FR-014 / FR-022): a run-to-completion descriptor that
 * exits 0 is neither `stopped` (idle, never started) nor `error` (failed), so it
 * lands in its own distinct terminal state. A non-zero exit or a `timeoutMs`
 * breach drives `error` instead.
 */
export interface ComponentStatus {
  name: string;
  status: ComponentStatusValue;
  pid?: number;
  containerId?: string;
  error?: string;
  statusDetail?: string;
  statusDetailStartedAt?: string;
  startedAt?: string;
  phases?: ComponentPhase[];
  /**
   * An access URL the component discovered while running and pushed back
   * through `host.component.reportStatus` (#1206). Unlike `statusDetail`, which
   * is a transient in-flight marker the host clears once a launch settles, this
   * is durable: it survives a stop and a host restart (persisted as
   * `PersistedBench.componentUrls`) so a Tools entry can still open it. It is
   * what `{{urls.<componentName>}}` resolves to, in preference to the
   * port-derived `http://localhost:<port>` form, which lets a component with no
   * allocated port expose a URL at all. Only `http` and `https` are accepted,
   * and the URL must carry no whitespace or shell-significant characters, since
   * the resolved value can also be substituted into a shell tool's command; the
   * host drops anything else at the reportStatus sink.
   *
   * An imperative component plugin pushes this through
   * `host.component.reportStatus`. A declarative (`translate`-only) plugin
   * never holds that sink, so it declares the URL on its ProvisionDescriptor
   * instead (`url.template`, or `url.fromOutput` to pull it out of the
   * command's own output) and the LifecycleEngine carries it into the
   * component's terminal status push (#1207).
   */
  url?: string;
  /**
   * True once the component's `setup` command has run successfully on this
   * bench, or trivially true if the component config defines no setup. Lets a
   * subsequent Start skip re-running setup after a Stop → Start cycle.
   */
  setupComplete: boolean;
}

/**
 * A single log line a component plugin pushes to the host via
 * `host.component.reportLog`. Push-based so the host never polls the plugin for
 * logs (NFR-002).
 */
export interface ComponentLogLine {
  source: "stdout" | "stderr";
  text: string;
  ts: string;
}

/**
 * The permission categories the broker enforces (F2.1, #673). Every broker
 * method maps to one of these; a call whose category the plugin did not declare
 * is denied with a permission-denied error before reaching the host delegate.
 */
export type BrokerPermissionCategory = "process" | "docker" | "ports";

/**
 * Structured payload carried by a broker permission-denied error
 * (PERMISSION_DENIED_CODE, -32001). Mirrors FilesystemPermissionDeniedData /
 * ProcessesPermissionDeniedData so every host surface reports denials in the
 * same shape. `method` is the broker method that was denied; `reason` is fixed
 * (the plugin did not declare the category the method needs).
 */
export interface BrokerPermissionDeniedData {
  code: "permission-denied";
  category: BrokerPermissionCategory;
  method: string;
  reason: "category-not-declared";
}

/**
 * One record of a privileged HostComponentBroker call (FR-019, v2 audit). The
 * AuditLog appends one entry per gated method invocation (host.process.*,
 * host.docker.*, host.ports.get): `outcome` is "allowed" when the plugin held
 * the permission category, "denied" when it did not. `params` captures the raw
 * incoming arguments (recorded before per-param validation, so a denied or
 * early-rejected call still has its params logged). The ungated
 * host.component.report* and host.capability.query methods are not privileged
 * and produce no entry.
 */
export interface AuditEntry {
  /** ISO-8601 timestamp of when the call was recorded. */
  ts: string;
  /** The plugin that made the call. */
  pluginId: string;
  /** The bench the call was scoped to. */
  benchId: number;
  /** The broker method name (e.g. "host.process.start"). */
  method: string;
  /** The raw incoming params, captured before validation. */
  params: unknown;
  /** Whether the plugin held the required permission category. */
  outcome: "allowed" | "denied";
  /**
   * Where the entry was attributed (F2.3, #676). Omitted (or "broker") for the
   * always-on broker choke-point; "sandbox" for an OS-layer denial the
   * PluginIsolationSandbox could attribute to the plugin (e.g. an undeclared
   * outbound connection blocked at the container/VM boundary). The broker and
   * the OS tier share one audit shape so a query returns both in one stream.
   */
  source?: "broker" | "sandbox";
}

/**
 * One record of a privileged gate-lifecycle plugin call (FR-007, NFR-001). The
 * broker `AuditEntry` above is bench-scoped (it carries a `benchId` and a
 * `host.*` broker `method`), but a gate close is project- and gate-scoped: it
 * has no bench, and it routes through the integration plugin's
 * `applyTransition` RPC rather than the HostComponentBroker. Rather than overload
 * the bench-scoped shape, the GateLifecycleCoordinator records this dedicated
 * entry: which gate's tracker issue was transitioned, via which plugin and
 * transition, and whether the privileged call was applied or skipped (the
 * already-done idempotent no-op).
 */
export interface GateAuditEntry {
  /** ISO-8601 timestamp of when the call was recorded. */
  ts: string;
  /** The project the gate belongs to. */
  projectId: string;
  /** The integration plugin the transition was routed through. */
  pluginId: string;
  /** The verify unit (gate) whose tracker issue was acted on. */
  gateId: string;
  /** The gate's tracker issue ref (issue number / key) that was transitioned. */
  trackerRef: string;
  /** The plugin transition name applied (e.g. "close"); omitted when skipped. */
  transitionName?: string;
  /**
   * "closed" when a done-bound transition was applied; "already-done" when the
   * issue was already in a done state and the close was an idempotent no-op.
   * "reopened" when a reopen-bound transition was applied to a signed-off gate;
   * "already-open" when the issue was already open and the reopen was an
   * idempotent no-op.
   */
  outcome: "closed" | "already-done" | "reopened" | "already-open";
}

/**
 * One record of a privileged tracker-action plugin call routed through the
 * TrackerActionGateway (verify-gate FR-011, NFR-001, NFR-005; #734). These ops
 * (create-issue, add-blocking-link, close-gate) are project-scoped, not
 * bench-scoped, so they do not fit the bench-scoped broker `AuditEntry` (which
 * carries a `benchId` and a `host.*` method); and unlike the gate-close-only
 * `GateAuditEntry` they cover create / link too and must record the
 * capability-refused attempt. The gateway records one entry per attempt: an
 * "applied" outcome for a performed op (including a close-on-pass whose
 * underlying issue was already done, since `onGatePassed` returns void and the
 * gateway cannot observe that idempotent no-op; the already-done nuance is
 * captured at gate granularity by `GateAuditEntry`), a "skipped" outcome when
 * there is nothing to do (a close-gate for a gate with no filed tracker issue),
 * and a "refused" outcome when a missing capability or absent consent blocked
 * the call before it reached the plugin. No tracker tokens or secrets are ever
 * placed on this entry (NFR-001).
 */
export interface TrackerActionAuditEntry {
  /** ISO-8601 timestamp of when the call was recorded. */
  ts: string;
  /** The project the action was scoped to. */
  projectId: string;
  /** The integration plugin the action was routed through. */
  pluginId: string;
  /** The privileged op attempted. */
  action: "createIssue" | "addBlockedBy" | "closeGate" | "reopenGate";
  /**
   * Whether the privileged op was performed ("applied"; for close-gate this also
   * covers the case where `onGatePassed` found the issue already done, an
   * idempotent no-op the void-returning call cannot distinguish here), there was
   * nothing to do ("skipped", e.g. a close-gate for a gate with no filed tracker
   * issue), or it was blocked before the plugin call by a missing capability or
   * absent consent ("refused").
   */
  outcome: "applied" | "skipped" | "refused";
  /**
   * Present on a "refused" outcome: the legible reason the op was blocked (e.g.
   * "capability supportsCreateIssue not declared" or "plugin not consented").
   * Never carries a token or secret.
   */
  reason?: string;
  /**
   * Non-secret op identifiers for traceability (issue refs, gate id). The
   * gateway only ever populates this with public refs, never credentials.
   */
  refs?: Record<string, string>;
}

/**
 * Whether the fix-issue filer completed both of its steps. `complete` means the
 * fix issue was created AND registered as a blocker on the gate. `link_pending`
 * means the issue was created but the block-link step failed afterwards, so the
 * partial state is surfaced for a link-only retry (verify-gate FR-009, FR-010,
 * NFR-003; #735). The gate is never falsely passable in either state: the failed
 * gating case keeps it non-passable regardless of the link's outcome.
 */
export type FixIssueLinkStatus = "complete" | "link_pending";

/**
 * The per-request outcome of filing a fix issue for a failed gating case and
 * wiring it to block the gate (verify-gate FR-009, FR-010, NFR-003; #735).
 *
 * The filer is create-then-link: it creates the tracker issue, then registers it
 * as a blocker on the gate. When the link step fails after the issue is created,
 * the record returns `linkStatus: 'link_pending'` carrying the created
 * `fixIssueRef`, so a link-only retry (driven by `existingFixRef` on the request)
 * covers only the outstanding link step rather than creating a duplicate issue.
 * This record is per-request and never persisted: the durable blocking state
 * lives in the tracker (`tracker.blocked_by_refs` is its derived projection), and
 * the gate's passability is decided by the pure evaluator over the recorded case
 * results, not by this record.
 */
export interface FixIssueRecord {
  /** The created fix issue's external tracker ref (e.g. "owner/repo#452"). */
  fixIssueRef: string;
  /** The gate's tracker ref the fix issue was wired to block (e.g. "owner/repo#451"). */
  gateRef: string;
  /** The failed gating case id the fix issue was filed for (e.g. "TC-024"). */
  failedCaseId: string;
  /** Whether both steps completed, or the link step is still pending a retry. */
  linkStatus: FixIssueLinkStatus;
  /** ISO-8601 timestamp of when the record was produced. */
  createdAt: string;
}

/**
 * Request body for `POST /api/projects/:projectId/gates/:gateId/fix-issues`
 * (verify-gate FR-009, FR-010, NFR-001, NFR-003; #735). `notes` is required and
 * must be non-empty (empty notes are rejected with a 422). `evidence` is an
 * optional in-workspace relative path for a notes artifact, confined by the
 * `resolveWithin` safe-path barrier (a path-escaping value is rejected). The
 * optional `existingFixRef` drives the link-only retry: when set, the filer skips
 * the create step and runs only the block-link step against that already-created
 * ref (NFR-003).
 */
export interface FileFixIssueRequest {
  /** The failed gating case the fix issue is filed for. */
  failedCaseId: string;
  /** The verifier's failure notes. Required and non-empty. */
  notes: string;
  /** Optional in-workspace relative path for a notes artifact (safe-path confined). */
  evidence?: string;
  /** Optional already-created fix issue ref, to run only the link step (NFR-003). */
  existingFixRef?: string;
}

/**
 * The OS-isolation tiers the PluginIsolationSandbox can place a component plugin
 * process inside (F2.3, #676; backend chosen by SPK-2 / spike #635). Ordered
 * highest-isolation-first: `vz-vm` (Virtualization.framework per-plugin VM) is
 * the strongest, then `apple-container` (the macOS 15+ Apple container
 * framework), then `docker` (container-per-plugin where a Docker engine is
 * already present), degrading to the `broker-only` floor where no isolation
 * runtime is available. The floor carries no isolation-attributable overhead and
 * is always selectable, so enforcement never depends on Docker (FR-018).
 */
export type IsolationTier = "vz-vm" | "apple-container" | "docker" | "broker-only";

/**
 * Which OS-isolation runtimes the host can actually drive (F2.3, #676). Probed
 * at runtime via the NFR-005 host-capability gate, never assumed: a host without
 * any runtime degrades to the `broker-only` floor. Each flag is true only when
 * the runtime is present AND usable (e.g. the Docker daemon is reachable, not
 * merely installed).
 */
export interface IsolationCapabilities {
  /** Virtualization.framework is present and a per-plugin VM can be driven. */
  vzVm: boolean;
  /** The Apple `container` framework (macOS 15+, Apple silicon) is present. */
  appleContainer: boolean;
  /** A Docker engine is installed and the daemon is reachable. */
  docker: boolean;
}

/**
 * The egress policy the sandbox applies to a plugin process, derived from the
 * manifest's `permissions.network` declaration (F2.3, #676). When the plugin
 * declares no network hosts, the sandbox denies all egress (`mode: "deny-all"`)
 * so an undeclared outbound connection is blocked at the OS layer: there is no
 * `host.network.*` broker method, so undeclared egress can only be stopped
 * below the broker. When hosts are declared, the policy carries that allowlist
 * for the runtime to apply.
 */
export interface SandboxEgressPolicy {
  mode: "deny-all" | "allow-listed";
  /** Declared network hosts (empty when `mode` is "deny-all"). */
  allowedHosts: string[];
}

/**
 * The concrete spawn the host should perform to run a plugin under a non-floor
 * isolation tier (F2.3, #676). `command` + `args` replace the direct
 * `spawn(process.execPath, [entry])`. For the `docker` tier the shape depends
 * on the egress policy:
 *
 * - deny-all (no declared network hosts):
 *   `docker run --rm -i --init [--name <containerName>] --network none
 *   -e ROUBO_PLUGIN_ID -v <pluginDir>:/roubo-plugin:ro
 *   -w /roubo-plugin node:24-slim node /roubo-plugin/<entryRel>`
 *
 * - allow-listed (declared hosts present):
 *   `docker run --rm -i --init [--name <containerName>] --cap-add NET_ADMIN
 *   -e ROUBO_PLUGIN_ID -e ROUBO_ALLOWED_HOSTS -e ROUBO_PLUGIN_ENTRY
 *   -v <pluginDir>:/roubo-plugin:ro -w /roubo-plugin
 *   roubo-plugin-egress:node24 sh -c '<iptables-setup>; exec node "$ROUBO_PLUGIN_ENTRY"'`
 *
 * Every `-e` above is NAME ONLY (#1377): no `=value` ever appears on the
 * `docker` command line, so `ps` on the host never exposes a value, credential
 * or otherwise. `env` is the complete environment
 * for the `docker` CLI spawn itself (so it can find its binary, reach the
 * daemon, and resolve every name-only `-e KEY` above), not the container's:
 * only the keys a plugin actually declared needing (plus the sandbox-internal
 * `ROUBO_ALLOWED_HOSTS` / `ROUBO_PLUGIN_ENTRY` the allow-listed path adds) ever
 * cross into the container. `egress` is the derived network policy. The
 * `broker-only` floor produces no SandboxedSpawn; the host spawns the plugin
 * directly.
 */
export interface SandboxedSpawn {
  command: string;
  args: string[];
  env: Record<string, string>;
  egress: SandboxEgressPolicy;
  /** The docker container's `--name`, when the host named it (#1501). */
  containerName?: string;
}

/**
 * Where the containers of a compose project were started from: all of them from a bench
 * or from the folder of the plugin (`roubo`), or at least one from elsewhere (`elsewhere`).
 */
export type ComposeProjectOrigin = "roubo" | "elsewhere" | "no-containers";

/**
 * Per-bench data the HostComponentBroker needs to service a component plugin's
 * privileged calls. Injected at broker construction so handlers never reach into
 * globals: ports are pre-resolved host-side, status and log reporting are
 * push-based sinks, and the enforced permission check is supplied by the caller.
 */
export interface BrokerContext {
  /** The plugin this broker serves; stamped onto every audit entry. */
  pluginId: string;
  /**
   * The project of the bench this broker is scoped to. Bench ids restart at 1
   * in each project, so the host keys broker contexts and ledger rows on it
   * alongside `benchId` (#1499).
   */
  projectId: string;
  /** The bench this broker is scoped to; stamped onto every audit entry. */
  benchId: number;
  /**
   * The component whose lifecycle this context was last registered for. An
   * imperative plugin's `host.component.reportStatus` arrives as a JSON-RPC
   * notification carrying no `name` (the SDK never stamps one), so the broker
   * routes that push to this component when the status omits `name` (#887).
   * Optional: a context registered by the declarative path may leave it unset.
   */
  componentName?: string;
  /** Host-allocated ports for this bench, keyed by component name. */
  ports: Record<string, number>;
  /** Push sink invoked by `host.component.reportStatus`. */
  reportStatus: (status: ComponentStatus) => void;
  /**
   * Push sink invoked by `host.component.reportLog`. The `componentName` is the
   * one the call named in its params, so a bench with two plugin-bound
   * components routes each component's output to its own log instead of
   * overwriting whichever provisioned last (#687).
   */
  reportLog: (componentName: string, line: ComponentLogLine) => void;
  /**
   * Permission check. Returns false when the plugin did not declare a category.
   * The broker denies any call whose category returns false with a
   * permission-denied error, before delegating to the host (F2.1, #673).
   */
  hasPermission: (category: BrokerPermissionCategory) => boolean;
  /**
   * Audit sink invoked for every privileged broker call (FR-019). Records the
   * call's outcome (allowed or denied) into the AuditLog.
   */
  recordAudit: (entry: AuditEntry) => void;
  /** Records an externally-assigned container against a component. */
  assignContainer?: (componentName: string, containerId: string) => void;
  /**
   * False while the host tears the bench down (#2047). The `stop` and `cleanup` hooks have
   * the broker then, but nothing may start that runs on. Absent means true.
   */
  canStart?: () => boolean;
  /**
   * Says where the containers of a compose project come from. The broker asks it before a
   * plugin starts containers in a project that is there already, and lists no such project
   * in the ledger without it. Throws when Docker does not answer.
   */
  readComposeProjectOrigin?: (projectName: string) => Promise<ComposeProjectOrigin>;
}

/**
 * Result of `host.capability.query`. For a known method `available` is true and
 * `introducedIn` carries the broker API version that first shipped it; for an
 * unknown or future method `available` is false and `introducedIn` is omitted.
 * The query never produces a host-side error (FR-017).
 */
export interface CapabilityQueryResult {
  available: boolean;
  introducedIn?: string;
}

export function isBenchVariant(value: unknown): value is BenchVariant {
  return typeof value === "string" && (BENCH_VARIANTS as readonly string[]).includes(value);
}

export const DEFAULT_SPEC_BENCH_DECISION_MODE: SpecBenchDecisionMode = "attended";

export function isSpecBenchDecisionMode(value: unknown): value is SpecBenchDecisionMode {
  return (
    typeof value === "string" && (SPEC_BENCH_DECISION_MODES as readonly string[]).includes(value)
  );
}

/** The fields of DeliveryAgentParams, in the order the set-up dialog shows them. */
export const DELIVERY_AGENT_PARAM_FIELDS = ["model", "effort"] as const;
export type DeliveryAgentParamField = (typeof DELIVERY_AGENT_PARAM_FIELDS)[number];

/** The `delivery` body of a Spec Bench create request. */
export interface SpecBenchDeliveryRequest {
  mode: SpecBenchBindMode;
  /**
   * Launch mode only: the decision mode the session starts in. Absent means
   * `attended`; an unknown value is a 400 `INVALID_DECISION_MODE`. Ignored in
   * attach mode, where the running delivery already has its mode.
   */
  decisionMode?: SpecBenchDecisionMode;
  /**
   * Launch mode only: the agent plugin the delivery session launches with.
   * Absent means the default agent plugin, resolved at launch. An id that names
   * no available agent plugin is a 400 `INVALID_AGENT`. Ignored in attach mode,
   * where the running delivery already has its session.
   */
  agentPluginId?: string;
  /**
   * Launch mode only: the model and the effort of the main session. A value
   * that the delivery agent does not declare is a 400 `INVALID_AGENT_PARAMS`.
   * Absent keys leave the settings of the project or of Roubo in effect.
   * Ignored in attach mode.
   */
  agentParams?: DeliveryAgentParams;
}

export interface Bench {
  id: number;
  projectId: string;
  branch: string;
  workspacePath: string;
  status: BenchStatus;
  ports: Record<string, number>;
  components: Record<string, ComponentStatus>;
  createdAt: string;
  error?: string;
  provisioningSteps: ProvisioningStep[];
  teardownSteps: ProvisioningStep[];
  assignedContainers?: Record<string, AssignedContainer>;
  assignedIssue?: AssignedIssue;
  notifications: BenchNotification[];
  /**
   * The branch the worktree was cut from (e.g. "main"). Captured at
   * provisioning time. Absent on benches created before this field existed.
   */
  baseBranch?: string;
  /**
   * The 7-character short SHA of HEAD in the new worktree immediately after
   * `git worktree add`. Absent on legacy benches or if rev-parse failed.
   */
  baseCommit?: string;
  /**
   * The ID of the jig that was auto-injected when this bench was created
   * via an issue assignment. Absent on benches created without issue assignment
   * or when auto-injection was disabled.
   */
  injectedJigId?: string;
  /**
   * Where the injected jig came from in the resolution hierarchy.
   * Always `undefined` when `injectedJigId` is `undefined`.
   */
  injectedJigSource?: JigDefaultSource;
  /**
   * Bench variant discriminator. Absent (`undefined`) means a normal bench;
   * `'testbench'` marks a TestBench variant, which surfaces the TestBench tab
   * and binds a focused spec; `'specbench'` marks a Spec Bench, which binds a
   * spec folder for a delivery and surfaces the Delivery tab. Normal benches
   * never carry this field, so they are unaffected by either variant.
   */
  variant?: BenchVariant;
  /**
   * Absolute path to the spec the bench is focused on. For a TestBench it is
   * the spec's `test-cases.json`, mutable and re-pointable: a TestBench can be
   * retargeted at a different spec over its lifetime, and it is re-validated
   * with resolveWithin when loaded (enforcement lives in the testbench store).
   * For a Spec Bench it is the spec folder `.specifications/<slug>` in the
   * project checkout; the bench reads its delivery record from the folder of
   * the same slug inside its workspace, never from this folder, and the record
   * goes with the workspace. Absent on a normal bench.
   */
  focusedSpecPath?: string;
  /** Spec Bench only: how the bench binds to its delivery. */
  deliveryBindMode?: SpecBenchBindMode;
  /**
   * Spec Bench only: the decision mode in effect. A launch-mode bench starts at
   * the mode chosen at set-up, which it hands the session at launch; an
   * attached bench has none until the session reports one. Each `mode.changed`
   * the session posts sets it to the mode it applied (SB-FR-032), so the bench
   * card names the current mode.
   */
  deliveryDecisionMode?: SpecBenchDecisionMode;
  /**
   * Spec Bench only: the agent plugin chosen at set-up for a launch-mode bench.
   * Every launch of the bench's delivery session uses it. Absent means the
   * default agent plugin, resolved at each launch.
   */
  deliveryAgentPluginId?: string;
  /**
   * Spec Bench only: the model and the effort chosen for the main session.
   * Each launch hands them to the agent as per-launch settings, above the
   * settings of the project and of Roubo. Absent, or with no key, when the
   * operator made no choice.
   */
  deliveryAgentParams?: DeliveryAgentParams;
  /** Spec Bench only: hash of the token the delivery session presents. */
  deliveryTokenHash?: string;
  /**
   * Spec Bench only: the v3 control store (DCB-WU-009). Written to state.json
   * before a read of the controls wakes, so a control and its number survive a
   * restart; goes with the bench.
   */
  deliveryV3Controls?: DeliveryV3ControlStore;
  /**
   * Spec Bench only: the terminal session of the main delivery session that
   * this bench last launched, at set-up, at a launch again or at resume.
   * Runtime only and never persisted: a terminal session comes back from a
   * restart as ended, so after one no session of this bench is live and a
   * resume may launch again.
   */
  deliverySessionId?: string;
  /** Spec Bench only: the last delivery event `seq` the operator viewed. */
  deliveryLastViewedSeq?: number;
  /**
   * Spec Bench only: the `delivery_id` of the delivery that
   * deliveryLastViewedSeq is a seq of. A last view of another delivery is no
   * prior view of this one.
   */
  deliveryLastViewedDeliveryId?: string;
  /**
   * Whether the bench-level setup command (`benches.setup`) has already run to
   * completion for this bench. `benches.setup` is documented as running once
   * after worktree creation, so the `bench-setup` provisioning step is only
   * seeded while this is false, and it flips to `true` after a successful run
   * (#997). A new bench starts out `false` even when the project defines no
   * `benches.setup`, so that a setup command added to roubo.yaml later still
   * runs once; the flag is inert until a command exists, since both the step
   * seeding and the run block also gate on `benches.setup` being set.
   * Absent on benches created before this field existed;
   * the load of a bench takes those as `true` (they were provisioned under
   * the old flow, which always ran setup).
   */
  benchSetupComplete?: boolean;
  /**
   * The component definitions the bench was set up with (HR-FR-003). Absent
   * on a bench set up before snapshots existed: that bench reads the live
   * config and is never stale.
   */
  componentSnapshot?: ComponentSnapshot;
  /**
   * Whether the project's roubo.yaml changed the component definitions since
   * the bench was set up (HR-FR-004): the snapshot's `configHash` differs from
   * the hash of the live config. Also true when a swap of a plugin the bench
   * uses left one of its resources unbound or the plugin's new process not
   * started (HR-FR-009); the resources are still running. Also true when the
   * project was re-pathed since the bench was set up (HR-FR-014). Derived by
   * the bench serialiser on each read and never persisted. Absent on the
   * in-memory bench.
   */
  stale?: boolean;
  /**
   * True when `stale` comes from a plugin swap (HR-FR-009) rather than only
   * from a roubo.yaml change, so the client can say which. Derived by the bench
   * serialiser with `stale`, never persisted, and absent unless true.
   */
  staleFromSwap?: boolean;
  /**
   * True when `stale` comes from a re-path of the bench's project since the
   * bench was set up (HR-FR-014): its workspace was made from the old
   * checkout. Cleared when the bench is cleared or its workspace is made again,
   * and when the project moves back. Derived by the bench serialiser with
   * `stale`, never persisted, and absent unless true.
   */
  staleFromRepath?: boolean;
}

// ── Git dirty-state types ──

export type DirtyReasonKind =
  "dirty-worktree" | "stash" | "unpushed-commits" | "no-upstream" | "local-only-after-merge";

/**
 * A single reason a bench is not safe to tear down.
 * `location` is `'workspace'` for the main worktree, or the submodule's
 * `$displaypath` (relative to the superproject root) for a submodule.
 * `detail` is a short human-readable qualifier, e.g. "3 modified, 1 untracked",
 * "1 stash", "2 commits ahead".
 */
export interface DirtyReason {
  kind: DirtyReasonKind;
  location: string;
  detail: string;
}

export interface DirtyState {
  clean: boolean;
  reasons: DirtyReason[];
}

// ── Notification types ──

/**
 * What says that a session waits: its own hook or notifier, or a quiet terminal
 * that the server inferred it from. A waiting notification (`agent-waiting`,
 * `terminal-waiting`) carries it as `metadata.origin`. A record of an earlier
 * version has none, which reads as `quiescence`.
 */
export type NotificationOrigin = "hook" | "quiescence";

// ── Hot-reload input-changed event (HR-FR-015, HR-FR-016) ──

/** The input surfaces whose changes the server watches and reports. */
export const INPUT_SURFACES = [
  "project-config",
  "plugin",
  "settings",
  "bench",
  "github",
  "environment",
] as const;

export type InputSurface = (typeof INPUT_SURFACES)[number];

/** What a surface's handler did with a changed input. */
export type InputChangedOutcome = "applied" | "rejected" | "refused";

/**
 * One applied, rejected or refused change of a watched input, sent on
 * `GET /api/notifications/stream`. It never carries file content: only the
 * target ids, a one-line summary, and on a rejection the input path with the
 * first validation error. Deduped and self-write outcomes are never sent.
 */
export interface InputChangedEvent {
  type: "input-changed";
  surface: InputSurface;
  outcome: InputChangedOutcome;
  /**
   * The state file the change was made to, such as `projects.json`, on an
   * event of the state dir watch. A surface that more than one input feeds is
   * told apart by it: `project-config` from `projects.json` or a roubo.yaml,
   * and `plugin` from `plugins-consent.json`, `plugins-state.json` or a plugin
   * folder. Absent on an event of any other input.
   */
  input?: string;
  projectId?: string;
  pluginId?: string;
  /**
   * The bench numbers the change concerns. Most events carry the
   * benches the change reached. A `plugin` event names others: on a `refused`
   * removal, the benches that use the plugin; on a `refused` swap of a plugin
   * that keeps its component state in its process, the benches to stop before
   * the update can apply; on an `applied` update whose new process did not
   * start or lost its link, the benches that lost their link.
   */
  benchIds?: number[];
  /** One line that starts with the surface's thing, such as `Project`. */
  summary: string;
  error?: { path: string; first: string };
}

// ── Resolved tool types ──

export interface ResolvedTool {
  name: string;
  icon: string;
  type: "browser" | "shell" | "agent";
  url?: string;
  command?: string;
  requires?: string;
  login?: LoginConfig;
  enabled: boolean;
  requiresUserPicker: boolean;
  /**
   * Present only on `agent` tools (AP-FR-008, #1057): the preset resolved
   * against the live agent registry and the current default agent. Agent tools
   * are not executed through the browser/shell path; they launch through
   * terminal session creation.
   */
  preset?: ResolvedAgentPreset;
}

// ── Agent tool preset types (AP-FR-008, AP-FR-009, #1057) ──

/** Where a preset came from. Built-ins ship in code and are never persisted. */
export type AgentPresetSource = "builtin" | "app" | "project";

/**
 * Why a preset cannot be launched. Each is actionable: the plugin is gone, no
 * default agent is chosen, or the preset's params do not validate against the
 * bound agent's `configSchema`.
 */
export type AgentPresetUnresolvedReason =
  "agent-unavailable" | "no-default-agent" | "invalid-params";

/**
 * One preset as any launch surface sees it, with its agent binding resolved
 * against the live registry.
 *
 * Resolution is lazy and never persisted (AP-TC-027, AP-TC-031, AP-TC-039,
 * AP-TC-045): a default-bound preset re-resolves on every read, so switching
 * the default agent re-points it with no stored value to invalidate. An
 * `unresolved` preset must never launch (AP-TC-032, AP-TC-033).
 */
export interface ResolvedAgentPreset {
  id: string;
  name: string;
  icon: string;
  source: AgentPresetSource;
  /** The stored binding, verbatim: a plugin id or the `default` sentinel. */
  agent: string;
  bindsDefaultAgent: boolean;
  /** The plugin the preset actually launches; absent when unresolved. */
  agentPluginId?: string;
  resolvedAgentName?: string;
  params: Record<string, unknown>;
  jig?: string;
  unresolved?: { reason: AgentPresetUnresolvedReason; message: string };
  /**
   * Advisory only: the preset resolved cleanly but is not doing what its name
   * promises, because the bound agent's `configSchema` refused or never
   * declared keys it sets and those keys were dropped rather than the preset
   * dying (#1070, #1149, `withValidatedParams`). `droppedParams` names
   * those keys. A built-in degrades on any such key; a preset that binds the
   * default agent also degrades on a key the schema never declares, whatever
   * its source, because switching the default is what caused the mismatch.
   *
   * Deliberately a sibling of `unresolved` rather than a reason inside it: a
   * degraded preset is still launchable, so this field must never gate
   * `enabled`, which launch surfaces derive from `unresolved` alone (issue
   * #1080). A preset is never both `degraded` and `unresolved`.
   */
  degraded?: { droppedParams: string[]; message: string };
}

/**
 * Result of GET /api/projects/:projectId/agent-presets, and of its app-scoped
 * sibling GET /api/agents/presets (#1084). The shape is identical: the two
 * differ only in whether a project's `roubo.yaml` presets are part of the list.
 */
export interface AgentPresetsResponse {
  presets: ResolvedAgentPreset[];
}

/**
 * The presets Roubo ships (AP-FR-009). All three bind the default agent and
 * differ only in the `mode` they override, so they follow whichever agent is
 * the current default rather than pinning one. Never written to settings.
 */
/**
 * The built-in preset a launch surface's primary action fires (AP-TC-017). It
 * binds the default agent and overrides nothing, so resolving it server-side is
 * also how a surface learns which agent "the default" currently is, with no
 * second resolution path to keep in step.
 */
export const BUILTIN_DEFAULT_AGENT_PRESET_ID = "__builtin_agent__";

export const BUILTIN_AGENT_PRESETS: readonly AgentToolPreset[] = [
  {
    id: BUILTIN_DEFAULT_AGENT_PRESET_ID,
    name: "Agent",
    icon: "bot",
    agent: "default",
    params: {},
  },
  {
    id: "__builtin_agent_plan__",
    name: "Agent (Plan)",
    icon: "bot",
    agent: "default",
    params: { mode: "plan" },
  },
  {
    id: "__builtin_agent_auto__",
    name: "Agent (Auto)",
    icon: "bot",
    agent: "default",
    params: { mode: "auto" },
  },
] as const;

export interface ExecuteToolRequest {
  userName?: string;
}

export interface ToolResult {
  success: boolean;
  error?: string;
  login?: LoginConfig;
}

// ── Container assignment types ──

export interface AssignContainerRequest {
  containerId: string;
  component: string;
}

// ── API request/response types ──

export interface RegisterProjectRequest {
  repoPath: string;
}

export interface CreateBenchRequest {
  branch?: string;
  /**
   * The issue's externalId (e.g. `owner/repo#123`, `owner/repo#code-scanning-117`,
   * or a Jira key like `PROJ-45`). When set, the server fetches the issue via the
   * active plugin's `getIssue` and creates a bench assigned to it.
   */
  externalId?: string;
  branchConflictResolution?: "resume" | "new";
  /**
   * Bench variant discriminator. When `'testbench'` or `'specbench'`, the
   * create path ignores issue/branch coupling and instead binds the bench to
   * `focusedSpecPath`. Any other value is a 400 naming `variant`.
   */
  variant?: BenchVariant;
  /**
   * Absolute (or repo-relative) path to the focused spec: its `test-cases.json`
   * for a TestBench, or its folder `.specifications/<slug>` for a Spec Bench.
   * Required for both variants; validated for containment against the project
   * repo server-side.
   */
  focusedSpecPath?: string;
  /** Required when `variant === 'specbench'`: how the bench binds to its delivery. */
  delivery?: SpecBenchDeliveryRequest;
  /**
   * The app theme the client is showing, with `system` already resolved. With
   * `externalId`, the agent this request starts gets it as a theme hint (#1383).
   */
  appTheme?: ResolvedTheme;
}

export interface ApiError {
  error: string;
  details?: string;
}

// ── Agent permissions types ──

/** The outcome of re-injecting a project's permissions across its benches. */
export interface PermissionsResyncResult {
  resynced: number;
  skipped: number;
  errors: { benchId: number; message: string }[];
}

/**
 * What the agent behind a project actually honours, so the permissions screen
 * can hide the axes that agent ignores (a plugin declaring no rules capability
 * gets no rules editor and no re-sync control).
 */
export interface AgentPermissionsCapabilities {
  /** `null` when no agent plugin resolves, so nothing carries the rules. */
  agentPluginId: string | null;
  agentName: string | null;
  /** The postures the agent binds. Empty means the posture control is hidden. */
  postures: AgentPosture[];
  /** Whether fine-grained allow/ask/deny rules reach this agent at all. */
  rules: boolean;
  /**
   * The rule tiers this agent's own rules format carries. A tier absent from the
   * list is never written, so the screen offers no control for it and says so
   * rather than letting a rule look applied when it was dropped. An agent that
   * declares nothing reports all three (#1345).
   */
  ruleTiers: PermissionRuleTier[];
  /** Whether those rules can be re-injected into already-created benches. */
  resync: boolean;
}

// ── Filesystem browsing types ──

export interface DirectoryEntry {
  name: string;
  path: string;
  hasGit: boolean;
}

export interface BrowseDirectoryResponse {
  path: string;
  entries: DirectoryEntry[];
}

// ── Config creator types ──

export interface SuggestedComponent {
  key: string;
  config: ComponentConfig;
  source: string;
}

export interface SuggestedTool {
  config: ToolConfig;
  source: string;
}

export interface RepoScanResult {
  detected: {
    hasGit: boolean;
    submodules: Record<string, string>;
    structureType: "meta-repo" | "monorepo" | "single-repo";
    dockerComposeFiles: string[];
    dockerComposeServiceNames: Record<string, string[]>;
    dockerComposePortVars: Record<string, Record<string, string | null>>; // composeFile → serviceName → port env var name (or null if hardcoded)
    dockerComposeVars: Record<string, Record<string, Record<string, string | null>>>; // composeFile → serviceName → varName → default value (or null)
    dotnetProjects: string[];
    solutionFiles: string[];
    viteProjects: string[];
    envFiles: string[];
    suggestedName: string;
    suggestedRepo: string | null;
    suggestedComponents: SuggestedComponent[];
    suggestedTools: SuggestedTool[];
  };
  existingConfig: { path: string; config: RouboConfig } | null;
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: Array<{ path: string; message: string }>;
  portConflicts: Array<{
    port: string;
    base: number;
    conflictsWith: {
      projectId: string;
      projectName: string;
      port: string;
      range: [number, number];
    };
  }>;
}

export interface SaveConfigRequest {
  repoPath: string;
  config: RouboConfig;
}

export interface SaveConfigResponse {
  path: string;
  config: RouboConfig;
}

export interface ValidateConfigRequest {
  config: RouboConfig;
  currentProjectId?: string;
}

export interface ScanRepoRequest {
  repoPath: string;
}

export interface CheckConfigRequest {
  repoPath: string;
}

export interface CheckConfigPreview {
  name: string;
  displayName: string;
  ports: { name: string; base: number }[];
  benchCap: number;
}

export interface CheckConfigResult {
  hasConfig: boolean;
  configValid: boolean;
  projectName?: string;
  displayName?: string;
  error?: string;
  alreadyRegistered: boolean;
  project?: RegisteredProject;
  preview?: CheckConfigPreview;
}

// ── Terminal types ──

export interface TerminalSession {
  id: string;
  benchKey: string;
  label: string;
  createdAt: string;
  command?: string;
  status: "live" | "ended";
  exitCode?: number;
  /**
   * The `agent`-kind plugin whose launch descriptor opened this session
   * (AP-FR-011). Absent for a plain shell terminal, so an agent session is
   * identifiable without an agent-specific field per agent.
   */
  agentPluginId?: string;
  /**
   * Set when an agent session died unexpectedly after launch. Persisted with the
   * session, so it survives a server restart and reaches the client through the
   * ordinary session list.
   */
  unexpectedExit?: SessionUnexpectedExit;
}

export interface PersistedTerminalSession {
  session: TerminalSession;
  buffer: string[];
  persistedAt: string;
  /**
   * The launch failure recorded for this session, kept so a restart does not
   * lose the reason a session that never started is shown as ended.
   */
  launchFailure?: AgentLaunchFailure;
}

export interface TerminalCreateRequest {
  command?: string;
  jigId?: string;
  /**
   * Launch through the agent plugin pipeline rather than the built-in command
   * path: the named `agent`-kind plugin supplies the launch descriptor.
   */
  agentPluginId?: string;
  /**
   * The third and fourth effective-config layers (AP-FR-011), above the stored
   * application defaults and project overrides. Both are optional inputs; their
   * producers are the preset and per-launch surfaces (#1057, #1072).
   */
  presetOverrides?: Record<string, unknown>;
  perLaunchOverrides?: Record<string, unknown>;
  /**
   * The app theme the client resolved when it asked for the session, with
   * `system` already collapsed to the OS scheme. The host turns it into a
   * `COLORFGBG` hint in the PTY env and, for an agent, into the launch
   * context's `appTheme`. A snapshot at spawn: a later theme change does not
   * reach the running program (#1383).
   */
  appTheme?: ResolvedTheme;
}

export interface TerminalCreateResponse {
  sessionId: string;
  label: string;
  wsUrl: string;
  jigInjected?: boolean;
  /** Set when autoExecute=false: jig is scheduled to be written to PTY, not yet sent */
  jigScheduled?: boolean;
  /** Set when the resolved jig content exceeds MAX_CLI_PROMPT_LENGTH and was truncated */
  sizeWarning?: boolean;
  /**
   * The pre-launch version verdict, present only when the probe had something to
   * say (above the tested ceiling, or the probe could not decide). An in-range
   * launch is silent, so its absence is the normal case (AP-TC-070, AP-TC-072).
   */
  compatibility?: AgentCompatibilityState;
}

// ── GitHub issue types ──
// Legacy: not on the issue-retrieval request path after WU-016. Still used by
// internal bench-assignment flows (server/services/{issue-assignment,auto-clear}.ts)
// pending a follow-up WU that migrates bench state to externalId.

export interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: string[];
  assignee?: string;
  milestone?: string;
  type?: string;
  createdAt: string;
  updatedAt: string;
  commentsCount: number;
  htmlUrl: string;
  blockedBy?: Array<{ number: number; title: string }>;
  blockingCount?: number;
}

export interface GitHubIssueComment {
  id: number;
  body: string;
  user: string;
  createdAt: string;
}

/**
 * Plugin-produced normalized issue contract. Every integration plugin
 * (github-com, github-enterprise, jira, third-party) returns issues in
 * this shape; every Roubo consumer reads this shape.
 *
 * Intentionally excludes sprint, fixVersion, custom fields, attachments,
 * comments, and hierarchical links (parent/children/epic). See FR-021.
 */
export interface NormalizedIssue {
  integrationId: string;
  externalId: string;
  externalUrl: string;
  title: string;
  body: string | null;
  currentState: string;
  allowedTransitions: string[];
  assignees: Array<{ externalId: string; displayName: string }>;
  labels: string[];
  issueType: string | null;
  blocks: string[];
  blockedBy: string[];
  updatedAt: string;
  raw: unknown;
  // Keys match facet ids returned by `filterFacets` (host-API 1.1.0+). Plugins
  // built against 1.0.0 omit this; core treats absence as an empty map.
  facetValues?: Record<string, string | string[]>;
}

/**
 * A normalized comment on a NormalizedIssue, returned by the active
 * integration plugin's `getComments` JSON-RPC method (WU-016).
 */
export interface NormalizedComment {
  externalId: string;
  author: { externalId: string; displayName: string };
  body: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * One entry of the source list the host passes into source-bound contract
 * methods. Mirrors `ConfiguredSource` in `@roubo/plugin-sdk`.
 */
export interface ConfiguredSource {
  kind: string;
  externalId: string;
  /**
   * Jira self-hosted only: the project key this source is scoped to under the
   * project-first selection model. Other plugins ignore.
   */
  project?: string;
  /**
   * Jira self-hosted only: for a `board` source, resolve to the active sprint
   * (default) or the whole board's backing filter.
   */
  boardMode?: "active-sprint" | "whole-board";
  /**
   * Jira self-hosted only: for the synthetic `mine` source, scope to the
   * in-scope projects or match anywhere.
   */
  mineScope?: "in-project" | "anywhere";
  /**
   * GitHub family only: per-source toggles for Code Scanning, Secret Scanning,
   * and Dependabot alerts. Default false on each. Other plugins ignore.
   */
  includeCodeQLAlerts?: boolean;
  includeSecretScanningAlerts?: boolean;
  includeDependabotAlerts?: boolean;
}

/**
 * Discriminator for `ListIssuesWarning.code`. Mirrors
 * `ListIssuesWarningCode` in `@roubo/plugin-sdk`. The cut-list source picker
 * uses this to pick chip variants for the GitHub family's PAT/OAuth
 * remediation affordances.
 */
export type ListIssuesWarningCode =
  | "missing-scope"
  | "scope-unverifiable"
  | "feature-disabled"
  | "insufficient-permission"
  | "not-found"
  | "rate-limited"
  | "unknown";

/**
 * Non-fatal warning about a single source / category for a `listIssues` call.
 * Mirrors `ListIssuesWarning` in `@roubo/plugin-sdk`. A given
 * `(sourceExternalId, category)` warning clears on the next successful
 * page-1 pull that omits it.
 *
 * `code` is an optional discriminator the client uses to pick a chip variant.
 */
export interface ListIssuesWarning {
  category: "code-scanning" | "secret-scanning" | "dependabot" | string;
  sourceExternalId: string;
  cause: string;
  code?: ListIssuesWarningCode;
  detail?: { status?: number; code?: string; missingScope?: string };
}

/**
 * Category of the non-fatal warning the host emits when its whole-set cut-list
 * materialisation hits a walk cap (#1224). Host-owned rather than source-owned,
 * so `sourceExternalId` is empty: the truncation is a property of the walk
 * across every configured source, not of any one of them.
 *
 * It lives here rather than beside the walk because it is a server-to-client
 * contract: the server tags the warning with it and the cut list matches on it
 * to tell the user the list is truncated. Past the cap the pager ends at the
 * walked prefix, so items beyond it are unreachable and the unblocked-first
 * guarantee covers the prefix only.
 */
export const WALK_TRUNCATED_CATEGORY = "cut-list-walk-truncated";

/**
 * Descriptor returned by the active integration plugin's `filterFacets` RPC
 * (host-API 1.1.0+). The cut-list filter row renders one section per facet;
 * the options of an `enum-async` section come from `getFacetOptions`.
 * Mirrors `FilterFacet` in `@roubo/plugin-sdk` so the web client can consume
 * the server's `/integration/filter-facets` response without depending on
 * the plugin SDK.
 */
export interface FilterFacet {
  id: string;
  label: string;
  type: "enum" | "enum-async" | "multi-enum";
  options?: FilterFacetOption[];
}

/**
 * One option for a `FilterFacet`. Used both inline (eager `enum`/`multi-enum`)
 * and as the response shape of `getFacetOptions` (`enum-async`). Mirrors
 * `FilterFacetOption` in `@roubo/plugin-sdk`.
 */
export interface FilterFacetOption {
  value: string;
  label: string;
}

/**
 * Descriptor returned by the active integration plugin's `getSortFields` RPC
 * (host-API 1.2.0+, CLI-FR-009). The cut-list sort picker renders one option
 * per field; `defaultDir` is the direction first applied when the user selects
 * the field. Mirrors `SortField` in `@roubo/plugin-sdk` so the web client can
 * consume the server's `/issues/sort-fields` response without depending on the
 * plugin SDK. An empty array (or `MethodNotFound` from an older plugin) means
 * the host renders no picker (CLI-FR-011).
 */
export interface SortField {
  id: string;
  label: string;
  defaultDir: "asc" | "desc";
}

/** Parameters for the plugin's paginated `listIssues` JSON-RPC call (FR-022). */
export interface ListIssuesParams {
  sources: ConfiguredSource[];
  cursor: string | null;
  pageSize: number;
  filters?: { labels?: string[]; search?: string };
  /**
   * Plugin-declared sort selection (CLI-FR-009/CLI-FR-010). `sortBy` is a
   * field id the plugin returned from `getSortFields`; `sortDir` is the
   * direction. Applied source-side by the plugin so the order is stable across
   * pages. Absent means the plugin's natural order (key-ascending fallback,
   * CLI-FR-010); a plugin that ignores these fields yields its natural order.
   */
  sortBy?: string;
  sortDir?: "asc" | "desc";
  /**
   * Status exclusion resolved by the host from the three-layer merge (FR-009,
   * FR-010). Applied in the query so excluded issues never occupy a result
   * page. `excludedStatusCategories` is the category-first default (e.g.
   * `["Done"]`); `excludedStatuses` is the status-name list used by a plugin
   * as the fallback when the instance does not support `statusCategory` in its
   * query language. A plugin that does not do server-side exclusion ignores both.
   */
  excludedStatusCategories?: string[];
  excludedStatuses?: string[];
}

/**
 * Server response to `GET /api/projects/:projectId/issues`.
 * `stalled` is set by the host when the plugin paginator misbehaves
 * (TC-071): in that case `nextCursor` is forced to `null` so the
 * client stops fetching, and the UI surfaces a note.
 *
 * FR-014: when the active plugin is `errored` or `disabled` and a prior
 * first-page response was cached, the host serves that snapshot with
 * `stale: true` and `snapshotCapturedAt` set to the ISO timestamp of the
 * captured response. The matching cut-list banner is tracked in #274.
 */
export interface PaginatedIssues {
  items: NormalizedIssue[];
  nextCursor: string | null;
  stalled?: boolean;
  /** Per-source per-category non-fatal warnings from the underlying plugin call. */
  warnings?: ListIssuesWarning[];
  /** True when this response is a cached snapshot served because the plugin is unavailable. */
  stale?: boolean;
  /**
   * ISO timestamp of the cached response. Present when this body carries a
   * persisted snapshot: set on the FR-014 errored/disabled stale serve and on
   * the stale-while-revalidate warm serve (`cacheStatus: 'revalidating'`).
   */
  snapshotCapturedAt?: string;
  /**
   * Where this first-page response came from, the stale-while-revalidate
   * cache-state signal the client maps onto the warm / revalidating / stale
   * indicator (CLI-FR-002):
   * - `'revalidating'`: served instantly from the persisted disk snapshot while
   *   a background revalidation fetches fresh data (the warm path).
   * - `'miss'`: no usable snapshot, the live response was fetched (and, for a
   *   first page, persisted).
   * - `'hit'`: served from the snapshot without triggering a background
   *   revalidation.
   * Additive and first-page-only; absent on paginated (cursor > 0) responses.
   */
  cacheStatus?: "hit" | "miss" | "revalidating";
  /**
   * Count of issues the active plugin dropped in-query (e.g. status-category
   * exclusion, FR-009/FR-010). Passed through from the plugin's
   * `ListIssuesResult`; omitted when the plugin can't cheaply report it.
   */
  excludedCount?: number;
}

/** Server response to `GET /api/projects/:projectId/issue-types` (WU-016). */
export type ProjectIssueTypesV2Response =
  | { configured: true; types: string[] }
  | {
      configured: false;
      reason: ProjectIssueTypesUnavailableReason;
      types: string[];
    };

export interface AssignIssueRequest {
  /**
   * The issue's externalId (e.g. `owner/repo#123`, `owner/repo#code-scanning-117`,
   * or a Jira key like `PROJ-45`). The issue is resolved via the active plugin.
   */
  externalId: string;
  /**
   * The app theme the client is showing, with `system` already resolved. The
   * agent this request starts gets it as a theme hint (#1383).
   */
  appTheme?: ResolvedTheme;
}

export interface AssignIssueResponse {
  bench: Bench;
  terminalSessionId: string | undefined;
  /**
   * Set when the issue was assigned but no agent session opened, for the same
   * reason and with the same contract as on `CreateBenchWithIssueResponse`
   * (AP-NFR-003): the assignment succeeded, but a missing session is never
   * silent.
   */
  launchWarning?: string;
}

// ── GitHub project types ──

export interface GitHubProject {
  number: number;
  title: string;
}

// ── GitHub project item types ──

export interface GitHubProjectItem {
  issue: GitHubIssue;
  status?: string | null;
}

// ── GitHub issue type types ──

export interface GitHubIssueType {
  id: string;
  name: string;
  description?: string;
  color?: string;
}

export type ProjectIssueTypesUnavailableReason = "none-defined" | "not-connected";

export type ProjectIssueTypesResponse =
  | { configured: true; types: GitHubIssueType[] }
  | {
      configured: false;
      reason: ProjectIssueTypesUnavailableReason;
      types: GitHubIssueType[];
    };

// ── Jig management types ──

export type JigSource = "app" | "project";

export interface JigMeta {
  id: string;
  name: string;
  description: string;
  icon: string;
  source: JigSource;
  createdAt?: string; // ISO-8601; absent for the embedded global default
  updatedAt?: string; // ISO-8601
  approxTokens?: number; // chars/4 estimate, lets UIs render a context-usage signal
  /**
   * The `agent`-kind plugin this jig launches with (AP-FR-006, #1051).
   * Absent means "use the default agent". Stored in the jig's own frontmatter,
   * so an app-level jig and a repo-level jig both carry their binding with them.
   */
  agentPluginId?: string;
}

export interface JigDetail extends JigMeta {
  content: string;
  sizeBytes: number;
  sizeWarning?: boolean;
  approxTokens: number; // always present on detail responses
}

export const GLOBAL_DEFAULT_JIG_ID = "__global_default__";

/** Default Claude context window size in tokens. Used for jig context-usage estimates. */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Prefix for component provisioning step IDs; must stay in sync between server and client. */
export const COMPONENT_STEP_PREFIX = "component:";

/**
 * Delay (ms) between creating an agent terminal session and writing to it.
 * An agent CLI needs time to start and begin accepting stdin; writing too early
 * causes the jig to be silently dropped. If the agent starts slowly (e.g. slow
 * machine, heavy load), this delay may still not be enough; the injection will
 * fail without any error signal.
 */
export const AGENT_STARTUP_DELAY_MS = 1500;

export interface InjectJigRequest {
  jigId: string;
  sessionId?: string;
}

export interface InjectJigResponse {
  success: boolean;
  resolvedLength: number;
}

export interface JigCreateRequest {
  name: string; // 1–100 chars after trim
  description: string; // 1–300 chars after trim
  icon?: string; // optional; defaults to 'file-text'
  content: string; // non-empty; max 200 KB utf-8
  agentPluginId?: string; // optional agent binding (AP-FR-006)
}

export interface JigUpdateRequest {
  name?: string;
  description?: string;
  icon?: string;
  content?: string;
  /**
   * The agent binding (AP-FR-006). Absent leaves the stored binding alone;
   * `null` clears it, which is how the picker's "Default agent" option unbinds
   * a jig without needing a separate endpoint.
   */
  agentPluginId?: string | null;
}

export type JigReference =
  | { type: "app-default" }
  | { type: "project-default"; projectId: string; projectName: string }
  | {
      type: "issue-type-mapping";
      projectId: string;
      projectName: string;
      issueType: string;
    };

export interface JigDeleteConflictResponse {
  error: string;
  code: "JIG_REFERENCED";
  references: JigReference[];
}

export interface ProjectDefaultJigResponse {
  jigId: string;
  source: JigDefaultSource;
}

export interface UpdateProjectDefaultJigRequest {
  jigId: string | null;
}

export interface JigPreviewRequest {
  content: string;
  projectId?: string;
  benchId?: number;
}

export interface JigPreviewResponse {
  resolved: string;
  unresolvedVariables: string[];
}

export interface ProjectIssueTypeMappingsResponse {
  mappings: Record<string, string>;
}

export interface UpdateProjectIssueTypeMappingsRequest {
  mappings: Record<string, string>;
}

// ── User preferences types ──

/** A `ThemeMode` with `system` resolved against the OS colour scheme. */
export type ResolvedTheme = Exclude<ThemeMode, "system">;

export interface SettingsResponse extends UserPreferences {
  contextWindow: number;
}

// ── System status ──

/**
 * Outcome of the boot-time import of the login-shell environment (#1487).
 * `not-run` means the server has not attempted it yet. `failed` means every
 * attempt failed, so terminals and agent sessions run on the launch
 * environment's PATH, plus the fallback dirs that exist on disk, until the
 * server restarts.
 */
export type LoginShellImportStatus =
  | { state: "not-run" }
  | { state: "ok" }
  | {
      state: "failed";
      /** `timeout` when the shell outlived `timeoutMs`; `error` when it could not be run or exited non-zero. */
      reason: "timeout" | "error";
      /** The login shell that was run. */
      shell: string;
      /** The per-attempt timeout that applied. */
      timeoutMs: number;
      /** The error message of the last attempt. */
      detail: string;
    };

/** Response of `GET /api/system/status`: server-level conditions fixed at boot. */
export interface SystemStatusResponse {
  loginShellImport: LoginShellImportStatus;
}

/** One agent session or terminal whose process runs now (`GET /api/running-sessions`). */
export interface RunningSession {
  projectId: string;
  projectName: string;
  benchId: number;
  /** The name that the app shows for the bench, such as `Bench 3`. */
  benchName: string;
  sessionId: string;
  kind: "agent" | "terminal";
  label: string;
}

// ── Combined create-and-assign types ──

export interface BranchConflictInfo {
  branchExists: boolean;
  workspaceExists: boolean;
  branchName: string;
}

/**
 * What a user is told when a launch resolves no agent. Core stopped launching an
 * agent CLI of its own in #1114, so this has to name the way out: agents arrive as
 * plugins, and the AI Agents screen is where they are installed and made the
 * default (AP-FR-019, AP-TC-103).
 *
 * Shared rather than route-local because two paths refuse for this reason: the
 * terminal route (as a 409) and create-and-assign (as `launchWarning` below).
 * Both must say the same thing.
 */
export const NO_AGENT_RESOLVED_MESSAGE =
  "No AI coding agent is available to launch. Agents are installed as plugins: " +
  "open Settings, then AI Agents, to install one and set it as the default.";

export type CreateBenchWithIssueResponse =
  | {
      status: "success";
      bench: Bench;
      terminalSessionId: string | undefined;
      /**
       * Set when the bench was created and assigned but no agent session opened.
       * The bench itself succeeded, so this is not an error status, but the
       * absence of a session must never be silent (AP-NFR-003): the client
       * surfaces this text so the user learns why and what to do.
       */
      launchWarning?: string;
    }
  | { status: "conflict"; branchConflict: BranchConflictInfo };

export type GitHubErrorCode =
  | "NOT_CONNECTED"
  | "SCOPES_OUTDATED"
  | "ORG_APPROVAL_REQUIRED"
  | "SAML_SSO_REQUIRED"
  | "OWNER_NOT_FOUND"
  | "RATE_LIMITED"
  | "NETWORK"
  | "UNKNOWN";
