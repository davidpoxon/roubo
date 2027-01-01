import type { Release } from "../../hooks/useUpdatesState";
import Button from "../ui/Button";

/**
 * Why Roubo does not install this later build by itself, and the button that installs it all
 * the same. The button only starts the download: the restart has its own confirm.
 */
export default function HeldBack({
  release: { version, kind, hold },
  isReturning,
  onInstall,
}: {
  release: Release & { hold: NonNullable<Release["hold"]> };
  /** A return downloads, to another release. */
  isReturning: boolean;
  /** Download this release. */
  onInstall: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      {!hold.isChosen && (
        <p className="min-w-64 flex-1 text-13 text-text-body">
          Roubo does not install this {kind === "draft" ? "build" : "release"} by itself, because
          you returned from{" "}
          <span className="break-all font-mono text-text-primary">{hold.returnedFrom}</span>.
        </p>
      )}
      {/* Held and not disabled: the focus stays on it while Roubo downloads the release. */}
      <Button isHeld={!hold.canInstall || isReturning} onPress={onInstall}>
        Install {version}
      </Button>
    </div>
  );
}
