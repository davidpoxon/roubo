import { useEffect, useRef, useState } from "react";
import { lossesText, type Release } from "../../hooks/useUpdatesState";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import ReturnConfirm from "./ReturnConfirm";

/**
 * What a return to this release loses, and the button that starts it after a confirm. In
 * place of the button, a return that is ready says when it applies. A release that no return
 * can reach has no button, and one that is not earlier than the running one has neither.
 */
export default function ReturnAction({
  release,
  isReturning,
  isConfirmOpen,
  onReturn,
}: {
  release: Release;
  /** A return downloads, to this release or to another one. */
  isReturning: boolean;
  /** Open with the confirm, for a screen fixture. */
  isConfirmOpen: boolean;
  /** Download this release. The user confirmed the return. */
  onReturn: () => void;
}) {
  const { version, isEarlier, isBlocked, isReady, losses } = release;
  const [isConfirming, setIsConfirming] = useState(isConfirmOpen);
  const readyText = useRef<HTMLParagraphElement>(null);
  const wasReady = useRef(isReady);
  useEffect(() => {
    // The button leaves the page, and the focus came back to it after the confirm.
    const hasNoFocus = document.activeElement === document.body;
    if (isReady && !wasReady.current && hasNoFocus) {
      readyText.current?.focus({ preventScroll: true });
    }
    wasReady.current = isReady;
  }, [isReady]);
  if (isBlocked) {
    return (
      <p className="text-13 text-text-body">
        Roubo cannot return to this release. A one-way change of the state stands between.
      </p>
    );
  }
  if (!isEarlier) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="min-w-64 flex-1 text-13 text-text-body">
        A return to <span className="break-all font-mono text-text-primary">{version}</span> loses{" "}
        {lossesText(losses)}.
      </p>
      {isReady ? (
        <p
          ref={readyText}
          tabIndex={-1}
          className={`rounded-control text-13 text-text-secondary ${focusRing}`}
        >
          It applies at Apply now or when you quit.
        </p>
      ) : (
        // Held and not disabled: the focus comes back to it when the dialog closes.
        <Button isHeld={isReturning} onPress={() => setIsConfirming(true)}>
          Return to {version}
        </Button>
      )}
      {isConfirming && !isReady && (
        <ReturnConfirm
          release={release}
          onClose={() => setIsConfirming(false)}
          onReturn={onReturn}
        />
      )}
    </div>
  );
}
