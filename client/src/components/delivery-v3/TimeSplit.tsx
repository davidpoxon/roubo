import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  durationText,
  percentText,
  selectTimeSplit,
  type V3TimePart,
} from "@roubo/shared/delivery-v3/selectors/cost-time";
import {
  selectActiveRunTime,
  type V3ActiveRunTime,
} from "@roubo/shared/delivery-v3/selectors/run-time";
import { waitText } from "@roubo/shared/delivery-v3/selectors/range";
import { STATUS_DOT_CLASSES } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel "Time split" of the `digest` screen of the v3 Delivery tab
// (DCB-WU-003, DCB-TC-017): the time of the units of the record from
// `phase_times`, with a bar, one line for each row and the total. A row is
// one part of `phase_times`, and the last row adds the two waits that are
// not the checks and not the operator: the kernel and the other waits. Each
// line shows the share of the total and the time. The idle share and the
// median time to merged of `timings` are in the rail (see CostTime.tsx).
//
// A record of contract 3.2.0 splits the time of the run and not
// the time of its units (DCP-WU-003): the active run time, the wait for the
// operator and the other waits, as the rail has them.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

// The status roles of DESIGN.md: an agent working is active, a wait for the
// operator is preparing, the kernel and the other waits are idle.
const UNIT_ROWS: ReadonlyArray<{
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

interface SplitRow {
  key: string;
  label: string;
  // Null for a time that is not known.
  minutes: number | null;
  text: string;
  fill: string;
}

interface Split {
  totalMinutes: number;
  totalText: string;
  rows: SplitRow[];
}

function unitSplit(record: DeliveryV3Record): Split {
  const split = selectTimeSplit(record);
  return {
    totalMinutes: split.totalMinutes,
    totalText: durationText(split.totalMinutes),
    rows: UNIT_ROWS.map(({ key, label, parts, fill }) => {
      const minutes = parts.reduce((sum, part) => sum + split.parts[part], 0);
      return { key, label, minutes, text: durationText(minutes), fill };
    }),
  };
}

function runSplit({ activeMinutes, valueText, waits }: V3ActiveRunTime): Split {
  return {
    totalMinutes: waits.splitMinutes,
    totalText: waitText(waits.splitMinutes),
    rows: [
      {
        key: "active",
        label: "Active run time",
        minutes: activeMinutes,
        text: valueText,
        fill: STATUS_DOT_CLASSES.active,
      },
      {
        key: "operator",
        label: "Wait for you",
        minutes: waits.operatorMinutes,
        text: waits.operatorText,
        fill: STATUS_DOT_CLASSES.preparing,
      },
      {
        key: "other",
        label: "Other waits",
        minutes: waits.otherMinutes,
        text: waits.otherText,
        fill: STATUS_DOT_CLASSES.idle,
      },
    ],
  };
}

export default function TimeSplit({ record, now }: { record: DeliveryV3Record; now: string }) {
  const run = selectActiveRunTime(record, now);
  const { rows, totalMinutes, totalText } = run === null ? unitSplit(record) : runSplit(run);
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
          {totalText}
        </span>
      </header>
      <div className={`${RAIL_PANEL_BODY} text-12`}>
        {totalMinutes > 0 && (
          <div
            aria-hidden="true"
            className="flex h-1.5 w-full overflow-hidden rounded-full bg-bg-hover"
          >
            {rows.map((row) =>
              row.minutes !== null && row.minutes > 0 ? (
                <span
                  key={row.key}
                  data-testid={`v3-time-split-bar-${row.key}`}
                  className={`block h-1.5 ${row.fill}`}
                  style={{ width: `${String((row.minutes / totalMinutes) * 100)}%` }}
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
                <span className="text-text-secondary">{row.text}</span>
                {row.minutes !== null && totalMinutes > 0 && (
                  <span data-testid="v3-time-split-share" className="text-text-body">
                    {percentText(row.minutes / totalMinutes)}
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
