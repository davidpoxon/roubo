import { isHeldBack, type Release } from "../../hooks/useUpdatesState";

const BADGE = "whitespace-nowrap rounded-chip px-1.5 py-px text-11 font-medium";

/** What a release is, beside its version in the list, in the details and in the status head. */
export default function ReleaseListBadges({
  release,
}: {
  release: Pick<Release, "kind" | "isRunning" | "isNew" | "hold">;
}) {
  return (
    <>
      {release.kind === "draft" && (
        <span className={`${BADGE} bg-accent-muted text-accent-text`}>draft build</span>
      )}
      {release.isRunning && (
        <span className={`${BADGE} bg-bg-hover text-text-body`}>you run this</span>
      )}
      {release.isNew && <span className={`${BADGE} bg-accent-muted text-accent-text`}>new</span>}
      {isHeldBack(release) && (
        <span className={`${BADGE} bg-bg-hover text-text-body`}>held back</span>
      )}
    </>
  );
}
