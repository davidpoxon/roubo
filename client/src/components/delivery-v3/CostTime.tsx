import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  durationText,
  percentText,
  selectCost,
  selectTimeSplit,
} from "@roubo/shared/delivery-v3/selectors/cost-time";
import { selectCostForecast } from "@roubo/shared/delivery-v3/selectors/forecast";
import {
  selectActiveRunTime,
  selectRunTime,
  type V3ActiveRunTime,
} from "@roubo/shared/delivery-v3/selectors/run-time";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The part "Cost and time" of the rail of the v3 Delivery tab (DCB-WU-003):
//
//   cost      the cost as the large figure, the soft budget beside it, and a
//             meter. With no budget the cost shows with `no soft budget` and
//             no meter; above the budget the text says by how much. A soft
//             budget stops nothing, so this part has no control.
//   run time  the run time as the large figure, `plan.est_run_minutes` beside
//             it, and a meter of the share of the estimate that has run
//   rows      the expected finish with how far the run is behind or ahead
//             while it runs (how far it was over or under once it completed),
//             the median time to merged and the idle share from `timings`
//
// A record of contract 3.2.0 has ranges in place of the single estimate
// (DCP-WU-003). The cost and the time then each show their forecast in total
// and the range of the confirmation. The time is the active run time, with the
// earliest finish. It has no meter and no word on how far it is behind, because
// a range has no one target. The waits stand apart, under "Not in the run time".
//
// The time split of the units is on the `digest` screen (see TimeSplit.tsx).
//
// `now` is the time of the server (the view's `now`), never the clock of the
// client. Each fact comes from the record.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const FIGURE = "font-mono text-16 font-medium text-text-primary";
const BESIDE = "min-w-0 text-right font-mono text-12 text-text-secondary";
const FACT = "min-w-0 text-right font-mono text-text-body";
const ROW = "flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 text-12";

export default function CostTime({ record, now }: { record: DeliveryV3Record; now: string }) {
  const active = selectActiveRunTime(record, now);
  return (
    <section data-testid="v3-cost-time" aria-labelledby="v3-cost-time-title" className={RAIL_PANEL}>
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="v3-cost-time-title" className={EYEBROW}>
          Cost and time
        </h3>
      </header>
      <div className={`${RAIL_PANEL_BODY} gap-3`}>
        <Cost record={record} />
        {active === null ? (
          <RunTime record={record} now={now} />
        ) : (
          <ActiveRunTime record={record} run={active} />
        )}
      </div>
    </section>
  );
}

function Row({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div data-testid={testId} className={ROW}>
      <dt className="text-text-secondary">{label}</dt>
      <dd className={FACT}>{value}</dd>
    </div>
  );
}

function Meter({ share, over, testId }: { share: number; over: boolean; testId: string }) {
  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      className="block h-1.5 w-full overflow-hidden rounded-full bg-bg-hover"
    >
      <span
        className={`block h-1.5 ${over ? "bg-danger" : "bg-accent"}`}
        style={{ width: `${String(Math.min(1, share) * 100)}%` }}
      />
    </span>
  );
}

function Cost({ record }: { record: DeliveryV3Record }) {
  const cost = selectCost(record);
  const forecast = selectCostForecast(record);
  const over = cost.overText !== null;
  return (
    <div data-testid="v3-cost" className="flex flex-col gap-1">
      <p className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
        <span data-testid="v3-cost-spent" className={FIGURE}>
          {cost.spentText}
        </span>{" "}
        <span data-testid="v3-cost-budget" className={BESIDE}>
          {cost.ofBudgetText}
        </span>
      </p>
      {cost.share !== null && <Meter share={cost.share} over={over} testId="v3-cost-meter" />}
      {over && (
        <p data-testid="v3-cost-over" className="text-12 text-danger-text">
          {cost.overText}
        </p>
      )}
      {forecast !== null && (
        <dl className="flex flex-col gap-1 pt-1">
          {forecast.totalText !== null && (
            <Row label="Forecast, in total" value={forecast.totalText} testId="v3-cost-forecast" />
          )}
          <Row
            label="At the confirmation"
            value={forecast.confirmationText}
            testId="v3-cost-confirmation"
          />
        </dl>
      )}
    </div>
  );
}

function ActiveRunTime({ record, run }: { record: DeliveryV3Record; run: V3ActiveRunTime }) {
  return (
    <>
      <div
        data-testid="v3-active-run-time"
        className="flex flex-col gap-1 border-t border-border pt-3"
      >
        <p className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
          <span data-testid="v3-active-run-time-value" className={FIGURE}>
            {run.valueText}
          </span>{" "}
          <span className={BESIDE}>active run time</span>
        </p>
        <dl className="flex flex-col gap-1 pt-1">
          {run.forecastText !== null && (
            <Row label="Forecast, in total" value={run.forecastText} testId="v3-run-forecast" />
          )}
          {run.confirmationText !== null && (
            <Row
              label="At the confirmation"
              value={run.confirmationText}
              testId="v3-run-confirmation"
            />
          )}
          {run.finishText !== null && (
            <Row label="Earliest finish" value={run.finishText} testId="v3-run-earliest-finish" />
          )}
          {run.finishedText !== null && (
            <Row label="Finished" value={run.finishedText} testId="v3-run-finished" />
          )}
          <Timings record={record} />
        </dl>
      </div>
      <div
        role="group"
        aria-labelledby="v3-run-waits-title"
        className="flex flex-col gap-1 border-t border-border pt-3"
      >
        <h4 id="v3-run-waits-title" className={EYEBROW}>
          Not in the run time
        </h4>
        <dl className="flex flex-col gap-1">
          <Row label="Wait for you" value={run.waits.operatorText} testId="v3-wait-operator" />
          <Row label="Other waits" value={run.waits.otherText} testId="v3-wait-other" />
          <Row label="Since the start" value={run.waits.sinceStartText} testId="v3-since-start" />
        </dl>
      </div>
    </>
  );
}

// The median time to merged and the idle share, where the record has them.
function Timings({ record }: { record: DeliveryV3Record }) {
  const split = selectTimeSplit(record);
  return (
    <>
      {split.medianMinutesToMerged !== null && (
        <Row
          label="Median to merged"
          value={durationText(split.medianMinutesToMerged)}
          testId="v3-median-merged"
        />
      )}
      {split.idleShare !== null && (
        <Row label="Idle share" value={percentText(split.idleShare)} testId="v3-idle-share" />
      )}
    </>
  );
}

function RunTime({ record, now }: { record: DeliveryV3Record; now: string }) {
  const run = selectRunTime(record, now);
  const behind = run.state === "running" && (run.behindMinutes ?? 0) > 0;
  return (
    <div data-testid="v3-run-time" className="flex flex-col gap-1">
      {run.state === "not_started" ? (
        <p data-testid="v3-run-time-value" className="text-12 text-text-secondary">
          {run.text}
        </p>
      ) : (
        <>
          <p className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
            <span data-testid="v3-run-time-value" className={FIGURE}>
              {run.valueText}
            </span>{" "}
            <span data-testid="v3-run-time-of" className={BESIDE}>
              {run.ofEstimateText}
            </span>
          </p>
          {run.share !== null && (
            <Meter share={run.share} over={false} testId="v3-run-time-meter" />
          )}
        </>
      )}
      <dl className="flex flex-col gap-1 pt-1">
        {run.state === "running" && run.finishText !== null && (
          <div className={ROW}>
            <dt className="text-text-secondary">Expected finish</dt>
            <dd className="min-w-0 text-right font-mono text-text-body">
              <span data-testid="v3-run-time-finish" data-finish-at={run.finishAt}>
                {run.finishText}
              </span>
              {run.behindText !== null && (
                <>
                  {", "}
                  <span
                    data-testid="v3-run-time-estimate"
                    className={behind ? "text-danger-text" : undefined}
                  >
                    {run.behindText}
                  </span>
                </>
              )}
            </dd>
          </div>
        )}
        {run.state === "ended" && run.finishedText !== null && (
          <div className={ROW}>
            <dt className="text-text-secondary">Finished</dt>
            <dd className="min-w-0 text-right font-mono text-text-body">
              <span data-testid="v3-run-time-finished">{run.finishedText}</span>
              {run.overText !== null && (
                <>
                  {", "}
                  <span data-testid="v3-run-time-estimate">{run.overText}</span>
                </>
              )}
            </dd>
          </div>
        )}
        {
          // A run that cannot say how far it is from the estimate says why
          // (`The plan has no run-time estimate.`), beside an expected finish
          // too. A complete run says how far it was over or under the
          // estimate beside the time of its end, or here when the record
          // holds no such time.
          run.state !== "not_started" &&
            run.estimateText !== null &&
            (run.state === "ended" ? run.finishedText === null : run.behindText === null) && (
              <div className={ROW}>
                <dt className="sr-only">Estimate</dt>
                <dd data-testid="v3-run-time-estimate" className="min-w-0 text-text-secondary">
                  {sentence(run.estimateText)}
                </dd>
              </div>
            )
        }
        <Timings record={record} />
      </dl>
    </div>
  );
}

/** A phrase as a sentence: `30 min over the estimate` reads `30 min over the estimate.` */
function sentence(text: string): string {
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return capital.endsWith(".") ? capital : `${capital}.`;
}
