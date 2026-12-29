import type { MouseEventHandler } from "react";

/**
 * The pane-level half of the waiting affordance AP-TC-055 S003-O02 expects: the
 * tab shows the amber dot AND the pane says it is waiting. The tab dot is
 * suppressed for the active tab, so without this strip the one session the user
 * is looking at carries no in-app waiting signal at all (#1119).
 *
 * Shaped after `ReconnectBanner`: the same absolutely positioned `role="status"`
 * strip at the top of the pane, with the accent action-needed treatment
 * `NotificationIndicator` uses. Only one strip is ever mounted at a time; the
 * caller decides which.
 *
 * The strip asks for input, so the caller gives the terminal the focus on a press
 * on it (`onMouseDown`).
 */
export default function WaitingBanner({
  onMouseDown,
}: {
  onMouseDown?: MouseEventHandler<HTMLDivElement>;
}) {
  return (
    <div
      className="absolute top-0 left-0 right-0 z-10 flex items-center gap-2 bg-bg-surface border-b border-border px-3 py-1.5 transition-opacity duration-200"
      role="status"
      onMouseDown={onMouseDown}
    >
      <span className="size-1.5 rounded-full bg-accent animate-status-pulse shrink-0" />
      <span className="text-12 font-mono text-text-body">Waiting for your input</span>
    </div>
  );
}
