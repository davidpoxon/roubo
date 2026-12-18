import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  durationText,
  percentText,
  selectTimeSplit,
  type V3TimePart,
} from "@roubo/shared/delivery-v3/selectors/cost-time";
import { STATUS_DOT_CLASSES } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel "Time split" of the `digest` screen of the v3 Delivery tab
// (DCB-WU-003, DCB-TC-017): the time of the units of the record from
// `phase_times`, with a bar, one line for each row and the total. A row is
// one part of `phase_times`, and the last row adds the two waits that are
// not the checks and not the operator: the kernel and the other waits. Each
// line shows the share of the total and the time. The idle share and the
// median time to merged of `timings` are in the rail (see CostTime.tsx).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

// The status roles of DESIGN.md: an agent working is active, a wait for the
// operator is preparing, the kernel and the other waits are idle.
const ROWS: ReadonlyArray<{
  key: string;
  label: string;
  parts: readonly V3TimePart[];
  fill: string;
}> = [
  { key: "agent", label: "Agents and review", parts: ["agent"], fill: STATUS_DOT_CLASSES.active },
  { key: "checks", label: "Checks", parts: ["checks"], fill: "bg-border-control" },
  {
    key: "operator_merge",
    label: "Your merges",
    parts: ["operator_merge"],
    fill: STATUS_DOT_CLASSES.preparing,
  },
  {
    key: "waits",
    label: "Kernel and other waits",
    parts: ["kernel", "other_wait"],
    fill: STATUS_DOT_CLASSES.idle,
  },
];

export default function TimeSplit({ record }: { record: DeliveryV3Record }) {
  const split = selectTimeSplit(record);
  const rows = ROWS.map((row) => ({
    ...row,
    minutes: row.parts.reduce((sum, part) => sum + split.parts[part], 0),
  }));
  return (
    <section
      data-testid="v3-time-split"
      aria-labelledby="v3-time-split-title"
      className={RAIL_PANEL}
    >
      <header className={`${RAIL_PANEL_HEADER} justify-between`}>
        <h3 id="v3-time-split-title" className={EYEBROW}>
          Time split
        </h3>
        <span data-testid="v3-time-split-total" className="font-mono text-12 text-text-primary">
          {durationText(split.totalMinutes)}
        </span>
      </header>
      <div className={`${RAIL_PANEL_BODY} text-12`}>
        {split.totalMinutes > 0 && (
          <div
            aria-hidden="true"
            className="flex h-1.5 w-full overflow-hidden rounded-full bg-bg-hover"
          >
            {rows.map((row) =>
              row.minutes > 0 ? (
                <span
                  key={row.key}
                  data-testid={`v3-time-split-bar-${row.key}`}
                  className={`block h-1.5 ${row.fill}`}
                  style={{ width: `${String((row.minutes / split.totalMinutes) * 100)}%` }}
                />
              ) : null,
            )}
          </div>
        )}
        <dl className="flex flex-col gap-1">
          {rows.map((row) => (
            <div
              key={row.key}
              data-testid={`v3-time-split-${row.key}`}
              className="flex items-center justify-between gap-3"
            >
              <dt className="flex min-w-0 items-center gap-1.5 text-text-body">
                <span
                  aria-hidden="true"
                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${row.fill}`}
                />
                {row.label}
              </dt>
              <dd className="flex items-baseline gap-2 font-mono">
                <span className="text-text-secondary">{durationText(row.minutes)}</span>
                {split.totalMinutes > 0 && (
                  <span data-testid="v3-time-split-share" className="text-text-body">
                    {percentText(row.minutes / split.totalMinutes)}
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
