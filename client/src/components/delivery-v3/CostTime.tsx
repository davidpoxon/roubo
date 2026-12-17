import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  V3_TIME_PARTS,
  V3_TIME_PART_LABELS,
  durationText,
  percentText,
  selectCost,
  selectTimeSplit,
  type V3TimePart,
} from "@roubo/shared/delivery-v3/selectors/cost-time";
import { selectRunTime } from "@roubo/shared/delivery-v3/selectors/run-time";

// The part "Cost and time" of the rail of the v3 Delivery tab (DCB-WU-003):
//
//   cost      the cost against the soft budget, with a meter. With no budget
//             the cost shows alone; above the budget the text says by how much.
//             A soft budget stops nothing, so this part has no control.
//   run time  the run time against `plan.est_run_minutes`, with the expected
//             finish and how far the run is behind or ahead while it runs, and
//             how far it was over or under once it completed
//   time      the time split of the units, from `phase_times`, with a bar and
//             one line for each part, and the idle share and the median time
//             to merged from `timings`
//
// `now` is the time of the server (the view's `now`), never the clock of the
// client. Each fact comes from the record.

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

export default function CostTime({ record, now }: { record: DeliveryV3Record; now: string }) {
  return (
    <section
      data-testid="v3-cost-time"
      aria-labelledby="v3-cost-time-title"
      className="flex flex-col gap-3 border-t border-border pt-3"
    >
      <h3 id="v3-cost-time-title" className={EYEBROW}>
        Cost and time
      </h3>
      <Cost record={record} />
      <RunTime record={record} now={now} />
      <TimeSplit record={record} />
    </section>
  );
}

function Cost({ record }: { record: DeliveryV3Record }) {
  const cost = selectCost(record);
  const over = cost.overText !== null;
  return (
    <div data-testid="v3-cost" className="flex flex-col gap-1 text-12">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-text-secondary">Cost</span>
        <span data-testid="v3-cost-spent" className="font-mono text-text-primary">
          {cost.text}
        </span>
      </div>
      {cost.share !== null && (
        <span
          aria-hidden="true"
          data-testid="v3-cost-meter"
          className="block h-1.5 w-full overflow-hidden rounded-full bg-bg-hover"
        >
          <span
            className={`block h-1.5 ${over ? "bg-danger" : "bg-accent"}`}
            style={{ width: `${String(Math.min(1, cost.share) * 100)}%` }}
          />
        </span>
      )}
      <span data-testid="v3-cost-budget" className="text-text-secondary">
        {cost.budgetText}
      </span>
      {over && (
        <span data-testid="v3-cost-over" className="text-danger-text">
          {cost.overText}
        </span>
      )}
    </div>
  );
}

function RunTime({ record, now }: { record: DeliveryV3Record; now: string }) {
  const run = selectRunTime(record, now);
  return (
    <dl data-testid="v3-run-time" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-12">
      <dt className="text-text-secondary">Run time</dt>
      <dd data-testid="v3-run-time-value" className="min-w-0 text-right font-mono text-text-body">
        {run.text}
      </dd>
      {run.state === "running" && run.finishText !== null && (
        <>
          <dt className="text-text-secondary">Expected finish</dt>
          <dd
            data-testid="v3-run-time-finish"
            data-finish-at={run.finishAt}
            className="min-w-0 text-right font-mono text-text-body"
          >
            {run.finishText}
          </dd>
        </>
      )}
      {run.state !== "not_started" && run.estimateText !== null && (
        <dd
          data-testid="v3-run-time-estimate"
          className={`col-span-2 min-w-0 ${
            run.state === "running" && (run.behindMinutes ?? 0) > 0
              ? "text-danger-text"
              : "text-text-secondary"
          }`}
        >
          {sentence(run.estimateText)}
        </dd>
      )}
    </dl>
  );
}

function TimeSplit({ record }: { record: DeliveryV3Record }) {
  const split = selectTimeSplit(record);
  return (
    <div data-testid="v3-time-split" className="flex flex-col gap-2 text-12">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-text-secondary">Time of the units</span>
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
        {split.idleShare !== null && (
          <div data-testid="v3-time-split-idle" className="flex justify-between gap-3">
            <dt className="text-text-secondary">No agent working</dt>
            <dd className="font-mono text-text-body">{percentText(split.idleShare)} of the run</dd>
          </div>
        )}
        {split.medianMinutesToMerged !== null && (
          <div data-testid="v3-time-split-median" className="flex justify-between gap-3">
            <dt className="text-text-secondary">Median to merged</dt>
            <dd className="font-mono text-text-body">
              {durationText(split.medianMinutesToMerged)}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** A phrase as a sentence: `20 min behind the estimate` reads `20 min behind the estimate.` */
function sentence(text: string): string {
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return capital.endsWith(".") ? capital : `${capital}.`;
}
