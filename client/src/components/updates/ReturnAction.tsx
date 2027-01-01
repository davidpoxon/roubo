import { useState } from "react";
import type { Release } from "../../hooks/useUpdatesState";
import Button from "../ui/Button";
import ReturnConfirm from "./ReturnConfirm";

const LOSSES = new Intl.ListFormat("en-GB", { type: "conjunction" });

/**
 * What a return to this release loses, and the button that starts it after a confirm. A
 * release that no return can reach has no button, and one that is not earlier than the
 * running one has neither.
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
        {losses.length > 0 ? LOSSES.format(losses) : "nothing"}.
      </p>
      {/* Held and not disabled: the focus comes back to it when the dialog closes. */}
      <Button isHeld={isReturning || isReady} onPress={() => setIsConfirming(true)}>
        Return to {version}
      </Button>
      {isConfirming && (
        <ReturnConfirm
          release={release}
          onClose={() => setIsConfirming(false)}
          onReturn={onReturn}
        />
      )}
    </div>
  );
}
