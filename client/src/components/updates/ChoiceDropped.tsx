import type { UpdatesState } from "@roubo/shared/update-contracts";
import { releasesOf } from "../../hooks/useUpdatesState";
import Callout from "../ui/Callout";

/** Says that Roubo no longer installs a build that the user chose, and if it can be chosen again. */
export default function ChoiceDropped({
  state,
  choice: { version, kind },
}: {
  state: UpdatesState;
  choice: NonNullable<UpdatesState["droppedChoice"]>;
}) {
  const release = releasesOf(state).find((each) => each.version === version);
  const canChoose = release !== undefined && !release.isRunning && !release.isBlocked;
  return (
    // No role: the page shows it from the start, and the status announces each change.
    <Callout
      variant="neutral"
      title={<span className="[overflow-wrap:anywhere]">Roubo no longer installs {version}</span>}
    >
      <p>
        You chose this {kind === "draft" ? "build" : "release"}, and Roubo did not install it.{" "}
        {canChoose
          ? "You can choose it again below."
          : "This release channel does not offer it now."}
      </p>
    </Callout>
  );
}
