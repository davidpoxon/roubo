import { useMemo } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import {
  selectLedgerChange,
  type LedgerAcceptRequest,
  type LedgerChangeModel,
} from "@roubo/shared/delivery-v3/selectors/ledger";
import {
  lastControlOf,
  selectControlEntries,
  type V3ControlEntry,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import type { DialogControl } from "../../hooks/useDialogControl";
import { stampAriaModal } from "../../lib/aria-modal";
import Spinner from "../Spinner";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import { DIALOG_FRAME_CLASS, DIALOG_OVERLAY_CLASS } from "../ui/Dialog";
import { FIELD_ERROR_CLASS, WAITING_PRIMARY_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The change view of a changed ledger (DCB-WU-030), a dialog over the v3
// Delivery tab. The item of the strip for `ledger.pending` opens it, and it is
// the screen of the `ledger-changed` and the `ledger-error` fixtures (see
// ScreenFixtureBench).
//
// It shows each changed field with its value before and its value after, and
// offers the accept of the change with the digest that it shows: POST
// .../delivery/v3/ledger-accept sends that digest, and the server writes one
// `ledger.accept` for the kernel (DCB-TC-129). "Not now" closes the dialog and
// sends nothing: the change stays, and so does the item of the strip. A
// change with an `error` has its own title, shows the error and offers no
// accept, so its one button is "Close": nothing starts or moves until the
// file is corrected or restored (DCB-TC-131). It keeps the rows of the change,
// which say what to correct (DCB-FR-070).
//
// Each value is the JSON text of the value, in a text node: markup in it
// shows as its characters, a terminal escape shows as its escape, and nothing
// in it runs (DCB-TC-096, see selectors/ledger.ts).
//
// The state of the last accept of the change shows under the rows: sent until
// the kernel reads it, then applied or refused. Until then the accept is
// `aria-disabled` and sends nothing, because a disabled button can lose the
// focus, and Escape then does not close the dialog. Once the kernel applies
// it, the record has no change and the tab closes the dialog.
//
// The tab holds the request and its error, because the dialog can close before
// the answer comes: on Escape, or when another change takes the place of this
// one (DCB-WU-050). The strip shows the error while the dialog is closed. An
// error about another digest does not show here, and goes once the dialog
// closes.

// A column head, as the prototype has it: small, in the secondary tone, as
// written.
const HEAD = "text-11 font-medium text-text-secondary";
const VALUE_CLASS = "whitespace-pre-wrap break-all font-mono text-12";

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
  const waits = isSending || state?.status === "sent";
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
              {change.error === null
                ? "The ledger changed outside the kernel"
                : "The changed ledger has an error"}
            </Heading>
            <p data-testid="ledger-seen" className="mt-1 font-mono text-12 text-text-secondary">
              digest <span data-testid="ledger-digest">{change.digest}</span>, seen at{" "}
              <time dateTime={change.since}>{change.seenAt}</time>
            </p>
          </div>
          <div className="max-h-[60vh] space-y-4 overflow-auto px-5 py-4 text-13 text-text-body">
            {change.error !== null && (
              <Callout
                role="alert"
                title="The kernel cannot accept this ledger"
                data-testid="ledger-error"
              >
                <p className="whitespace-pre-wrap break-words font-mono text-12">{change.error}</p>
              </Callout>
            )}
            {change.rows.length > 0 && (
              <div className="overflow-x-auto rounded-control border border-border">
                <table data-testid="ledger-changes" className="w-full table-fixed text-left">
                  <thead>
                    <tr>
                      <th scope="col" className={`w-2/5 px-3 py-2 ${HEAD}`}>
                        Field
                      </th>
                      <th scope="col" className={`px-3 py-2 ${HEAD}`}>
                        Before
                      </th>
                      <th scope="col" className={`px-3 py-2 ${HEAD}`}>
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
                          className={`px-3 py-2 font-normal text-text-primary ${VALUE_CLASS}`}
                        >
                          {row.path}
                        </th>
                        <td
                          data-testid="ledger-before"
                          className={`px-3 py-2 text-text-secondary ${VALUE_CLASS}`}
                        >
                          {row.before}
                        </td>
                        <td
                          data-testid="ledger-after"
                          className={`px-3 py-2 text-text-primary ${VALUE_CLASS}`}
                        >
                          {row.after}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {change.notes.map((note) => (
              <p
                key={note}
                data-testid="ledger-note"
                className={change.error === null ? "text-12 text-text-secondary" : undefined}
              >
                {note}
              </p>
            ))}
            {state !== null && <ControlState entry={state} testId="ledger-accept-state" />}
            {error !== null && (
              <p role="alert" data-testid="ledger-accept-error" className={FIELD_ERROR_CLASS}>
                {error}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            <Button variant={change.error === null ? "secondary" : "primary"} onPress={onClose}>
              {change.canAccept ? "Not now" : "Close"}
            </Button>
            {change.canAccept && (
              <Button
                variant="primary"
                data-testid="ledger-accept"
                data-digest={change.digest}
                aria-disabled={waits || undefined}
                className={WAITING_PRIMARY_CLASS}
                onPress={() => {
                  if (!waits) onAccept(change.digest);
                }}
              >
                {isSending && <Spinner />}
                Accept ledger {change.digest}
              </Button>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * The dialog of the changed ledger of the view, which sends the accept through
 * the tab. With no change in the record, it shows nothing.
 */
export default function LedgerChange({
  view,
  accept,
  onClose,
}: {
  view: DeliveryV3View;
  // The accept that the tab sends, with its error.
  accept: DialogControl<LedgerAcceptRequest>;
  onClose: () => void;
}) {
  const { sent } = accept;
  const change = selectLedgerChange(view.record, view.now);
  const digest = change?.digest ?? null;
  const since = change?.since ?? null;

  // The last accept of the change that the dialog shows, from the view and
  // from the accepts that this page sent.
  const state = useMemo(() => {
    const entries = selectControlEntries(view.record, {
      controls: view.controls,
      history: view.history,
      own: sent.map(({ seq, request }) => ({
        seq,
        request: { kind: "ledger.accept", target: null, data: { ...request } },
      })),
    }).filter((entry) => entry.kind !== "ledger.accept" || entry.data.digest === digest);
    return lastControlOf(entries, "ledger.accept", since);
  }, [view.record, view.controls, view.history, sent, digest, since]);

  if (change === null) return null;

  // The error of the last accept, when it is about the change that shows.
  const error = accept.error?.request.digest === digest ? accept.error.message : null;

  return (
    <LedgerChangeDialog
      change={change}
      state={state}
      isSending={accept.sending}
      error={error}
      onAccept={(shown) => void accept.send({ digest: shown })}
      onClose={() => {
        if (error === null) accept.clearError();
        onClose();
      }}
    />
  );
}
