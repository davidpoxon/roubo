import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  selectActuals,
  selectSummary,
  type ActualValue,
} from "@roubo/shared/delivery-v3/selectors/summary";
import { RAIL_PANEL, RAIL_PANEL_HEADER } from "./panel-classes";

// The summary of a delivery of contract 3 at its end (DCB-WU-012), in the
// place of the stack board: on the `approval` screen, where the delivery waits
// for the final approval of the strip, and on the `complete` screen, once the
// kernel applied it. The first panel, as high as its content, says what the
// delivery made: the units that merged, the cases of each gate, who took the
// decisions and the changes of the spec (see selectors/summary.ts). The strip
// holds the approval, and the rail the cost and the run time.
//
// A complete delivery of contract 3.2.0 has a second panel (DCP-WU-003): each
// actual value beside the forecast at two thirds of the units and the range of
// the confirmation, and in words whether it was inside that range.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function V3Summary({ record }: { record: DeliveryV3Record }) {
  const summary = selectSummary(record);
  const actuals = selectActuals(record);
  return (
    <div
      data-region="summary"
      data-phase={record.phase}
      className="flex min-w-0 flex-1 flex-col gap-3"
    >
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
      {actuals !== null && <Actuals values={actuals} />}
    </div>
  );
}

const HEAD = "py-1 pr-4 text-left text-12 font-medium text-text-secondary";
const CELL = "py-1 pr-4 align-baseline";

function Actuals({ values }: { values: readonly ActualValue[] }) {
  return (
    <section aria-labelledby="v3-actuals-title" className={RAIL_PANEL}>
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="v3-actuals-title" className={EYEBROW}>
          Actual values
        </h3>
        <span className="text-12 text-text-secondary">beside what was expected</span>
      </header>
      <div className="p-3">
        <table aria-labelledby="v3-actuals-title" className="w-full text-13">
          <thead>
            <tr>
              <td />
              <th scope="col" className={HEAD}>
                Actual
              </th>
              <th scope="col" className={HEAD}>
                Forecast at two thirds
              </th>
              <th scope="col" className={HEAD}>
                At the confirmation
              </th>
              <th scope="col" className={HEAD}>
                Against the range
              </th>
            </tr>
          </thead>
          <tbody>
            {values.map((value) => (
              <tr key={value.key} data-value={value.key} className="border-t border-border">
                <th scope="row" className={`${CELL} text-left font-normal text-text-secondary`}>
                  {value.label}
                </th>
                <td className={`${CELL} font-mono font-medium text-text-primary`}>
                  {value.actualText}
                </td>
                <td className={`${CELL} text-text-body`}>
                  {value.forecastText === null ? (
                    <span className="text-text-secondary">no forecast</span>
                  ) : (
                    <span className="font-mono">{value.forecastText}</span>
                  )}
                </td>
                <td className={`${CELL} text-text-body`}>
                  <span className="font-mono">{value.rangeText}</span>
                  {value.key === "operator_wait" && (
                    <span className="block text-12 text-text-secondary">
                      from the past deliveries
                    </span>
                  )}
                </td>
                <td className={`${CELL} text-text-body`}>{value.resultText ?? "not known"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
