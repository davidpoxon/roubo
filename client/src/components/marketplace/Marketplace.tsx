import { useMemo, useState } from "react";
import {
  Button,
  Dialog,
  Heading,
  Input,
  Modal,
  ModalOverlay,
  Radio,
  RadioGroup,
  SearchField,
} from "react-aria-components";
import { stampAriaModal } from "../../lib/aria-modal";
import { AlertTriangle, CloudOff, Loader2, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import { FIRST_PARTY_SOURCE_ID } from "@roubo/shared";
import type {
  InstallErrorCode,
  InstallPreview,
  MarketplaceKind,
  MarketplaceListing,
  PermissionCategory,
} from "@roubo/shared";
import { ApiError } from "../../lib/api";
import {
  useMarketplaceCatalog,
  useMarketplaceInstallCancel,
  useMarketplaceInstallConfirm,
  useMarketplaceInstallPreview,
  useMarketplaceUpdatePreview,
} from "../../hooks/useMarketplace";
import { useGrantConsent } from "../../hooks/usePlugins";
import { useToast } from "../../hooks/useToast";
import MarketplaceCard from "./MarketplaceCard";
import MarketplaceDrawer from "./MarketplaceDrawer";
import MarketplaceConsentModal from "./MarketplaceConsentModal";
import MarketplaceInstallProgress from "./MarketplaceInstallProgress";
import { listingProvenance } from "./plugin-provenance";
import { deriveStageStatuses, describeArtifact } from "./marketplace-install-stages";
import MarketplaceOfflineBanner from "./MarketplaceOfflineBanner";

// Marketplace catalog view (CP-FR-020 / CP-NFR-007 / CP-US-010, #688).
// There is deliberately NO third-party SUBMISSION affordance anywhere in this
// view: entries come from the first-party curated catalog and from marketplace
// sources the consumer explicitly registered elsewhere. Browse + search + kind
// filter; install and update reuse the existing staging -> consent -> commit flow
// via the consent modal.
//
// Multi-source browse (CPHMTP-FR-004, #962): the list is the MERGED catalog
// across the first-party source and every registered source, each card carrying
// exactly one provenance chip. The source filter chip row scopes the list to a
// single source and back to all, and a source that could serve nothing is called
// out on its own without disturbing the sources that listed fine.

const STRINGS = {
  heading: "Plugin Marketplace",
  description:
    "Browse, install, and update Roubo plugins. Component plugins define what a bench runs; integration plugins connect issue trackers; agent plugins bring an AI coding agent.",
  curatedBadge: "First-party curated",
  searchLabel: "Search plugins",
  searchPlaceholder: "Search plugins",
  filterLabel: "Filter by kind",
  sourceFilterLabel: "Filter by source",
  allSources: "All sources",
  sourcesUnavailable: (labels: string[]) =>
    labels.length === 1
      ? `${labels[0]} is unavailable right now, so its plugins are not listed. Every other source is unaffected.`
      : `${labels.join(", ")} are unavailable right now, so their plugins are not listed. Every other source is unaffected.`,
  // One malformed entry never hides the rest of its source (#2005).
  entriesSkipped: (label: string, count: number) =>
    count === 1
      ? `One plugin of ${label} is not listed, because Roubo cannot read its entry in the catalog.`
      : `${count} plugins of ${label} are not listed, because Roubo cannot read their entries in the catalog.`,
  loading: "Loading catalog…",
  loadFailedPrefix: "Failed to load catalog: ",
  catalogUnverified:
    "The plugin catalog could not be verified and was rejected. No plugins are shown to protect you from an unverified source.",
  empty: "No plugins to show.",
  noMatch: "No plugins match that search.",
  installFailed: "Install failed.",
  stagingInstallTitle: (name: string) => `Installing ${name}`,
  stagingUpdateTitle: (name: string) => `Updating ${name}`,
  stagingFailed:
    "The install was refused before anything was written. Nothing ran on your machine.",
  stagingClose: "Close",
  // Pick-a-source refusal (CPHMTP-FR-005, #966). The heading names the
  // condition; the body explains why nothing was chosen for the consumer.
  ambiguousTitle: "Ambiguous source",
  ambiguousBody: (id: string, count: number) =>
    `"${id}" is served by ${count} sources. Roubo will not pick one for you, because that would silently decide whose code runs. Choose the source to install from. Nothing has been downloaded.`,
  ambiguousUpdateBody: (id: string, count: number) =>
    `"${id}" is now served by ${count} sources. Roubo will not pick one for you, because that would silently swap in another publisher's code. Choose the source to update from. Your installed copy is unchanged.`,
  installFrom: (label: string) => `Install from ${label}`,
  updateFrom: (label: string) => `Update from ${label}`,
  ambiguousNothingFetched: "No artifact was fetched. Choose a source above, or close.",
};

const KIND_TABS: { id: "all" | MarketplaceKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "component", label: "Component" },
  { id: "integration", label: "Integration" },
  // The third kind (AP-FR-022, #1112). Listed last so the two kinds that
  // shipped first keep their positions rather than shuffling under an
  // alphabetical sort.
  { id: "agent", label: "Agent" },
];

// Sentinel for the unscoped source filter. Safe against collision with a real
// source id: registered ids are `<host-slug>-<8 hex>` and the built-in is
// `first-party`, so no source can ever be called `__all__`.
const ALL_SOURCES = "__all__";

// Shared chip styling for both filter rows, so the source chips read as the same
// control as the kind chips rather than a second, competing pattern.
function chipClasses({
  isSelected,
  isFocusVisible,
}: {
  isSelected: boolean;
  isFocusVisible: boolean;
}): string {
  return [
    "cursor-pointer rounded-control px-3 py-1.5 text-12 font-medium outline-none transition-colors",
    isSelected
      ? "bg-bg-pressed text-text-primary"
      : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
    isFocusVisible ? "ring-2 ring-focus-ring" : "",
  ].join(" ");
}

interface PendingConsent {
  mode: "install" | "update";
  listing: MarketplaceListing;
  preview: InstallPreview;
}

// The active install/update during the staging (preview) phase, before the
// consent modal opens. It drives the 4-step progress surface so a staging-phase
// signature/digest failure is visible on its own stage, not only as a toast
// (#855).
interface ActiveStaging {
  mode: "install" | "update";
  listing: MarketplaceListing;
  failed: boolean;
  errorCode?: InstallErrorCode;
  // The server's exact refusal message (e.g. "Rejected tarball: unsupported
  // entry type ..." or "Could not read the release asset tarball: ..."), shown
  // alongside the stage's fail-closed reassurance text so a specific cause is
  // never hidden behind a generic message (the failing stage already narrows
  // WHAT failed; this says WHY).
  errorDetail?: string;
  // The source ids the server named when it refused this id as ambiguous
  // (CPHMTP-FR-005, #966). Present only for an `ambiguous-source` refusal,
  // and what the pick-a-source banner renders its per-source choices from.
  ambiguousSourceIds?: string[];
}

/**
 * The `sourceIds` from a 409 `ambiguous-source` refusal, or undefined for any
 * other failure. `ApiError` keeps the whole response body on `details`, so the
 * list rides back on the existing transport with no special-casing in `request`.
 *
 * Validated rather than cast: this is a network payload, and the banner maps over
 * it, so a malformed body must read as "not an ambiguity refusal" and fall through
 * to the ordinary failure surface instead of throwing inside render.
 */
function ambiguousSourceIds(err: unknown): string[] | undefined {
  if (!(err instanceof ApiError) || err.code !== "ambiguous-source") return undefined;
  const ids = (err.details as { sourceIds?: unknown } | null | undefined)?.sourceIds;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return undefined;
  return ids;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return fallback;
}

/**
 * Identity of one catalog entry: the plugin id alone is NOT unique, because a
 * collision means several sources serve the same id and the server marks it rather
 * than picking a winner (CPHMTP-FR-005). Source plus id is what identifies the
 * exact row the consumer pressed.
 */
function listingKey(listing: MarketplaceListing): string {
  return `${listing.sourceId}:${listing.id}`;
}

export default function Marketplace() {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<"all" | MarketplaceKind>("all");
  const [sourceId, setSourceId] = useState<string>(ALL_SOURCES);
  // Keyed by source AND id, never by id alone: two sources may serve the same
  // plugin id (a marked, deliberately unresolved collision, CPHMTP-FR-005), so a
  // bare id would open whichever entry sorted first and could show a first-party
  // entry's verified treatment for the third-party card the consumer pressed
  // (CPHMTP-NFR-001, #977).
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConsent | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [staging, setStaging] = useState<ActiveStaging | null>(null);

  const query = {
    q: search.trim() || undefined,
    kind: kind === "all" ? undefined : kind,
    sourceId: sourceId === ALL_SOURCES ? undefined : sourceId,
  };
  const { data, isLoading, error } = useMarketplaceCatalog(query);
  const isFiltered = Object.values(query).some((value) => value !== undefined);

  const installPreview = useMarketplaceInstallPreview();
  const updatePreview = useMarketplaceUpdatePreview();
  const confirmMutation = useMarketplaceInstallConfirm();
  const cancelMutation = useMarketplaceInstallCancel();
  const grantConsent = useGrantConsent();
  const { addToast } = useToast();

  const listings = useMemo(() => data?.listings ?? [], [data]);
  const detailListing = useMemo(
    () => listings.find((l) => listingKey(l) === detailKey) ?? null,
    [listings, detailKey],
  );

  // The per-source status rows always describe EVERY source in the fan-out, even
  // while the listings are scoped to one, so the chip row stays complete and the
  // user can always get back to "All sources" (CPHMTP-FR-004).
  const sources = useMemo(() => data?.sources ?? [], [data]);
  const sourceLabels = useMemo(() => new Map(sources.map((s) => [s.id, s.label])), [sources]);
  // Falls back to the raw source id, so a source the status rows do not describe
  // still names its origin rather than rendering an empty chip.
  const labelFor = (id: string): string => sourceLabels.get(id) ?? id;
  // The server marks only registered third-party sources as unavailable; the
  // offline banner speaks for the first-party one. Called out per source, so one
  // dead source never implies the others failed (CPHMTP-NFR-007).
  const unavailable = useMemo(() => sources.filter((s) => s.unavailable), [sources]);
  const incomplete = sources.filter((s) => s.skippedEntries);
  // One chip per source, plus the unscoped default. Rendered only once there is
  // more than the built-in source to choose between: a single-source install has
  // nothing to filter.
  const showSourceFilter = sources.length > 1;

  const stagingPending = installPreview.isPending || updatePreview.isPending;
  // The pick-a-source choices for a refused install/update, or undefined for every
  // other staging state. Scoped to a FAILED staging: an in-flight retry after the
  // consumer picks must show progress, not the banner it was launched from.
  const ambiguous = staging?.failed ? staging.ambiguousSourceIds : undefined;

  function stagingErrorCode(err: unknown): InstallErrorCode | undefined {
    return err instanceof ApiError ? (err.code as InstallErrorCode | undefined) : undefined;
  }

  // `sourceId` is the consumer's explicit pick-a-source choice, passed only when
  // they press one of the banner's install-from buttons. A press of the CARD's
  // Install button deliberately passes none, even though the card knows its own
  // source: sending it would silently resolve the collision from whichever card
  // happened to be clicked, which is the precedence behaviour FR-005 refuses. The
  // server answers with the 409 and the consumer chooses (CPHMTP-TC-034).
  function beginInstall(listing: MarketplaceListing, sourceId?: string) {
    setConsentError(null);
    setStaging({ mode: "install", listing, failed: false });
    installPreview.mutate(
      { id: listing.id, sourceId },
      {
        onSuccess: (preview) => {
          setStaging(null);
          setPending({ mode: "install", listing, preview });
        },
        onError: (err) => {
          setStaging({
            mode: "install",
            listing,
            failed: true,
            errorCode: stagingErrorCode(err),
            errorDetail: errorMessage(err, STRINGS.installFailed),
            ambiguousSourceIds: ambiguousSourceIds(err),
          });
          addToast(errorMessage(err, STRINGS.installFailed));
        },
      },
    );
  }

  function beginUpdate(listing: MarketplaceListing, sourceId?: string) {
    setConsentError(null);
    setStaging({ mode: "update", listing, failed: false });
    updatePreview.mutate(
      { id: listing.id, sourceId },
      {
        onSuccess: (preview) => {
          setStaging(null);
          setPending({ mode: "update", listing, preview });
        },
        onError: (err) => {
          setStaging({
            mode: "update",
            listing,
            failed: true,
            errorCode: stagingErrorCode(err),
            errorDetail: errorMessage(err, STRINGS.installFailed),
            ambiguousSourceIds: ambiguousSourceIds(err),
          });
          addToast(errorMessage(err, STRINGS.installFailed));
        },
      },
    );
  }

  /**
   * Retry the refused install/update against the source the consumer just picked
   * (CPHMTP-TC-042). Routes back through the same begin* path, so the chosen
   * install runs the identical staging -> consent -> commit flow.
   */
  function chooseSource(sourceId: string) {
    if (!staging) return;
    const { mode, listing } = staging;
    if (mode === "update") beginUpdate(listing, sourceId);
    else beginInstall(listing, sourceId);
  }

  function dismissStaging() {
    setStaging(null);
  }

  function handleConsentCancel() {
    if (!pending) return;
    cancelMutation.mutate(pending.preview.stagingToken);
    setPending(null);
    setConsentError(null);
    setStaging(null);
  }

  function handleConsentConfirm(acknowledgedCategories: PermissionCategory[]) {
    if (!pending) return;
    const { preview } = pending;
    confirmMutation.mutate(preview.stagingToken, {
      onSuccess: () => {
        // The install/update is committed. Mint (install) or refresh (update
        // across a permissions change) the plugin's ConsentRecord with the
        // categories the consumer just acknowledged, so the component-plugin
        // registry consent gate (hasConsent) admits the component (#884,
        // CP-TC-090 / CP-TC-096). The POST is safe for every confirm: an
        // in-place update that did not change permissions keeps its record
        // regardless (uninstallForUpdate preserves consent), and a matching
        // re-mint here is an idempotent upsert. grantConsent surfaces its own
        // failure toast; the install itself has already succeeded.
        grantConsent.mutate({ pluginId: preview.manifest.id, acknowledgedCategories });
        // No success toast here: the server sends the one notice of this app
        // write ("Plugin <id> installed." or "Plugin <id> updated ..."), which
        // InputChangeNotices shows (HR-TC-022). A second toast would make two.
        setPending(null);
        setConsentError(null);
        setStaging(null);
        setDetailKey(null);
      },
      onError: (err) => setConsentError(errorMessage(err, STRINGS.installFailed)),
    });
  }

  return (
    <section aria-label={STRINGS.heading}>
      <header className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-20 font-semibold text-text-primary">{STRINGS.heading}</h2>
          <p className="mt-1 max-w-xl text-13 text-text-secondary">{STRINGS.description}</p>
        </div>
        <span
          data-testid="marketplace-curated-badge"
          className="inline-flex items-center gap-1.5 rounded-full border border-success-border bg-success-surface px-2.5 py-1 text-11 font-medium text-success-text"
        >
          <ShieldCheck size={14} aria-hidden /> {STRINGS.curatedBadge}
        </span>
      </header>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <SearchField
          aria-label={STRINGS.searchLabel}
          value={search}
          onChange={setSearch}
          className="relative min-w-[220px] max-w-md flex-1"
        >
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary"
          />
          <Input
            data-testid="marketplace-search"
            placeholder={STRINGS.searchPlaceholder}
            className="w-full rounded-control border border-border-control bg-bg-field py-2 pl-9 pr-3 text-13 text-text-primary placeholder:text-text-secondary outline-none transition-colors focus:border-focus-ring focus:ring-2 focus:ring-focus-ring aria-[invalid=true]:border-danger data-[invalid]:border-danger"
          />
        </SearchField>

        <RadioGroup
          aria-label={STRINGS.filterLabel}
          value={kind}
          onChange={(value) => setKind(value as "all" | MarketplaceKind)}
          className="flex items-center gap-1.5"
        >
          {KIND_TABS.map((t) => (
            <Radio
              key={t.id}
              value={t.id}
              data-testid={`marketplace-filter-${t.id}`}
              className={chipClasses}
            >
              {t.label}
            </Radio>
          ))}
        </RadioGroup>
      </div>

      {showSourceFilter && (
        <div className="mt-3">
          <RadioGroup
            aria-label={STRINGS.sourceFilterLabel}
            value={sourceId}
            onChange={setSourceId}
            data-testid="marketplace-source-filter"
            className="flex flex-wrap items-center gap-1.5"
          >
            <Radio
              value={ALL_SOURCES}
              data-testid={`marketplace-source-filter-${ALL_SOURCES}`}
              className={chipClasses}
            >
              {STRINGS.allSources}
            </Radio>
            {sources.map((s) => (
              <Radio
                key={s.id}
                value={s.id}
                data-testid={`marketplace-source-filter-${s.id}`}
                className={chipClasses}
              >
                {s.label}
              </Radio>
            ))}
          </RadioGroup>
        </div>
      )}

      <div className="mt-7">
        {unavailable.length > 0 && (
          <div
            role="status"
            data-testid="marketplace-sources-unavailable"
            className="mb-5 flex items-start gap-2 rounded-lg border border-accent-border bg-accent-muted px-3 py-2 text-13 text-accent-text"
          >
            <CloudOff size={14} className="shrink-0 mt-0.5" aria-hidden />
            <span>{STRINGS.sourcesUnavailable(unavailable.map((s) => s.label))}</span>
          </div>
        )}

        {incomplete.length > 0 && (
          <div
            role="status"
            className="mb-5 flex items-start gap-2 rounded-lg border border-accent-border bg-accent-muted px-3 py-2 text-13 text-accent-text"
          >
            <AlertTriangle size={14} className="shrink-0 mt-0.5" aria-hidden />
            <div>
              {incomplete.map((s) => (
                <p key={s.id}>{STRINGS.entriesSkipped(s.label, s.skippedEntries ?? 0)}</p>
              ))}
            </div>
          </div>
        )}

        {data && data.source !== "network" && (
          <div className="mb-5">
            <MarketplaceOfflineBanner
              source={data.source}
              fetchedAt={data.fetchedAt}
              refused={sources.find((s) => s.id === FIRST_PARTY_SOURCE_ID)?.refused}
            />
          </div>
        )}

        {isLoading && (
          <div className="flex items-center gap-2 text-12 text-text-secondary">
            <Loader2 size={14} className="animate-spin" />
            {STRINGS.loading}
          </div>
        )}

        {error &&
          (error instanceof ApiError && error.code === "catalog-unverified" ? (
            <div
              role="alert"
              data-testid="marketplace-unverified"
              className="rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-13 text-danger-text flex items-start gap-2"
            >
              <ShieldAlert size={14} className="shrink-0 mt-0.5" aria-hidden />
              <span>{STRINGS.catalogUnverified}</span>
            </div>
          ) : (
            <div
              role="alert"
              data-testid="marketplace-error"
              className="rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-13 text-danger-text"
            >
              {STRINGS.loadFailedPrefix}
              {(error as Error).message}
            </div>
          ))}

        {data && listings.length === 0 && (
          <p
            data-testid="marketplace-empty"
            className="py-16 text-center text-13 text-text-secondary"
          >
            {isFiltered ? STRINGS.noMatch : STRINGS.empty}
          </p>
        )}

        {data && listings.length > 0 && (
          <div
            data-testid="marketplace-grid"
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
            aria-busy={stagingPending}
          >
            {listings.map((listing) => (
              <MarketplaceCard
                key={listingKey(listing)}
                listing={listing}
                sourceLabel={labelFor(listing.sourceId)}
                collisionSourceLabels={(listing.collision?.sourceIds ?? []).map(labelFor)}
                onOpenDetail={(opened) => setDetailKey(listingKey(opened))}
                onInstall={beginInstall}
                onUpdate={beginUpdate}
              />
            ))}
          </div>
        )}
      </div>

      {detailListing && (
        <MarketplaceDrawer
          listing={detailListing}
          sourceLabel={labelFor(detailListing.sourceId)}
          onClose={() => setDetailKey(null)}
          onInstall={beginInstall}
          onUpdate={beginUpdate}
        />
      )}

      {pending && (
        <MarketplaceConsentModal
          preview={pending.preview}
          // The consent modal's trust lead is provenance-driven (CPHMTP-FR-006,
          // #977): it is derived from the LISTING being installed, the only
          // shape here that carries the server-stamped source id, never from the
          // staged preview (whose manifest is the plugin's own, unverifiable copy).
          provenance={listingProvenance(pending.listing, labelFor(pending.listing.sourceId))}
          mode={pending.mode}
          error={consentError}
          isPending={confirmMutation.isPending}
          onCancel={handleConsentCancel}
          onConfirm={handleConsentConfirm}
        />
      )}

      {staging && (
        <ModalOverlay
          isOpen
          onOpenChange={(open) => {
            if (!open && staging.failed) dismissStaging();
          }}
          isDismissable={staging.failed}
          isKeyboardDismissDisabled={!staging.failed}
          className="fixed inset-0 z-50 flex items-center justify-center bg-scrim backdrop-blur-sm"
        >
          <Modal className="animate-rise-in w-full max-w-lg mx-4">
            <Dialog
              ref={stampAriaModal}
              data-testid="marketplace-install-progress-modal"
              className="bg-bg-surface border border-border rounded-card shadow-elevation-1 outline-none p-5"
            >
              <Heading slot="title" className="text-16 font-semibold text-text-primary">
                {staging.mode === "update"
                  ? STRINGS.stagingUpdateTitle(staging.listing.name)
                  : STRINGS.stagingInstallTitle(staging.listing.name)}
              </Heading>
              <p className="mt-1 text-12 text-text-secondary">
                <span className="font-mono">{staging.listing.id}</span> · {staging.listing.kind}{" "}
                plugin · v{staging.listing.version}
              </p>

              {/*
                An ambiguity refusal is not a pipeline failure: it happens before a
                single byte is fetched, so the 4-step download/verify progress
                surface would misreport it as a download that got somewhere. The
                pick-a-source banner replaces it and carries the resolution
                (CPHMTP-TC-034).
              */}
              {ambiguous ? (
                <div
                  role="alert"
                  data-testid="marketplace-ambiguous-source"
                  className="mt-4 rounded-lg border border-danger-border bg-danger-surface p-3"
                >
                  <p className="flex items-center gap-1.5 text-13 font-semibold text-danger-text">
                    <ShieldAlert size={14} aria-hidden /> {STRINGS.ambiguousTitle}
                  </p>
                  <p className="mt-1 text-12 leading-relaxed text-danger-text">
                    {staging.mode === "update"
                      ? STRINGS.ambiguousUpdateBody(staging.listing.id, ambiguous.length)
                      : STRINGS.ambiguousBody(staging.listing.id, ambiguous.length)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {ambiguous.map((id) => (
                      <Button
                        key={id}
                        data-testid="marketplace-ambiguous-choice"
                        data-source-id={id}
                        onPress={() => chooseSource(id)}
                        className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-1.5 text-12 font-medium text-on-accent transition-colors not-disabled:hover:bg-accent-hover outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-base not-disabled:active:bg-accent-active"
                      >
                        {staging.mode === "update"
                          ? STRINGS.updateFrom(sourceLabels.get(id) ?? id)
                          : STRINGS.installFrom(sourceLabels.get(id) ?? id)}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="mt-4">
                  <MarketplaceInstallProgress
                    statuses={deriveStageStatuses({
                      stagingPending: !staging.failed,
                      stagingSettled: false,
                      confirmPending: false,
                      confirmSettled: false,
                      failedPhase: staging.failed ? "staging" : undefined,
                      errorCode: staging.errorCode,
                    })}
                    pluginId={staging.listing.id}
                    artifactLabel={describeArtifact(staging.listing.source, staging.listing)}
                    errorCode={staging.errorCode}
                    errorDetail={staging.errorDetail}
                  />
                </div>
              )}

              {staging.failed && (
                <div className="mt-4 flex items-center justify-between gap-3">
                  <p
                    role="alert"
                    data-testid="marketplace-install-progress-failed"
                    className="text-12 text-danger-text"
                  >
                    {ambiguous ? STRINGS.ambiguousNothingFetched : STRINGS.stagingFailed}
                  </p>
                  <Button
                    autoFocus
                    onPress={dismissStaging}
                    data-testid="marketplace-install-progress-close"
                    className="shrink-0 rounded-control px-3 py-1.5 text-13 text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    {STRINGS.stagingClose}
                  </Button>
                </div>
              )}
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </section>
  );
}
