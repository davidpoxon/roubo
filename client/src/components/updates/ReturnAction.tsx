import type { Release } from "../../hooks/useUpdatesState";
import Button from "../ui/Button";

const LOSSES = new Intl.ListFormat("en-GB", { type: "conjunction" });

/**
 * What a return to this release loses, and the button that starts it. A release that no
 * return can reach has no button, and one that is not earlier than the running one has neither.
 */
export default function ReturnAction({
  release: { version, isEarlier, isBlocked, losses },
}: {
  release: Release;
}) {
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
      {/* Held until the confirm of a return is there, because no return starts without one. */}
      <Button isHeld>Return to {version}</Button>
    </div>
  );
}
