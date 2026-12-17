import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectSummary } from "@roubo/shared/delivery-v3/selectors/summary";

// The summary of a delivery of contract 3 at its end (DCB-WU-012), in the
// place of the stack board: on the `approval` screen, where the delivery waits
// for the final approval of the strip, and on the `complete` screen, once the
// kernel applied it. It counts the units, the merged pull requests, the gates
// and the decisions, with the cost and the run time (see selectors/summary.ts).

export default function V3Summary({ record, now }: { record: DeliveryV3Record; now: string }) {
  const summary = selectSummary(record, now);
  return (
    <section
      data-region="summary"
      data-phase={record.phase}
      aria-labelledby="v3-summary-title"
      className="flex min-w-0 flex-1 flex-col gap-3 self-stretch rounded-control border border-border bg-bg-surface p-4"
    >
      <h3 id="v3-summary-title" className="text-16 font-semibold text-text-primary">
        {summary.title}
      </h3>
      {summary.text !== "" && <p className="text-13 text-text-body">{summary.text}</p>}
      <dl className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {summary.facts.map((fact) => (
          <div
            key={fact.key}
            data-testid={`v3-summary-${fact.key}`}
            className="flex min-w-0 flex-col gap-0.5 rounded-control border border-border bg-bg-base p-3"
          >
            <dt className="font-mono text-11 font-medium uppercase tracking-label text-text-secondary">
              {fact.label}
            </dt>
            <dd className="break-words text-14 font-medium text-text-primary">{fact.text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
