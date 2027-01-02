import type { UpdatesState } from "@roubo/shared/update-contracts";
import { isHeldBack, releasesOf } from "../../hooks/useUpdatesState";
import Callout from "../ui/Callout";

/**
 * Says to the user of a draft build on the stable release channel that Roubo waits for a
 * later stable release, and names the return to the newest one (PU-FR-020), or the later
 * stable release that Roubo holds back. Nothing while Roubo has a build to install, because it
 * then does install one.
 */
export default function DraftOnStable({ state }: { state: UpdatesState }) {
  const { running, channel, offered, wanted, ready } = state;
  if (running.kind !== "draft" || channel !== "stable") return null;
  if (offered || wanted || ready) return null;
  const releases = releasesOf(state);
  const held = releases.find((release) => release.kind === "stable" && isHeldBack(release));
  const newest = releases.find(
    ({ kind, isEarlier, isBlocked }) => kind === "stable" && isEarlier && !isBlocked,
  );
  return (
    // No role: the page shows it from the start, and the status announces each change.
    <Callout variant="neutral" title="You run a draft build">
      <p>
        You run draft build{" "}
        <span className="break-all font-mono text-text-primary">{running.version}</span>. On the
        stable release channel, Roubo installs nothing by itself.
        {held && (
          <>
            {" "}
            To go to a stable release, install{" "}
            <span className="break-all font-mono text-text-primary">{held.version}</span> below.
          </>
        )}
        {!held && newest && (
          <>
            {" "}
            To go back to a stable release, return to{" "}
            <span className="break-all font-mono text-text-primary">{newest.version}</span> below.
          </>
        )}
      </p>
    </Callout>
  );
}
