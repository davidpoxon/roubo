import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { megabytes, type Release } from "../../hooks/useUpdatesState";
import { stampAriaModal } from "../../lib/aria-modal";
import Button from "../ui/Button";
import {
  DIALOG_ACTIONS_CLASS,
  DIALOG_FRAME_CLASS,
  DIALOG_OVERLAY_CLASS,
  DIALOG_TITLE_CLASS,
} from "../ui/Dialog";

/** A loss as a sentence of its own, such as `The order of the pinned projects.` */
const asSentence = (loss: string) => `${loss.charAt(0).toUpperCase()}${loss.slice(1)}.`;

/**
 * The confirm of a return. It names again each thing that the return loses, and what no
 * return changes (PU-FR-026). The download starts after it, and no restart.
 */
export default function ReturnConfirm({
  release: { version, size, losses },
  onClose,
  onReturn,
}: {
  release: Pick<Release, "version" | "size" | "losses">;
  onClose: () => void;
  onReturn: () => void;
}) {
  const hasLosses = losses.length > 0;
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_OVERLAY_CLASS}
    >
      <Modal className="animate-rise-in mx-4 w-full max-w-[480px]">
        <Dialog
          ref={stampAriaModal}
          data-region="dialog"
          className={`${DIALOG_FRAME_CLASS} flex max-h-[90vh] flex-col gap-3 overflow-y-auto p-5 text-13 text-text-body`}
        >
          <Heading slot="title" className={`${DIALOG_TITLE_CLASS} [overflow-wrap:anywhere]`}>
            Return to {version}?
          </Heading>
          <p>
            Roubo downloads <span className="break-all font-mono text-text-primary">{version}</span>{" "}
            first{size !== null && ` (${megabytes(size)})`}.{" "}
            {hasLosses ? "This return loses:" : "Nothing is lost."}
          </p>
          {hasLosses && (
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {losses.map((loss) => (
                <li key={loss}>{asSentence(loss)}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-1 text-12 text-text-secondary">
            <p>
              A return changes only the state of Roubo. It changes no repository, no plugin and no
              secret.
            </p>
            <p>An open terminal session may not come back.</p>
            <p>Nothing restarts until you select Apply now or quit.</p>
          </div>
          <div className={`${DIALOG_ACTIONS_CLASS} mt-2`}>
            <Button autoFocus onPress={onClose}>
              Cancel
            </Button>
            <Button
              variant={hasLosses ? "danger" : "primary"}
              onPress={() => {
                onClose();
                onReturn();
              }}
            >
              {hasLosses ? "Return and lose these" : `Return to ${version}`}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
