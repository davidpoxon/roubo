import { useState, type ReactNode } from "react";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import {
  buildDay,
  checkTime,
  isHeldBack,
  isReturning,
  megabytes,
  readyReturnOf,
  releasesOf,
  wantsReturn,
  type ReadyReturn,
} from "../../hooks/useUpdatesState";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import StatusIndicator from "../ui/StatusIndicator";
import type { StatusTone } from "../ui/styles";
import ApplyConfirm from "./ApplyConfirm";
import DraftOnStable from "./DraftOnStable";
import ReleaseListBadges from "./ReleaseListBadges";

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

const quiet = (text: string) => <span className="text-text-secondary">{text}</span>;

const mono = (text: string) => (
  <span className="break-all font-mono text-text-primary">{text}</span>
);

const readyText = (state: UpdatesState) => (
  <>
    {state.ready && readyReturnOf(state) ? (
      <>The return to {mono(state.ready.version)} is ready.</>
    ) : (
      <>{state.ready ? mono(state.ready.version) : "A later build"} is downloaded.</>
    )}{" "}
    It applies at Apply now or when you quit.
  </>
);

/** What a cancel is about. The download of a build that no one wants ends in one too. */
const cancelled = (state: UpdatesState, version: string) =>
  readyReturnOf(state)?.version === version ? "the return to " : "the install of ";

function statusOf(state: UpdatesState): Status {
  const { phase, checkedAt, error, wanted, ready, running, channel, chosen, cancel } = state;
  if (cancel?.phase === "running") {
    return {
      tone: "preparing",
      label: "cancelling",
      text: (
        <>
          Roubo cancels {cancelled(state, cancel.version)}
          {mono(cancel.version)}.
        </>
      ),
    };
  }
  const checked = checkedAt && `Checked ${checkTime(checkedAt)}.`;
  switch (phase) {
    case "current": {
      if (!checked) return { tone: "idle", label: "not checked", text: quiet("Not checked yet.") };
      const isNewestDraft =
        channel === "edge" && running.kind === "draft" && releasesOf(state)[0].isRunning;
      const held = releasesOf(state).filter(isHeldBack).length;
      const text = [
        checked,
        isNewestDraft && "You run the newest draft build.",
        held > 0 && (held === 1 ? "1 build is held back." : `${held} builds are held back.`),
      ];
      return { tone: "active", label: "up to date", text: quiet(text.filter(Boolean).join(" ")) };
    }
    case "checking":
      return {
        tone: "preparing",
        label: "checking",
        text: quiet(`Roubo reads the update feed. ${checked ?? ""}`.trim()),
      };
    case "downloading":
      return {
        tone: "preparing",
        label: "downloading",
        text: wanted ? (
          <>
            Roubo downloads {mono(wanted.version)}
            {isReturning(state) && " for the return"} ({megabytes(wanted.size)}).
          </>
        ) : (
          "Roubo downloads a later build."
        ),
      };
    case "ready":
      return { tone: "active", label: "ready", text: readyText(state) };
    case "failed":
      return {
        tone: "error",
        label: error?.reason === "download-failed" ? "download failed" : "check failed",
        text: (
          <>
            {quiet(checkedAt ? `Last good check: ${checkTime(checkedAt)}.` : "No good check yet.")}
            {chosen && !wanted && (
              <> Roubo downloads {mono(chosen.version)} after the next good check.</>
            )}
            {ready && <> {readyText(state)}</>}
          </>
        ),
      };
  }
}

const UNREACHABLE = "Roubo could not reach the update feed";
const FAILURE_TITLES: Record<NonNullable<UpdatesState["error"]>["reason"], string> = {
  timeout: UNREACHABLE,
  unreachable: UNREACHABLE,
  "bad-feed": "Roubo could not read the update feed",
  "download-failed": "Roubo could not download the update",
};

/** Why the last check or the last download failed, and what Roubo does next. */
function failureText(error: UpdatesState["error"]): string {
  const cause =
    error?.reason === "timeout"
      ? "The feed host did not answer in 10 seconds."
      : (error?.message ?? "");
  return `${cause} Roubo tries again within the hour.`.trim();
}

/**
 * The button that installs the ready build, after the user confirms the restart. The page
 * shows it only while a build is ready, so the dialog also closes when that build is gone.
 */
function ApplyNow({
  version,
  readyReturn,
  isHeld,
  onApply,
  fixture,
}: {
  version: string;
  readyReturn: ReadyReturn | null;
  /** A cancel of this build runs. */
  isHeld: boolean;
  onApply: () => void;
  fixture?: UpdateScreenFixture | null | undefined;
}) {
  const [isOpen, setIsOpen] = useState(fixture?.dialog === "apply");
  return (
    <>
      <Button variant="primary" isHeld={isHeld} onPress={() => setIsOpen(true)}>
        Apply now
      </Button>
      {isOpen && (
        <ApplyConfirm
          version={version}
          readyReturn={readyReturn}
          fixture={fixture?.sessions}
          onClose={() => setIsOpen(false)}
          onApply={onApply}
        />
      )}
    </>
  );
}

export interface StatusHeadProps {
  /** Null when the page has no updater to ask, as in a plain browser. */
  state: UpdatesState | null;
  onCheck: () => void;
  /** Take back the build that the user chose, or the return that is ready. */
  onCancel: () => void;
  /** Quit, and install the ready build. The user confirmed it. */
  onApply: () => void;
  /** The screen that the page shows in place of an updater. */
  fixture?: UpdateScreenFixture | null;
  /** What else the page says of the running build. */
  children?: ReactNode;
}

/** The running build, and what its updater does now. */
export default function StatusHead({
  state,
  onCheck,
  onCancel,
  onApply,
  fixture,
  children,
}: StatusHeadProps) {
  const hasUpdater = state?.support === "full";
  const { tone, label, text } = hasUpdater ? statusOf(state) : NO_UPDATER;
  const readyReturn = state && readyReturnOf(state);
  const isReturn = state !== null && (readyReturn !== null || wantsReturn(state));
  // Roubo installs each other build by itself, so that one has no cancel.
  const canCancel = isReturn || state?.chosen !== undefined;
  const cancelLabel = isReturn ? "Cancel return" : "Cancel install";
  const isCancelling = state?.cancel?.phase === "running";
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
            <ReleaseListBadges
              release={{ kind: state.running.kind, isRunning: false, isNew: false, hold: null }}
            />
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
          // Held and not disabled: a disabled button loses the focus. One button for both, so
          // the focus also stays when the cancel of a return ends.
          <Button
            isHeld={isCancelling || (isBusy && !canCancel)}
            onPress={canCancel ? onCancel : onCheck}
          >
            {canCancel ? cancelLabel : "Check now"}
          </Button>
        )}
        {hasUpdater && state.ready && (
          // Also while a check runs or after it failed, because the build stays ready.
          <ApplyNow
            version={state.ready.version}
            readyReturn={readyReturn}
            isHeld={isCancelling}
            onApply={onApply}
            fixture={fixture}
          />
        )}
      </div>
      {hasUpdater && state.cancel?.phase === "failed" && (
        <Callout
          role="alert"
          title={
            <span className="[overflow-wrap:anywhere]">
              Roubo could not cancel {cancelled(state, state.cancel.version)}
              {state.cancel.version}
            </span>
          }
        >
          <p>
            {canCancel
              ? `It still applies at Apply now or when you quit. Select ${cancelLabel} to try again.`
              : "It can still apply when you quit. Roubo tries the cancel again at the next check and when you quit."}
          </p>
        </Callout>
      )}
      {hasUpdater && state.phase === "failed" && (
        // No role: the status announces the failure, and an alert would announce it again.
        <Callout title={state.error ? FAILURE_TITLES[state.error.reason] : UNREACHABLE}>
          <p>{failureText(state.error)}</p>
        </Callout>
      )}
      {hasUpdater && <DraftOnStable state={state} />}
      {children}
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
