import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

// The stack board of the v3 Delivery tab (DCB-FR-007): each stack and its
// layers, the lowest layer on the trunk. This unit gives the region its place
// and each layer's unit and state from the record; the unit of the board
// fills the rest of it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function V3StackBoard({ record }: { record: DeliveryV3Record }) {
  return (
    <section
      data-region="stack-board"
      aria-label="Stacks"
      className="flex min-w-0 flex-1 flex-col gap-3 rounded-control border border-border bg-bg-surface p-3"
    >
      <h3 className={EYEBROW}>Stacks</h3>
      {record.stacks.length === 0 ? (
        <p className="text-13 text-text-secondary">No stack yet</p>
      ) : (
        <ul className="flex flex-wrap gap-4">
          {record.stacks.map((stack) => (
            <li key={stack.id} data-stack={stack.id} className="min-w-32 text-12">
              <p className="font-mono text-text-primary">
                {stack.id} <span className="text-text-secondary">{stack.repo}</span>
              </p>
              <ol className="mt-1 flex flex-col-reverse gap-1">
                {stack.layers.map((layer) => (
                  <li
                    key={layer.unit}
                    data-unit={layer.unit}
                    data-state={layer.state}
                    className="flex justify-between gap-3 text-text-body"
                  >
                    <span className="font-mono">{layer.unit}</span>
                    <span className="text-text-secondary">{layer.state}</span>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
