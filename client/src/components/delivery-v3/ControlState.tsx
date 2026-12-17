import {
  controlStateText,
  type V3ControlEntry,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import StatusIndicator from "../ui/StatusIndicator";

// The state of a control that the bench sent (DCB-WU-012, DCB-TC-093): `sent`
// until the kernel handles it, then `applied`, or `refused` with the reason of
// the kernel. The label names the state in text, so it reads the same with
// each color set to gray. The state comes from the record and the history of
// the view, so a reload of the page shows the same state (see
// selectors/lifecycle.ts).
//
// ControlState shows one control, such as the last one of a button of the
// bar. ControlList shows each control that the bench sent, the newest first.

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

/** Each control that the bench sent, the newest first, with its number and its state. */
export function ControlList({ entries }: { entries: readonly V3ControlEntry[] }) {
  return (
    <section
      aria-labelledby="v3-control-list-title"
      data-testid="v3-control-list"
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 id="v3-control-list-title" className={EYEBROW}>
        Controls from the bench
      </h3>
      {entries.length === 0 ? (
        <p className="text-13 text-text-secondary">The bench sent no control yet.</p>
      ) : (
        <ol aria-label="Controls" className="flex min-w-0 flex-col gap-1">
          {[...entries].reverse().map((entry) => (
            <li key={entry.seq} className="flex min-w-0 items-baseline gap-2">
              <span className="w-8 shrink-0 font-mono text-11 text-text-secondary">
                #{entry.seq}
              </span>
              <ControlState entry={entry} testId="v3-control-entry" />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
