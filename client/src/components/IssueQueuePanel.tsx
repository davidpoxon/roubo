import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import { Button, DialogTrigger } from "react-aria-components";
import { RefreshCw, X, ChevronDown, ChevronRight, ChevronLeft, PanelLeftClose } from "lucide-react";
import type { Bench, RouboConfig } from "@roubo/shared";
import DraggableIssueCard from "./DraggableIssueCard";
import Spinner from "./Spinner";
import { useIssues } from "../hooks/useIssues";
import { useProjectIntegration } from "../hooks/useProjectIntegration";
import { usePlugins, useOpportunisticRecheckOnMount } from "../hooks/usePlugins";
import { useFilterFacets, usePrefetchFacetOptions, useSortFields } from "../hooks/useCutListFacets";
import CutListFilterBar from "./CutListFilterBar";
import { applyFilters, createEmptyFilters, isFiltersEmpty } from "../lib/cut-list-filters";
import type { FilterState } from "../lib/cut-list-filters";
import type { FilterFacet, SortField } from "@roubo/shared";
import CutListGroupByControl from "./CutListGroupByControl";
import CutListSortControl from "./CutListSortControl";
import type { SortSelection } from "./CutListSortControl";
import { groupItems, createEmptyGrouping, isGroupingActive } from "../lib/cut-list-groups";
import type { GroupingState } from "../lib/cut-list-groups";
import { createFirstPage, integrationKey } from "../lib/cut-list-paging";
import type { CollapsedGroups, CutListPaging } from "../lib/cut-list-paging";
import { partitionUnblockedFirst } from "../lib/cut-list-order";
import { formatLastUpdated, formatSnapshotAge } from "../lib/last-updated";
import GitHubErrorState from "./GitHubErrorState";
import PluginConfigureDialog from "./PluginConfigureDialog";
import StaleSnapshotBanner from "./StaleSnapshotBanner";

export default function IssueQueuePanel({
  projectId,
  benches,
  projectConfig: _projectConfig,
  pendingIssueExternalIds,
  initialFilters,
  onFiltersChange,
  initialGrouping,
  onGroupingChange,
  initialPaging,
  onPagingChange,
  initialCollapsedGroups,
  onCollapsedGroupsChange,
  onCollapse,
}: {
  projectId: string;
  benches: Bench[];
  projectConfig: RouboConfig;
  pendingIssueExternalIds?: Set<string>;
  initialFilters?: FilterState;
  onFiltersChange?: (projectId: string, filters: FilterState) => void;
  initialGrouping?: GroupingState;
  onGroupingChange?: (projectId: string, grouping: GroupingState) => void;
  /** The sort and the page to start with. They must belong to `initialFilters`. */
  initialPaging?: CutListPaging;
  onPagingChange?: (projectId: string, paging: CutListPaging) => void;
  initialCollapsedGroups?: CollapsedGroups;
  onCollapsedGroupsChange?: (collapsed: CollapsedGroups) => void;
  onCollapse?: () => void;
}) {
  // Client-retained cursor history for Prev/Next paging (FR-007/FR-008). The
  // plugin contract is forward-only (PaginatedIssues exposes nextCursor only),
  // so each entry is the opaque cursor that loads that page: index 0 is always
  // `null` (page 1), and Prev replays a retained cursor that React Query serves
  // from cache. `pageIndex` is the zero-based offset into the stack. The sort
  // selection (CLI-FR-009/CLI-FR-010) is in the same value, because a sort
  // change resets paging to page 1 (CLI-FR-008).
  const integrationQuery = useProjectIntegration(projectId);
  const integration = useMemo(() => integrationKey(integrationQuery.data), [integrationQuery.data]);
  const [paging, setPaging] = useState<CutListPaging>(
    () => initialPaging ?? createFirstPage(integration),
  );
  const { sort: sortSelection, cursorStack, pageIndex } = paging;
  const activeCursor = cursorStack[pageIndex] ?? null;
  // Announced to screen readers via the polite live region on each page change.
  const [pageAnnouncement, setPageAnnouncement] = useState("");

  const {
    issues,
    isLoading: itemsLoading,
    error: itemsError,
    nextCursor,
    stalled,
    walkTruncated,
    stale,
    snapshotCapturedAt,
    excludedCount,
    isRefetching,
    dataUpdatedAt,
    cacheStatus,
    refresh: refreshItems,
  } = useIssues(projectId, {}, undefined, activeCursor, sortSelection ?? {});
  // Guard the refresh control while a refetch is already in flight: disabling
  // the Button is what prevents a second concurrent refresh (FR-005 / AC5),
  // not React Query's request dedupe alone. `refreshItems` is the force-refresh
  // path (#654): it bypasses the server's warm snapshot so closed/now-unblocked
  // items update on the first click instead of re-serving stale data.
  const handleRefresh = useCallback(() => {
    if (isRefetching) return;
    void refreshItems();
  }, [isRefetching, refreshItems]);

  // Tells the parent after each change, also after a reset that comes from a
  // change of the filters, so that it never keeps a cursor of the older filters.
  // A page that does not load shows no pager and no sort control, so the panel
  // must not come back to it: the first page is the way out. When that one does
  // not load either, the sort can be the cause.
  const hasError = itemsError !== null;
  useEffect(() => {
    const wayOut = createFirstPage(paging.integration, paging.pageIndex > 0 ? paging.sort : null);
    onPagingChange?.(projectId, hasError ? wayOut : paging);
  }, [projectId, paging, hasError, onPagingChange]);

  // IP-WU-050: loading the cut list triggers a fresh connection-status re-check
  // for every enabled plugin (IP-FR-054). Disabled plugins are not invalidated.
  const pluginsQuery = usePlugins();
  const enabledPluginIds = useMemo(
    () => (pluginsQuery.data?.plugins ?? []).filter((p) => p.status === "enabled").map((p) => p.id),
    [pluginsQuery.data],
  );
  useOpportunisticRecheckOnMount(enabledPluginIds);
  const activePluginId = integrationQuery.data?.plugin?.id ?? null;
  // Display name for the IP-FR-014 stale-snapshot banner. Sourced from the plugin
  // manifest the integration endpoint already returns; if unavailable we skip
  // the banner rather than render "from undefined".
  const activePluginName = integrationQuery.data?.plugin?.manifest?.name ?? null;
  const facetsQuery = useFilterFacets(projectId, activePluginId);
  const facets: FilterFacet[] = useMemo(() => facetsQuery.data ?? [], [facetsQuery.data]);
  // Plugin-declared sort fields (CLI-FR-009). Empty => no sort picker renders
  // (CLI-FR-011). Keyed on the active plugin so a plugin switch refetches.
  const sortFieldsQuery = useSortFields(projectId, activePluginId);
  const sortFields: SortField[] = useMemo(() => sortFieldsQuery.data ?? [], [sortFieldsQuery.data]);
  // Warm the option cache for async facets so the filter popover shows options
  // immediately instead of behind a "Load options" click.
  usePrefetchFacetOptions(projectId, activePluginId, facets);
  const [reconnectOpen, setReconnectOpen] = useState(false);
  // Only the github-com plugin has an in-dialog OAuth flow; reconnect for other
  // plugins falls back to the schema form's existing token entry.
  const reconnectPlugin =
    integrationQuery.data?.plugin?.id === "github-com" && integrationQuery.data.plugin.installed
      ? integrationQuery.data.plugin
      : null;
  const reconnectEffective = integrationQuery.data?.effective;

  const [filters, setFilters] = useState<FilterState>(() => initialFilters ?? createEmptyFilters());

  const updateFilters = useCallback(
    (newFilters: FilterState) => {
      setFilters(newFilters);
      onFiltersChange?.(projectId, newFilters);
    },
    [projectId, onFiltersChange],
  );

  const [grouping, setGroupingState] = useState<GroupingState>(
    () => initialGrouping ?? createEmptyGrouping(),
  );

  const updateGrouping = useCallback(
    (next: GroupingState) => {
      setGroupingState(next);
      onGroupingChange?.(projectId, next);
    },
    [projectId, onGroupingChange],
  );

  // Reset paging to page 1 and discard forward cursor history whenever the query
  // inputs change (project, filters, grouping/sources). Forward-only
  // cursors are only valid for the shape they were issued against, so retaining
  // them across a shape change would replay stale cursors (CLI-FR-008). A sort
  // change is exactly such a shape change (a new first page, CLI-FR-003), and
  // `updateSort` makes the same reset. A stable signature lets us detect a
  // genuine input change without firing on unrelated re-renders.
  const pagingResetSignature = useMemo(
    () =>
      JSON.stringify({ projectId, filters, grouping }, (_key, value) =>
        value instanceof Set ? [...value].sort() : value,
      ),
    [projectId, filters, grouping],
  );
  // Adjust state during render when the inputs change (React's recommended
  // alternative to a reset effect): React restarts the render with the new state
  // before committing, so the page never flashes a stale slice.
  const [lastResetSignature, setLastResetSignature] = useState(pagingResetSignature);
  if (pagingResetSignature !== lastResetSignature) {
    setLastResetSignature(pagingResetSignature);
    setPaging(createFirstPage(paging.integration, sortSelection));
    // Announce the reset-driven jump back to page 1 (NFR-007). Without this the
    // live region would keep the stale "Page N" text and the input-change page
    // change would go unannounced.
    setPageAnnouncement("Page 1");
  }
  // A cursor and a sort field belong to the integration that gave them. It can
  // change while this panel shows, and while it is off the page.
  if (integration !== null && integration !== paging.integration) {
    setPaging(createFirstPage(integration));
    if (pageIndex > 0) setPageAnnouncement("Page 1");
  }
  const updateSort = (sort: SortSelection | null) => {
    setPaging(createFirstPage(paging.integration, sort));
    setPageAnnouncement("Page 1");
  };

  // Collapse state keyed by "${projectId}:${groupBy}": new project/dimension combos start expanded.
  // BenchDashboard keeps it like the filters and the grouping, because the pile of waiting benches
  // can take this panel off the page. It drops it when the user goes to another project, so a
  // project always starts with expanded groups.
  const [collapsedGroupsByKey, setCollapsedGroupsByKey] = useState<CollapsedGroups>(
    () => initialCollapsedGroups ?? new Map(),
  );
  const collapseStateKey = `${projectId}:${grouping.groupBy}`;
  const collapsedGroups = collapsedGroupsByKey.get(collapseStateKey);

  const toggleGroup = (key: string) => {
    const next = new Set(collapsedGroups);
    if (!next.delete(key)) next.add(key);
    const nextByKey = new Map(collapsedGroupsByKey).set(collapseStateKey, next);
    setCollapsedGroupsByKey(nextByKey);
    onCollapsedGroupsChange?.(nextByKey);
  };

  // Bench assignment is keyed on NormalizedIssue.externalId; bench state still
  // carries both a legacy issueNumber and the externalId (see IP-WU-002).
  const assignedMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const bench of benches) {
      if (bench.assignedIssue?.externalId) {
        map.set(bench.assignedIssue.externalId, bench.id);
      }
    }
    return map;
  }, [benches]);

  const baseItems = useMemo(() => {
    return issues.filter(
      (issue) =>
        !assignedMap.has(issue.externalId) && !pendingIssueExternalIds?.has(issue.externalId),
    );
  }, [issues, assignedMap, pendingIssueExternalIds]);

  // Derive option universes per facet id from the currently-loaded issues.
  // Used as the fallback option set for `enum` facets that the plugin
  // declared but didn't ship inline options for (typical for the
  // COMMON_FACET_FALLBACK set). `enum-async` facets ignore this and lazy
  // fetch instead. Includes both `facetValues[facetId]` (host-API 1.1.0+)
  // and the canonical NormalizedIssue field for the four common facets so
  // 1.0.0 plugins keep working.
  const derivedOptions = useMemo<Record<string, string[]>>(() => {
    const sets: Record<string, Set<string>> = {};
    const bump = (facetId: string, value: string | null | undefined) => {
      if (!value) return;
      (sets[facetId] ??= new Set<string>()).add(value);
    };
    for (const issue of baseItems) {
      bump("type", issue.issueType);
      for (const label of issue.labels) bump("label", label);
      for (const label of issue.labels) bump("labels", label);
      for (const a of issue.assignees) bump("assignee", a.externalId);
      bump("status", issue.currentState);
      const values = issue.facetValues ?? {};
      for (const [id, val] of Object.entries(values)) {
        if (Array.isArray(val)) for (const v of val) bump(id, v);
        else bump(id, val);
      }
    }
    const out: Record<string, string[]> = {};
    for (const [id, set] of Object.entries(sets)) {
      out[id] = [...set].sort();
    }
    return out;
  }, [baseItems]);

  const filteredItems = useMemo(() => applyFilters(baseItems, filters), [baseItems, filters]);

  // Unblocked-first ordering (#654, #1224). The server owns the authoritative
  // ordering: it materialises the whole result set and partitions it once, so
  // every page of the paged sequence already arrives unblocked-first. This
  // re-application covers the client-side passes the server cannot see: it
  // restores the partition over `applyFilters` output and feeds `groupItems`
  // (which buckets in input order) so the order holds within groups too. The
  // partition is stable and idempotent, so re-applying it to an already-ordered
  // page is a no-op. `filteredItems` is still used for the length-only count and
  // pager.
  const orderedItems = useMemo(() => partitionUnblockedFirst(filteredItems), [filteredItems]);

  const groups = useMemo(() => {
    if (!isGroupingActive(grouping)) return [];
    // Resolve the facet backing the active dimension. If it's no longer exposed
    // (e.g. plugin switched), skip grouping rather than render a dangling group.
    const groupFacet = facets.find((f) => f.id === grouping.groupBy);
    if (!groupFacet) return [];
    return groupItems(orderedItems, grouping.groupBy, groupFacet.label);
  }, [orderedItems, grouping, facets]);

  // Prev/Next paging (FR-007/FR-008). Next pushes the current page's nextCursor
  // onto the stack and advances; Prev steps back to a retained cursor that React
  // Query serves from cache (NFR-004). Total page count is unknowable with
  // forward-only cursors, so the last page is inferred from nextCursor === null.
  const hasPrev = pageIndex > 0;
  const hasNext = nextCursor !== null;
  const pageNumber = pageIndex + 1;

  const goTo = (index: number, stack: (string | null)[]) => {
    setPaging({ ...paging, cursorStack: stack, pageIndex: index });
    setPageAnnouncement(`Page ${index + 1}`);
  };

  const goPrev = () => {
    if (hasPrev) goTo(pageIndex - 1, cursorStack);
  };

  const goNext = () => {
    if (nextCursor === null) return;
    // Truncate any forward history and append this page's nextCursor so Prev
    // can replay the page we are leaving.
    goTo(pageIndex + 1, [...cursorStack.slice(0, pageIndex + 1), nextCursor]);
  };

  // Last-updated indicator (FR-006). The stale path (cached snapshot, plugin
  // unavailable) is worded and coloured distinctly from the warm path so a
  // frozen snapshot never reads as a fresh update (AC3). While a refresh is in
  // flight the indicator reads "refreshing..." instead of a timestamp (AC1).
  const lastUpdatedLabel = useMemo(() => {
    if (isRefetching) return "refreshing...";
    if (stale) {
      const captured = snapshotCapturedAt ? Date.parse(snapshotCapturedAt) : NaN;
      return Number.isNaN(captured) ? "stale snapshot" : formatSnapshotAge(captured);
    }
    return formatLastUpdated(dataUpdatedAt);
  }, [isRefetching, stale, snapshotCapturedAt, dataUpdatedAt]);

  // Track whether a warm disk snapshot has ever backed the current query shape
  // (#654). A force-refresh re-persists the snapshot so the cache stays warm, but
  // the server reports that bypassing fetch as `cacheStatus: "miss"` (it skipped
  // the disk read). Without remembering the prior warm serve, a settled
  // force-refresh would drop the badge to null, contradicting CLI-TC-001/TC-017
  // which require the badge to return to "warm" after a refresh. Flip this true
  // once a warm serve is observed and reset it when the query shape
  // (project/cursor/sort) changes, so a genuine first cold load on a new shape
  // stays badge-less. State (not a ref) so the badge re-derives reactively and we
  // never read a ref during render.
  const queryShapeKey = `${projectId}|${activeCursor ?? ""}|${sortSelection?.sortBy ?? ""}|${
    sortSelection?.sortDir ?? ""
  }`;
  // Derive `warmServeSeen` during render (the React "adjust state on prop change"
  // pattern) rather than in an effect: a new query shape resets it to cold, and a
  // warm serve (`cacheStatus === "revalidating"`) latches it true. setState
  // during render is React-sanctioned here because each branch is guarded by a
  // change check, so it converges in one pass without an extra commit.
  const [warmServeState, setWarmServeState] = useState({ key: queryShapeKey, seen: false });
  const shapeChanged = warmServeState.key !== queryShapeKey;
  // True once a warm serve has been observed for the current query shape. On a
  // shape change it is cold (false) for this render; a warm serve latches it.
  const warmServeSeen = shapeChanged
    ? false
    : warmServeState.seen || cacheStatus === "revalidating";
  if (shapeChanged) {
    setWarmServeState({ key: queryShapeKey, seen: false });
  } else if (warmServeSeen && !warmServeState.seen) {
    setWarmServeState({ key: queryShapeKey, seen: true });
  }

  // Stale-while-revalidate cache-state badge (CLI-FR-002 / CLI-TC-001). Distinct
  // from the IP-FR-014 stale-snapshot banner below: this is the inline warm /
  // revalidating / stale chip. Precedence: the IP-FR-014 stale serve (plugin
  // unavailable) wins; then a background revalidation in flight (React Query's
  // isRefetching) reads `revalidating`; then a warm snapshot served by the
  // server (`cacheStatus === 'revalidating'`) reads `warm`. A force-refresh
  // settles to `cacheStatus === 'miss'` but leaves the disk snapshot warm, so it
  // also reads `warm` once a warm serve has been seen for this query shape. A
  // genuinely fresh first cold load (`cacheStatus === 'miss'` with no prior warm
  // serve) shows no chip (null) so the badge never competes with the steady
  // state. Per CLI-TC-001 the warm open shows `warm` first, transitions to
  // `revalidating` while the client refetches, then back to `warm` once fresh
  // data lands.
  const cacheState: "warm" | "revalidating" | "stale" | null = useMemo(() => {
    if (stale) return "stale";
    if (isRefetching) return "revalidating";
    if (cacheStatus === "revalidating") return "warm";
    if (cacheStatus === "miss" && warmServeSeen) return "warm";
    return null;
  }, [stale, isRefetching, cacheStatus, warmServeSeen]);

  // Polite live-region announcement for refresh start/completion (NFR-007 /
  // AC4). Announce "Refreshing cut list" when a refetch begins, then on
  // completion announce success or, when the refetch errored, a failure (a
  // failed refetch settles isRefetching to false the same way a success does,
  // so the completion message is gated on itemsError rather than reading "Cut
  // list updated" when nothing updated). Stay silent before the first refresh.
  const [refreshAnnouncement, setRefreshAnnouncement] = useState("");
  const wasRefetchingRef = useRef(false);
  useEffect(() => {
    if (isRefetching && !wasRefetchingRef.current) {
      setRefreshAnnouncement("Refreshing cut list");
    } else if (!isRefetching && wasRefetchingRef.current) {
      setRefreshAnnouncement(itemsError ? "Cut list refresh failed" : "Cut list updated");
    }
    wasRefetchingRef.current = isRefetching;
  }, [isRefetching, itemsError]);

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <h3 className="text-11 font-semibold uppercase tracking-label text-text-secondary">
              Cut List
            </h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {cacheState && (
              <span
                data-testid="cut-list-cache-state"
                data-state={cacheState}
                className={`text-11 font-medium uppercase tracking-label whitespace-nowrap ${
                  cacheState === "stale"
                    ? "text-accent-text"
                    : cacheState === "revalidating"
                      ? "text-text-secondary"
                      : "text-success-text"
                }`}
              >
                {cacheState}
              </span>
            )}
            {lastUpdatedLabel && (
              <span
                data-testid="cut-list-last-updated"
                data-state={stale ? "stale" : "fresh"}
                className={`text-11 font-mono whitespace-nowrap ${
                  stale ? "text-accent-text" : "text-text-secondary"
                }`}
              >
                {lastUpdatedLabel}
              </span>
            )}
            <Button
              onPress={handleRefresh}
              isDisabled={isRefetching}
              className="p-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none disabled:opacity-40 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-focus-ring"
              aria-label="Refresh cut list"
            >
              <RefreshCw size={14} className={isRefetching ? "animate-spin" : undefined} />
            </Button>
            {onCollapse && (
              <Button
                onPress={onCollapse}
                className="p-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                aria-label="Hide cut list"
              >
                <PanelLeftClose size={14} />
              </Button>
            )}
          </div>
        </div>
        {/* Polite live region announcing refresh start/completion (NFR-007). */}
        <div
          role="status"
          aria-live="polite"
          data-testid="cut-list-refresh-status"
          className="sr-only"
        >
          {refreshAnnouncement}
        </div>
      </div>

      {/* Filter bar */}
      {!itemsLoading && !itemsError && (
        <div className="flex items-center border-b border-border">
          <div className="flex-1 min-w-0">
            <CutListFilterBar
              filters={filters}
              onFiltersChange={updateFilters}
              facets={facets}
              projectId={projectId}
              pluginId={activePluginId}
              derivedOptions={derivedOptions}
            />
          </div>
          <div className="flex items-center gap-1 pr-2 shrink-0">
            <CutListSortControl
              fields={sortFields}
              selection={sortSelection}
              onSelectionChange={updateSort}
            />
            <CutListGroupByControl
              grouping={grouping}
              onGroupingChange={updateGrouping}
              facets={facets}
            />
            {!isFiltersEmpty(filters) && (
              <>
                <span className="text-11 font-mono text-text-secondary whitespace-nowrap">
                  {filteredItems.length}/{baseItems.length}
                </span>
                <Button
                  onPress={() => updateFilters(createEmptyFilters())}
                  aria-label="Clear all filters"
                  className="p-1 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <X size={12} />
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {stale && activePluginName && <StaleSnapshotBanner pluginName={activePluginName} />}

      {stalled && (
        <div
          data-testid="stalled-note"
          className="mx-3 mt-2 px-3 py-2 rounded-md bg-accent-muted text-11 text-accent-text border border-accent-border"
        >
          Plugin paging appears stuck. Try a refresh.
        </div>
      )}

      {walkTruncated && (
        <div
          role="status"
          data-testid="walk-truncated-note"
          className="mx-3 mt-2 px-3 py-2 rounded-md bg-accent-muted text-11 text-accent-text border border-accent-border"
        >
          {walkTruncated}
        </div>
      )}

      {excludedCount > 0 && (
        <div
          role="status"
          data-testid="excluded-count-note"
          className="mx-3 mt-2 px-3 py-2 rounded-md bg-bg-surface text-11 text-text-secondary border border-border"
        >
          {excludedCount} filtered out by status
        </div>
      )}

      {/* Cut list */}
      <div
        // The scroll position is of this page only (pile/kept-scroll.ts).
        data-scroll-key={queryShapeKey}
        className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2"
      >
        {/* Error state */}
        {itemsError && (
          <GitHubErrorState
            error={itemsError}
            variant="banner"
            onRetry={refreshItems}
            onReconnect={reconnectPlugin ? () => setReconnectOpen(true) : undefined}
            className="mx-2 mb-2"
          />
        )}

        {reconnectPlugin && reconnectEffective && (
          <DialogTrigger isOpen={reconnectOpen} onOpenChange={setReconnectOpen}>
            {/* DialogTrigger requires a trigger child; render a hidden button
                since the open state is controlled by GitHubErrorState. */}
            <Button
              className="sr-only outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              aria-hidden
              excludeFromTabOrder
            >
              Open reconnect dialog
            </Button>
            <PluginConfigureDialog
              scope="project"
              projectId={projectId}
              plugin={reconnectPlugin}
              effective={reconnectEffective}
            />
          </DialogTrigger>
        )}

        {/* Loading */}
        {itemsLoading && (
          <div className="flex items-center justify-center py-8">
            <Spinner />
            <span className="ml-2 text-12 text-text-secondary">Loading...</span>
          </div>
        )}

        {/* Cut list */}
        {!itemsLoading && !itemsError && (
          <div className="space-y-0.5">
            {filteredItems.length > 0 ? (
              groups.length > 0 ? (
                groups.map((group) => {
                  const isCollapsed = collapsedGroups?.has(group.key) ?? false;
                  return (
                    <div key={group.key}>
                      <Button
                        onPress={() => toggleGroup(group.key)}
                        className="w-full flex items-center gap-1.5 px-2 py-1.5 text-11 font-semibold uppercase tracking-label text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      >
                        {isCollapsed ? (
                          <ChevronRight size={12} className="shrink-0" />
                        ) : (
                          <ChevronDown size={12} className="shrink-0" />
                        )}
                        <span className="truncate">{group.label}</span>
                        <span className="font-mono text-11 text-text-secondary ml-auto shrink-0">
                          {group.items.length}
                        </span>
                      </Button>
                      {!isCollapsed && (
                        <div className="space-y-0.5">
                          {group.items.map((issue) => (
                            <DraggableIssueCard
                              key={`${group.key}-${issue.externalId}`}
                              issue={issue}
                              assignedBenchId={assignedMap.get(issue.externalId)}
                              dragIdSuffix={group.key}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                orderedItems.map((issue) => (
                  <DraggableIssueCard
                    key={issue.externalId}
                    issue={issue}
                    assignedBenchId={assignedMap.get(issue.externalId)}
                  />
                ))
              )
            ) : (
              <div className="flex flex-col items-center justify-center py-8 text-center px-4">
                <p className="text-12 text-text-secondary mb-2">
                  {baseItems.length > 0
                    ? "No cuts match the active filters"
                    : "No open cuts available"}
                </p>
                {baseItems.length > 0 && (
                  <Button
                    onPress={() => updateFilters(createEmptyFilters())}
                    className="inline-flex items-center gap-1 text-12 text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    Clear filters
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pagination footer (FR-007/FR-008). Hidden while loading, on error, or
          when there is genuinely nothing to page (no items on this page AND no
          prior/next page, TC-027). When the current page's items are all filtered
          out client-side but another page exists (hasNext) or we paged in from a
          prior page (hasPrev), the pager stays so Next/Prev remain reachable. */}
      {!itemsLoading && !itemsError && (filteredItems.length > 0 || hasPrev || hasNext) && (
        <div
          data-testid="cut-list-pager"
          className="flex items-center justify-between gap-2 px-3 py-2 border-t border-border"
        >
          <Button
            onPress={goPrev}
            isDisabled={!hasPrev}
            aria-label="Previous page"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-12 text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-40 disabled:pointer-events-none"
          >
            <ChevronLeft size={14} />
            Prev
          </Button>
          <span
            data-testid="cut-list-page-indicator"
            className="text-11 font-mono text-text-secondary whitespace-nowrap"
          >
            Page {pageNumber} &middot; {filteredItems.length} item
            {filteredItems.length === 1 ? "" : "s"}
          </span>
          <Button
            onPress={goNext}
            isDisabled={!hasNext}
            aria-label="Next page"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-12 text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-40 disabled:pointer-events-none"
          >
            Next
            <ChevronRight size={14} />
          </Button>
        </div>
      )}

      {/* Polite live region announcing page changes to screen readers (NFR-007). */}
      <div aria-live="polite" className="sr-only" data-testid="cut-list-page-live">
        {pageAnnouncement}
      </div>
    </div>
  );
}
