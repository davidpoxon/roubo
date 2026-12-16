import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

// The rail beside the stack board of the v3 Delivery tab (DCB-FR-007). This
// unit gives the region its place and the questions of the decisions that
// wait; the unit of the rail fills it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function V3Rail({ record }: { record: DeliveryV3Record }) {
  const waiting = record.decisions.filter((decision) => decision.status === "raised");
  return (
    <aside
      data-region="rail"
      aria-label="Decisions"
      className="flex w-full shrink-0 flex-col gap-2 rounded-control border border-border bg-bg-surface p-3 lg:w-80"
    >
      <h3 className={EYEBROW}>
        Decisions <span className="text-text-primary">{waiting.length}</span>
      </h3>
      {waiting.map((decision) => (
        <p key={decision.id} className="text-13 text-text-body">
          <span className="font-mono text-text-secondary">{decision.unit ?? decision.id}</span>{" "}
          {decision.question}
        </p>
      ))}
    </aside>
  );
}
