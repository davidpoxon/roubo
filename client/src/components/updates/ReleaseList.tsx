import { useId } from "react";
import { Button as AriaButton } from "react-aria-components";
import { buildDay, type Release } from "../../hooks/useUpdatesState";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import ReleaseListBadges from "./ReleaseListBadges";

export interface ReleaseListProps {
  releases: Release[];
  /** The version whose details show. */
  selected: string;
  onSelect: (version: string) => void;
}

export default function ReleaseList({ releases, selected, onSelect }: ReleaseListProps) {
  const titleId = useId();
  return (
    <section
      data-region="release-list"
      className="flex w-60 shrink-0 flex-col gap-3 overflow-y-auto pt-5 pb-6 pl-6"
    >
      <h3
        id={titleId}
        className="text-11 font-semibold uppercase tracking-label text-text-secondary"
      >
        Releases
      </h3>
      <ul aria-labelledby={titleId} className="flex flex-col border-b border-border">
        {releases.map((release) => {
          const { version, buildDate, isBlocked, isEarlier, isReady, downloadSize } = release;
          const isSelected = version === selected;
          return (
            <li key={version}>
              <AriaButton
                aria-current={isSelected ? "true" : undefined}
                onPress={() => onSelect(version)}
                className={`flex w-full flex-col gap-0.5 border-t border-border px-3 py-2 text-left transition-colors ${focusRing} focus-visible:ring-inset ${
                  isSelected
                    ? "bg-accent-muted"
                    : "data-[hovered]:bg-bg-hover data-[pressed]:bg-bg-pressed"
                }`}
              >
                <span className="flex w-full items-center gap-2">
                  <span
                    title={version}
                    className="min-w-0 flex-1 truncate font-mono text-13 font-medium text-text-primary"
                  >
                    {version}
                  </span>
                  {downloadSize !== null && (
                    <StatusIndicator tone="preparing" label="downloading" />
                  )}
                  {isReady && (
                    <StatusIndicator tone="active" label={isEarlier ? "return ready" : "ready"} />
                  )}
                </span>
                <span
                  className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-11 ${
                    isSelected ? "text-text-body" : "text-text-secondary"
                  }`}
                >
                  {buildDate && <span>{buildDay(buildDate)}</span>}
                  <ReleaseListBadges release={release} />
                  {isBlocked && <span>no return</span>}
                </span>
              </AriaButton>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
