import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  V3_TIME_PARTS,
  V3_TIME_PART_LABELS,
  durationText,
  selectTimeSplit,
  type V3TimePart,
} from "@roubo/shared/delivery-v3/selectors/cost-time";

// The panel "Time split" of the `digest` screen of the v3 Delivery tab
// (DCB-WU-003, DCB-TC-017): the time of the units of the record by part, from
// `phase_times`, with a bar, one line for each part and the total. The idle
// share and the median time to merged of `timings` are in the rail (see
// CostTime.tsx).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

// The status roles of DESIGN.md: an agent working is active, a wait is
// preparing, the kernel and the other waits are idle.
const PART_FILL: Record<V3TimePart, string> = {
  agent: "bg-status-active",
  checks: "bg-accent",
  operator_merge: "bg-status-preparing",
  kernel: "bg-status-idle",
  other_wait: "bg-border-strong",
};

export default function TimeSplit({
  record,
  className,
}: {
  record: DeliveryV3Record;
  className?: string | undefined;
}) {
  const split = selectTimeSplit(record);
  return (
    <section
      data-testid="v3-time-split"
      aria-labelledby="v3-time-split-title"
      className={`flex min-w-0 flex-col gap-2 text-12 ${className ?? ""}`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="v3-time-split-title" className={EYEBROW}>
          Time split
        </h3>
        <span data-testid="v3-time-split-total" className="font-mono text-text-primary">
          {durationText(split.totalMinutes)}
        </span>
      </div>
      {split.totalMinutes > 0 && (
        <div
          aria-hidden="true"
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-bg-hover"
        >
          {V3_TIME_PARTS.map((part) =>
            split.parts[part] > 0 ? (
              <span
                key={part}
                data-testid={`v3-time-split-bar-${part}`}
                className={`block h-1.5 ${PART_FILL[part]}`}
                style={{ width: `${String((split.parts[part] / split.totalMinutes) * 100)}%` }}
              />
            ) : null,
          )}
        </div>
      )}
      <dl className="flex flex-col gap-0.5">
        {V3_TIME_PARTS.map((part) => (
          <div
            key={part}
            data-testid={`v3-time-split-${part}`}
            className="flex items-center justify-between gap-3"
          >
            <dt className="flex min-w-0 items-center gap-1.5 text-text-body">
              <span
                aria-hidden="true"
                className={`inline-block h-2 w-2 shrink-0 rounded-full ${PART_FILL[part]}`}
              />
              {V3_TIME_PART_LABELS[part]}
            </dt>
            <dd className="font-mono text-text-body">{durationText(split.parts[part])}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
