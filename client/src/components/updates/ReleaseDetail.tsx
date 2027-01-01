import { useId, useMemo, type ComponentProps } from "react";
import { useFocusWhenReady } from "../../hooks/useFocusWhenReady";
import type { ReleaseNotesRead } from "../../hooks/useReleaseNotes";
import { buildDay, megabytes, type Release } from "../../hooks/useUpdatesState";
import { readParagraphs, readPullTitles, readReleaseNotes } from "../../lib/release-notes";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import HeldBack from "./HeldBack";
import ReleaseListBadges from "./ReleaseListBadges";
import ReleaseNotes, {
  NeedsAction,
  NotesLoading,
  NotesMissing,
  UndraftedNotes,
} from "./ReleaseNotes";
import ReturnAction from "./ReturnAction";

/**
 * The details of the release that is selected in the list. Only its notes scroll. In a low
 * window they keep a part of their height, and the panel scrolls too.
 */
export default function ReleaseDetail({
  release,
  isNewest,
  notes: read,
  onInstall,
  ...returns
}: {
  release: Release;
  isNewest: boolean;
  /** Null in an install that gets no notes. */
  notes: ReleaseNotesRead | null;
  /** Download this release, which Roubo holds back. */
  onInstall: () => void;
} & Omit<ComponentProps<typeof ReturnAction>, "release">) {
  const titleId = useId();
  const notesId = useId();
  const { hold, isReady, isBlocked } = release;
  // Only for a build that the user chose here. Another one is ready with no act of the user.
  const readyText = useFocusWhenReady(isReady && hold !== null);
  const noun = release.kind === "draft" ? "build" : "release";
  const notes = read?.status === "known" ? read.notes : null;
  const all = useMemo(() => readReleaseNotes(notes?.body ?? ""), [notes]);
  const titles = useMemo(() => readPullTitles(notes?.body ?? ""), [notes]);
  const paragraphs = useMemo(() => readParagraphs(notes?.body ?? ""), [notes]);
  const needsAction = all.find(({ kind }) => kind === "Needs action");
  const bands = all.filter((band) => band !== needsAction);
  let notesPart = null;
  if (read?.status === "loading") notesPart = <NotesLoading version={release.version} />;
  else if (read?.status === "missing") notesPart = <NotesMissing noun={noun} />;
  else if (bands.length > 0) notesPart = <ReleaseNotes bands={bands} id={notesId} />;
  // A release whose only notes are those that need action shows them above, and no text here.
  else if (notes && !needsAction) {
    notesPart = (
      <UndraftedNotes
        titles={titles}
        paragraphs={paragraphs}
        noun={noun}
        id={`${notesId}-titles`}
      />
    );
  }
  return (
    <div
      data-region="release-detail"
      className="flex min-w-0 flex-1 flex-col overflow-y-auto pt-5 pr-6 pb-6 pl-5"
    >
      <section aria-labelledby={titleId} className="flex shrink-0 grow flex-col">
        <div
          className={`flex shrink-0 flex-col gap-3 rounded-card border border-border bg-bg-surface p-5 ${
            notesPart ? "rounded-b-none" : ""
          }`}
        >
          <div className="flex flex-col gap-1.5">
            {isNewest && (
              <p className="text-11 font-semibold uppercase tracking-label text-text-secondary">
                Latest {noun}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id={titleId}
                className="min-w-0 break-all font-mono text-20 font-semibold text-text-primary"
              >
                {release.version}
              </h3>
              <ReleaseListBadges release={release} />
              {notes?.reviewed === false && (
                <StatusIndicator tone="preparing" pulse={false} label="notes not reviewed" />
              )}
              {release.downloadSize !== null && (
                <StatusIndicator tone="preparing" label="downloading" />
              )}
              {isReady && (
                <StatusIndicator
                  tone="active"
                  label={release.isEarlier ? "return ready" : "ready"}
                />
              )}
            </div>
            {release.buildDate && (
              <p className="text-12 text-text-secondary">Built {buildDay(release.buildDate)}</p>
            )}
          </div>
          {release.downloadSize !== null && (
            <p className="text-13 text-text-body">
              Roubo downloads this {noun} ({megabytes(release.downloadSize)}).
            </p>
          )}
          {isReady && !release.isEarlier && (
            <p
              ref={readyText}
              tabIndex={-1}
              className={`rounded-control text-13 text-text-body ${focusRing}`}
            >
              This {noun} is downloaded. It applies at Apply now or when you quit.
            </p>
          )}
          {hold && !isReady && !isBlocked ? (
            <HeldBack
              release={{ ...release, hold }}
              isReturning={returns.isReturning}
              onInstall={onInstall}
            />
          ) : (
            <ReturnAction release={release} {...returns} />
          )}
          {needsAction && <NeedsAction band={needsAction} id={`${notesId}-action`} />}
        </div>
        {notesPart && (
          <div className="max-h-max shrink-0 grow basis-32 overflow-y-auto rounded-b-card border border-t-0 border-border bg-bg-surface p-5">
            {notesPart}
          </div>
        )}
      </section>
    </div>
  );
}
