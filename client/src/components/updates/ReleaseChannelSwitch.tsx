import { useId } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import type { ReleaseChannel } from "@roubo/shared/update-contracts";
import { focusRing } from "../ui/focus-ring";

const CHANNELS: { id: ReleaseChannel; label: string; note: string }[] = [
  { id: "stable", label: "Stable", note: "You get each stable release." },
  {
    id: "edge",
    label: "Edge",
    note: "You get each draft build before it becomes a stable release. A draft build can have faults.",
  },
];

const segmentClass = (isSelected: boolean) =>
  `px-3 py-1.5 rounded-chip text-13 font-medium transition-colors ${focusRing} ${
    isSelected
      ? "bg-accent-muted text-accent-text"
      : "text-text-body data-[hovered]:bg-bg-hover data-[pressed]:bg-bg-pressed"
  }`;

/** DESIGN.md Mode switch, for the release channel. It shows the kept channel and changes nothing. */
export default function ReleaseChannelSwitch({ channel }: { channel: ReleaseChannel }) {
  const labelId = useId();
  const noteId = useId();
  return (
    <section
      data-region="release-channel"
      aria-labelledby={labelId}
      className="flex flex-col items-end gap-1.5"
    >
      <div className="flex items-center gap-2">
        <h3
          id={labelId}
          className="text-11 font-semibold uppercase tracking-label text-text-secondary"
        >
          Release channel
        </h3>
        <ToggleButtonGroup
          aria-labelledby={labelId}
          aria-describedby={noteId}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[channel]}
          className="flex gap-0.5 p-0.5 rounded-control border border-border-strong bg-bg-surface"
        >
          {CHANNELS.map(({ id, label }) => (
            <ToggleButton key={id} id={id} className={segmentClass(id === channel)}>
              {label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </div>
      <p id={noteId} className="max-w-[32rem] text-right text-11 text-text-secondary">
        {CHANNELS.find(({ id }) => id === channel)?.note}
      </p>
    </section>
  );
}
