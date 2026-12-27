export const STALE_BENCH_MARKER_LABEL = "stale · Set up with an older roubo.yaml";

export const STALE_BENCH_REASON =
  "This bench keeps the component definitions it was set up with. Restart to apply the current roubo.yaml.";

export const SWAP_STALE_BENCH_MARKER_LABEL = "stale · A plugin swap left it unbound";

export const SWAP_STALE_BENCH_REASON =
  "A plugin this bench uses was replaced, and a resource of this bench did not re-bind to the new plugin process. The resources are still running. Restart the bench, or the plugin, to bind them again.";

export const REPATH_STALE_BENCH_MARKER_LABEL = "stale · Set up before the project moved";

export const REPATH_STALE_BENCH_REASON =
  "The project now lives at another path, and this bench's workspace was set up from the old one. Clear the bench and set it up again to work from the new path.";

export const RESTART_WITH_CONFIG_LABEL = "Restart with new config";

export const RESTART_WITH_CONFIG_TOOLTIP =
  "Stop all components, apply the current roubo.yaml, and start them again";

interface Props {
  /** Why the bench is stale: one of the `..._REASON` texts above. */
  reason: string;
  /**
   * True when a plugin swap left the bench stale (HR-FR-009), rather than only
   * a roubo.yaml change: the marker then names the swap.
   */
  fromSwap?: boolean;
  /**
   * True when the project was re-pathed since the bench was set up
   * (HR-FR-014): the marker then names the move, which outranks the other
   * causes, since only clearing the bench undoes it.
   */
  fromRepath?: boolean;
}

// DESIGN.md Bench card, head: a bench whose roubo.yaml changed since it was set
// up, that a plugin swap left unbound, or whose project moved, names itself
// stale beside its status label. The chip is a note and not a tab stop (#1854):
// it carries its reason as its description, and the tooltip of the action of
// the card ("Restart with new config", "Cleanup & Retry" when the bench has an
// error, or "Clear bench" when the project moved) shows the same reason to a
// pointer and to the keyboard, also while the action cannot be pressed (#1856).
export default function StaleBenchMarker({ fromSwap = false, fromRepath = false, reason }: Props) {
  let label = STALE_BENCH_MARKER_LABEL;
  if (fromRepath) label = REPATH_STALE_BENCH_MARKER_LABEL;
  else if (fromSwap) label = SWAP_STALE_BENCH_MARKER_LABEL;
  return (
    <span
      role="note"
      aria-description={reason}
      data-testid="bench-card-stale-marker"
      className="inline-flex items-center px-1.5 py-0.5 rounded-chip text-11 font-medium bg-accent-muted text-accent-text truncate min-w-0"
    >
      {label}
    </span>
  );
}
