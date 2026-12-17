import { useMemo } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import {
  APPROVAL_REQUEST,
  canApprove,
  lastControlOf,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import {
  NOTHING_NEEDS_YOU,
  selectStrip,
  type StripKind,
} from "@roubo/shared/delivery-v3/selectors/strip";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import { useViewClock } from "../../hooks/useViewClock";
import Button from "../ui/Button";
import StatusIndicator from "../ui/StatusIndicator";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import ControlState from "./ControlState";
import { MergeAction, MergeNote } from "./MergeOnForge";
import OpenCapPrompt from "./OpenCapPrompt";
import type { StatusTone } from "../ui/styles";

// The strip of what needs the operator (DCB-WU-004), under the line "Main
// session" of the v3 Delivery tab: each item in order of urgency, with a label
// that names its kind in text (see selectors/strip.ts for the order). With no
// item, the strip says that nothing needs the operator. Like the line "Main
// session", it counts on from the `now` of the view (see useViewClock).
//
// The action of a decision item opens the card of its decision (DCB-WU-010).
// The action of the item of a changed ledger opens the change view, where the
// operator reads each change and accepts it (DCB-WU-030, see LedgerChange).
//
// The item of a stopped host has the relaunch, the one primary button of the
// strip, with the change of the model beside it (DCB-WU-011, see
// useHostRelaunch). The error of a relaunch shows under it.
//
// The item of the open cap names each ready layer, from the lowest layer up,
// with its button "Merge on GitHub" (DCB-WU-016, see OpenCapPrompt). A layer
// that it names has no merge item of its own (see selectors/strip.ts).
//
// The item of a layer that can merge has the button "Merge on GitHub", which
// opens the pull request of the layer in the browser, with the note to merge
// one layer at a time in full (DCB-WU-029). The first button "Merge on
// GitHub" of the strip, in the item of the open cap or of a merge, is the
// primary button of the strip when no stopped host and no final approval
// shows, so the strip keeps one primary button. A URL that fails its
// check gives no button, and the text that the record gives no valid URL.
//
// The item of the final approval has the approval, the one primary button of
// the strip (DCB-WU-012, DCB-TC-092): an `approval` with a target of null. It
// shows only in the phase awaiting_approval, and the state of the approval
// shows under it. It needs the project and the bench to send the control.

const KIND_TONE: Record<StripKind, StatusTone> = {
  permission: "error",
  stopped: "error",
  ledger: "error",
  cap: "active",
  merge: "active",
  decision: "preparing",
  approval: "preparing",
};

export default function NeedsYouStrip({
  view,
  countOn = true,
  projectId,
  benchId,
  onOpenDecision,
  onOpenLedger,
  onOpenLayer,
  onRelaunch,
  onChangeModel,
  isRelaunching = false,
  relaunchError = null,
}: {
  view: DeliveryV3View;
  countOn?: boolean;
  // The bench of the view, to send the final approval; with none, the item of
  // the final approval has no action.
  projectId?: string | undefined;
  benchId?: number | undefined;
  // Opens the card of a decision.
  onOpenDecision?: ((decision: string) => void) | undefined;
  // Opens the change view of a changed ledger.
  onOpenLedger?: (() => void) | undefined;
  // Opens a layer that the prompt at the open cap names, as the board does.
  onOpenLayer?: ((unit: string) => void) | undefined;
  // Starts a stopped host again, or opens the dialog of the model first.
  onRelaunch?: (() => void) | undefined;
  onChangeModel?: (() => void) | undefined;
  isRelaunching?: boolean;
  // The error of the last relaunch, or null.
  relaunchError?: string | null;
}) {
  const now = useViewClock(view.now, countOn);
  const items = useMemo(
    () => selectStrip(view.record, view.session, now, view.forgeOrigin),
    [view.record, view.session, now, view.forgeOrigin],
  );
  // The first button "Merge on GitHub" has the primary button, unless a
  // relaunch or the final approval has it.
  const otherPrimary = items.some((item) => item.kind === "stopped" || item.kind === "approval");
  const primaryMerge = otherPrimary ? null : firstMergeUnit(items);
  return (
    <section
      data-region="needs-you"
      aria-label="Needs you"
      className="rounded-control border border-border bg-bg-surface px-3 py-2 text-13 text-text-body"
    >
      {items.length === 0 ? (
        <p data-testid="needs-you-nothing">{NOTHING_NEEDS_YOU}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {items.map((item) => (
            <li
              key={item.key}
              data-testid="needs-you-item"
              data-kind={item.kind}
              className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5"
            >
              <StatusIndicator
                tone={KIND_TONE[item.kind]}
                label={item.label}
                pulse={false}
                className="w-36 shrink-0"
              />
              {/* The text of a merge item names the PR, and its button opens it. */}
              <span className="min-w-0 flex-1 break-words">{item.text}</span>
              {item.age !== null && item.since !== null && (
                <time dateTime={item.since} className="shrink-0 text-12 text-text-secondary">
                  {item.age}
                </time>
              )}
              {item.merge !== null && (
                <div
                  data-testid="needs-you-merge"
                  className="flex w-full flex-col items-start gap-1"
                >
                  <MergeNote />
                  <MergeAction
                    offer={item.merge}
                    variant={item.merge.unit === primaryMerge ? "primary" : "secondary"}
                  />
                </div>
              )}
              {item.cap !== null && (
                <OpenCapPrompt
                  prompt={item.cap}
                  primaryUnit={primaryMerge}
                  onOpenLayer={onOpenLayer}
                />
              )}
              {item.decision !== null && onOpenDecision !== undefined && (
                <DecisionAction decision={item.decision} onOpen={onOpenDecision} />
              )}
              {item.kind === "ledger" && onOpenLedger !== undefined && (
                <Button
                  className="shrink-0"
                  aria-label="Open the change of the ledger"
                  data-testid="needs-you-open-ledger"
                  onPress={onOpenLedger}
                >
                  Open
                </Button>
              )}
              {item.kind === "approval" &&
                projectId !== undefined &&
                benchId !== undefined &&
                canApprove(view.record) && (
                  <ApprovalAction
                    view={view}
                    projectId={projectId}
                    benchId={benchId}
                    primary={
                      onRelaunch === undefined || !items.some((other) => other.kind === "stopped")
                    }
                  />
                )}
              {item.kind === "stopped" && (
                <RelaunchActions
                  onRelaunch={onRelaunch}
                  onChangeModel={onChangeModel}
                  isRelaunching={isRelaunching}
                  relaunchError={relaunchError}
                />
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// The unit of the first button "Merge on GitHub" of the strip, or null: the
// first layer of the open cap or the first merge item with a valid URL.
function firstMergeUnit(items: ReturnType<typeof selectStrip>): string | null {
  for (const item of items) {
    for (const layer of item.cap?.layers ?? []) {
      if (layer.merge?.url != null) return layer.unit;
    }
    if (item.merge?.url != null) return item.merge.unit;
  }
  return null;
}

// The action of a decision item: it opens the card of the decision, where the
// operator answers it. It is a secondary button, so the card on the
// `decisions` screen keeps the primary action of the answer.
function DecisionAction({
  decision,
  onOpen,
}: {
  decision: string;
  onOpen: (decision: string) => void;
}) {
  return (
    <Button
      className="shrink-0"
      aria-label={`Open decision ${decision}`}
      data-testid="needs-you-open-decision"
      onPress={() => onOpen(decision)}
    >
      Open
    </Button>
  );
}

// The action of the item of the final approval: the approval, and the state of
// the last approval that the bench sent, with the error of a refused send. The
// approval is the primary button of the strip unless a stopped host with its
// relaunch shows too: the relaunch then keeps the one primary, since a stopped
// host reads no control.
function ApprovalAction({
  view,
  projectId,
  benchId,
  primary,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  primary: boolean;
}) {
  const { send, sending, error, sent } = useV3Control(projectId, benchId);
  const entries = useV3ControlEntries(view, sent);
  const last = lastControlOf(entries, "approval");
  return (
    <>
      <Button
        className="shrink-0"
        variant={primary ? "primary" : "secondary"}
        isDisabled={sending || last?.status === "sent"}
        onPress={() => void send(APPROVAL_REQUEST)}
        data-testid="needs-you-approve"
      >
        Give the final approval
      </Button>
      {last !== null && (
        <div className="w-full">
          <ControlState entry={last} testId="needs-you-approval-state" />
        </div>
      )}
      {error !== null && (
        <p role="alert" className={`w-full ${FIELD_ERROR_CLASS}`}>
          {error}
        </p>
      )}
    </>
  );
}

// The actions of the item of a stopped host: the change of the model and the
// relaunch, the one primary button of the strip, with the error of the last
// relaunch on its own line.
function RelaunchActions({
  onRelaunch,
  onChangeModel,
  isRelaunching,
  relaunchError,
}: {
  onRelaunch: (() => void) | undefined;
  onChangeModel: (() => void) | undefined;
  isRelaunching: boolean;
  relaunchError: string | null;
}) {
  return (
    <>
      {onChangeModel !== undefined && (
        <Button className="shrink-0" onPress={onChangeModel} data-testid="needs-you-change-model">
          Change model
        </Button>
      )}
      {onRelaunch !== undefined && (
        <Button
          className="shrink-0"
          variant="primary"
          onPress={onRelaunch}
          isDisabled={isRelaunching}
          data-testid="needs-you-relaunch"
        >
          Start the host again
        </Button>
      )}
      {relaunchError !== null && (
        <p role="alert" className="w-full text-12 text-danger-text">
          {relaunchError}
        </p>
      )}
    </>
  );
}
