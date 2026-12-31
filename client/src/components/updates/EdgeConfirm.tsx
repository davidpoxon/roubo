import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { stampAriaModal } from "../../lib/aria-modal";
import Button from "../ui/Button";
import {
  DIALOG_ACTIONS_CLASS,
  DIALOG_FRAME_CLASS,
  DIALOG_OVERLAY_CLASS,
  DIALOG_TITLE_CLASS,
} from "../ui/Dialog";

/** Says what the edge release channel is, before the switch to it applies (PU-FR-019). */
export default function EdgeConfirm({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: () => void;
}) {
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
          className={`${DIALOG_FRAME_CLASS} flex flex-col gap-3 p-5 text-13 text-text-body`}
        >
          <Heading slot="title" className={DIALOG_TITLE_CLASS}>
            Switch to the edge release channel?
          </Heading>
          <p>
            On the edge release channel you get each draft build before it becomes a stable release.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>A draft build is signed, the same as a stable release.</li>
            <li>Nobody reviewed the notes of a draft build.</li>
            <li>A draft build can have faults.</li>
          </ul>
          <p className="text-text-secondary">
            You can switch back to the stable release channel at any time, and return to a stable
            release from this page.
          </p>
          <div className={`${DIALOG_ACTIONS_CLASS} mt-2`}>
            <Button autoFocus onPress={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onPress={() => {
                onClose();
                onConfirm();
              }}
            >
              Switch to edge
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
