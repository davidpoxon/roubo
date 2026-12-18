import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectSummary } from "@roubo/shared/delivery-v3/selectors/summary";
import { RAIL_PANEL, RAIL_PANEL_HEADER } from "./panel-classes";

// The summary of a delivery of contract 3 at its end (DCB-WU-012), in the
// place of the stack board: on the `approval` screen, where the delivery waits
// for the final approval of the strip, and on the `complete` screen, once the
// kernel applied it. One panel, as high as its content, says what the
// delivery made: the units that merged, the cases of each gate, who took the
// decisions and the changes of the spec (see selectors/summary.ts). The strip
// holds the approval, and the rail the cost and the run time.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function V3Summary({ record }: { record: DeliveryV3Record }) {
  const summary = selectSummary(record);
  return (
    <div data-region="summary" data-phase={record.phase} className="flex min-w-0 flex-1 flex-col">
      <section aria-labelledby="v3-summary-title" className={RAIL_PANEL}>
        <header className={RAIL_PANEL_HEADER}>
          <h3 id="v3-summary-title" className={EYEBROW}>
            What the delivery made
          </h3>
          <span data-testid="v3-summary-count" className="text-12 text-text-secondary">
            {summary.countText}
          </span>
        </header>
        <dl className="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 p-3 text-13">
          {summary.facts.map((fact) => (
            <div
              key={fact.key}
              data-testid="v3-summary-fact"
              data-fact={fact.key}
              className="contents"
            >
              <dt className="text-text-secondary">{fact.label}</dt>
              <dd className="min-w-0 break-words text-text-body">{fact.text}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
