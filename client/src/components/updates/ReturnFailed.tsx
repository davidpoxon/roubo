import { useState } from "react";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { isReturning, releasesOf } from "../../hooks/useUpdatesState";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import ReturnConfirm from "./ReturnConfirm";

/**
 * Says that a return did not take place. Another try goes through the confirm again, and the
 * page offers it only while the feed has the release and a return to it is possible.
 */
export default function ReturnFailed({
  state,
  version,
  onReturn,
}: {
  state: UpdatesState;
  /** The release that Roubo did not return to. */
  version: string;
  /** Download this release. The user confirmed the return. */
  onReturn: (version: string) => void;
}) {
  const [isConfirming, setIsConfirming] = useState(false);
  const release = releasesOf(state).find((each) => each.version === version);
  const canReturn = release !== undefined && release.isEarlier && !release.isBlocked;
  return (
    <Callout
      title={
        <span className="[overflow-wrap:anywhere]">The return to {version} did not take place</span>
      }
    >
      <p>
        The install stopped before it replaced the app. Roubo put your state back as it was. You run{" "}
        <span className="break-all font-mono text-text-primary">{state.running.version}</span>.
      </p>
      {canReturn && (
        // Held and not disabled: the focus comes back to it when the dialog closes.
        <Button
          size="sm"
          className="mt-2.5"
          isHeld={isReturning(state)}
          onPress={() => setIsConfirming(true)}
        >
          Try the return again
        </Button>
      )}
      {canReturn && isConfirming && (
        <ReturnConfirm
          release={release}
          onClose={() => setIsConfirming(false)}
          onReturn={() => onReturn(version)}
        />
      )}
    </Callout>
  );
}
