import { useContext, useMemo, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import {
  selectLedgerChange,
  type LedgerChangeModel,
} from "@roubo/shared/delivery-v3/selectors/ledger";
import {
  lastControlOf,
  selectControlEntries,
  type V3ControlEntry,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { deliveryViewQueryKey } from "../../hooks/useDeliveryView";
import { stampAriaModal } from "../../lib/aria-modal";
import * as api from "../../lib/api";
import Spinner from "../Spinner";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import { DIALOG_FRAME_CLASS, DIALOG_OVERLAY_CLASS } from "../ui/Dialog";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The change view of a changed ledger (DCB-WU-030), a dialog over the v3
// Delivery tab. The item of the strip for `ledger.pending` opens it, and it is
// the screen of the `ledger-changed` and the `ledger-error` fixtures (see
// ScreenFixtureBench).
//
// It shows each changed path with its value before and its value after, and
// offers the accept of the change with the digest that it shows: POST
// .../delivery/v3/ledger-accept sends that digest, and the server writes one
// `ledger.accept` for the kernel (DCB-TC-129). A change with an `error`
// shows the error and offers no accept: nothing starts or moves until the
// file is corrected or restored (DCB-TC-131).
//
// Each value is the JSON text of the value, in a text node: markup in it
// shows as its characters, a terminal escape shows as its escape, and nothing
// in it runs (DCB-TC-096, see selectors/ledger.ts).
//
// The state of the last accept of the change shows under the rows: sent until
// the kernel reads it, then applied or refused. Once the kernel applies it,
// the record has no change and the tab closes the dialog.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const VALUE_CLASS = "whitespace-pre-wrap break-all font-mono text-12";

function changesText(count: number): string {
  return count === 1 ? "1 change" : `${count} changes`;
}

/** The dialog of a changed ledger, with the accept as its caller sends it. */
export function LedgerChangeDialog({
  change,
  state,
  isSending,
  error,
  onAccept,
  onClose,
}: {
  change: LedgerChangeModel;
  // The last accept of this change that the bench sent, or null.
  state: V3ControlEntry | null;
  isSending: boolean;
  // The refusal of the last send, or null.
  error: string | null;
  onAccept: (digest: string) => void;
  onClose: () => void;
}) {
  const waiting = state?.status === "sent";
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_OVERLAY_CLASS}
    >
      <Modal className="animate-rise-in mx-4 w-full max-w-2xl">
        <Dialog
          ref={stampAriaModal}
          data-region="dialog"
          data-testid="ledger-change"
          className={DIALOG_FRAME_CLASS}
        >
          <div className="border-b border-border px-5 py-4">
            <Heading slot="title" className="text-16 font-semibold text-text-primary">
              The ledger changed outside the kernel
            </Heading>
            <p className="mt-1 text-12 text-text-secondary">
              Digest{" "}
              <code data-testid="ledger-digest" className="font-mono text-text-primary">
                {change.digest}
              </code>{" "}
              · {changesText(change.rows.length)} ·{" "}
              <time dateTime={change.since}>{change.age}</time>
            </p>
          </div>
          <div className="max-h-[60vh] space-y-4 overflow-auto px-5 py-4 text-13 text-text-body">
            {change.error !== null && (
              <Callout
                role="alert"
                title="The kernel cannot read the changed ledger"
                data-testid="ledger-error"
              >
                <p className="whitespace-pre-wrap break-words">{change.error}</p>
              </Callout>
            )}
            {change.rows.length > 0 && (
              <table data-testid="ledger-changes" className="w-full table-fixed text-left">
                <thead>
                  <tr>
                    <th scope="col" className={`w-2/5 pb-2 pr-3 ${EYEBROW}`}>
                      Path
                    </th>
                    <th scope="col" className={`pb-2 pr-3 ${EYEBROW}`}>
                      Before
                    </th>
                    <th scope="col" className={`pb-2 ${EYEBROW}`}>
                      After
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {change.rows.map((row, index) => (
                    <tr
                      key={`${row.path}-${index}`}
                      data-testid="ledger-change-row"
                      data-path={row.path}
                      className="border-t border-border align-top"
                    >
                      <th
                        scope="row"
                        className={`py-2 pr-3 font-normal text-text-primary ${VALUE_CLASS}`}
                      >
                        {row.path}
                      </th>
                      <td
                        data-testid="ledger-before"
                        className={`py-2 pr-3 text-text-secondary ${VALUE_CLASS}`}
                      >
                        {row.before}
                      </td>
                      <td
                        data-testid="ledger-after"
                        className={`py-2 text-text-primary ${VALUE_CLASS}`}
                      >
                        {row.after}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p data-testid="ledger-note" className="text-12 text-text-secondary">
              {change.note}
            </p>
            {state !== null && <ControlState entry={state} testId="ledger-accept-state" />}
            {error !== null && (
              <p role="alert" data-testid="ledger-accept-error" className={FIELD_ERROR_CLASS}>
                {error}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            <Button onPress={onClose}>Close</Button>
            {change.canAccept && (
              <Button
                variant="primary"
                data-testid="ledger-accept"
                data-digest={change.digest}
                isDisabled={isSending || waiting}
                onPress={() => onAccept(change.digest)}
              >
                {isSending && <Spinner />}
                Accept change {change.digest}
              </Button>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * The dialog of the changed ledger of the view, which sends the accept for the
 * bench. With no change in the record, it shows nothing.
 */
export default function LedgerChange({
  view,
  projectId,
  benchId,
  onClose,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  onClose: () => void;
}) {
  const queryClient = useContext(QueryClientContext);
  const [own, setOwn] = useState<Array<{ seq: number; digest: string }>>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = selectLedgerChange(view.record, view.now);
  const digest = change?.digest ?? null;

  // The last accept of the change that the dialog shows, from the view and
  // from the accepts that this dialog sent.
  const state = useMemo(() => {
    const entries = selectControlEntries(view.record, {
      controls: view.controls,
      history: view.history,
      own: own.map((sent) => ({
        seq: sent.seq,
        request: { kind: "ledger.accept", target: null, data: { digest: sent.digest } },
      })),
    }).filter((entry) => entry.kind !== "ledger.accept" || entry.data.digest === digest);
    return lastControlOf(entries, "ledger.accept");
  }, [view.record, view.controls, view.history, own, digest]);

  if (change === null) return null;

  async function accept(shown: string): Promise<void> {
    setSending(true);
    setError(null);
    try {
      const sent = await api.acceptDeliveryV3Ledger(projectId, benchId, { digest: shown });
      setOwn((current) => [...current, { seq: sent.control_seq, digest: shown }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
      void queryClient?.invalidateQueries({ queryKey: deliveryViewQueryKey(projectId, benchId) });
    }
  }

  return (
    <LedgerChangeDialog
      change={change}
      state={state}
      isSending={sending}
      error={error}
      onAccept={(shown) => void accept(shown)}
      onClose={onClose}
    />
  );
}
