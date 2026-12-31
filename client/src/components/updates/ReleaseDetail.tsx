import { useId } from "react";
import { buildDay, type Release } from "../../hooks/useUpdatesState";
import ReleaseListBadges from "./ReleaseListBadges";

/** The details of the release that is selected in the list. */
export default function ReleaseDetail({
  release,
  isNewest,
}: {
  release: Release;
  isNewest: boolean;
}) {
  const titleId = useId();
  return (
    <div
      data-region="release-detail"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto pt-5 pr-6 pb-6 pl-5"
    >
      <section
        aria-labelledby={titleId}
        className="flex flex-col gap-1.5 rounded-card border border-border bg-bg-surface p-5"
      >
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
        </div>
        {release.buildDate && (
          <p className="text-12 text-text-secondary">Built {buildDay(release.buildDate)}</p>
        )}
      </section>
    </div>
  );
}
