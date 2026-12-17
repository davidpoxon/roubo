import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectBoard, type BoardStack } from "@roubo/shared/delivery-v3/selectors/board";
import { focusRing } from "../ui/focus-ring";
import StackLayer from "./StackLayer";

// The stack board of the v3 Delivery tab (DCB-WU-002, the `delivery` screen):
// each stack of the record is a column on the trunk, and its layers go up from
// the trunk in the order of the record (see selectors/board.ts for the order,
// the folds and the texts).
//
// Scroll. The board fills the height left in the tab and scrolls inside its
// panel, so the page gets no scrollbar from it. It opens at the trunk once for
// each mount. A new record keeps the scroll position, and the name of each
// stack stays at the top of the panel while it scrolls (DCB-TC-028).
//
// Folds. The open folds are kept by stack id, so a new record keeps a fold
// open (DCB-TC-029).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const MERGED_SHOWN = 3;

export default function StackBoard({
  record,
  now,
  forgeOrigin,
  onSelect,
}: {
  record: DeliveryV3Record;
  now: string;
  // The forge origin of the project (see DeliveryV3View.forgeOrigin).
  forgeOrigin?: string | undefined;
  onSelect: (unit: string) => void;
}) {
  const board = useMemo(() => selectBoard(record, now, forgeOrigin), [record, now, forgeOrigin]);
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());
  const scroller = useRef<HTMLDivElement>(null);
  const opened = useRef(false);

  // Open at the trunk once for each mount, as soon as the panel shows a
  // stack. Each later render keeps the position the operator scrolled to.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (opened.current || element === null) return;
    element.scrollTop = element.scrollHeight;
    opened.current = true;
  });

  function toggleFold(stack: string): void {
    setOpenFolds((open) => {
      const next = new Set(open);
      if (next.has(stack)) next.delete(stack);
      else next.add(stack);
      return next;
    });
  }

  return (
    <section
      data-region="stack-board"
      aria-label="Stacks"
      className="flex min-h-64 min-w-0 flex-1 flex-col self-stretch rounded-control border border-border bg-bg-surface lg:min-h-0"
    >
      <h3 className={`${EYEBROW} px-3 pt-3 pb-1`}>Stacks</h3>
      {board.stacks.length === 0 ? (
        <p className="px-3 pb-3 text-13 text-text-secondary">No stack yet</p>
      ) : (
        <div
          ref={scroller}
          data-testid="stack-board-scroll"
          tabIndex={0}
          role="group"
          aria-label="Stacks on the trunk"
          className={`min-h-0 flex-1 overflow-auto ${focusRing}`}
        >
          <div className="flex min-h-full w-max min-w-full gap-3 px-3">
            {board.stacks.map((stack) => (
              <StackColumn
                key={stack.id}
                stack={stack}
                foldOpen={openFolds.has(stack.id)}
                onToggleFold={() => toggleFold(stack.id)}
                onSelect={onSelect}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function StackColumn({
  stack,
  foldOpen,
  onToggleFold,
  onSelect,
}: {
  stack: BoardStack;
  foldOpen: boolean;
  onToggleFold: () => void;
  onSelect: (unit: string) => void;
}) {
  const folded = new Set(stack.folded);
  const firstPlanned = stack.layers.find((layer) => layer.state === "planned")?.unit;
  const shown = foldOpen ? stack.layers : stack.layers.filter((layer) => !folded.has(layer.unit));
  const foldId = `stack-fold-${stack.id}`;

  return (
    <section
      data-stack={stack.id}
      data-can-merge={stack.canMerge}
      data-testid="stack-column"
      aria-label={`Stack ${stack.id}`}
      className="flex w-64 shrink-0 flex-col"
    >
      <header
        data-testid="stack-name"
        className="sticky top-0 z-10 flex min-w-0 items-baseline gap-2 border-b border-border bg-bg-surface py-2"
      >
        <span className="shrink-0 font-mono text-12 font-medium text-text-primary">{stack.id}</span>
        <span className="min-w-0 truncate text-11 text-text-secondary" title={stack.repo}>
          {stack.repo}
        </span>
        {stack.status !== "open" && (
          <span className="ml-auto shrink-0 text-11 text-text-secondary">{stack.status}</span>
        )}
      </header>
      {stack.layers.length === 0 ? (
        <p data-testid="stack-no-open" className="mt-auto py-2 text-12 text-text-secondary">
          No open layer
        </p>
      ) : (
        <ol id={foldId} className="mt-auto flex flex-col-reverse gap-2 py-2">
          {shown.map((layer) => (
            <Fragment key={layer.unit}>
              <StackLayer layer={layer} onSelect={onSelect} />
              {layer.unit === firstPlanned && stack.folded.length > 0 && (
                <li>
                  <button
                    type="button"
                    data-testid="stack-fold"
                    aria-expanded={foldOpen}
                    aria-controls={foldId}
                    onClick={onToggleFold}
                    className={`w-full rounded-control border border-dashed border-border-strong px-2 py-1 text-left text-11 text-text-secondary hover:bg-bg-hover ${focusRing}`}
                  >
                    {foldOpen
                      ? `Fold ${stack.folded.length} planned`
                      : `${stack.folded.length} more planned`}
                  </button>
                </li>
              )}
            </Fragment>
          ))}
        </ol>
      )}
      <Trunk stack={stack} />
    </section>
  );
}

// The trunk under a column: the count of its merged layers and the newest of
// them by name. The full list is in the `title` of the line.
function Trunk({ stack }: { stack: BoardStack }) {
  const newest = stack.merged.slice(-MERGED_SHOWN).reverse();
  const more = stack.merged.length - newest.length;
  return (
    <footer
      data-testid="stack-trunk"
      data-merged={stack.merged.join(" ")}
      className="sticky bottom-0 z-10 flex min-w-0 flex-wrap items-baseline gap-x-2 border-t-2 border-border-strong bg-bg-surface py-2 text-11"
    >
      <span className={EYEBROW}>trunk</span>
      <span className="text-text-body">{stack.merged.length} merged</span>
      {newest.length > 0 && (
        <span
          className="min-w-0 truncate font-mono text-text-secondary"
          title={stack.merged.join(", ")}
        >
          {newest.join(", ")}
          {more > 0 && ` and ${more} more`}
        </span>
      )}
    </footer>
  );
}
