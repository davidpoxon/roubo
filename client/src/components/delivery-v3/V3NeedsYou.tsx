import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

// The strip of what needs the operator, under the line "Main session" of the
// v3 Delivery tab (DCB-FR-007). This unit gives the region its place and the
// count of the decisions that wait; the unit of the strip fills it.

export default function V3NeedsYou({ record }: { record: DeliveryV3Record }) {
  const waiting = record.decisions.filter((decision) => decision.status === "raised").length;
  return (
    <section
      data-region="needs-you"
      aria-label="Needs you"
      className="rounded-control border border-border bg-bg-surface px-3 py-2 text-13 text-text-body"
    >
      {waiting === 0
        ? "Nothing waits for you now"
        : `${waiting} ${waiting === 1 ? "decision waits" : "decisions wait"} for you`}
    </section>
  );
}
