import { useMemo, useState } from "react";
import { Button } from "react-aria-components";
import { FileText, Pencil, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { BenchStatus } from "@roubo/shared";
import type { ReconcileClassification } from "@roubo/shared/testbench-domain";
import { useBenchViewState } from "../../hooks/useBenchViewState";
import { useTestbenchPlan, useSetTestbenchFocus } from "../../hooks/useTestbenchPlan";
import {
  useReconcilePreview,
  useReconcileApply,
  useReconcilePurge,
} from "../../hooks/useReconcile";
import { buildRollup, flattenRollup, staleCaseIdsOf } from "./rollup";
import CaseList from "./CaseList";
import CaseDetail from "./CaseDetail";
import ProgressBar from "./ProgressBar";
import SpecPickerModal from "./SpecPickerModal";
import StalenessBanner from "./StalenessBanner";
import ResultsRecoveryBanner from "./ResultsRecoveryBanner";
import ReconcileDialog from "./ReconcileDialog";
import ArchivedCases from "./ArchivedCases";
import GatesOverview from "./GatesOverview";
import BatchView from "./BatchView";
import Spinner from "../Spinner";

// Render the focused-spec identity from its test-cases.json path: the slug is the
// parent directory name (`.specifications/<slug>/test-cases.json`), with the full
// path kept beside it for disambiguation when two slugs collide.
function focusedSpecSlug(path: string): string {
  const segments = path.split("/").filter(Boolean);
  // .../<slug>/test-cases.json -> the segment before the file name.
  return segments.length >= 2 ? segments[segments.length - 2] : (segments[0] ?? path);
}

// TestBench review tab content (#466/#471/#472, FR-005/FR-006/FR-007/FR-024). A
// header row carries the focused-spec identity and an explicit "Change focused
// spec" action that opens the spec-picker in re-point mode; below it sits the
// overall progress rollup above a virtualised, level/priority-grouped case list,
// with a case detail pane beside the list once a case is selected (#471). The
// selected-case id lives here so the list and detail pane stay in sync; the
// detail pane drives the per-case mark/override mutations.
//
// Re-point (#472) is explicit only: dismissing the picker changes nothing. On
// confirm the mutation PUTs the focus endpoint and invalidates the plan query, so
// the panel reloads the newly focused plan, its independently preserved results,
// and the server-computed `stale` flag. Per-spec result isolation is enforced
// server-side.
//
// `readOnly` (#1653) shows the same surfaces with no write: no Change focused
// spec, no Reconcile, no marks, notes or lifecycle actions, no Restore, and no
// gate Combine, Split, Sign off or fix issue. A Spec Bench shows its spec this
// way outside a gate sitting, where the server refuses every write.
export default function TestBenchPanel({
  projectId,
  benchId,
  focusedSpecPath,
  benchStatus = "active",
  readOnly = false,
}: {
  projectId: string;
  benchId: number;
  focusedSpecPath?: string;
  benchStatus?: BenchStatus;
  readOnly?: boolean;
}) {
  // Gate the plan query on worktree readiness (#503). The query reads
  // `.specifications/<slug>/test-cases.json` from the bench worktree, so firing it
  // when that worktree is absent 404s with MissingPlanError. Two states lack a
  // readable worktree: `preparing` (set before the worktree is added on create,
  // and re-entered briefly while components (re)start) and `clearing` (the
  // worktree is being torn down). In both we show a placeholder instead of firing
  // the query. Every other status (`active`/`idle`, and `error`, which is reached
  // only after provisioning, e.g. a component-start failure) has a worktree whose
  // plan should load. The bench-detail query polls and flips status, at which
  // point the now-enabled plan query fires automatically: no manual remount needed.
  const ready = benchStatus !== "preparing" && benchStatus !== "clearing";
  const { data, isLoading, isError, error } = useTestbenchPlan(projectId, benchId, {
    enabled: ready,
  });
  const [selectedCaseId, setSelectedCaseId] = useState<string | undefined>(undefined);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  // The case most recently retired or superseded from the detail pane (#1173,
  // AC4). Retiring removes the case from the live list, which unmounts the
  // control that applied the action; without this, focus falls to the document
  // body and nothing says what happened. The id drives two things: the archived
  // entry takes focus once the refetched plan mounts it, and the live region
  // below states the outcome. Cleared as soon as another case is selected.
  const [archivedCaseId, setArchivedCaseId] = useState<string | undefined>(undefined);

  const selectCase = (caseId: string | undefined) => {
    setArchivedCaseId(undefined);
    setSelectedCaseId(caseId);
  };
  const setFocus = useSetTestbenchFocus();

  // Per-bench UI state, persisted via localStorage so it survives tab/bench
  // navigation and reload: the case-list collapse (#525) and the Cases/Batches
  // view (#842).
  const {
    testbenchCaseListCollapsed,
    setTestbenchCaseListCollapsed,
    testbenchViewMode,
    setTestbenchViewMode,
  } = useBenchViewState(projectId, benchId);

  // View mode (#726/#842): the existing whole-spec case review ("cases") or the
  // verify-gate batch surface ("batches"). Derived directly from the per-bench
  // persisted value (no local mirror), defaulting to "batches" on first visit
  // (no remembered view, #842). Reading straight from the hook each render is
  // deliberate: the bench route is keyless, so navigating to another bench reuses
  // this panel instance with a new benchId, and a useState mirror would keep the
  // previous bench's view (its initialiser never re-runs on a prop change) and
  // bleed/clobber it across benches. The toggle writes the choice back per bench,
  // mirroring testbenchCaseListCollapsed. The batches surface lists one gate per
  // phase (GatesOverview); opening a gate switches to its BatchView, scoped to
  // the gate's gating subset. `openGateId` tracks the open batch within the
  // batches mode (null = the overview list). Gates are project-level, so the
  // batches surface does not depend on this bench's plan query.
  const viewMode = testbenchViewMode ?? "batches";
  const [openGateId, setOpenGateId] = useState<string | null>(null);

  // Reconcile (#465/#450, FR-016/FR-017, NFR-003). The server computes staleness
  // and the add/changed/orphan classification; this panel only renders them and
  // dispatches the preview/apply/purge calls. The classification is fetched via a
  // preview (no write) when the dialog opens, then Apply persists the
  // orphan-not-delete results and the plan-query invalidation refreshes the
  // banner. The banner then stays while a changed case is not marked again, with
  // no Reconcile action, because the server reports nothing left to reconcile.
  const [isReconcileOpen, setIsReconcileOpen] = useState(false);
  const [classification, setClassification] = useState<ReconcileClassification | null>(null);
  const reconcilePreview = useReconcilePreview();
  const reconcileApply = useReconcileApply();
  const reconcilePurge = useReconcilePurge();

  const openReconcile = () => {
    reconcilePreview.mutate(
      { projectId, benchId },
      {
        onSuccess: (response) => {
          setClassification(response.classification);
          setIsReconcileOpen(true);
        },
      },
    );
  };

  const closeReconcile = () => {
    setIsReconcileOpen(false);
    setClassification(null);
  };

  const handleApply = () => {
    reconcileApply.mutate({ projectId, benchId }, { onSuccess: () => closeReconcile() });
  };

  const handlePurge = () => {
    reconcilePurge.mutate({ projectId, benchId }, { onSuccess: () => closeReconcile() });
  };

  const reconcileError =
    reconcileApply.error instanceof Error
      ? reconcileApply.error.message
      : reconcilePurge.error instanceof Error
        ? reconcilePurge.error.message
        : null;

  // The plan's own slug is threaded in so the rollup can tell a same-spec
  // replacement pointer ("TC-004") from a cross-spec one ("other-spec:TC-004"),
  // which is what decides whether the archived section can reveal the
  // replacement in this panel's live list (#1161).
  //
  // The per-case currency (#1696): the live cases whose result was judged against
  // an earlier version of the case. Each row carries a Stale label, and the banner
  // names them when the server sends no `staleCaseIds` of its own. Undefined when an older server sends no currency.
  const staleCaseIds = useMemo(
    () => (data ? staleCaseIdsOf(data.plan.cases, data.results, data.currentCaseIds) : undefined),
    [data],
  );
  const model = useMemo(
    () =>
      data
        ? buildRollup(
            data.plan.cases,
            data.results,
            data.plan.specSlug,
            staleCaseIds === undefined ? undefined : new Set(staleCaseIds),
          )
        : null,
    [data, staleCaseIds],
  );
  const flatRows = useMemo(() => (model ? flattenRollup(model) : []), [model]);
  // The outcome of the last lifecycle write, in words (#1173, AC4). Derived from
  // the refetched rollup rather than from what was submitted, so it states what
  // the server actually recorded and stays empty until the case really has moved.
  const archivedNotice = useMemo(() => {
    if (archivedCaseId === undefined || model === null) return "";
    const entry = model.archived.find((a) => a.case.id === archivedCaseId);
    if (entry === undefined) return "";
    return `${entry.case.id} is now ${entry.state}. It has moved to the Archived section, where it can be restored.`;
  }, [archivedCaseId, model]);
  // The case ids in list (grouped) order, so the detail pane's Next action can
  // advance to the case that visually follows the current one (#510).
  const orderedCaseIds = useMemo(
    () => flatRows.filter((r) => r.kind === "case").map((r) => r.row.case.id),
    [flatRows],
  );
  // Resolve the selected case from the live plan. If the selection no longer
  // exists (e.g. the plan refetched smaller), the detail pane simply closes.
  const selectedCase = useMemo(
    () => (selectedCaseId ? (data?.plan.cases.find((c) => c.id === selectedCaseId) ?? null) : null),
    [data, selectedCaseId],
  );
  // The case id following the selected one in list order, or undefined when the
  // selection is the last case (no Next offered then).
  const nextCaseId = useMemo(() => {
    if (!selectedCaseId) return undefined;
    const pos = orderedCaseIds.indexOf(selectedCaseId);
    return pos >= 0 && pos < orderedCaseIds.length - 1 ? orderedCaseIds[pos + 1] : undefined;
  }, [orderedCaseIds, selectedCaseId]);

  const handleRepoint = (nextPath: string) => {
    if (nextPath === focusedSpecPath) {
      // Re-pointing to the same spec is a no-op; just close the picker.
      setIsPickerOpen(false);
      return;
    }
    setFocus.mutate(
      { projectId, benchId, focusedSpecPath: nextPath },
      {
        onSuccess: () => {
          // Drop any stale selection from the prior spec before the new plan loads.
          selectCase(undefined);
          setIsPickerOpen(false);
        },
      },
    );
  };

  // Archived indicator for the focused spec (#1162, SATCA-FR-018). The server
  // reads the lifecycle record from THIS bench's own workspace and attaches it to
  // the plan response; an older server omits the field entirely, so an absent
  // `lifecycle` reads as live. Nothing else in the panel keys off it: a spec that
  // is archived while a bench has it open keeps working, marks included, and is
  // only labelled.
  const lifecycle = data?.lifecycle;
  const archivedLabel = lifecycle?.archived
    ? lifecycle.supersededBy
      ? "Superseded"
      : "Archived"
    : null;

  const header = focusedSpecPath ? (
    <div className="flex items-center justify-between gap-3 rounded-lg ring-1 ring-inset ring-border bg-bg-base px-4 py-2.5">
      <div className="flex items-center gap-2.5 min-w-0">
        <FileText size={14} className="text-accent-text shrink-0" />
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-13 font-medium text-text-primary">
            <span className="truncate">{focusedSpecSlug(focusedSpecPath)}</span>
            {archivedLabel && (
              <span
                data-testid="focused-spec-archived"
                className="shrink-0 text-11 font-semibold uppercase tracking-label text-text-body bg-bg-pressed rounded-full px-1.5 py-0.5"
              >
                {archivedLabel}
              </span>
            )}
          </p>
          <p className="text-11 font-mono text-text-secondary truncate">{focusedSpecPath}</p>
          {lifecycle?.archived && lifecycle.supersededBy && (
            <p className="text-11 text-text-secondary truncate">
              Superseded by <span className="font-mono">{lifecycle.supersededBy}</span>
            </p>
          )}
        </div>
      </div>
      {!readOnly && (
        <Button
          onPress={() => setIsPickerOpen(true)}
          isDisabled={setFocus.isPending}
          className="flex items-center gap-1.5 shrink-0 px-3 py-1.5 text-13 font-medium text-text-body bg-bg-hover hover:bg-bg-pressed hover:text-text-primary disabled:opacity-40 disabled:cursor-not-allowed rounded-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Pencil size={14} />
          {setFocus.isPending ? "Re-pointing..." : "Change focused spec"}
        </Button>
      )}
    </div>
  ) : null;

  const picker =
    focusedSpecPath && !readOnly ? (
      <SpecPickerModal
        isOpen={isPickerOpen}
        onClose={() => setIsPickerOpen(false)}
        projectId={projectId}
        onCreate={handleRepoint}
        isCreating={setFocus.isPending}
        mode="repoint"
        activePath={focusedSpecPath}
      />
    ) : null;

  // Cases / Batches mode toggle (#726). A two-segment switch above the body that
  // flips between the whole-spec case review and the verify-gate batch surface.
  // Switching back to the overview clears any open batch.
  const modeToggle = (
    <div
      // role=group: aria-label is ARIA-prohibited on a role-less div (issue
      // #967), and the segmented switch is a group of toggles.
      role="group"
      aria-label="TestBench view"
      className="inline-flex self-start rounded-lg ring-1 ring-inset ring-border bg-bg-base p-0.5"
    >
      {(["batches", "cases"] as const).map((mode) => (
        <Button
          key={mode}
          aria-pressed={viewMode === mode}
          onPress={() => {
            setTestbenchViewMode(mode);
            if (mode === "cases") setOpenGateId(null);
          }}
          className={`px-3 py-1.5 text-13 font-medium rounded-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            viewMode === mode
              ? "bg-bg-surface text-text-primary shadow-sm"
              : "text-text-secondary hover:text-text-primary"
          }`}
        >
          {mode === "cases" ? "Cases" : "Batches"}
        </Button>
      ))}
    </div>
  );

  // Wrap every render branch so the header action stays available regardless of
  // the plan's load / empty / error state.
  const frame = (body: React.ReactNode) => (
    <div className="flex flex-col flex-1 min-h-0 gap-4">
      {header}
      {modeToggle}
      {body}
      {picker}
    </div>
  );

  // Batches mode (#726): the verify-gate surface. It renders independently of the
  // bench's plan query (load / error / empty) and is short-circuited before the
  // plan branches below. The overview is scoped to the bench's focused spec slug
  // (#952), the same way the Cases tab scopes to `focusedSpecPath`, so two
  // benches on different specs each show only their own batches; with no focused
  // spec the overview shows a "focus a spec" empty state.
  if (viewMode === "batches") {
    return frame(
      openGateId ? (
        <BatchView
          projectId={projectId}
          benchId={benchId}
          gateId={openGateId}
          onBack={() => setOpenGateId(null)}
          readOnly={readOnly}
        />
      ) : (
        <GatesOverview
          projectId={projectId}
          specSlug={focusedSpecPath ? focusedSpecSlug(focusedSpecPath) : undefined}
          onOpenGate={setOpenGateId}
          readOnly={readOnly}
        />
      ),
    );
  }

  // While the worktree is still provisioning the plan query is disabled (#503), so
  // there is no data and no error yet. Render an explicit "preparing" placeholder
  // BEFORE the error branch so a disabled query is never mistaken for a failure.
  if (!ready) {
    return frame(
      <div className="flex items-center gap-2 text-13 text-text-secondary py-8">
        <Spinner />
        Preparing test cases...
      </div>,
    );
  }

  if (isLoading) {
    return frame(
      <div className="flex items-center gap-2 text-13 text-text-secondary py-8">
        <Spinner />
        Loading test cases...
      </div>,
    );
  }

  if (isError || !data || !model) {
    const message =
      error instanceof Error ? error.message : "Could not load the TestBench plan for this bench.";
    return frame(
      <div className="py-8">
        <p className="text-13 text-danger-text">{message}</p>
      </div>,
    );
  }

  if (data.plan.cases.length === 0) {
    return frame(
      <div className="py-8">
        <p className="text-13 text-text-secondary">This spec has no test cases yet.</p>
      </div>,
    );
  }

  return frame(
    <>
      <ResultsRecoveryBanner recoveryReason={data.recoveryReason} />
      <StalenessBanner
        stale={data.stale}
        staleCaseIds={data.staleCaseIds ?? staleCaseIds}
        onReconcile={readOnly || data.reconcilable === false ? undefined : openReconcile}
      />
      <div className="rounded-lg ring-1 ring-inset ring-border bg-bg-base px-4 py-3">
        <ProgressBar counts={model.overall} label="Overall" />
      </div>
      <div className="flex flex-1 min-h-0 gap-4">
        {selectedCase && testbenchCaseListCollapsed ? (
          // Collapsed strip: the list is hidden so the detail pane (which still
          // shows the selected case) takes the freed width. An expand button
          // restores the list (#525).
          <div className="shrink-0 flex flex-col">
            <Button
              onPress={() => setTestbenchCaseListCollapsed(false)}
              aria-label="Expand test case list"
              aria-expanded={false}
              className="flex items-center justify-center p-2 rounded-control text-text-secondary ring-1 ring-inset ring-border bg-bg-base transition-colors hover:text-text-primary hover:bg-bg-hover outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <PanelLeftOpen aria-hidden="true" className="w-4 h-4" />
            </Button>
          </div>
        ) : (
          <div
            className={selectedCase ? "w-2/5 min-w-0 flex flex-col gap-2" : "flex-1 flex flex-col"}
          >
            {selectedCase && (
              <div className="flex justify-end shrink-0">
                <Button
                  onPress={() => setTestbenchCaseListCollapsed(true)}
                  aria-expanded={true}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-control text-12 font-medium text-text-secondary transition-colors hover:text-text-primary hover:bg-bg-hover outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <PanelLeftClose aria-hidden="true" className="w-3.5 h-3.5" />
                  Collapse list
                </Button>
              </div>
            )}
            <CaseList rows={flatRows} onSelect={selectCase} selectedCaseId={selectedCaseId} />
          </div>
        )}
        {selectedCase && (
          <div className="flex-1 min-w-0 rounded-lg ring-1 ring-inset ring-border bg-bg-base p-4 overflow-hidden flex flex-col">
            <CaseDetail
              projectId={projectId}
              benchId={benchId}
              testCase={selectedCase}
              result={data.results?.caseResults[selectedCase.id]}
              onBack={() => selectCase(undefined)}
              onNext={nextCaseId ? () => selectCase(nextCaseId) : undefined}
              onArchived={setArchivedCaseId}
              marksDisabled={readOnly}
              stale={staleCaseIds?.includes(selectedCase.id) === true}
            />
          </div>
        )}
      </div>
      {/* Always mounted while the case review is on screen, so the region exists
          before its text changes; a live region that mounts together with its
          message is not reliably announced (#1173, AC4). */}
      <div aria-live="polite" className="sr-only" data-testid="testbench-lifecycle-live">
        {archivedNotice}
      </div>
      <ArchivedCases
        results={data.results}
        archived={model.archived}
        onSelectCase={selectCase}
        // Without the ids an archived entry offers no Restore.
        projectId={readOnly ? undefined : projectId}
        benchId={readOnly ? undefined : benchId}
        focusCaseId={archivedCaseId}
      />
      {classification && !readOnly && (
        <ReconcileDialog
          isOpen={isReconcileOpen}
          onClose={closeReconcile}
          classification={classification}
          onApply={handleApply}
          onPurge={handlePurge}
          isApplying={reconcileApply.isPending}
          isPurging={reconcilePurge.isPending}
          error={reconcileError}
        />
      )}
    </>,
  );
}
