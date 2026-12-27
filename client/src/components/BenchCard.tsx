import { useState } from "react";
import { GitBranch, Play, Square, Trash2, X, RotateCcw, RefreshCw } from "lucide-react";
import { useNavigate } from "react-router";
import type { Bench, DirtyReason } from "@roubo/shared";
import ComponentStatusDot from "./ComponentStatusDot";
import NotificationIndicator from "./NotificationIndicator";
import VariantBadge from "./VariantBadge";
import ToolButtons from "./ToolButtons";
import SpecBenchCardSummary from "./delivery/SpecBenchCardSummary";
import {
  useStartBench,
  useStopBench,
  useTeardownBench,
  useCleanupAndRetryBench,
  useRestartBenchWithConfig,
} from "../hooks/useBenches";
import { useTeardownTracker } from "../hooks/useClearingTracker";
import { displayIssueRef } from "../lib/issue-id";
import { stepIcon, stepTextColor } from "../lib/provisioning";
import { isDirtyBenchError } from "../lib/api";
import ClearBenchDirtyDialog from "./ClearBenchDirtyDialog";
import { TooltipTrigger } from "react-aria-components";
import StaleBenchMarker, {
  RESTART_WITH_CONFIG_LABEL,
  RESTART_WITH_CONFIG_TOOLTIP,
  REPATH_STALE_BENCH_REASON,
  STALE_BENCH_REASON,
  SWAP_STALE_BENCH_REASON,
} from "./StaleBenchMarker";
import Tooltip from "./ui/Tooltip";
import { useToast } from "../hooks/useToast";
import Button from "./ui/Button";
import IconButton from "./ui/IconButton";
import Dialog, { DIALOG_ACTIONS_CLASS } from "./ui/Dialog";
import StatusIndicator from "./ui/StatusIndicator";
import type { StatusTone } from "./ui/styles";
import { focusRingOffset } from "./ui/focus-ring";
import {
  CLEAR_DELIVERY_RECORD_WARNING,
  RETRY_DELIVERY_RECORD_WARNING,
  holdsDeliveryRecord,
} from "../lib/delivery-record-warning";

// DESIGN.md Bench card: the border is the bench status. Clearing is work in
// progress, so it shares `status-preparing` with preparing.
const STATUS_TONE: Record<Bench["status"], StatusTone> = {
  active: "active",
  preparing: "preparing",
  error: "error",
  clearing: "preparing",
  idle: "idle",
};

const BORDER_CLASSES: Record<StatusTone, string> = {
  active: "border-status-active",
  preparing: "border-status-preparing",
  error: "border-status-error",
  idle: "border-status-idle",
};

export default function BenchCard({
  bench,
  projectName,
  activeIntegrationId,
}: {
  bench: Bench;
  projectName?: string;
  activeIntegrationId?: string | null;
}) {
  const isFromPreviousIntegration =
    !!activeIntegrationId &&
    !!bench.assignedIssue?.integrationId &&
    bench.assignedIssue.integrationId !== activeIntegrationId;
  const navigate = useNavigate();
  const startBench = useStartBench();
  const stopBench = useStopBench();
  const teardown = useTeardownBench();
  const cleanupAndRetry = useCleanupAndRetryBench();
  const restartWithConfig = useRestartBenchWithConfig();
  const { register: registerTeardown } = useTeardownTracker();
  const { addToast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [retryConfirmOpen, setRetryConfirmOpen] = useState(false);
  const [dirtyReasons, setDirtyReasons] = useState<DirtyReason[] | null>(null);
  const [forceError, setForceError] = useState<string | null>(null);

  const isSpecbench = bench.variant === "specbench";
  const isRunning = bench.status === "active";
  const isBusy = bench.status === "preparing" || bench.status === "clearing";
  const isProvisioning = bench.status === "preparing";
  // Why a stale bench is stale. The marker carries it as its description, and
  // the action of the card shows it in its tooltip (#1854).
  const staleCause = {
    fromSwap: bench.staleFromSwap === true,
    fromRepath: bench.staleFromRepath === true,
  };
  let staleReason = STALE_BENCH_REASON;
  if (staleCause.fromRepath) staleReason = REPATH_STALE_BENCH_REASON;
  else if (staleCause.fromSwap) staleReason = SWAP_STALE_BENCH_REASON;
  const canTeardown = bench.status !== "clearing";
  const cannotRestart = isBusy || restartWithConfig.isPending;
  const isPrimaryStartCTA =
    !isRunning &&
    bench.status === "idle" &&
    Object.values(bench.components).every((c) => !c.setupComplete);
  const showSteps =
    bench.provisioningSteps.length > 0 &&
    (bench.status === "preparing" || bench.status === "error");
  const showTeardownSteps = (bench.teardownSteps?.length ?? 0) > 0 && bench.status === "clearing";
  const statusTone: StatusTone = bench.error ? "error" : (STATUS_TONE[bench.status] ?? "idle");
  // A Spec Bench's delivery record goes with its workspace, so removing the
  // workspace is confirmed with a warning first.
  const warnsOfRecordLoss = holdsDeliveryRecord(bench);

  const runCleanupAndRetry = () =>
    cleanupAndRetry.mutate(
      { projectId: bench.projectId, benchId: bench.id },
      {
        onError: (err) =>
          addToast(err instanceof Error && err.message ? err.message : "Cleanup failed", {
            duration: 8000,
          }),
      },
    );

  const componentEntries = Object.entries(bench.components);
  const matchedPorts = new Map<string, number>();
  const orphanPorts: [string, number][] = [];
  for (const [portName, portValue] of Object.entries(bench.ports)) {
    if (bench.components[portName]) {
      matchedPorts.set(portName, portValue);
    } else {
      orphanPorts.push([portName, portValue]);
    }
  }

  return (
    <>
      <div
        className={`cursor-pointer group h-[260px] rounded-card ${focusRingOffset}`}
        role="link"
        tabIndex={0}
        onClick={() => navigate(`/projects/${bench.projectId}/benches/${bench.id}`)}
        onKeyDown={(e) => {
          // A key on a control of the card is for that control.
          if (e.key === "Enter" && e.target === e.currentTarget)
            navigate(`/projects/${bench.projectId}/benches/${bench.id}`);
        }}
      >
        <div
          data-testid="bench-card-frame"
          className={`border ${BORDER_CLASSES[statusTone]} bg-bg-surface group-hover:bg-bg-hover rounded-card transition-colors h-full`}
        >
          <div className="p-4 flex flex-col h-full">
            {/* Header */}
            <div className="space-y-0.5 shrink-0">
              {projectName && (
                <p className="text-11 font-medium uppercase tracking-label text-text-secondary">
                  {projectName}
                </p>
              )}
              <div className="flex items-center gap-2">
                <p className="shrink-0 whitespace-nowrap text-14 font-semibold text-text-primary">
                  Bench {bench.id}
                </p>
                <VariantBadge
                  variant={bench.variant}
                  decisionMode={bench.deliveryDecisionMode}
                  className="shrink-0"
                />
                <NotificationIndicator notifications={bench.notifications} className="shrink-0" />
                {isSpecbench && <BranchLine branch={bench.branch} className="ml-auto min-w-0" />}
                <div
                  className={`flex items-center gap-2 ${isSpecbench ? "shrink-0" : "ml-auto min-w-0"}`}
                >
                  {bench.stale === true && (
                    <StaleBenchMarker {...staleCause} reason={staleReason} />
                  )}
                  <StatusIndicator
                    tone={statusTone}
                    label={bench.status}
                    pulse={bench.status === "preparing" || bench.status === "clearing"}
                    className="shrink-0"
                    data-testid="bench-card-status"
                  />
                </div>
              </div>
            </div>

            {/* Branch. A Spec Bench card carries it in its head, which leaves its
                delivery summary the room it needs (#1624). */}
            {!isSpecbench && <BranchLine branch={bench.branch} className="mt-2.5 shrink-0" />}

            {/* Assigned issue */}
            {bench.assignedIssue && (
              <div className="flex items-center gap-1.5 text-12 text-text-secondary mt-2.5 shrink-0">
                <span className="font-mono text-accent-text shrink-0">
                  {displayIssueRef(bench.assignedIssue)}
                </span>
                <span className="truncate">{bench.assignedIssue.title}</span>
              </div>
            )}

            {isFromPreviousIntegration && (
              <div className="mt-1.5 shrink-0">
                <span
                  data-testid="previous-integration-badge"
                  className="inline-flex items-center px-1.5 py-0.5 rounded-chip text-11 font-medium bg-accent-muted text-accent-text"
                >
                  Issue from previous integration
                </span>
              </div>
            )}

            {/* Provisioning steps, a Spec Bench's delivery, or Components */}
            <div className="flex-1 min-h-0 overflow-y-auto mt-2.5">
              {showSteps || showTeardownSteps ? (
                <div className="space-y-1.5">
                  {(showSteps ? bench.provisioningSteps : bench.teardownSteps).map((step) => (
                    <div key={step.id} className="flex items-center gap-2">
                      <span className="flex items-center justify-center w-3 shrink-0">
                        {stepIcon[step.status]}
                      </span>
                      <span
                        className={`text-11 ${stepTextColor[step.status]} transition-colors duration-200`}
                      >
                        {step.label}
                      </span>
                    </div>
                  ))}
                </div>
              ) : bench.error ? (
                <p className="text-11 text-danger-text line-clamp-2">{bench.error}</p>
              ) : isSpecbench ? (
                <SpecBenchCardSummary bench={bench} />
              ) : (
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {componentEntries.map(([name, component]) => (
                    <span key={name} className="flex items-center gap-1.5">
                      <ComponentStatusDot status={component.status} label={name} />
                      <span className="text-11 text-text-secondary">{name}</span>
                      {matchedPorts.has(name) && (
                        <span className="text-11 font-mono text-text-secondary">
                          :{matchedPorts.get(name)}
                        </span>
                      )}
                    </span>
                  ))}
                  {orphanPorts.map(([name, port]) => (
                    <span key={name} className="flex items-center gap-1.5">
                      <span className="text-11 text-text-secondary">{name}</span>
                      <span className="text-11 font-mono text-text-secondary">:{port}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {bench.error && (
              <div onClick={(e) => e.stopPropagation()} className="mt-2 shrink-0">
                {/* A stale bench with an error has no "Restart with new config",
                    so its one action carries the reason for the stale marker.
                    Both actions are held and not disabled while they cannot be
                    pressed, because no tooltip opens on a disabled button. */}
                <TooltipTrigger delay={500} isDisabled={bench.stale !== true}>
                  <Button
                    isHeld={cleanupAndRetry.isPending}
                    onPress={() => {
                      if (warnsOfRecordLoss) setRetryConfirmOpen(true);
                      else runCleanupAndRetry();
                    }}
                    className="w-full outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <RotateCcw
                      size={12}
                      className={cleanupAndRetry.isPending ? "animate-spin" : ""}
                    />
                    {cleanupAndRetry.isPending ? "Cleaning up..." : "Cleanup & Retry"}
                  </Button>
                  <Tooltip data-testid="bench-card-cleanup-retry-tooltip">{staleReason}</Tooltip>
                </TooltipTrigger>
              </div>
            )}

            {/* A restart keeps the workspace, so it cannot undo a re-path (HR-FR-014):
                "Clear bench" then carries the reason. */}
            {bench.stale === true && !staleCause.fromRepath && !bench.error && (
              <div onClick={(e) => e.stopPropagation()} className="mt-2 shrink-0">
                <TooltipTrigger delay={500}>
                  <Button
                    isHeld={cannotRestart}
                    onPress={() => {
                      restartWithConfig.mutate(
                        { projectId: bench.projectId, benchId: bench.id },
                        {
                          onError: (err) =>
                            addToast(
                              err instanceof Error && err.message ? err.message : "Restart failed",
                              { duration: 8000 },
                            ),
                        },
                      );
                    }}
                    className="w-full outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <RefreshCw
                      size={12}
                      className={restartWithConfig.isPending ? "animate-spin" : ""}
                    />
                    {restartWithConfig.isPending ? "Restarting..." : RESTART_WITH_CONFIG_LABEL}
                  </Button>
                  <Tooltip data-testid="bench-card-restart-with-config-tooltip">
                    <span className="block">{staleReason}</span>{" "}
                    <span className="block mt-1">{RESTART_WITH_CONFIG_TOOLTIP}</span>
                  </Tooltip>
                </TooltipTrigger>
              </div>
            )}

            {isPrimaryStartCTA && (
              <p className="text-11 text-text-secondary mt-2 shrink-0 truncate">
                Idle · click Start to run components
              </p>
            )}

            {/* Actions */}
            <div
              className="flex items-center gap-0.5 pt-2 mt-auto border-t border-border shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              <IconButton
                isDisabled={isBusy}
                tone={isPrimaryStartCTA ? "primary" : "default"}
                label={isRunning ? "Stop all components" : "Start all components on this bench"}
                onPress={() => {
                  if (isRunning)
                    stopBench.mutate({ projectId: bench.projectId, benchId: bench.id });
                  else startBench.mutate({ projectId: bench.projectId, benchId: bench.id });
                }}
              >
                {isRunning ? <Square size={14} /> : <Play size={14} />}
              </IconButton>
              <ToolButtons projectId={bench.projectId} benchId={bench.id} compact />
              <IconButton
                isDisabled={!canTeardown}
                tone="danger"
                label={isProvisioning ? "Cancel preparing" : "Clear bench"}
                tooltip={
                  staleCause.fromRepath && !isProvisioning ? (
                    <>
                      <span className="block">Clear bench</span>{" "}
                      <span className="block mt-1">{staleReason}</span>
                    </>
                  ) : undefined
                }
                onPress={() => setConfirmOpen(true)}
              >
                {isProvisioning ? <X size={14} /> : <Trash2 size={14} />}
              </IconButton>
            </div>
          </div>
        </div>
      </div>

      <Dialog
        isOpen={confirmOpen}
        onOpenChange={setConfirmOpen}
        isDismissable
        widthClassName="max-w-sm"
        title={isProvisioning ? "Cancel preparing" : "Clear bench"}
      >
        {({ close }) => (
          <>
            <p className="text-13 text-text-body">
              {isProvisioning
                ? "This will cancel preparing and clean up any resources created so far. This action cannot be undone."
                : "This will stop all components, remove Docker volumes (including any database data), remove the workspace, and delete the branch. This action cannot be undone."}
            </p>
            {warnsOfRecordLoss && (
              <p className="text-13 text-danger-text" data-testid="delivery-record-warning">
                {CLEAR_DELIVERY_RECORD_WARNING}
              </p>
            )}
            <div className={DIALOG_ACTIONS_CLASS}>
              <Button onPress={close}>Cancel</Button>
              <Button
                variant="danger"
                onPress={() => {
                  teardown.mutate(
                    { projectId: bench.projectId, benchId: bench.id },
                    {
                      onSuccess: () => registerTeardown(bench.projectId, bench.id, bench.branch),
                      onError: (err) => {
                        if (isDirtyBenchError(err)) setDirtyReasons(err.details.reasons);
                      },
                    },
                  );
                  close();
                }}
              >
                {isProvisioning ? "Cancel preparing" : "Clear bench"}
              </Button>
            </div>
          </>
        )}
      </Dialog>

      <Dialog
        isOpen={retryConfirmOpen}
        onOpenChange={setRetryConfirmOpen}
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
              <Button onPress={close}>Cancel</Button>
              <Button
                variant="danger"
                onPress={() => {
                  runCleanupAndRetry();
                  close();
                }}
              >
                Delete record and retry
              </Button>
            </div>
          </>
        )}
      </Dialog>

      <ClearBenchDirtyDialog
        isOpen={dirtyReasons !== null}
        onClose={() => {
          setDirtyReasons(null);
          setForceError(null);
        }}
        benchId={bench.id}
        reasons={dirtyReasons ?? []}
        isPending={teardown.isPending}
        forceError={forceError}
        onConfirmForce={() => {
          teardown.mutate(
            { projectId: bench.projectId, benchId: bench.id, force: true },
            {
              onSuccess: () => {
                registerTeardown(bench.projectId, bench.id, bench.branch);
                setDirtyReasons(null);
              },
              onError: (err) => {
                if (isDirtyBenchError(err)) {
                  setDirtyReasons(err.details.reasons);
                  setForceError(null);
                } else {
                  setForceError("Clear failed. Please try again.");
                }
              },
            },
          );
        }}
      />
    </>
  );
}

function BranchLine({ branch, className }: { branch: string; className: string }) {
  return (
    <div
      data-testid="bench-card-branch"
      className={`flex items-center gap-1.5 text-12 text-text-secondary ${className}`}
    >
      <GitBranch size={12} className="shrink-0 text-text-secondary" />
      <span className="truncate">{branch}</span>
    </div>
  );
}
