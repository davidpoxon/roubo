import { useState, useMemo, useCallback, useEffect } from "react";
import { useParams, Outlet, NavLink, Link, useMatch, useLocation, useNavigate } from "react-router";
import { Button } from "react-aria-components";
import { DndContext, DragOverlay, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { Plus, PanelLeft } from "lucide-react";
import { useProjects } from "../hooks/useProjects";
import { useProjectBenches, useCreateBench } from "../hooks/useBenches";
import { useToast } from "../hooks/useToast";
import type {
  Bench,
  RouboConfig,
  NormalizedIssue,
  BranchConflictInfo,
  CreateBenchWithIssueResponse,
  SpecBenchBindMode,
  SpecBenchDecisionMode,
} from "@roubo/shared";
import CreateBenchModal from "./CreateBenchModal";
import { createEmptyFilters } from "../lib/cut-list-filters";
import type { FilterState } from "../lib/cut-list-filters";
import { createEmptyGrouping } from "../lib/cut-list-groups";
import type { GroupingState } from "../lib/cut-list-groups";
import type { CollapsedGroups, CutListPaging } from "../lib/cut-list-paging";
import IssuePickerModal from "./IssuePickerModal";
import BranchConflictDialog from "./BranchConflictDialog";
import Spinner from "./Spinner";
import ProjectTile from "./ProjectTile";
import RegisterProjectTile from "./RegisterProjectTile";
import { useRegisterProjectModal } from "../hooks/useRegisterProjectModal";
import MissingPluginDialog from "./MissingPluginDialog";
import NeedsResponsePile from "./pile/NeedsResponsePile";
import EnablePluginPromptModal from "./EnablePluginPromptModal";
import { useProjectIntegration } from "../hooks/useProjectIntegration";
import { useSettings } from "../hooks/useSettings";
import { DEFAULT_TESTBENCH_SETTINGS } from "@roubo/shared";
import SpecPickerModal from "./testbench/SpecPickerModal";
import SpecBenchSetupModal, { type SpecBenchLaunchChoice } from "./delivery/SpecBenchSetupModal";
import { setBenchActiveTab } from "../hooks/useBenchViewState";

export type ProjectOutletContext = {
  benchPositions: Array<{ position: number; bench?: Bench }> | null;
  pendingAssignments: Map<number, { externalId: string; issueTitle: string }>;
  isLoading: boolean;
  openCreateBench: () => void;
  // Spec Bench set up (SB-FR-001): opens the Set up Spec Bench dialog. The
  // Benches page offers the control only when the handler is supplied.
  openSpecBenchSetup?: () => void;
  pickIssueForBench: (position: number) => void;
  // TestBench create flow (#467). Only offered when the feature is enabled; the
  // handler opens the spec-picker modal for the empty slot.
  testBenchEnabled: boolean;
  onCreateTestBench: (position: number) => void;
  hasIssueSource: boolean;
  benches: Bench[];
  projectConfig: RouboConfig;
  pendingIssueExternalIds: Set<string>;
  initialFilters: FilterState;
  onFiltersChange: (projectId: string, filters: FilterState) => void;
  initialGrouping: GroupingState;
  onGroupingChange: (projectId: string, grouping: GroupingState) => void;
  /** The sort and the page that the cut list had, when it was on the page before. */
  initialPaging?: CutListPaging;
  onPagingChange?: (projectId: string, paging: CutListPaging) => void;
  initialCollapsedGroups?: CollapsedGroups;
  onCollapsedGroupsChange?: (collapsed: CollapsedGroups) => void;
  issueQueueCollapsed: boolean;
  onToggleIssueQueue: () => void;
  projectId: string;
};

const tabClassName = ({ isActive }: { isActive: boolean }) =>
  `px-3 py-2 text-12 font-medium transition-colors outline-none cursor-pointer border-b-2 -mb-px ${
    isActive
      ? "text-text-primary border-accent"
      : "text-text-secondary border-transparent hover:text-text-primary"
  }`;

export default function BenchDashboard() {
  const { projectId } = useParams<{ projectId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const isOnSettings = !!useMatch("/projects/:projectId/settings/*"); // keep in sync with the 'settings/*' child route in App.tsx
  const { data: projects, isLoading: projectsLoading } = useProjects();
  const { data: benches, isLoading: benchesLoading } = useProjectBenches(projectId);
  const { data: integration } = useProjectIntegration(projectId);
  const createBench = useCreateBench();
  const { addToast } = useToast();
  const { settings } = useSettings();
  const testBenchEnabled = settings?.testBench?.enabled ?? DEFAULT_TESTBENCH_SETTINGS.enabled;

  const [showCreate, setShowCreate] = useState(false);
  const [showIssuePicker, setShowIssuePicker] = useState(false);
  const [showSpecPicker, setShowSpecPicker] = useState(false);
  const [showSpecBenchSetup, setShowSpecBenchSetup] = useState(false);
  const [specBenchSetupError, setSpecBenchSetupError] = useState<string | null>(null);
  const { open: openRegisterModal } = useRegisterProjectModal();
  const [branchConflict, setBranchConflict] = useState<
    (BranchConflictInfo & { externalId: string }) | null
  >(null);
  const [draggingIssue, setDraggingIssue] = useState<NormalizedIssue | null>(null);
  const [issueQueueCollapsed, setIssueQueueCollapsed] = useState(false);
  // Set of in-flight NormalizedIssue.externalIds, used to dedupe the cut list and
  // picker. Keyed on externalId (not issueNumber) so security alerts (which have
  // no bare numeric form) are tracked uniformly with plain issues.
  const [pendingIssueExternalIds, setPendingIssueExternalIds] = useState<Set<string>>(new Set());
  const [pendingAssignments, setPendingAssignments] = useState<
    Map<number, { externalId: string; issueTitle: string }>
  >(new Map());
  const [issuePickerPosition, setIssuePickerPosition] = useState<number | null>(null);
  const [filterCache, setFilterCache] = useState<Map<string, FilterState>>(new Map());
  const [groupingCache, setGroupingCache] = useState<Map<string, GroupingState>>(new Map());
  // Session-scoped suppression of the "Plugin needed" prompt. Resets on page
  // reload; users always get a fresh chance to install on the next session.
  const [missingPluginSkipped, setMissingPluginSkipped] = useState<Set<string>>(new Set());
  // Session-scoped suppression of the "Enable plugin?" prompt. Same lifecycle
  // as missingPluginSkipped above; the two sets are kept separate because the
  // dialogs target different integration states.
  const [enablePluginSkipped, setEnablePluginSkipped] = useState<Set<string>>(new Set());

  const initialFilters = projectId
    ? (filterCache.get(projectId) ?? createEmptyFilters())
    : createEmptyFilters();
  const handleFiltersChange = useCallback((pid: string, filters: FilterState) => {
    setFilterCache((prev) => new Map(prev).set(pid, filters));
  }, []);

  const initialGrouping = projectId
    ? (groupingCache.get(projectId) ?? createEmptyGrouping())
    : createEmptyGrouping();
  const handleGroupingChange = useCallback((pid: string, grouping: GroupingState) => {
    setGroupingCache((prev) => new Map(prev).set(pid, grouping));
  }, []);

  // A cursor and a sort field belong to the integration that gave them, and the user can change
  // the integration in the settings of the project while the cut list is not on the page.
  const integrationKey = useMemo(
    () => JSON.stringify(integration?.effective ?? null),
    [integration?.effective],
  );
  const [pagingCache, setPagingCache] = useState<
    Map<string, { integrationKey: string; paging: CutListPaging }>
  >(new Map());
  const keptPaging = projectId ? pagingCache.get(projectId) : undefined;
  const initialPaging =
    keptPaging?.integrationKey === integrationKey ? keptPaging.paging : undefined;
  const handlePagingChange = useCallback(
    (pid: string, paging: CutListPaging) => {
      setPagingCache((prev) => new Map(prev).set(pid, { integrationKey, paging }));
    },
    [integrationKey],
  );

  // The collapsed groups are of the project that shows, because a project starts with expanded
  // groups each time that the user goes to it.
  const [collapsedGroups, setCollapsedGroups] = useState<CollapsedGroups>(new Map());
  const [collapsedProjectId, setCollapsedProjectId] = useState(projectId);
  if (projectId !== collapsedProjectId) {
    setCollapsedProjectId(projectId);
    setCollapsedGroups(new Map());
  }

  const openCreateBench = useCallback(() => setShowCreate(true), []);
  const onToggleIssueQueue = useCallback(() => setIssueQueueCollapsed((prev) => !prev), []);

  const addPending = useCallback((externalId: string) => {
    setPendingIssueExternalIds((prev) => {
      const next = new Set(prev);
      next.add(externalId);
      return next;
    });
  }, []);

  const removePending = useCallback((externalId: string) => {
    setPendingIssueExternalIds((prev) => {
      const next = new Set(prev);
      next.delete(externalId);
      return next;
    });
  }, []);

  const currentProject = projects?.find((a) => a.id === projectId);
  const hasConfig = !!currentProject?.config;

  // An errored project (folder gone / roubo.yaml missing) has no config.
  // The Benches tab can't render without config, so redirect to Settings,
  // where the user can fix the config or unregister the project.
  useEffect(() => {
    if (currentProject && !hasConfig && !isOnSettings && projectId) {
      navigate(`/projects/${projectId}/settings`, { replace: true });
    }
  }, [currentProject, hasConfig, isOnSettings, projectId, navigate]);

  // The cut list shows for a project that has an issue source (#1867): an
  // integration plugin that is installed and not disabled, or one of the two
  // keys that roubo.yaml had for GitHub before plugins. A plugin that is
  // installed and has an error keeps the cut list, which then tells the user
  // that the integration is not available.
  const sourcePlugin = integration?.plugin;
  const hasIssueSource =
    (!!sourcePlugin?.installed && sourcePlugin.status !== "disabled") ||
    !!currentProject?.config?.project?.github?.project ||
    !!currentProject?.config?.project?.repo;
  const maxBenches = currentProject?.config?.benches?.max ?? 0;

  const benchPositions = useMemo(() => {
    if (!projectId || !maxBenches) return null;
    const positions: Array<{ position: number; bench?: Bench }> = [];
    const benchMap = new Map<number, Bench>();
    for (const s of benches ?? []) {
      benchMap.set(s.id, s);
    }
    for (let i = 1; i <= maxBenches; i++) {
      positions.push({ position: i, bench: benchMap.get(i) });
    }
    // Surface out-of-range benches as their own clearable cards (#834).
    // A bench whose id is < 1 or > maxBenches is orphaned: this happens when
    // benches.max in roubo.yaml is lowered after a higher-id bench was created,
    // leaving that bench persisted in state.json but outside the 1..maxBenches
    // grid. Without this pass the orphan never renders, so it cannot be cleared,
    // and the project can never be unregistered (the server-side guard still
    // counts it). An out-of-range id can never collide with an in-range slot, so
    // appending it as its own position is safe.
    for (const bench of benches ?? []) {
      if (bench.id < 1 || bench.id > maxBenches) {
        positions.push({ position: bench.id, bench });
      }
    }
    return positions;
  }, [projectId, maxBenches, benches]);

  const grouped = useMemo(() => {
    if (!benches) return new Map<string, Bench[]>();
    if (projectId) return new Map([[projectId, benches]]);
    const map = new Map<string, Bench[]>();
    for (const bench of benches) {
      const arr = map.get(bench.projectId) ?? [];
      arr.push(bench);
      map.set(bench.projectId, arr);
    }
    return map;
  }, [benches, projectId]);

  const isLoading = projectsLoading || benchesLoading;

  const clearPendingAssignment = useCallback((externalId: string) => {
    setPendingAssignments((prev) => {
      const next = new Map(prev);
      for (const [pos, assignment] of next) {
        if (assignment.externalId === externalId) {
          next.delete(pos);
          break;
        }
      }
      return next;
    });
  }, []);

  // Creates a bench assigned to an issue from any active integration. The server
  // resolves the issue from its externalId via the active plugin's getIssue.
  const handleCreateBenchWithIssue = useCallback(
    (externalId: string, conflictResolution?: "resume" | "new") => {
      if (!projectId) return;
      createBench.mutate(
        {
          projectId,
          externalId,
          branchConflictResolution: conflictResolution,
        },
        {
          onSuccess: (result) => {
            removePending(externalId);
            clearPendingAssignment(externalId);
            const response = result as CreateBenchWithIssueResponse;
            if (response.status === "conflict") {
              setBranchConflict({ ...response.branchConflict, externalId });
              return;
            }
            // The bench was created and assigned, but no agent session opened.
            // That is not a failed request, so it never reaches onError; without
            // this the user would just see a bench with no agent and no reason
            // why (AP-NFR-003).
            if (response.launchWarning) {
              addToast(response.launchWarning, { duration: 10000 });
            }
          },
          onError: (err) => {
            removePending(externalId);
            clearPendingAssignment(externalId);
            addToast(err instanceof Error && err.message ? err.message : "Failed to create bench", {
              duration: 8000,
            });
          },
        },
      );
    },
    [projectId, createBench, removePending, clearPendingAssignment, addToast],
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const issue = event.active.data.current?.issue as NormalizedIssue | undefined;
    setDraggingIssue(issue ?? null);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingIssue(null);
      const { active, over } = event;
      if (!over || !projectId) return;

      const issue = active.data.current?.issue as NormalizedIssue | undefined;
      const position = over.data.current?.position as number | undefined;
      if (!issue || position === undefined) return;

      const externalId = issue.externalId;

      addPending(externalId);
      setPendingAssignments((prev) => {
        const next = new Map(prev);
        next.set(position, {
          externalId,
          issueTitle: issue.title,
        });
        return next;
      });

      let cancelled = false;
      addToast(`Setting up bench for ${externalId} - ${issue.title}`, {
        duration: 3000,
        action: {
          label: "Cancel",
          onPress: () => {
            cancelled = true;
            removePending(externalId);
            setPendingAssignments((prev) => {
              const next = new Map(prev);
              next.delete(position);
              return next;
            });
          },
        },
        onExpire: () => {
          if (!cancelled) {
            handleCreateBenchWithIssue(externalId);
          }
        },
      });
    },
    [projectId, addToast, handleCreateBenchWithIssue, addPending, removePending],
  );

  const handleEmptyBenchPickIssue = useCallback((position: number) => {
    setIssuePickerPosition(position);
    setShowIssuePicker(true);
  }, []);

  const handleCreateTestBench = useCallback(() => {
    setShowSpecPicker(true);
  }, []);

  // Create a TestBench bound to the focused spec (#467). On success the bench is
  // marked to open on its "testbench" tab, then we navigate into the bench detail.
  const handleSpecPickerCreate = useCallback(
    (focusedSpecPath: string) => {
      if (!projectId) return;
      createBench.mutate(
        { projectId, variant: "testbench", focusedSpecPath },
        {
          onSuccess: (result) => {
            setShowSpecPicker(false);
            const bench = result as Bench;
            setBenchActiveTab(projectId, bench.id, "testbench");
            navigate(`/projects/${projectId}/benches/${bench.id}`);
          },
          onError: (err) => {
            addToast(
              err instanceof Error && err.message ? err.message : "Failed to create TestBench",
              { duration: 8000 },
            );
          },
        },
      );
    },
    [projectId, createBench, navigate, addToast],
  );

  const openSpecBenchSetup = useCallback(() => {
    setSpecBenchSetupError(null);
    setShowSpecBenchSetup(true);
  }, []);

  // Create a Spec Bench bound to the picked spec folder, delivery mode and
  // decision mode (SB-FR-001, SB-FR-031), and on a launch the model and
  // the effort of the session (DCB-WU-008). The dialog closes on success and the
  // Benches page shows the new bench's card while it prepares; the bench opens
  // on its Delivery tab.
  const handleSpecBenchConfirm = useCallback(
    (
      focusedSpecPath: string,
      deliveryMode: SpecBenchBindMode,
      decisionMode: SpecBenchDecisionMode,
      agentPluginId: string | null,
      launch: SpecBenchLaunchChoice | null,
    ) => {
      if (!projectId) return;
      setSpecBenchSetupError(null);
      createBench.mutate(
        {
          projectId,
          variant: "specbench",
          focusedSpecPath,
          deliveryMode,
          decisionMode,
          ...(agentPluginId !== null && { agentPluginId }),
          ...(launch !== null && { agentParams: launch.agentParams }),
        },
        {
          onSuccess: () => {
            setShowSpecBenchSetup(false);
          },
          onError: (err) => {
            setSpecBenchSetupError(
              err instanceof Error && err.message ? err.message : "Failed to set up Spec Bench",
            );
          },
        },
      );
    },
    [projectId, createBench],
  );

  const outletContext = useMemo(
    () =>
      ({
        benchPositions,
        pendingAssignments,
        isLoading,
        openCreateBench,
        openSpecBenchSetup,
        pickIssueForBench: handleEmptyBenchPickIssue,
        testBenchEnabled,
        onCreateTestBench: handleCreateTestBench,
        hasIssueSource,
        benches: benches ?? [],
        projectConfig: currentProject?.config as RouboConfig,
        pendingIssueExternalIds,
        initialFilters,
        onFiltersChange: handleFiltersChange,
        initialGrouping,
        onGroupingChange: handleGroupingChange,
        initialPaging,
        onPagingChange: handlePagingChange,
        initialCollapsedGroups: collapsedGroups,
        onCollapsedGroupsChange: setCollapsedGroups,
        issueQueueCollapsed,
        onToggleIssueQueue,
        projectId: projectId ?? "",
      }) satisfies ProjectOutletContext,
    [
      benchPositions,
      pendingAssignments,
      isLoading,
      openCreateBench,
      openSpecBenchSetup,
      handleEmptyBenchPickIssue,
      testBenchEnabled,
      handleCreateTestBench,
      hasIssueSource,
      benches,
      currentProject?.config,
      pendingIssueExternalIds,
      initialFilters,
      handleFiltersChange,
      initialGrouping,
      handleGroupingChange,
      initialPaging,
      handlePagingChange,
      collapsedGroups,
      issueQueueCollapsed,
      onToggleIssueQueue,
      projectId,
    ],
  );

  const handleIssuePickerSelect = useCallback(
    (externalId: string, issueTitle: string) => {
      setShowIssuePicker(false);
      if (!projectId) return;
      addPending(externalId);
      const position = issuePickerPosition;
      if (position !== null) {
        setPendingAssignments((prev) => {
          const next = new Map(prev);
          next.set(position, { externalId, issueTitle });
          return next;
        });
      }
      let cancelled = false;
      addToast(`Setting up bench for ${externalId} - ${issueTitle}`, {
        duration: 3000,
        action: {
          label: "Cancel",
          onPress: () => {
            cancelled = true;
            removePending(externalId);
            if (position !== null) {
              setPendingAssignments((prev) => {
                const next = new Map(prev);
                next.delete(position);
                return next;
              });
            }
          },
        },
        onExpire: () => {
          if (!cancelled) {
            handleCreateBenchWithIssue(externalId);
          }
        },
      });
    },
    [
      projectId,
      issuePickerPosition,
      addToast,
      handleCreateBenchWithIssue,
      addPending,
      removePending,
    ],
  );

  // Projects overview (/projects route) and fallback when project data is loading.
  // Registered-but-errored projects (no config) still render the single-project
  // layout below so the user can reach Settings and unregister.
  if (!projectId || !currentProject) {
    return (
      <NeedsResponsePile isOff={projectId !== undefined}>
        <div className="p-8 max-w-[1200px]">
          <div className="flex items-start justify-between mb-8">
            <div>
              <h2 className="text-20 font-semibold text-text-primary">Projects</h2>
              <p className="text-12 text-text-secondary mt-1">
                Registered projects. Click one to view its benches and settings.
              </p>
            </div>
            <Button
              onPress={openRegisterModal}
              className="flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium text-on-accent bg-accent not-disabled:hover:bg-accent-hover rounded-control transition-colors outline-none not-disabled:active:bg-accent-active focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <Plus size={14} />
              Register project
            </Button>
          </div>

          {isLoading && (
            <div className="flex items-center gap-2 text-13 text-text-secondary py-12">
              <Spinner />
              Loading...
            </div>
          )}

          {!isLoading && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {projects?.map((project) => (
                <ProjectTile
                  key={project.id}
                  project={project}
                  benches={grouped.get(project.id) ?? []}
                />
              ))}
              <RegisterProjectTile />
            </div>
          )}

          <CreateBenchModal
            isOpen={showCreate}
            onClose={() => setShowCreate(false)}
            projectId={projectId}
          />
        </div>
      </NeedsResponsePile>
    );
  }

  // Single-project layout: tab strip + Outlet (Cut List lives inside BenchesTab). The pile takes
  // the place of the layout only, so this component keeps the state of the cut list and shows
  // its dialogs.
  const projectName = currentProject?.config?.project?.displayName ?? currentProject?.id;
  return (
    <DndContext
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setDraggingIssue(null)}
    >
      <NeedsResponsePile isOff={isOnSettings || !hasConfig} isHeld={draggingIssue !== null}>
        <div className="flex flex-col h-full">
          <nav aria-label="Breadcrumb" className="px-8 pt-5 text-12 text-text-secondary">
            <Link
              to="/projects"
              className="hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              Projects
            </Link>
            <span aria-hidden="true" className="mx-2 text-text-secondary">
              /
            </span>
            <span aria-current="page" className="text-text-body">
              {projectName}
            </span>
          </nav>
          <div className="border-b border-border px-8 pt-3">
            <nav aria-label="Project tabs" className="flex items-center gap-1">
              {hasConfig && hasIssueSource && issueQueueCollapsed && !isOnSettings && (
                <Button
                  onPress={onToggleIssueQueue}
                  className="p-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none mr-1 focus-visible:ring-2 focus-visible:ring-focus-ring"
                  aria-label="Show cut list"
                >
                  <PanelLeft size={16} />
                </Button>
              )}
              {hasConfig && (
                <NavLink to="." end className={tabClassName}>
                  Benches
                </NavLink>
              )}
              <NavLink to="settings" className={tabClassName}>
                Settings
              </NavLink>
            </nav>
          </div>

          <div key={location.pathname} className="flex-1 min-h-0 overflow-hidden animate-rise-in">
            {hasConfig || isOnSettings ? <Outlet context={outletContext} /> : null}
          </div>
        </div>
      </NeedsResponsePile>

      <DragOverlay>
        {draggingIssue && (
          <div className="bg-bg-surface border border-border rounded-control px-3 py-2 shadow-elevation-0 max-w-[280px] opacity-90">
            <div className="flex items-center gap-2">
              <span className="text-11 font-mono text-text-secondary">
                {draggingIssue.externalId}
              </span>
              <span className="text-12 font-medium text-text-primary truncate">
                {draggingIssue.title}
              </span>
            </div>
          </div>
        )}
      </DragOverlay>

      {currentProject.config && (
        <>
          <CreateBenchModal
            isOpen={showCreate}
            onClose={() => setShowCreate(false)}
            projectId={projectId}
          />

          <IssuePickerModal
            isOpen={showIssuePicker}
            onClose={() => setShowIssuePicker(false)}
            onSelect={handleIssuePickerSelect}
            projectId={projectId}
            benches={benches ?? []}
            pendingIssueExternalIds={pendingIssueExternalIds}
          />

          {projectId && (
            <SpecPickerModal
              isOpen={showSpecPicker}
              onClose={() => setShowSpecPicker(false)}
              projectId={projectId}
              onCreate={handleSpecPickerCreate}
              isCreating={createBench.isPending}
            />
          )}

          {/* Mounted only while open, so each set up starts on Launch with no spec chosen. */}
          {projectId && showSpecBenchSetup && (
            <SpecBenchSetupModal
              isOpen
              onClose={() => setShowSpecBenchSetup(false)}
              projectId={projectId}
              onConfirm={handleSpecBenchConfirm}
              isCreating={createBench.isPending}
              error={specBenchSetupError}
            />
          )}

          {branchConflict && (
            <BranchConflictDialog
              isOpen
              onClose={() => setBranchConflict(null)}
              conflict={branchConflict}
              onResume={() => {
                handleCreateBenchWithIssue(branchConflict.externalId, "resume");
                setBranchConflict(null);
              }}
              onCreateNew={() => {
                handleCreateBenchWithIssue(branchConflict.externalId, "new");
                setBranchConflict(null);
              }}
            />
          )}

          {projectId &&
            integration?.plugin &&
            !integration.plugin.installed &&
            !missingPluginSkipped.has(projectId) && (
              <MissingPluginDialog
                pluginId={integration.plugin.id}
                pluginSource={integration.effective.pluginSource}
                onClose={() => setMissingPluginSkipped((prev) => new Set(prev).add(projectId))}
                onSkip={() => setMissingPluginSkipped((prev) => new Set(prev).add(projectId))}
              />
            )}

          {/* Mutually exclusive with MissingPluginDialog above: that branch only
              fires when plugin.installed === false; this one requires installed
              === true && status === "disabled". */}
          {projectId &&
            integration?.plugin &&
            integration.plugin.installed &&
            integration.plugin.status === "disabled" &&
            !enablePluginSkipped.has(projectId) && (
              <EnablePluginPromptModal
                pluginId={integration.plugin.id}
                pluginName={integration.plugin.manifest?.name ?? integration.plugin.id}
                onCancel={() => setEnablePluginSkipped((prev) => new Set(prev).add(projectId))}
                onEnabled={() => {
                  // Modal unmounts automatically once the project-integration
                  // query (invalidated by the enable action) returns status: "enabled".
                }}
              />
            )}
        </>
      )}
    </DndContext>
  );
}
