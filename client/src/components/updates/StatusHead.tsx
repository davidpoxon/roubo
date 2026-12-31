import type { ReactNode } from "react";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { buildDay, checkTime } from "../../hooks/useUpdatesState";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import StatusIndicator from "../ui/StatusIndicator";
import type { StatusTone } from "../ui/styles";

const RELEASES_URL = "https://github.com/davidpoxon/roubo/releases";

interface Status {
  tone: StatusTone;
  label: string;
  text: ReactNode;
}

const NO_UPDATER: Status = {
  tone: "idle",
  label: "no updater",
  text: "This install does not update itself.",
};

/** A size in bytes, such as `142 MB`. */
const megabytes = (size: number) => `${Math.max(1, Math.round(size / 1_000_000))} MB`;

function statusOf({ phase, checkedAt, wanted, ready }: UpdatesState): Status {
  const checked = checkedAt ? `Checked ${checkTime(checkedAt)}.` : "Not checked yet.";
  switch (phase) {
    case "current":
      return checkedAt
        ? { tone: "active", label: "up to date", text: checked }
        : { tone: "idle", label: "not checked", text: checked };
    case "checking":
      return {
        tone: "preparing",
        label: "checking",
        text: `Roubo reads the update feed. ${checked}`,
      };
    case "downloading":
      return {
        tone: "preparing",
        label: "downloading",
        text: wanted ? (
          <>
            Roubo downloads{" "}
            <span className="break-all font-mono text-text-primary">{wanted.version}</span> (
            {megabytes(wanted.size)}).
          </>
        ) : (
          "Roubo downloads a later build."
        ),
      };
    case "ready":
      return {
        tone: "active",
        label: "ready",
        text: `${ready?.version ?? "A later build"} is downloaded.`,
      };
    case "failed":
      return {
        tone: "error",
        label: "check failed",
        text: checkedAt ? `Last good check: ${checkTime(checkedAt)}.` : "No good check yet.",
      };
  }
}

/** Why the last check failed, and what Roubo does next. */
function failureText(error: UpdatesState["error"]): string {
  const cause =
    error?.reason === "timeout"
      ? "The feed host did not answer in 10 seconds."
      : (error?.message ?? "");
  return `${cause} Roubo tries again within the hour.`.trim();
}

export interface StatusHeadProps {
  /** Null when the page has no updater to ask, as in a plain browser. */
  state: UpdatesState | null;
  onCheck: () => void;
}

/** The running build, and what its updater does now. */
export default function StatusHead({ state, onCheck }: StatusHeadProps) {
  const hasUpdater = state?.support === "full";
  const { tone, label, text } = hasUpdater ? statusOf(state) : NO_UPDATER;
  const isBusy = state?.phase === "checking" || state?.phase === "downloading";
  return (
    <section
      data-region="status-head"
      aria-label="Running build"
      className="flex flex-col gap-3 rounded-card border border-border bg-bg-surface p-5 text-13 text-text-body"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-16 font-semibold text-text-primary">Roubo</h3>
        {state && (
          <>
            <span className="min-w-0 break-all font-mono text-14 text-text-primary">
              {state.running.version}
            </span>
            {!hasUpdater && (
              <span className="rounded-chip bg-bg-hover px-1.5 py-px text-11 font-medium">
                {state.channel} release channel
              </span>
            )}
            {state.running.buildDate && (
              <span className="text-12 text-text-secondary">
                Built {buildDay(state.running.buildDate)}
              </span>
            )}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* One element for each status, so a screen reader hears each change one time. */}
        <div
          role="status"
          aria-live="polite"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
        >
          <StatusIndicator tone={tone} label={label} /> <span>{text}</span>
        </div>
        {hasUpdater && (
          // Held and not disabled: a disabled button loses the focus.
          <Button isHeld={isBusy} onPress={onCheck}>
            Check now
          </Button>
        )}
      </div>
      {hasUpdater && state.phase === "failed" && (
        <Callout role="alert" title="Roubo could not reach the update feed">
          <p>{failureText(state.error)}</p>
        </Callout>
      )}
      {!hasUpdater && (
        <Callout variant="neutral" title="Only the packaged app updates itself">
          <p>
            The packaged app for macOS on Apple Silicon updates itself. For this install, get a
            newer build from the releases page.
          </p>
          <Button
            size="sm"
            className="mt-2.5"
            onPress={() => window.open(RELEASES_URL, "_blank", "noopener,noreferrer")}
          >
            Open the releases page
          </Button>
        </Callout>
      )}
    </section>
  );
}
