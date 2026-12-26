import { useId } from "react";
import type { PlanEstimatesModel } from "@roubo/shared/delivery-v3/selectors/plan";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel of the estimates on the plan confirmation (DCP-WU-002): the cost,
// the time of the agents and the run time, each as a rough range from the past
// deliveries, and what the ranges leave out. A model with no price stands in a
// neutral note: it is a gap of the price file, and no fault of the plan. A plan
// before contract 3.2.0 shows one value for each figure, and none of the notes.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const KV = "grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-13";
const NOTE = "text-12 text-text-secondary";

function Figure({
  label,
  value,
  testId,
  strong = false,
}: {
  label: string;
  value: string;
  testId: string;
  strong?: boolean;
}) {
  return (
    <div className="contents">
      <dt className="text-text-secondary">{label}</dt>
      <dd
        data-testid={testId}
        className={`min-w-0 tabular-nums ${strong ? "font-medium text-text-primary" : "text-text-body"}`}
      >
        {value}
      </dd>
    </div>
  );
}

export default function PlanEstimates({ estimates }: { estimates: PlanEstimatesModel }) {
  const titleId = useId();
  const apartId = useId();
  const unpricedId = useId();
  return (
    <section aria-labelledby={titleId} className={RAIL_PANEL}>
      <header className={RAIL_PANEL_HEADER}>
        <h3 id={titleId} className={EYEBROW}>
          Estimates
        </h3>
        {estimates.sourceText !== null && (
          <>
            <span className="rounded-sm bg-bg-hover px-1.5 py-px text-11 text-text-body">
              rough
            </span>
            <span className="ml-auto font-mono text-11 text-text-secondary">
              {estimates.sourceText}
            </span>
          </>
        )}
      </header>
      <div className={RAIL_PANEL_BODY}>
        <dl data-testid="plan-estimates" className={KV}>
          <Figure label="Cost" value={estimates.costText} testId="plan-estimate-cost" strong />
          <Figure
            label="Agent time"
            value={estimates.agentTimeText}
            testId="plan-estimate-agent-time"
          />
          <Figure
            label={estimates.runTimeLabel}
            value={estimates.runTimeText}
            testId="plan-estimate-run-time"
            strong
          />
        </dl>
        {estimates.noteText !== null && <p className={NOTE}>{estimates.noteText}</p>}
        {estimates.unpriced !== null && (
          <div
            role="note"
            aria-labelledby={unpricedId}
            className="flex flex-col gap-1 rounded-control border border-border-strong bg-bg-base p-3 text-12"
          >
            <p id={unpricedId} className="text-13 font-medium text-text-primary">
              {estimates.unpriced.title}
            </p>
            <p className="break-words text-text-body">{estimates.unpriced.text}</p>
          </div>
        )}
        {estimates.apart !== null && (
          <div
            role="group"
            aria-labelledby={apartId}
            className="flex flex-col gap-2 border-t border-border pt-3"
          >
            <h4 id={apartId} className={EYEBROW}>
              Not in the estimates
            </h4>
            <dl className={KV}>
              <Figure
                label="Fix units"
                value={estimates.apart.fixText}
                testId="plan-estimate-fix"
              />
              <Figure
                label="Wait for you"
                value={estimates.apart.waitText}
                testId="plan-estimate-wait"
              />
            </dl>
            <p className={NOTE}>
              These two come from the past deliveries alone. No input of the plan predicts them.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
