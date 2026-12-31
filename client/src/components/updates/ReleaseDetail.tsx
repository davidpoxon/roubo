import { useId, useMemo } from "react";
import { buildDay, megabytes, type Release } from "../../hooks/useUpdatesState";
import { readReleaseNotes } from "../../lib/release-notes";
import StatusIndicator from "../ui/StatusIndicator";
import ReleaseListBadges from "./ReleaseListBadges";
import ReleaseNotes, { NeedsAction } from "./ReleaseNotes";

/** The details of the release that is selected in the list. Only its notes scroll. */
export default function ReleaseDetail({
  release,
  isNewest,
  notes = null,
}: {
  release: Release;
  isNewest: boolean;
  /** Null until the notes are there, and when Roubo has none. */
  notes?: RouboUpdateNotes | null;
}) {
  const titleId = useId();
  const notesId = useId();
  const all = useMemo(() => readReleaseNotes(notes?.body ?? ""), [notes]);
  const needsAction = all.find(({ kind }) => kind === "Needs action");
  const bands = all.filter((band) => band !== needsAction);
  return (
    <div
      data-region="release-detail"
      className="flex min-h-0 min-w-0 flex-1 flex-col pt-5 pr-6 pb-6 pl-5"
    >
      <section
        aria-labelledby={titleId}
        className="flex min-h-0 flex-col rounded-card border border-border bg-bg-surface"
      >
        <div className="flex shrink-0 flex-col gap-3 p-5">
          <div className="flex flex-col gap-1.5">
            {isNewest && (
              <p className="text-11 font-semibold uppercase tracking-label text-text-secondary">
                {release.kind === "draft" ? "Latest build" : "Latest release"}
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
            </div>
            {release.buildDate && (
              <p className="text-12 text-text-secondary">Built {buildDay(release.buildDate)}</p>
            )}
          </div>
          {release.downloadSize !== null && (
            <p className="text-13 text-text-body">
              Roubo downloads this {release.kind === "draft" ? "build" : "release"} (
              {megabytes(release.downloadSize)}).
            </p>
          )}
          {needsAction && <NeedsAction band={needsAction} id={`${notesId}-action`} />}
        </div>
        {bands.length > 0 && (
          <div className="min-h-0 flex-1 overflow-y-auto border-t border-border p-5">
            <ReleaseNotes bands={bands} id={notesId} />
          </div>
        )}
      </section>
    </div>
  );
}
