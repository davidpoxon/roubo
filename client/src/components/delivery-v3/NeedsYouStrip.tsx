import { useMemo, type ReactNode } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import {
  APPROVAL_REQUEST,
  RESUME_REQUEST,
  canApprove,
  lastControlOf,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import { selectDecisionCards } from "@roubo/shared/delivery-v3/selectors/decisions";
import { selectHost } from "@roubo/shared/delivery-v3/selectors/host";
import {
  NOTHING_NEEDS_YOU,
  answersSentText,
  firstMergeWithUrl,
  selectNothingNote,
  selectStrip,
  type StripItem,
} from "@roubo/shared/delivery-v3/selectors/strip";
import { MERGE_NOTE } from "@roubo/shared/delivery-v3/selectors/can-merge";
import { AGENT_PARAM_UNDECLARED } from "../../hooks/useHostRelaunch";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import { useSentDecisions } from "../../hooks/useSentDecisions";
import { useViewClock } from "../../hooks/useViewClock";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS, STATUS_DOT_CLASSES } from "../ui/styles";
import ControlState from "./ControlState";
import DecisionQueue from "./DecisionQueue";
import { MergeButton, NoValidPrUrl } from "./MergeOnForge";
import OpenCapPrompt from "./OpenCapPrompt";

// The strip of what needs the operator (DCB-WU-004), under the line "Main
// session" of the v3 Delivery tab: each item with its number, its title, what
// it holds and its action at the right, in order of urgency (see
// selectors/strip.ts for the order and the texts; DESIGN.md Attention item).
// With no item, the strip is one line that says so and what the delivery does
// meanwhile. Like the line "Main session", it counts on from the `now` of the
// view (see useViewClock).
//
// One primary. The first item carries the accent rule, the larger title and
// the one primary button of the strip. Each later item has a small secondary
// button.
//
// The actions:
//
//   permission  opens the terminal of the session, where the operator answers
//   login       opens the terminal of the session, where the operator logs in
//   stopped     the relaunch, with the change of the model beside it
//               (DCB-WU-011, see useHostRelaunch). The error of a relaunch
//               shows under the item.
//   ledger      opens the change view, where the operator reads each change
//               and accepts it (DCB-WU-030, see LedgerChange)
//   paused      the resume (DCB-WU-012, DCB-TC-088)
//   wound_down  the resume, which starts the host session too (DCB-TC-105),
//               with the change of the model beside it. A start that the
//               agent plugin refuses for the kept model hands its error to
//               `onModelRefused`, which opens the model dialog of the tab.
//   cap         one button for each ready layer that can merge (DCB-WU-016,
//               see OpenCapPrompt)
//   merge       the button "Merge WU-002 on GitHub" of the first layer of the
//               item, which opens its pull request in the browser
//               (DCB-WU-029). A URL that fails its check gives no button, and
//               the text that the record gives no valid URL.
//   plan        opens the dialog of the plan that is proposed during the run,
//               where the operator reads and confirms it (DCB-WU-039, see
//               ProposedPlan)
//   decision    the card of one decision under the title, with its options as
//               buttons, and the way to the others (#2196, see DecisionQueue).
//               An answered decision leaves the item at once
//   approval    the final approval (DCB-WU-012, DCB-TC-092): an `approval`
//               with a target of null, only in the phase awaiting_approval.
//               It needs the project and the bench to send the control.
//
// The state of the last resume or approval that the bench sent shows under
// its item, with the error of a refused send. An accept of a ledger or a
// confirmation of a plan that failed shows under its item while its dialog is
// closed (DCB-WU-050).

export default function NeedsYouStrip({
  view,
  countOn = true,
  projectId,
  benchId,
  onOpenLedger,
  onOpenPlan,
  onOpenTerminal,
  onRelaunch,
  onChangeModel,
  onModelRefused,
  isRelaunching = false,
  relaunchError = null,
  ledgerError = null,
  planError = null,
}: {
  view: DeliveryV3View;
  countOn?: boolean;
  // The bench of the view, to send the resume, an answer and the final
  // approval; with none, those items have no action.
  projectId?: string | undefined;
  benchId?: number | undefined;
  // Opens the change view of a changed ledger.
  onOpenLedger?: (() => void) | undefined;
  // Opens the dialog of the proposed plan.
  onOpenPlan?: (() => void) | undefined;
  // Opens the terminal of the session of the bench.
  onOpenTerminal?: (() => void) | undefined;
  // Starts a stopped host again, or opens the dialog of the model first.
  onRelaunch?: (() => void) | undefined;
  onChangeModel?: (() => void) | undefined;
  // Opens the model dialog with the error of the agent plugin, after a resume
  // that the start of the host refused with AGENT_PARAM_UNDECLARED.
  onModelRefused?: ((pluginError: string) => void) | undefined;
  isRelaunching?: boolean;
  // The error of the last relaunch, or null.
  relaunchError?: string | null;
  // The error of the last accept of a ledger and of the last confirmation of a
  // proposed plan, or null. The dialog of each shows its own while it is open.
  ledgerError?: string | null;
  planError?: string | null;
}) {
  const now = useViewClock(view.now, countOn);
  const { sent } = useV3Control(projectId ?? "", benchId ?? 0);
  const answered = useSentDecisions(view, sent);
  const items = useMemo(
    () => selectStrip(view.record, view.session, now, view.forgeOrigin, answered),
    [view.record, view.session, now, view.forgeOrigin, answered],
  );
  const bench = projectId !== undefined && benchId !== undefined ? { projectId, benchId } : null;

  if (items.length === 0) {
    const note = selectNothingNote(view.record, answered);
    return (
      <section
        data-region="needs-you"
        aria-label="Needs you"
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-border bg-bg-surface px-3 py-2 text-13"
      >
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_CLASSES.active}`}
        />
        <p data-testid="needs-you-nothing" className="font-medium text-text-primary">
          {NOTHING_NEEDS_YOU}
        </p>
        {note !== null && (
          <p data-testid="needs-you-nothing-note" className="text-12 text-text-secondary">
            {note}
          </p>
        )}
      </section>
    );
  }

  // The decision item says so itself while it is there.
  const answersSent = items.some((item) => item.kind === "decision")
    ? 0
    : selectDecisionCards(view.record).waiting.filter((card) => answered.has(card.id)).length;
  return (
    <section
      data-region="needs-you"
      aria-label="Needs you"
      className="rounded-control border border-border bg-bg-surface text-13 text-text-body"
    >
      <ol className="flex flex-col">
        {items.map((item, index) => {
          const first = index === 0;
          return (
            <li
              key={item.key}
              data-testid="needs-you-item"
              data-kind={item.kind}
              data-first={first}
              className={`grid min-w-0 grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-3 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto] ${
                first
                  ? "rounded-t-control border-l-2 border-l-accent py-3"
                  : "border-t border-border py-2"
              }`}
            >
              <span aria-hidden="true" className="text-right font-mono text-12 text-text-secondary">
                {index + 1}
              </span>
              <div className="flex min-w-0 flex-col">
                <span
                  data-testid="needs-you-title"
                  className={`break-words text-text-primary ${first ? "text-14 font-semibold" : "font-medium"}`}
                >
                  {item.title}
                </span>
                {item.lines.map((line, index) => (
                  <span
                    // The place of the line is part of its key, so two lines of
                    // the record with the same words stay apart.
                    key={`${index}:${line}`}
                    // The note to merge one layer at a time keeps its own id
                    // (DCB-TC-125).
                    data-testid={line === MERGE_NOTE ? "merge-note" : "needs-you-line"}
                    className="break-words text-12 text-text-secondary"
                  >
                    {line}
                  </span>
                ))}
              </div>
              {item.kind !== "decision" && (
                <div
                  data-testid="needs-you-action"
                  className="col-start-2 flex min-w-0 flex-wrap items-center gap-2 sm:col-start-3 sm:justify-end"
                >
                  <ItemAction
                    item={item}
                    first={first}
                    view={view}
                    bench={bench}
                    onOpenLedger={onOpenLedger}
                    onOpenPlan={onOpenPlan}
                    onOpenTerminal={onOpenTerminal}
                    onRelaunch={onRelaunch}
                    onChangeModel={onChangeModel}
                    onModelRefused={onModelRefused}
                    isRelaunching={isRelaunching}
                  />
                </div>
              )}
              {item.kind === "decision" && bench !== null && (
                <DecisionQueue cards={item.decisions} view={view} primary={first} {...bench} />
              )}
              {item.kind === "ledger" && <ItemError text={ledgerError} />}
              {item.kind === "plan" && <ItemError text={planError} />}
              {item.kind === "stopped" && relaunchError !== null && (
                <ItemRow>
                  <p
                    role="alert"
                    data-testid="needs-you-relaunch-error"
                    className={FIELD_ERROR_CLASS}
                  >
                    {relaunchError}
                  </p>
                </ItemRow>
              )}
            </li>
          );
        })}
      </ol>
      {answersSent > 0 && (
        <p className="border-t border-border px-3 py-2 text-12 text-text-secondary">
          {answersSentText(answersSent)}
        </p>
      )}
    </section>
  );
}

// A row of an item under its text: the state of a control or an error.
function ItemRow({ children }: { children: ReactNode }) {
  return <div className="col-start-2 min-w-0 sm:col-span-2 sm:col-start-2">{children}</div>;
}

// The error of a request whose dialog closed before the answer came.
function ItemError({ text }: { text: string | null }) {
  return text === null ? null : (
    <ItemRow>
      <p role="alert" className={FIELD_ERROR_CLASS}>
        {text}
      </p>
    </ItemRow>
  );
}

interface Bench {
  projectId: string;
  benchId: number;
}

// The action of one item. `first` gives it the one primary button of the
// strip; each later item has a small secondary button.
function ItemAction({
  item,
  first,
  view,
  bench,
  onOpenLedger,
  onOpenPlan,
  onOpenTerminal,
  onRelaunch,
  onChangeModel,
  onModelRefused,
  isRelaunching,
}: {
  item: StripItem;
  first: boolean;
  view: DeliveryV3View;
  bench: Bench | null;
  onOpenLedger: (() => void) | undefined;
  onOpenPlan: (() => void) | undefined;
  onOpenTerminal: (() => void) | undefined;
  onRelaunch: (() => void) | undefined;
  onChangeModel: (() => void) | undefined;
  onModelRefused: ((pluginError: string) => void) | undefined;
  isRelaunching: boolean;
}) {
  const variant = first ? "primary" : "secondary";
  const size = first ? "md" : "sm";
  switch (item.kind) {
    case "permission":
    case "login":
      // A permission request always comes from a session of Roubo. The login can
      // be that of a host outside it, and then there is no terminal to open.
      return onOpenTerminal === undefined ||
        (item.kind === "login" &&
          !selectHost(view.record, view.session, view.now).offersTerminal) ? null : (
        <Button
          variant={variant}
          size={size}
          onPress={onOpenTerminal}
          data-testid="needs-you-open-terminal"
        >
          Open the terminal
        </Button>
      );
    case "stopped":
      return (
        <>
          {onChangeModel !== undefined && (
            <Button size="sm" onPress={onChangeModel} data-testid="needs-you-change-model">
              Change model
            </Button>
          )}
          {onRelaunch !== undefined && (
            <Button
              variant={variant}
              size={size}
              onPress={onRelaunch}
              isHeld={isRelaunching}
              data-testid="needs-you-relaunch"
            >
              Start the host again
            </Button>
          )}
        </>
      );
    case "ledger":
      return onOpenLedger === undefined ? null : (
        <Button
          variant={variant}
          size={size}
          onPress={onOpenLedger}
          data-testid="needs-you-open-ledger"
        >
          Review the change
        </Button>
      );
    case "paused":
    case "wound_down":
      return bench === null ? null : (
        <ResumeAction
          view={view}
          bench={bench}
          woundDown={item.kind === "wound_down"}
          primary={first}
          onChangeModel={onChangeModel}
          onModelRefused={onModelRefused}
        />
      );
    case "cap":
      return item.cap === null ? null : <OpenCapPrompt prompt={item.cap} primary={first} />;
    case "merge": {
      const offer = firstMergeWithUrl(item.merges);
      if (offer === null || offer.url === null) return <NoValidPrUrl />;
      // A layer whose URL fails the check has no button, so the item names it.
      const withoutUrl = item.merges.filter((o) => o.url === null).map((o) => o.unit);
      return (
        <div
          data-testid="needs-you-merge"
          className="flex flex-wrap items-center justify-end gap-2"
        >
          <MergeButton
            unit={offer.unit}
            url={offer.url}
            naming="unit"
            variant={variant}
            size={size}
          />
          {withoutUrl.length > 0 && <NoValidPrUrl units={withoutUrl} />}
        </div>
      );
    }
    case "plan":
      return onOpenPlan === undefined ? null : (
        <Button variant={variant} size={size} onPress={onOpenPlan}>
          Review the new plan
        </Button>
      );
    // The card of the decision has the buttons (see DecisionQueue).
    case "decision":
      return null;
    case "approval":
      return bench === null || !canApprove(view.record) ? null : (
        <ApprovalAction view={view} bench={bench} primary={first} />
      );
  }
}

// The action of the item of the final approval: the approval, and the state of
// the last approval that the bench sent, with the error of a refused send.
function ApprovalAction({
  view,
  bench,
  primary,
}: {
  view: DeliveryV3View;
  bench: Bench;
  primary: boolean;
}) {
  const { send, sending, error, sent } = useV3Control(bench.projectId, bench.benchId);
  const entries = useV3ControlEntries(view, sent);
  const last = lastControlOf(entries, "approval");
  return (
    <>
      <Button
        variant={primary ? "primary" : "secondary"}
        size={primary ? "md" : "sm"}
        isHeld={sending || last?.status === "sent"}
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

// The action of the item of a paused or a wound-down delivery: the resume,
// with the state of the last resume that the bench sent and the error of a
// refused send. A button waits while its last resume is sent, so one press
// writes one control. The resume of a wound-down delivery does not wait: its
// host can stop before it reads the control, and the record then stays
// wound_down with no stopped host to relaunch, so the resume is the only way
// on. The route refuses it while a session of the bench is live.
function ResumeAction({
  view,
  bench,
  woundDown,
  primary,
  onChangeModel,
  onModelRefused,
}: {
  view: DeliveryV3View;
  bench: Bench;
  woundDown: boolean;
  primary: boolean;
  onChangeModel: (() => void) | undefined;
  onModelRefused: ((pluginError: string) => void) | undefined;
}) {
  const { send, sending, error, setError, sent } = useV3Control(bench.projectId, bench.benchId);
  const entries = useV3ControlEntries(view, sent);
  const last = lastControlOf(entries, "resume");
  return (
    <>
      {woundDown && onChangeModel !== undefined && (
        <Button size="sm" onPress={onChangeModel} data-testid="needs-you-change-model">
          Change model
        </Button>
      )}
      <Button
        variant={primary ? "primary" : "secondary"}
        size={primary ? "md" : "sm"}
        isHeld={sending || (!woundDown && last?.status === "sent")}
        onPress={() =>
          void send(RESUME_REQUEST, (code, message) => {
            if (code !== AGENT_PARAM_UNDECLARED || onModelRefused === undefined) return;
            // The dialog shows the error, so the strip does not.
            setError(null);
            onModelRefused(message);
          })
        }
        data-testid="needs-you-resume"
      >
        {woundDown ? "Resume and start the host" : "Resume"}
      </Button>
      {last !== null && last.status !== "applied" && (
        <div className="w-full">
          <ControlState entry={last} testId="needs-you-resume-state" />
        </div>
      )}
      {error !== null && (
        <p
          role="alert"
          data-testid="needs-you-resume-error"
          className={`w-full ${FIELD_ERROR_CLASS}`}
        >
          {error}
        </p>
      )}
    </>
  );
}
