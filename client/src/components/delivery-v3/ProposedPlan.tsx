import { useMemo, useState } from "react";
import { lastControlOf, selectControlEntries } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { PlanConfirmRequest } from "@roubo/shared/delivery-v3/selectors/plan";
import {
  PROPOSAL_MODE_WAITS_TEXT,
  PROPOSAL_TITLE,
  type ProposalModel,
} from "@roubo/shared/delivery-v3/selectors/proposal";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import type { DialogControl } from "../../hooks/useDialogControl";
import { usePressHold } from "../../hooks/usePressHold";
import Spinner from "../Spinner";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import Dialog, { DIALOG_ACTIONS_CLASS } from "../ui/Dialog";
import { FIELD_ERROR_CLASS, WAITING_PRIMARY_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The dialog of a plan that a change of the spec proposes during a run
// (DCB-WU-039), over the v3 Delivery tab. The item of the strip opens it.
//
// It shows the texts of the proposal and its hash, says that the confirmed
// plan runs on, and offers "Confirm plan" with the start of the hash. The
// confirmation sends the hash that the dialog shows, no override, and the soft
// budget and the mode of the record, so it changes the plan only. "Not now"
// closes the dialog and sends nothing. A plan whose hash the bench cannot read,
// and a phase that takes no confirmation, have no "Confirm plan", and the
// dialog says why (see selectors/proposal.ts).
//
// When the record gets another plan while the dialog is open, such as after a
// 409 PLAN_CHANGED, the dialog shows the new text and says that it changed. It
// then has "Use the new plan" in place of "Confirm plan", as the first
// confirmation does (see PlanConfirmation): a press that was meant for the
// earlier plan confirms nothing. The two are one button element, which keeps
// the focus, and "Confirm plan" is held for a moment after the press, so a
// double click does not confirm the new plan (see usePressHold). The dialog can
// get smaller at that press, so for that moment a click beside it does not close
// it.
//
// An error goes with the hash that it was about. A refusal of the bench (409) is
// about the record too, such as its phase or a waiting change of the mode, so it
// also goes from the open dialog once the phase changes or the kernel handles a
// control. The error of a failed send stays.
//
// The tab holds the request and its error (`confirmation`), because the
// operator can close the dialog before the answer comes (DCB-WU-050). The strip
// shows the error while the dialog is closed, also a refusal that the dialog
// hid: the record can change before the answer comes, and the confirmation did
// fail. A dialog that closes drops an error about another plan, because the
// operator has read the plan that waits now.
//
// A change of the mode that the kernel has not read yet holds the
// confirmation: the record still has the old mode, and the confirmation would
// set it back. The server refuses it too, for a view that does not have the
// change yet.
//
// While it waits, "Confirm plan" is `aria-disabled` and not disabled: it ignores
// a press and keeps the focus. A browser takes the focus from a button that
// becomes disabled, and it can then leave the dialog, so Escape does nothing.

export default function ProposedPlan({
  view,
  proposal,
  confirmation,
  onClose,
}: {
  view: DeliveryV3View;
  // The open proposal of the record of the view.
  proposal: ProposalModel;
  // The confirmation that the tab sends, with its error.
  confirmation: DialogControl<PlanConfirmRequest>;
  onClose: () => void;
}) {
  const { record } = view;
  const { hash } = proposal;
  const recordState = `${record.phase} ${record.controls.handled_seq}`;
  const planText = [proposal.title, proposal.text, proposal.reason].join("\n");
  const [seenText, setSeenText] = useState(planText);
  const changed = planText !== seenText;
  const { sent, sending, error } = confirmation;
  const errorOfPlan = error?.request.plan_hash === hash ? error : null;
  const errorHolds =
    errorOfPlan !== null &&
    (errorOfPlan.recordState === null || errorOfPlan.recordState === recordState);
  const { held, hold } = usePressHold();

  const entries = useMemo(
    () =>
      selectControlEntries(record, {
        controls: view.controls,
        history: view.history,
        own: sent.map(({ seq, request }) => ({
          seq,
          request: { kind: "plan.confirm", target: null, data: { ...request } },
        })),
      }),
    [record, view.controls, view.history, sent],
  );
  const state = lastControlOf(
    entries.filter((entry) => entry.data.plan_hash === hash),
    "plan.confirm",
    proposal.since,
  );
  const modeWaits = lastControlOf(entries, "mode.switch")?.status === "sent";
  const waits = held || sending || modeWaits || state?.status === "sent";

  function confirm(shown: string): void {
    if (waits) return;
    void confirmation.send(
      {
        plan_hash: shown,
        overrides: [],
        soft_budget_usd: record.cost.soft_budget_usd,
        mode: record.mode,
      },
      recordState,
    );
  }

  function close(): void {
    if (errorOfPlan === null) confirmation.clearError();
    onClose();
  }

  return (
    <Dialog
      isOpen
      isDismissable={!held}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={PROPOSAL_TITLE}
      widthClassName="max-w-2xl"
    >
      <div className="flex max-h-[60vh] flex-col gap-3 overflow-auto text-13 text-text-body">
        {changed && (
          <Callout role="alert" title="The plan changed while you read it">
            <p>This is the text of the new plan. Read it before you confirm.</p>
          </Callout>
        )}
        {[proposal.title, proposal.text, proposal.reason].map(
          (text, index) =>
            text !== null && (
              <p
                key={index}
                className={`whitespace-pre-wrap break-words ${index === 0 ? "text-text-primary" : ""}`}
              >
                {text}
              </p>
            ),
        )}
        {hash !== null && (
          <p className="break-all font-mono text-12 text-text-secondary">plan {hash}</p>
        )}
        {proposal.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {proposal.canConfirm && modeWaits && <p role="status">{PROPOSAL_MODE_WAITS_TEXT}</p>}
        {state !== null && <ControlState entry={state} testId="proposed-plan-state" />}
        {errorHolds && !modeWaits && (
          <p role="alert" className={FIELD_ERROR_CLASS}>
            {errorOfPlan.message}
          </p>
        )}
      </div>
      <div className={DIALOG_ACTIONS_CLASS}>
        <Button onPress={close}>{proposal.canConfirm ? "Not now" : "Close"}</Button>
        {proposal.canConfirm &&
          hash !== null &&
          (changed ? (
            <Button
              variant="primary"
              onPress={() => {
                setSeenText(planText);
                hold();
              }}
            >
              Use the new plan
            </Button>
          ) : (
            <Button
              variant="primary"
              aria-disabled={waits || undefined}
              className={WAITING_PRIMARY_CLASS}
              onPress={() => confirm(hash)}
            >
              {sending && <Spinner />}
              Confirm plan {proposal.shortHash}
            </Button>
          ))}
      </div>
    </Dialog>
  );
}
