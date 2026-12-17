import {
  controlStateText,
  type V3ControlEntry,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import StatusIndicator from "../ui/StatusIndicator";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The state of a control that the bench sent (DCB-WU-012, DCB-TC-093): `sent`
// until the kernel handles it, then `applied`, or `refused` with the reason of
// the kernel. The label names the state in text, so it reads the same with
// each color set to gray. The state comes from the record and the history of
// the view, so a reload of the page shows the same state (see
// selectors/lifecycle.ts).
//
// ControlState shows one control, such as the last one of a button of the
// panel "Delivery control". ControlList is the panel "Controls that you sent"
// of the `steer` screen.

const CONTROL_TONE = { sent: "preparing", applied: "active", refused: "error" } as const;

export default function ControlState({
  entry,
  testId = "control-state",
}: {
  entry: V3ControlEntry;
  testId?: string;
}) {
  return (
    <p
      data-testid={testId}
      data-control-seq={entry.seq}
      data-control-kind={entry.kind}
      data-control-status={entry.status}
      className="flex min-w-0 flex-wrap items-center gap-2 text-12"
    >
      <StatusIndicator tone={CONTROL_TONE[entry.status]} label={entry.status} pulse={false} />
      <span
        className={`min-w-0 break-words ${entry.status === "refused" ? "text-danger-text" : "text-text-secondary"}`}
      >
        {controlStateText(entry)}
      </span>
    </p>
  );
}

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

/**
 * The panel "Controls that you sent": each control that the bench sent, the
 * newest first, with its number, what it asks, and its state at the right. A
 * refused control shows the reason of the kernel under its title. The head
 * names the number of the last control that the kernel handled.
 */
export function ControlList({
  entries,
  handled,
}: {
  entries: readonly V3ControlEntry[];
  handled: number;
}) {
  return (
    <section
      aria-labelledby="v3-control-list-title"
      data-testid="v3-control-list"
      className={RAIL_PANEL}
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="v3-control-list-title" className={EYEBROW}>
          Controls that you sent
        </h3>
        <span data-testid="v3-control-handled" className="text-12 text-text-secondary">
          the kernel has handled {handled}
        </span>
      </header>
      <div className={RAIL_PANEL_BODY}>
        {entries.length === 0 ? (
          <p className="text-13 text-text-secondary">You sent no control yet.</p>
        ) : (
          <ol aria-label="Controls" className="flex min-w-0 flex-col divide-y divide-border">
            {[...entries].reverse().map((entry) => (
              <li
                key={entry.seq}
                data-testid="v3-control-entry"
                data-control-seq={entry.seq}
                data-control-kind={entry.kind}
                data-control-status={entry.status}
                className="flex min-w-0 items-baseline gap-3 py-1.5 first:pt-0 last:pb-0"
              >
                <span className="w-6 shrink-0 font-mono text-11 text-text-secondary">
                  {entry.seq}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    data-testid="v3-control-title"
                    className="break-words text-13 text-text-primary"
                  >
                    {entry.title}
                  </span>
                  {entry.status === "refused" && (
                    <span
                      data-testid="v3-control-reason"
                      className="break-words text-12 text-danger-text"
                    >
                      {entry.reason ?? "The kernel gave no reason."}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-12">
                  <StatusIndicator
                    tone={CONTROL_TONE[entry.status]}
                    label={entry.status}
                    pulse={false}
                    data-testid="v3-control-state"
                  />
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
