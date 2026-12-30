import { useState, useEffect, useRef } from "react";
import { useParams, useNavigate } from "react-router";
import {
  Button,
  ModalOverlay,
  Modal,
  Dialog,
  Heading,
  Checkbox,
  Tabs,
  TabList,
  Tab,
  TabPanel,
  TooltipTrigger,
  Tooltip,
} from "react-aria-components";
import { stampAriaModal } from "../lib/aria-modal";
import {
  Play,
  Square,
  Trash2,
  X,
  GitBranch,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Container,
  PictureInPicture2,
  Unlink,
  RotateCcw,
  Ban,
} from "lucide-react";
import {
  useBenchDetail,
  useStartBench,
  useStopBench,
  useTeardownBench,
  useCleanupAndRetryBench,
  useStartComponent,
  useStopComponent,
  useDismissBenchNotifications,
  useDismissNotification,
} from "../hooks/useBenches";
import AgentLaunchFailurePanel from "./AgentLaunchFailurePanel";
import AgentUnexpectedExitPanel from "./AgentUnexpectedExitPanel";
import type {
  Bench,
  ProvisioningStep,
  DirtyReason,
  CapturedUserId,
  MissingPluginResolution,
} from "@roubo/shared";
import { COMPONENT_STEP_PREFIX } from "@roubo/shared";
import { useProjects } from "../hooks/useProjects";
import { useProjectIntegration } from "../hooks/useProjectIntegration";
import { useTeardownTracker } from "../hooks/useClearingTracker";
import { useElapsed } from "../hooks/useElapsed";
import { useUnassignContainer } from "../hooks/useContainers";
import ComponentStatusDot from "./ComponentStatusDot";
import ToolButtons from "./ToolButtons";
import LogStream from "./LogStream";
import TerminalTabs, { type PileView } from "./TerminalTabs";
import AssignContainerModal from "./AssignContainerModal";
import { stepIcon, stepTextColor, phaseIcon, phaseTextColor } from "../lib/provisioning";
import Spinner from "./Spinner";
import NotificationIndicator from "./NotificationIndicator";
import { useAskedSession } from "../hooks/useAskedSession";
import { useBenchViewState, type BenchTabId } from "../hooks/useBenchViewState";
import { benchWindowKey, onShowBench, showBenchWindow, windowKey } from "../lib/window-mode";
import { isDirtyBenchError, isMissingPluginError, isConsentError } from "../lib/api";
import ClearBenchDirtyDialog from "./ClearBenchDirtyDialog";
import ConfirmDialog, { DIALOG_ACTIONS_CLASS } from "./ui/Dialog";
import {
  CLEAR_DELIVERY_RECORD_WARNING,
  RETRY_DELIVERY_RECORD_WARNING,
  holdsDeliveryRecord,
} from "../lib/delivery-record-warning";
import MissingPluginDialog from "./MissingPluginDialog";
import ConsentReviewDialog from "./settings/plugins/ConsentReviewDialog";
import { recordProvenance } from "./marketplace/plugin-provenance";
import { usePlugins } from "../hooks/usePlugins";
import { useToast } from "../hooks/useToast";
import { useBenchIssue } from "../hooks/useBenchIssue";
import IssueTransitionDropdown from "./IssueTransitionDropdown";
import IssueAssignControl from "./IssueAssignControl";
import { securityCategoryFor, shortIssueRef } from "../lib/chip-mapping";
import { displayIssueRef } from "../lib/issue-id";
import TestBenchPanel from "./testbench/TestBenchPanel";
import SpecBenchTestBench from "./delivery/SpecBenchTestBench";
import DeliveryTabSwitch from "./delivery-v3/DeliveryTabSwitch";
import ScreenFixtureBench from "./delivery-v3/ScreenFixtureBench";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_PROJECT_ID,
} from "@roubo/shared/delivery-v3/screen-fixture";
import VariantBadge from "./VariantBadge";
import { TAB_CLASS } from "./ui/Tabs";
import StatusIndicator from "./ui/StatusIndicator";
import type { StatusTone } from "./ui/styles";

const ALERT_BENCH_DISABLED_TRANSITION_COPY =
  "Resolved by pushing code that fixes the underlying alert. GitHub auto-closes the alert.";
const ALERT_BENCH_DISABLED_ASSIGN_TOOLTIP =
  "Security alerts cannot be assigned from Roubo. They are repo-level findings, not user-assigned work.";

function ComponentStatusText({ status, startedAt }: { status: string; startedAt?: string }) {
  const elapsed = useElapsed(status === "starting" ? startedAt : undefined);
  if (status === "starting" && elapsed) {
    return (
      <span className="text-11 text-text-secondary">
        {status} <span className="text-text-secondary font-mono">{elapsed}</span>
      </span>
    );
  }
  return <span className="text-11 text-text-secondary">{status}</span>;
}

function ComponentePhaseDetail({ detail, startedAt }: { detail: string; startedAt?: string }) {
  const elapsed = useElapsed(startedAt);
  return (
    <div className="flex items-center gap-2 px-4 pb-2 mt-1">
      <span className="flex items-center gap-3">
        <span className="w-1 h-1 rounded-full bg-status-preparing" />
        <span className="text-11 text-text-secondary">{detail}</span>
        {elapsed && <span className="text-11 text-text-secondary font-mono">{elapsed}</span>}
      </span>
    </div>
  );
}

function StepList({ steps, bench }: { steps: ProvisioningStep[]; bench?: Bench }) {
  return (
    <div className="mb-4">
      <div className="space-y-1">
        {steps.map((step) => {
          const componentMatch =
            bench && step.id.startsWith(COMPONENT_STEP_PREFIX)
              ? step.id.slice(COMPONENT_STEP_PREFIX.length)
              : null;
          const componentStatus = componentMatch && bench ? bench.components[componentMatch] : null;
          const phases = componentStatus?.phases ?? step.phases;
          const hasPhases = phases && phases.length > 0;
          const showPhases =
            hasPhases &&
            (step.status === "running" || step.status === "done" || step.status === "error");

          return (
            <div key={step.id}>
              <div className="flex items-center gap-3 px-4 py-2 rounded-lg">
                <span className="flex items-center justify-center w-4 shrink-0">
                  {stepIcon[step.status]}
                </span>
                <span
                  className={`text-13 ${stepTextColor[step.status]} transition-colors duration-200`}
                >
                  {step.label}
                </span>
                {step.status === "error" && step.error && (
                  <span className="text-12 text-danger-text truncate ml-2">{step.error}</span>
                )}
              </div>
              {showPhases && phases && (
                <div className="pl-11 space-y-0.5 pb-1">
                  {phases.map((phase) => (
                    <div key={phase.label} className="flex items-center gap-2.5">
                      <span className="flex items-center justify-center w-3 shrink-0">
                        {phaseIcon[phase.status]}
                      </span>
                      <span
                        className={`text-11 ${phaseTextColor[phase.status]} transition-colors duration-200`}
                      >
                        {phase.label}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// DESIGN.md Tabs: the shared tab treatment, including the focus ring.
const tabClassName = TAB_CLASS;

// DESIGN.md Status indicator, the same mapping the bench card uses. Clearing is
// work in progress, so it shares `status-preparing` with preparing.
const BENCH_STATUS_TONE: Record<Bench["status"], StatusTone> = {
  active: "active",
  preparing: "preparing",
  error: "error",
  clearing: "preparing",
  idle: "idle",
};

function ComponentsTab({
  bench,
  projectId,
  benchId,
  isBusy,
  showSteps,
  hasDatabaseComponent,
  databaseComponentName,
  onStartComponent,
}: {
  bench: Bench;
  projectId: string;
  benchId: number;
  isBusy: boolean;
  showSteps: boolean;
  hasDatabaseComponent: boolean;
  databaseComponentName: string | null;
  /** Starts a component and opens its recovery prompt if the start fails. */
  onStartComponent: (target: ComponentStartTarget) => void;
}) {
  const stopComponent = useStopComponent();
  const unassign = useUnassignContainer();
  const [openLogs, setOpenLogs] = useState<Set<string>>(new Set());
  const [assignModal, setAssignModal] = useState<string | null>(null);
  const toggleLogs = (component: string) => {
    setOpenLogs((prev) => {
      const next = new Set(prev);
      if (next.has(component)) next.delete(component);
      else next.add(component);
      return next;
    });
  };

  return (
    <>
      {showSteps && <StepList steps={bench.provisioningSteps} bench={bench} />}

      <div className="space-y-1">
        {Object.entries(bench.components).map(([name, component]) => {
          const isRunning = component.status === "running";
          const isBusyComponent =
            component.status === "starting" || component.status === "stopping" || isBusy;
          const logsOpen = openLogs.has(name);
          const isDbComponent = name === databaseComponentName;
          const assigned = bench.assignedContainers?.[name];

          return (
            <div key={name}>
              <div className="flex items-center justify-between px-4 py-3 rounded-lg border border-border bg-bg-surface hover:bg-bg-hover transition-colors">
                <div className="flex items-center gap-3">
                  <ComponentStatusDot status={component.status} />
                  <span className="text-13 font-medium text-text-primary">{name}</span>
                  <ComponentStatusText status={component.status} startedAt={component.startedAt} />
                  {assigned && (
                    <span className="flex items-center gap-1 text-11 text-text-secondary">
                      <Container size={12} />
                      <span className="font-mono">{assigned.containerName}</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {isDbComponent &&
                    hasDatabaseComponent &&
                    (assigned ? (
                      <Button
                        onPress={() => unassign.mutate({ projectId, benchId, component: name })}
                        className="flex items-center gap-1 px-2 py-1 rounded-control text-11 text-text-secondary hover:text-text-primary hover:bg-bg-pressed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      >
                        <Unlink size={12} />
                        Unassign
                      </Button>
                    ) : (
                      <Button
                        onPress={() => setAssignModal(name)}
                        className="flex items-center gap-1 px-2 py-1 rounded-control text-11 text-text-secondary hover:text-text-primary hover:bg-bg-pressed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      >
                        <Container size={12} />
                        Assign
                      </Button>
                    ))}
                  <Button
                    isDisabled={isBusyComponent}
                    onPress={() => {
                      if (isRunning) stopComponent.mutate({ projectId, benchId, component: name });
                      else onStartComponent({ projectId, benchId, component: name });
                    }}
                    className="px-2.5 py-1 rounded-control text-12 text-text-secondary not-disabled:hover:text-text-primary not-disabled:hover:bg-bg-pressed disabled:opacity-40 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    {isRunning ? "Stop" : "Start"}
                  </Button>
                  <Button
                    onPress={() => toggleLogs(name)}
                    className="flex items-center gap-1 px-2 py-1 rounded-control text-11 text-text-secondary hover:text-text-primary hover:bg-bg-pressed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    {logsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    Logs
                  </Button>
                </div>
              </div>
              {!showSteps && component.status === "starting" && component.statusDetail && (
                <ComponentePhaseDetail
                  detail={component.statusDetail}
                  startedAt={component.statusDetailStartedAt}
                />
              )}
              {logsOpen && (
                <div className="mt-1 mb-2">
                  <LogStream projectId={projectId} benchId={benchId} component={name} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {assignModal && (
        <AssignContainerModal
          projectId={projectId}
          benchId={benchId}
          component={assignModal}
          isOpen={!!assignModal}
          onOpenChange={(open) => {
            if (!open) setAssignModal(null);
          }}
        />
      )}
    </>
  );
}

function InfoTab({ bench }: { bench: Bench }) {
  const [copiedPath, setCopiedPath] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyWorkspace = () => {
    if (!bench.workspacePath) return;
    navigator.clipboard.writeText(bench.workspacePath);
    setCopiedPath(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedPath(false), 2000);
  };

  return (
    <div className="rounded-lg border border-border bg-bg-surface divide-y divide-border">
      <div className="px-4 py-3">
        <p className="text-11 uppercase tracking-label text-text-secondary mb-1.5">Ports</p>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {Object.entries(bench.ports).map(([name, port]) => (
            <span key={name} className="text-13">
              <span className="text-text-secondary">{name}</span>
              <span className="text-text-primary font-mono ml-1.5">{port}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="px-4 py-3">
        <p className="text-11 uppercase tracking-label text-text-secondary mb-1.5">Workspace</p>
        <div className="flex items-center gap-2">
          <code className="text-13 text-text-body font-mono">{bench.workspacePath}</code>
          <Button
            aria-label="Copy workspace path"
            onPress={copyWorkspace}
            className="text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Copy size={12} />
          </Button>
          {copiedPath && <span className="text-11 text-success-text">Copied</span>}
        </div>
      </div>
      <div className="px-4 py-3">
        <p className="text-11 uppercase tracking-label text-text-secondary mb-1.5">Created</p>
        <p className="text-13 text-text-body">{new Date(bench.createdAt).toLocaleString()}</p>
      </div>
      {bench.assignedContainers && Object.keys(bench.assignedContainers).length > 0 && (
        <div className="px-4 py-3">
          <p className="text-11 uppercase tracking-label text-text-secondary mb-1.5">
            Assigned Containers
          </p>
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {Object.entries(bench.assignedContainers).map(([componentName, assigned]) => (
              <span key={componentName} className="text-13">
                <span className="text-text-secondary">{componentName}</span>
                <span className="text-text-primary font-mono ml-1.5">{assigned.containerName}</span>
                <span className="text-text-secondary font-mono ml-1">:{assigned.port}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AssignedIssueTransition({
  projectId,
  externalId,
  capturedUserId,
}: {
  projectId: string;
  externalId: string;
  capturedUserId: CapturedUserId | undefined;
}) {
  const { data: issue } = useBenchIssue(projectId, externalId);
  if (!issue) return null;
  const isAlertBacked = securityCategoryFor(issue.issueType) !== null;
  return (
    <>
      {isAlertBacked ? (
        <p data-testid="alert-bench-transition-explanation" className="text-11 text-text-secondary">
          {ALERT_BENCH_DISABLED_TRANSITION_COPY}
        </p>
      ) : (
        <IssueTransitionDropdown
          projectId={projectId}
          externalId={externalId}
          currentState={issue.currentState}
          allowedTransitions={issue.allowedTransitions}
        />
      )}
      <IssueAssignControl
        projectId={projectId}
        externalId={externalId}
        assignees={issue.assignees}
        capturedUserId={capturedUserId}
        isDisabled={isAlertBacked}
        disabledTooltip={isAlertBacked ? ALERT_BENCH_DISABLED_ASSIGN_TOOLTIP : undefined}
      />
    </>
  );
}

type BenchRef = { projectId: string; benchId: number };
type ComponentStartTarget = BenchRef & { component: string };

// A Clear the server refused because the bench holds uncommitted work. It
// records the bench it was started on, because the user may have moved to
// another bench by the time the refusal arrives, and "Clear anyway" must
// force-clear the bench the prompt names.
type DirtyClearTarget = BenchRef & {
  branch: string;
  removeWorkspace: boolean;
  reasons: DirtyReason[];
};

/**
 * The page of a bench. With `pile`, it is the live view in the top card of the pile: it shows
 * the bench and the terminal of that card, and leaves the page and what the user chose on the
 * page of the bench as they are.
 */
export default function BenchDetail({ pile }: { pile?: PileView }) {
  const { projectId, benchId } = useParams<{ projectId: string; benchId: string }>();
  // With ROUBO_E2E=1, the bench `fixture` of the project `demo` shows the
  // fixture of a screen of the Delivery tab (DCB-WU-028). Without it, the
  // page shows that bench as it shows any other.
  if (!pile && projectId === SCREEN_FIXTURE_PROJECT_ID && benchId === SCREEN_FIXTURE_BENCH) {
    return <ScreenFixtureBench fallback={<RegisteredBenchDetail />} />;
  }
  return <RegisteredBenchDetail pile={pile} />;
}

function RegisteredBenchDetail({ pile }: { pile?: PileView }) {
  const params = useParams<{ projectId: string; benchId: string }>();
  const projectId = pile?.projectId ?? params.projectId ?? "";
  const benchId = pile?.benchId ?? parseInt(params.benchId ?? "", 10);
  const inPile = pile !== undefined;
  const { asked, endAsk } = useAskedSession();
  const navigate = useNavigate();

  const { data: bench, isLoading, isError } = useBenchDetail(projectId, benchId);
  const { data: projects } = useProjects();
  const { data: integration } = useProjectIntegration(projectId);
  const activeIntegrationId = integration?.plugin?.id ?? null;
  const benchIntegrationId = bench?.assignedIssue?.integrationId ?? null;
  const isFromPreviousIntegration =
    activeIntegrationId !== null &&
    benchIntegrationId !== null &&
    benchIntegrationId !== activeIntegrationId;
  const startBench = useStartBench();
  const stopBench = useStopBench();
  const teardown = useTeardownBench();
  const cleanupAndRetry = useCleanupAndRetryBench();
  const { register: registerTeardown } = useTeardownTracker();
  const { addToast } = useToast();
  const { mutate: dismissBenchNotifications } = useDismissBenchNotifications();
  const { mutate: dismissNotification } = useDismissNotification();
  const startComponent = useStartComponent();
  const plugins = usePlugins();

  const [showTeardown, setShowTeardown] = useState(false);
  const [removeWorkspace, setRemoveWorkspace] = useState(true);
  const [retryTarget, setRetryTarget] = useState<BenchRef | null>(null);
  const [dirtyTarget, setDirtyTarget] = useState<DirtyClearTarget | null>(null);
  const [forceError, setForceError] = useState<string | null>(null);
  const [expandedErrorKey, setExpandedErrorKey] = useState<string | null>(null);
  // The bench whose teardown this page has watched start, so that only that
  // bench's disappearance navigates away. It is forgotten once the user moves
  // to another bench.
  const tearingDownBenchRef = useRef<string | null>(null);

  // A component start that failed on a bound plugin that is not installed but
  // can be, plus where it can be installed from (CPHMTP-FR-008, #978). Only an
  // ACTIONABLE resolution lands here (isMissingPluginError narrows to
  // single-source / ambiguous), so an id no source serves never opens the
  // dialog and keeps the plain component-status error it already had
  // (CPHMTP-TC-082).
  const [missingPlugin, setMissingPlugin] = useState<{
    target: ComponentStartTarget;
    resolution: MissingPluginResolution;
  } | null>(null);
  // A component start that failed at the consent gate: the bound plugin is
  // installed but its permissions were never acknowledged (#991, AC3). The
  // plugin record, for the declared permissions and provenance the prompt
  // needs, is read from the shared plugins query.
  const [consentPrompt, setConsentPrompt] = useState<{
    target: ComponentStartTarget;
    pluginId: string;
  } | null>(null);
  const consentPluginRecord = consentPrompt
    ? (plugins.data?.plugins.find((p) => p.id === consentPrompt.pluginId) ?? null)
    : null;

  // Both recovery prompts record the bench whose start failed, and live here
  // rather than on the Components tab: the user may have moved to another
  // bench, and the loading and not-found pages render no Components tab
  // (#1654, #1657). The start waits on the request's own promise, not on a
  // mutate callback, because React Query skips those callbacks once the caller
  // unmounts and for every call but the latest.
  const startComponentWithRecovery = (target: ComponentStartTarget) => {
    startComponent.mutateAsync(target).catch((err: unknown) => {
      if (isMissingPluginError(err)) {
        setMissingPlugin({ target, resolution: err.details.resolution });
      } else if (isConsentError(err)) {
        setConsentPrompt({ target, pluginId: err.details.consent.pluginId });
      }
    });
  };

  // The route keeps this component mounted when only the bench changes, so
  // state from one bench would otherwise carry over to the next. Close the
  // dialogs that act on the bench on screen, and restore the defaults, the
  // moment the bench changes. The dirty-bench and start recovery prompts are
  // not reset here: each carries its own target and still belongs to the bench
  // it names.
  const benchKey = `${projectId}:${benchId}`;
  const [shownBenchKey, setShownBenchKey] = useState(benchKey);
  if (shownBenchKey !== benchKey) {
    setShownBenchKey(benchKey);
    setShowTeardown(false);
    setRemoveWorkspace(true);
    setRetryTarget(null);
  }

  const project = projects?.find((a) => a.id === projectId);
  // A prompt for a bench of another project names that project too, since
  // bench numbers repeat across projects.
  const projectNameIfOther = (target: BenchRef) =>
    target.projectId !== projectId
      ? (projects?.find((p) => p.id === target.projectId)?.config?.project.displayName ??
        target.projectId)
      : undefined;
  const benchLabelOf = (target: BenchRef) => {
    const projectName = projectNameIfOther(target);
    return `Bench ${target.benchId}${projectName ? ` (${projectName})` : ""}`;
  };
  const dirtyTargetProjectName = dirtyTarget ? projectNameIfOther(dirtyTarget) : undefined;
  const isRunning = bench?.status === "active";
  const isBusy = bench?.status === "preparing" || bench?.status === "clearing";
  const isProvisioning = bench?.status === "preparing";
  const canTeardown = bench?.status !== "clearing";
  // A Spec Bench's delivery record goes with its workspace, so removing the
  // workspace is confirmed with a warning first.
  const warnsOfRecordLoss = bench !== undefined && holdsDeliveryRecord(bench);

  const runCleanupAndRetry = (target: BenchRef) =>
    cleanupAndRetry.mutate(
      { projectId: target.projectId, benchId: target.benchId },
      {
        onError: (err) =>
          addToast(err instanceof Error && err.message ? err.message : "Cleanup failed", {
            duration: 8000,
          }),
      },
    );
  // The desktop app brings the window of the bench to the front when it is open already.
  const popOut = () => {
    showBenchWindow(projectId, benchId).catch(() => addToast("The window could not be opened"));
  };
  const isTearingDown = bench?.status === "clearing" && (bench?.teardownSteps?.length ?? 0) > 0;
  const showSteps =
    (bench?.provisioningSteps.length ?? 0) > 0 &&
    (bench?.status === "preparing" || bench?.status === "error");

  // Auto-dismiss bench-level notifications on bench open; session-scoped terminal notifications
  // persist until the user opens the specific terminal (sub-tab click or PTY input).
  // The window of the bench does the same when it is open already and the user asks for it.
  // The user did not open a bench that shows in the pile, so its notices stay.
  useEffect(() => {
    if (inPile) return;
    const dismiss = () => dismissBenchNotifications({ projectId, benchId });
    dismiss();
    if (windowKey() === benchWindowKey(projectId, benchId)) return onShowBench(dismiss);
  }, [projectId, benchId, dismissBenchNotifications, inPile]);

  // Track when bench enters teardown state and auto-navigate when deleted. The pile drops the
  // card of a bench that is gone, and the page under it stays.
  useEffect(() => {
    if (isTearingDown) tearingDownBenchRef.current = benchKey;
    else if (tearingDownBenchRef.current !== benchKey) tearingDownBenchRef.current = null;
  }, [isTearingDown, benchKey]);

  useEffect(() => {
    if (!inPile && tearingDownBenchRef.current === benchKey && (isError || !bench)) {
      navigate(projectId ? `/projects/${projectId}` : "/");
    }
  }, [isError, bench, navigate, projectId, benchKey, inPile]);

  const errorExpanded = bench?.error != null && expandedErrorKey === bench.error;
  const isLongError = !!bench?.error && (bench.error.length > 200 || bench.error.includes("\n"));

  // The sticky record of a failed auto-launch (AP-NFR-003, TODO: cite tracking
  // issue once filed): survives dismissBenchNotifications above (notification.ts
  // exempts "agent-launch-failed"), so it has to be dismissed explicitly here.
  const launchFailedNotification = bench?.notifications.find(
    (n) => n.type === "agent-launch-failed",
  );
  const launchFailedMessage =
    typeof launchFailedNotification?.metadata?.message === "string"
      ? launchFailedNotification.metadata.message
      : undefined;

  // Equally sticky: the launch ran a different agent than the configured default.
  const fallbackNotification = bench?.notifications.find((n) => n.type === "agent-fallback");
  const fallbackMeta = fallbackNotification?.metadata;
  const fallbackMessage = fallbackNotification
    ? typeof fallbackMeta?.from === "string" && typeof fallbackMeta.to === "string"
      ? `Started ${fallbackMeta.to} instead of the default agent ${fallbackMeta.from}` +
        (typeof fallbackMeta.reason === "string" ? `: ${fallbackMeta.reason}` : ".")
      : "Started a different agent than the configured default."
    : undefined;

  // An agent that launched fine and then died on its own. Session-scoped, so
  // dismissBenchNotifications above leaves it alone, and TerminalTabs exempts it
  // from its active-tab dismissal: only the dismiss button here clears it. One per
  // session, since a bench can host several agents.
  const unexpectedExits = (bench?.notifications ?? []).flatMap((n) =>
    n.type === "agent-exited-unexpectedly" && n.unexpectedExit !== undefined
      ? [
          {
            id: n.id,
            exit: n.unexpectedExit,
            label: typeof n.metadata?.label === "string" ? n.metadata.label : undefined,
          },
        ]
      : [],
  );

  // Detect if this project has a database component
  const databaseComponentName = project?.config
    ? (Object.entries(project.config.components).find(
        ([, componentConfig]) => componentConfig.type === "database",
      )?.[0] ?? null)
    : null;
  const hasDatabaseComponent = !!databaseComponentName;

  const isTestbench = bench?.variant === "testbench";
  const isSpecbench = bench?.variant === "specbench";

  const {
    activeTab: savedTab,
    setActiveTab: saveActiveTab,
    headerCollapsed,
    setHeaderCollapsed,
  } = useBenchViewState(projectId, benchId);
  // In the pile, each terminal that waits brings the Terminal tab back.
  const [pileTab, setPileTab] = useState<BenchTabId>("terminal");
  const pileTurn = pile && `${pile.sessionId}:${pile.raises}`;
  const [shownPileTurn, setShownPileTurn] = useState(pileTurn);
  if (pileTurn !== shownPileTurn) {
    setShownPileTurn(pileTurn);
    setPileTab("terminal");
  }
  const activeTab = inPile ? pileTab : asked ? "terminal" : savedTab;
  const chooseTab = (tab: BenchTabId) => {
    saveActiveTab(tab);
    // The user goes on to something else before the page has the session.
    if (asked) endAsk();
  };
  const setActiveTab = inPile ? setPileTab : chooseTab;
  useEffect(() => {
    if (!asked) return;
    saveActiveTab("terminal");
    // This is a new visit, also when the page showed the bench already.
    dismissBenchNotifications({ projectId, benchId });
  }, [asked, saveActiveTab, dismissBenchNotifications, projectId, benchId]);
  // A TestBench (#467) surfaces a dedicated "testbench" tab as the first tab so a
  // freshly created TestBench opens on it. The review surface itself ships in #466
  // via TestBenchPanel.
  const availableTabIds: BenchTabId[] = [
    ...(isTestbench ? (["testbench"] as BenchTabId[]) : []),
    // A Spec Bench opens on its Delivery tab. No other bench offers it. Its
    // Test bench tab shows the cases of its spec, read-only (SB-FR-026).
    ...(isSpecbench ? (["delivery", "testbench"] as BenchTabId[]) : []),
    "components",
    "terminal",
    "info",
  ];
  const defaultTab: BenchTabId = availableTabIds[0];
  const selectedTab: BenchTabId =
    activeTab && availableTabIds.includes(activeTab) ? activeTab : defaultTab;

  // The dirty-bench and start recovery prompts render on every path, the
  // loading and not-found pages included: a refusal can arrive after the user
  // has moved to a bench that is not shown yet, and each prompt belongs to the
  // bench it names.
  const startRecoveryDialogs = (
    <>
      {missingPlugin && (
        <MissingPluginDialog
          pluginId={missingPlugin.resolution.pluginId}
          pluginSource={undefined}
          resolution={missingPlugin.resolution}
          componentName={missingPlugin.target.component}
          benchLabel={benchLabelOf(missingPlugin.target)}
          onClose={() => setMissingPlugin(null)}
          onSkip={() => setMissingPlugin(null)}
          // Resume the start the missing plugin blocked, now that it is installed
          // (CPHMTP-TC-077 S003-O02). Retrying the SAME component start is the
          // resume: the binding now resolves, so it provisions instead of throwing.
          onInstalled={() => startComponentWithRecovery(missingPlugin.target)}
        />
      )}

      {/*
        Defensive consent fallback (#991, AC3): the resumed start still hit the
        consent gate, so surface the same PermissionsScreen-style acknowledgement the
        install flow uses (declared permissions + provenance off the installed
        record). On grant, resume the SAME component start: the ConsentRecord now
        exists, so the gate passes instead of throwing.
      */}
      {consentPrompt && consentPluginRecord?.manifest && (
        <ConsentReviewDialog
          pluginId={consentPluginRecord.id}
          pluginName={consentPluginRecord.manifest.name ?? consentPluginRecord.id}
          declared={consentPluginRecord.manifest.permissions}
          provenance={recordProvenance(consentPluginRecord)}
          version={consentPluginRecord.manifest.version}
          startTarget={{
            component: consentPrompt.target.component,
            benchLabel: benchLabelOf(consentPrompt.target),
          }}
          onGranted={() => startComponentWithRecovery(consentPrompt.target)}
          onClose={() => setConsentPrompt(null)}
        />
      )}
    </>
  );

  const dirtyDialog = (
    <ClearBenchDirtyDialog
      isOpen={dirtyTarget !== null}
      onClose={() => {
        setDirtyTarget(null);
        setForceError(null);
      }}
      benchId={dirtyTarget?.benchId ?? benchId}
      projectName={dirtyTargetProjectName}
      reasons={dirtyTarget?.reasons ?? []}
      isPending={teardown.isPending}
      forceError={forceError}
      onConfirmForce={() => {
        // Act on the bench the prompt names, never on the bench on screen.
        const target = dirtyTarget;
        if (!target) return;
        teardown.mutate(
          {
            projectId: target.projectId,
            benchId: target.benchId,
            removeWorkspace: target.removeWorkspace,
            force: true,
          },
          {
            onSuccess: () => {
              registerTeardown(target.projectId, target.benchId, target.branch);
              setDirtyTarget(null);
            },
            onError: (err) => {
              if (isDirtyBenchError(err)) {
                setDirtyTarget({ ...target, reasons: err.details.reasons });
                setForceError(null);
              } else {
                setForceError("Clear failed. Please try again.");
              }
            },
          },
        );
      }}
    />
  );

  if (isLoading) {
    return (
      <div className="p-8 flex-1">
        <div className="flex items-center gap-2 text-13 text-text-secondary">
          <Spinner />
          Loading bench...
        </div>
        {dirtyDialog}
        {startRecoveryDialogs}
      </div>
    );
  }

  if (!bench) {
    return (
      <div className="p-8 flex-1">
        <p className="text-13 text-text-secondary">Bench not found.</p>
        {!inPile && (
          <Button
            onPress={() => navigate(projectId ? `/projects/${projectId}` : "/")}
            className="mt-3 text-13 text-text-secondary hover:text-text-primary transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Go back
          </Button>
        )}
        {dirtyDialog}
        {startRecoveryDialogs}
      </div>
    );
  }

  return (
    <div className="p-8 flex flex-col flex-1 min-h-0">
      <div className="flex items-start justify-between mb-8">
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <h2 className="text-20 font-semibold text-text-primary">Bench {bench.id}</h2>
            <VariantBadge variant={bench.variant} />
            <StatusIndicator
              tone={BENCH_STATUS_TONE[bench.status]}
              label={bench.status}
              pulse={bench.status === "preparing" || bench.status === "clearing"}
              data-testid="bench-detail-status"
            />
          </div>
          {!headerCollapsed && (
            <>
              <div className="flex items-center gap-1.5 text-13 text-text-secondary">
                <GitBranch size={14} className="text-text-secondary" />
                {bench.branch}
              </div>
              {bench.baseBranch && bench.baseCommit && (
                <p className="text-12 text-text-secondary">
                  Branched from <span className="font-mono text-text-body">{bench.baseBranch}</span>
                  {" @ "}
                  <span className="font-mono text-text-body">{bench.baseCommit}</span>
                </p>
              )}
              {project && (
                <p className="text-12 text-text-secondary">
                  {project.config?.project?.displayName}
                </p>
              )}
              {bench.assignedIssue && (
                <div className="flex items-center gap-1.5 text-12 text-text-secondary">
                  <span className="font-mono text-accent-text">
                    {displayIssueRef(bench.assignedIssue)}
                  </span>
                  <span>{bench.assignedIssue.title}</span>
                  <AssignedIssueTransition
                    projectId={projectId}
                    externalId={bench.assignedIssue.externalId}
                    capturedUserId={integration?.effective.capturedUserId}
                  />
                  {isFromPreviousIntegration && (
                    <span
                      data-testid="previous-integration-badge"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-11 font-medium bg-accent-muted text-accent-text"
                    >
                      Issue from previous integration
                    </span>
                  )}
                  {bench.assignedIssue.blockedBy && bench.assignedIssue.blockedBy.length > 0 && (
                    <TooltipTrigger delay={300}>
                      <Button className="inline-flex items-center gap-1 px-2 py-0.5 rounded-control text-11 font-medium bg-danger-surface text-danger-text outline-none cursor-default focus-visible:ring-2 focus-visible:ring-focus-ring">
                        <Ban size={12} />
                        Blocked
                      </Button>
                      <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-text-on-inverse mb-0.5">Blocked by:</span>
                          {bench.assignedIssue.blockedBy.map((ref) => (
                            <span key={ref} className="font-mono text-text-on-inverse">
                              {shortIssueRef(ref)}
                            </span>
                          ))}
                        </div>
                      </Tooltip>
                    </TooltipTrigger>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <TooltipTrigger delay={300}>
            <Button
              aria-label={headerCollapsed ? "Expand bench header" : "Collapse bench header"}
              aria-expanded={!headerCollapsed}
              onPress={() => setHeaderCollapsed(!headerCollapsed)}
              className="flex items-center justify-center p-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {headerCollapsed ? (
                <ChevronRight size={14} aria-hidden="true" />
              ) : (
                <ChevronDown size={14} aria-hidden="true" />
              )}
            </Button>
            <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0">
              {headerCollapsed ? "Expand header" : "Collapse header"}
            </Tooltip>
          </TooltipTrigger>
          {window.roubo && windowKey() === "main" && (
            <Button
              onPress={popOut}
              className="flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium text-text-secondary rounded-control hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <PictureInPicture2 size={12} aria-hidden="true" />
              Pop out
            </Button>
          )}
          <ToolButtons projectId={projectId} benchId={benchId} />
          <Button
            isDisabled={isBusy}
            onPress={() => {
              if (isRunning) stopBench.mutate({ projectId, benchId });
              else startBench.mutate({ projectId, benchId });
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium text-text-secondary rounded-control not-disabled:hover:text-text-primary not-disabled:hover:bg-bg-hover disabled:opacity-40 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {isRunning ? <Square size={12} /> : <Play size={12} />}
            {isRunning ? "Stop All" : "Start All"}
          </Button>
          <Button
            isDisabled={!canTeardown}
            onPress={() => setShowTeardown(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-12 font-medium text-text-secondary rounded-control not-disabled:hover:text-danger-text not-disabled:hover:bg-danger-surface disabled:opacity-40 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {isProvisioning ? <X size={12} /> : <Trash2 size={12} />}
            {isProvisioning ? "Cancel" : "Clear"}
          </Button>
        </div>
      </div>

      {!headerCollapsed && bench.error && (
        <div className="mb-6 px-4 py-3 rounded-lg bg-danger-surface border border-danger-border">
          <p
            id="bench-error-message"
            className={`text-13 text-danger-text break-words ${
              isLongError && !errorExpanded ? "line-clamp-3" : ""
            }`}
          >
            {bench.error}
          </p>
          {isLongError && (
            <Button
              aria-expanded={errorExpanded}
              aria-controls="bench-error-message"
              onPress={() => setExpandedErrorKey(errorExpanded ? null : (bench.error ?? null))}
              className="mt-2 text-12 font-medium text-text-body hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {errorExpanded ? "Show less" : "Show more"}
            </Button>
          )}
          <Button
            isDisabled={cleanupAndRetry.isPending}
            onPress={() => {
              if (warnsOfRecordLoss) setRetryTarget({ projectId, benchId });
              else runCleanupAndRetry({ projectId, benchId });
            }}
            className="flex items-center gap-1.5 mt-3 px-3 py-1.5 text-12 font-medium border border-border-strong bg-bg-surface text-text-secondary hover:bg-bg-hover hover:text-text-primary rounded-control transition-colors outline-none disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <RotateCcw size={12} className={cleanupAndRetry.isPending ? "animate-spin" : ""} />
            {cleanupAndRetry.isPending ? "Cleaning up..." : "Cleanup & Retry"}
          </Button>
        </div>
      )}

      {/* Sticky notices stay visible with the header collapsed: each must be
          dismissed explicitly, so hiding it would hide the only record. */}
      {launchFailedNotification &&
        (launchFailedNotification.launchFailure ? (
          <AgentLaunchFailurePanel
            variant="inline"
            failure={launchFailedNotification.launchFailure}
            onDismiss={() =>
              dismissNotification({
                projectId,
                benchId,
                notificationId: launchFailedNotification.id,
              })
            }
          />
        ) : (
          <div className="mb-6 flex items-start gap-2.5 rounded-lg border border-danger-border bg-danger-surface px-4 py-3.5">
            <p className="min-w-0 flex-1 text-13 text-danger-text">
              {launchFailedMessage ?? "Agent did not start."}
            </p>
            <Button
              onPress={() =>
                dismissNotification({
                  projectId,
                  benchId,
                  notificationId: launchFailedNotification.id,
                })
              }
              aria-label="Dismiss"
              data-testid="agent-launch-failed-dismiss"
              className="shrink-0 p-1 rounded-control text-danger-text hover:bg-bg-surface active:bg-bg-pressed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </div>
        ))}

      {unexpectedExits.map(({ id, exit, label }) => (
        <AgentUnexpectedExitPanel
          key={id}
          variant="inline"
          exit={exit}
          {...(label !== undefined && { label })}
          onDismiss={() => dismissNotification({ projectId, benchId, notificationId: id })}
        />
      ))}

      {fallbackNotification && (
        <div
          data-testid="agent-fallback-notice"
          className="mb-6 flex items-start gap-2.5 rounded-lg border border-accent-border bg-accent-muted px-4 py-3.5"
        >
          <p className="min-w-0 flex-1 text-13 text-accent-text">{fallbackMessage}</p>
          <Button
            onPress={() =>
              dismissNotification({
                projectId,
                benchId,
                notificationId: fallbackNotification.id,
              })
            }
            aria-label="Dismiss"
            data-testid="agent-fallback-dismiss"
            className="shrink-0 p-1 rounded-control text-accent-text hover:bg-bg-surface active:bg-bg-pressed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
      )}

      {/* Collapsing the header hides only the detail metadata above the tabs (gated
          on `!headerCollapsed` further up); the Tabs always stay visible so the
          collapse reclaims just the header's vertical space, not the whole bench
          (#812). Keeping the Tabs mounted also preserves the Terminal panel's live
          WebSocket session, which uses shouldForceMount to survive tab switches and a
          collapse/expand cycle without a reconnect (#809). */}
      <div className="flex flex-col flex-1 min-h-0">
        <Tabs
          className="flex flex-col flex-1 min-h-0"
          selectedKey={selectedTab}
          onSelectionChange={(k) => {
            setActiveTab(k as BenchTabId);
          }}
        >
          <TabList className="flex gap-1 border-b border-border mb-6">
            {isTestbench && (
              <Tab id="testbench" className={tabClassName}>
                TestBench
              </Tab>
            )}
            {isSpecbench && (
              <Tab id="delivery" className={tabClassName}>
                Delivery
              </Tab>
            )}
            {isSpecbench && (
              <Tab id="testbench" className={tabClassName}>
                Test bench
              </Tab>
            )}
            <Tab id="components" className={tabClassName}>
              Components
            </Tab>
            <Tab id="terminal" className={tabClassName}>
              Terminal
              <NotificationIndicator
                notifications={bench.notifications.filter((n) => n.sourceSessionId)}
              />
            </Tab>
            <Tab id="info" className={tabClassName}>
              Info
            </Tab>
          </TabList>

          {isTestbench && (
            <TabPanel id="testbench" className="outline-none flex flex-col flex-1 min-h-0">
              <TestBenchPanel
                projectId={projectId}
                benchId={benchId}
                focusedSpecPath={bench.focusedSpecPath}
                benchStatus={bench.status}
              />
            </TabPanel>
          )}

          {isSpecbench && (
            // The panel stays mounted, so the v3 tab keeps what the operator sent
            // and each error of it (see DeliveryTabSwitch).
            <TabPanel
              id="delivery"
              className={({ isInert }) =>
                `outline-none overflow-auto flex-1 ${isInert ? "hidden" : ""}`
              }
              shouldForceMount
            >
              <DeliveryTabSwitch
                bench={bench}
                isShown={selectedTab === "delivery"}
                // While the session waits for the operator before it writes
                // its record, the start-up offers the Terminal.
                onOpenTerminal={() => setActiveTab("terminal")}
              />
            </TabPanel>
          )}

          {isSpecbench && (
            // A flex column, as the TestBench variant's panel is: the read-only
            // TestBench inside needs a bounded height for its case list (#1653).
            <TabPanel id="testbench" className="outline-none flex flex-col flex-1 min-h-0">
              <SpecBenchTestBench bench={bench} onOpenDelivery={() => setActiveTab("delivery")} />
            </TabPanel>
          )}

          <TabPanel id="components" className="outline-none overflow-auto flex-1">
            {isTearingDown && <StepList steps={bench.teardownSteps} />}
            <ComponentsTab
              bench={bench}
              projectId={projectId}
              benchId={benchId}
              isBusy={isBusy}
              showSteps={showSteps}
              hasDatabaseComponent={hasDatabaseComponent}
              databaseComponentName={databaseComponentName}
              onStartComponent={startComponentWithRecovery}
            />
          </TabPanel>

          <TabPanel
            id="terminal"
            className={({ isInert }) =>
              `outline-none flex flex-col flex-1 min-h-0 ${isInert ? "hidden" : ""}`
            }
            shouldForceMount
          >
            <TerminalTabs
              key={`${projectId}:${benchId}`}
              projectId={projectId}
              benchId={benchId}
              projectName={project?.config?.project?.displayName ?? projectId}
              hasAssignedIssue={!!bench.assignedIssue}
              notifications={bench.notifications}
              pile={pile}
              asked={asked}
              onAskEnd={endAsk}
            />
          </TabPanel>

          <TabPanel id="info" className="outline-none overflow-auto flex-1">
            <InfoTab bench={bench} />
          </TabPanel>
        </Tabs>
      </div>

      <ModalOverlay
        isOpen={showTeardown}
        onOpenChange={setShowTeardown}
        isDismissable
        className="fixed inset-0 z-50 flex items-center justify-center bg-scrim backdrop-blur-sm"
      >
        <Modal className="animate-rise-in w-full max-w-sm mx-4">
          <Dialog
            ref={stampAriaModal}
            className="bg-bg-surface border border-border rounded-card shadow-elevation-1 outline-none"
          >
            {({ close }) => (
              <>
                <div className="px-5 py-4 border-b border-border">
                  <Heading slot="title" className="text-16 font-semibold text-text-primary">
                    {isProvisioning ? `Cancel Bench ${bench.id}` : `Clear Bench ${bench.id}`}
                  </Heading>
                </div>
                <div className="px-5 py-4 space-y-3">
                  <p className="text-13 text-text-body">
                    {isProvisioning
                      ? "This will cancel preparing and clean up any resources created so far."
                      : "This will stop all components and remove Docker containers."}
                  </p>
                  {!isProvisioning && (
                    <Checkbox
                      isSelected={removeWorkspace}
                      onChange={setRemoveWorkspace}
                      className="flex items-center gap-2 cursor-pointer group outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                      {({ isSelected }) => (
                        <>
                          <div
                            className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                              isSelected
                                ? "bg-accent border-accent"
                                : "bg-bg-field border-border-control"
                            }`}
                          >
                            {isSelected && <Check size={12} className="text-on-accent" />}
                          </div>
                          <span className="text-13 text-text-body">Remove git worktree</span>
                        </>
                      )}
                    </Checkbox>
                  )}
                  {warnsOfRecordLoss && (isProvisioning || removeWorkspace) && (
                    <p className="text-13 text-danger-text" data-testid="delivery-record-warning">
                      {CLEAR_DELIVERY_RECORD_WARNING}
                    </p>
                  )}
                </div>
                <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
                  <Button
                    onPress={close}
                    className="px-3 py-1.5 text-13 text-text-secondary hover:text-text-primary transition-colors rounded-control outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    Cancel
                  </Button>
                  <Button
                    isDisabled={teardown.isPending}
                    onPress={() => {
                      // Capture the bench now: the user may move to another
                      // bench before the server answers.
                      const target = {
                        projectId,
                        benchId,
                        branch: bench.branch,
                        removeWorkspace: isProvisioning ? true : removeWorkspace,
                      };
                      teardown.mutate(
                        {
                          projectId: target.projectId,
                          benchId: target.benchId,
                          removeWorkspace: target.removeWorkspace,
                        },
                        {
                          onSuccess: () =>
                            registerTeardown(target.projectId, target.benchId, target.branch),
                          onError: (err) => {
                            if (isDirtyBenchError(err)) {
                              setDirtyTarget({ ...target, reasons: err.details.reasons });
                            }
                          },
                        },
                      );
                      close();
                    }}
                    className="px-4 py-1.5 text-13 font-medium text-on-danger bg-danger not-disabled:hover:bg-danger-hover disabled:opacity-40 rounded-control transition-colors outline-none not-disabled:active:bg-danger-active focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    {isProvisioning ? "Cancel preparing" : "Clear"}
                  </Button>
                </div>
              </>
            )}
          </Dialog>
        </Modal>
      </ModalOverlay>

      <ConfirmDialog
        isOpen={retryTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRetryTarget(null);
        }}
        isDismissable
        widthClassName="max-w-sm"
        title="Cleanup & Retry"
      >
        {({ close }) => (
          <>
            <p className="text-13 text-text-body" data-testid="delivery-record-warning">
              {RETRY_DELIVERY_RECORD_WARNING}
            </p>
            <div className={DIALOG_ACTIONS_CLASS}>
              <Button
                onPress={close}
                className="px-3 py-1.5 text-13 text-text-secondary hover:text-text-primary transition-colors rounded-control outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Cancel
              </Button>
              <Button
                onPress={() => {
                  if (retryTarget) runCleanupAndRetry(retryTarget);
                  close();
                }}
                className="px-4 py-1.5 text-13 font-medium text-on-danger bg-danger not-disabled:hover:bg-danger-hover disabled:opacity-40 rounded-control transition-colors outline-none not-disabled:active:bg-danger-active focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                Delete record and retry
              </Button>
            </div>
          </>
        )}
      </ConfirmDialog>

      {dirtyDialog}
      {startRecoveryDialogs}
    </div>
  );
}
