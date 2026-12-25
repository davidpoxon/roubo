import { useContext, useMemo, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { lastControlOf, selectControlEntries } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { PlanConfirmRequest } from "@roubo/shared/delivery-v3/selectors/plan";
import {
  PROPOSAL_MODE_WAITS_TEXT,
  PROPOSAL_TITLE,
  type ProposalModel,
} from "@roubo/shared/delivery-v3/selectors/proposal";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { deliveryViewQueryKey } from "../../hooks/useDeliveryView";
import { usePressHold } from "../../hooks/usePressHold";
import * as api from "../../lib/api";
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
// also goes once the phase changes or the kernel handles a control. The error of
// a failed send stays.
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
  projectId,
  benchId,
  onClose,
}: {
  view: DeliveryV3View;
  // The open proposal of the record of the view.
  proposal: ProposalModel;
  projectId: string;
  benchId: number;
  onClose: () => void;
}) {
  const queryClient = useContext(QueryClientContext);
  const { record } = view;
  const { hash } = proposal;
  const recordState = `${record.phase} ${record.controls.handled_seq}`;
  const planText = [proposal.title, proposal.text, proposal.reason].join("\n");
  const [seenText, setSeenText] = useState(planText);
  const changed = planText !== seenText;
  const [own, setOwn] = useState<Array<{ seq: number; request: PlanConfirmRequest }>>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{
    hash: string;
    // For a refusal of the bench, the state of the record then, else null.
    recordState: string | null;
    message: string;
  } | null>(null);
  const { held, hold } = usePressHold();

  const entries = useMemo(
    () =>
      selectControlEntries(record, {
        controls: view.controls,
        history: view.history,
        own: own.map(({ seq, request }) => ({
          seq,
          request: { kind: "plan.confirm", target: null, data: { ...request } },
        })),
      }),
    [record, view.controls, view.history, own],
  );
  const state = lastControlOf(
    entries.filter((entry) => entry.data.plan_hash === hash),
    "plan.confirm",
    proposal.since,
  );
  const modeWaits = lastControlOf(entries, "mode.switch")?.status === "sent";
  const waits = held || sending || modeWaits || state?.status === "sent";

  async function confirm(shown: string): Promise<void> {
    if (waits) return;
    setSending(true);
    setError(null);
    const request: PlanConfirmRequest = {
      plan_hash: shown,
      overrides: [],
      soft_budget_usd: record.cost.soft_budget_usd,
      mode: record.mode,
    };
    try {
      const sent = await api.confirmDeliveryV3Plan(projectId, benchId, request);
      setOwn((current) => [...current, { seq: sent.control_seq, request }]);
    } catch (err) {
      setError({
        hash: shown,
        recordState: err instanceof api.ApiError && err.status === 409 ? recordState : null,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSending(false);
      void queryClient?.invalidateQueries({ queryKey: deliveryViewQueryKey(projectId, benchId) });
    }
  }

  return (
    <Dialog
      isOpen
      isDismissable={!held}
      onOpenChange={(open) => {
        if (!open) onClose();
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
        {error !== null &&
          error.hash === hash &&
          (error.recordState === null || error.recordState === recordState) &&
          !modeWaits && (
            <p role="alert" className={FIELD_ERROR_CLASS}>
              {error.message}
            </p>
          )}
      </div>
      <div className={DIALOG_ACTIONS_CLASS}>
        <Button onPress={onClose}>{proposal.canConfirm ? "Not now" : "Close"}</Button>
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
              onPress={() => void confirm(hash)}
            >
              {sending && <Spinner />}
              Confirm plan {proposal.shortHash}
            </Button>
          ))}
      </div>
    </Dialog>
  );
}
