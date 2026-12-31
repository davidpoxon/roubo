import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectAgentWork, type AgentWork } from "@roubo/shared/delivery-v3/selectors/agent-work";
import { selectBoard, type BoardStack } from "@roubo/shared/delivery-v3/selectors/board";
import { selectMergeHeld } from "@roubo/shared/delivery-v3/selectors/host";
import { useViewClock } from "../../hooks/useViewClock";
import { focusRing } from "../ui/focus-ring";
import { STATUS_DOT_CLASSES } from "../ui/styles";
import StackLayer from "./StackLayer";

// The stack board of the v3 Delivery tab (DCB-WU-002, the `delivery` screen):
// each stack of the record is a column on the trunk, and its layers go up from
// the trunk in the order of the record (see selectors/board.ts for the order,
// the folds and the texts). One trunk bar closes the panel under the columns:
// it counts the merged units of the record and names them in the order of
// the record, which holds no time of a merge.
//
// Scroll. The board fills the height left in the tab and scrolls inside its
// panel, so the page gets no scrollbar from it. It opens at the trunk once for
// each mount, as soon as the Delivery tab shows. A new record keeps the scroll position, and the name of each
// stack stays at the top of the panel while it scrolls (DCB-TC-028).
//
// Folds. The open folds are kept by stack id, so a new record keeps a fold
// open (DCB-TC-029). A board that comes back after the view of a planned layer
// opens the fold of that layer, so the layer can take the focus.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const MERGED_SHOWN = 8;

export default function StackBoard({
  record,
  now,
  activity = null,
  forgeOrigin,
  countOn = true,
  shownUnit = null,
  onSelect,
}: {
  record: DeliveryV3Record;
  now: string;
  // What the agents do right now, or null when it is not known.
  activity?: DeliveryV3Activity | null;
  // False keeps the time of the view (a screen fixture).
  countOn?: boolean;
  // The forge origin of the project (see DeliveryV3View.forgeOrigin).
  forgeOrigin?: string | undefined;
  // The unit whose layer the board shows as it mounts, also from a fold.
  shownUnit?: string | null;
  onSelect: (unit: string) => void;
}) {
  const board = useMemo(() => selectBoard(record, now, forgeOrigin), [record, now, forgeOrigin]);
  // The stop of the host counts on each second, as the line "Main session"
  // does, so the card says that the operator can merge as soon as the line
  // names the stop. So does the time of each agent. The other ages of the board
  // stay at the time of the view.
  const clock = useViewClock(now, countOn);
  const mergeHeld = selectMergeHeld(record, clock);
  const work = useMemo(() => selectAgentWork(record, clock), [record, clock]);
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        board.stacks
          .filter((stack) => shownUnit !== null && stack.folded.includes(shownUnit))
          .map((stack) => stack.id),
      ),
  );
  const scroller = useRef<HTMLDivElement>(null);
  const opened = useRef(false);

  // Open at the trunk once for each mount, as soon as the panel has a height: a
  // board behind another tab of the bench has none. Each later render keeps the
  // position the operator scrolled to.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (opened.current || element === null || element.scrollHeight === 0) return;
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
      <header className="flex flex-wrap items-baseline gap-x-2 border-b border-border px-3 py-2">
        <h3 className={EYEBROW}>Stacks</h3>
        <span className="text-12 text-text-secondary">the lowest layer stands on the trunk</span>
      </header>
      {board.stacks.length === 0 ? (
        <p className="flex-1 p-3 text-13 text-text-secondary">No stack yet</p>
      ) : (
        <div
          ref={scroller}
          data-testid="stack-board-scroll"
          tabIndex={0}
          role="group"
          aria-label="Stacks on the trunk"
          className={`min-h-0 flex-1 overflow-auto ${focusRing}`}
        >
          <div className="grid min-h-full min-w-full auto-cols-[minmax(10rem,1fr)] grid-flow-col gap-3 px-3">
            {board.stacks.map((stack) => (
              <StackColumn
                key={stack.id}
                stack={stack}
                mergeHeld={mergeHeld}
                work={work}
                activity={activity}
                clock={clock}
                foldOpen={openFolds.has(stack.id)}
                onToggleFold={() => toggleFold(stack.id)}
                onSelect={onSelect}
              />
            ))}
          </div>
        </div>
      )}
      <Trunk merged={board.merged} />
    </section>
  );
}

function StackColumn({
  stack,
  mergeHeld,
  work,
  activity,
  clock,
  foldOpen,
  onToggleFold,
  onSelect,
}: {
  stack: BoardStack;
  mergeHeld: "host" | "ledger" | null;
  // Each agent that runs, of any unit.
  work: readonly AgentWork[];
  activity: DeliveryV3Activity | null;
  // The time that counts on, for the agents.
  clock: string;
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
      data-merged={stack.merged.join(" ")}
      data-testid="stack-column"
      aria-label={`Stack ${stack.id}`}
      className="flex min-w-0 flex-col"
    >
      <header
        data-testid="stack-name"
        className="sticky top-0 z-10 flex min-w-0 items-baseline gap-2 bg-bg-surface pb-1 pt-2"
      >
        <span className="shrink-0 font-mono text-12 text-text-primary">{stack.id}</span>
        <span className="min-w-0 truncate font-mono text-11 text-text-secondary" title={stack.repo}>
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
        <ol id={foldId} className="mt-auto flex flex-col-reverse gap-1.5 pb-3">
          {shown.map((layer) => (
            <Fragment key={layer.unit}>
              <StackLayer
                layer={layer}
                mergeHeld={mergeHeld}
                work={work.filter((one) => one.unit === layer.unit)}
                activity={activity}
                clock={clock}
                onSelect={onSelect}
              />
              {layer.unit === firstPlanned && stack.folded.length > 0 && (
                <li>
                  <button
                    type="button"
                    data-testid="stack-fold"
                    aria-expanded={foldOpen}
                    aria-controls={foldId}
                    onClick={onToggleFold}
                    className={`w-full rounded-control border border-dashed border-border-strong px-2 py-0.5 text-12 font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary ${focusRing}`}
                  >
                    {foldOpen
                      ? `Fold ${stack.folded.length} planned`
                      : `+${stack.folded.length} planned`}
                  </button>
                </li>
              )}
            </Fragment>
          ))}
        </ol>
      )}
    </section>
  );
}

// The trunk of the board, under the columns: the count of the merged units of
// the record and the last of them by name, in the order of the record, each
// with the dot of a merged layer. A layer merges from the bottom of its stack,
// so the last units of the record are the ones that merged last in a stack,
// but the record holds no time of a merge, and the line claims no order by
// time. The full list is in the `title` of the line.
function Trunk({ merged }: { merged: readonly string[] }) {
  const shown = merged.slice(-MERGED_SHOWN);
  const more = merged.length - shown.length;
  return (
    <footer
      data-testid="board-trunk"
      data-merged={merged.join(" ")}
      title={merged.length === 0 ? undefined : merged.join(", ")}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t-2 border-border-control px-3 py-2 text-12"
    >
      <span className={EYEBROW}>trunk</span>
      <span className="text-text-secondary">
        {merged.length} merged{shown.length > 0 ? ":" : ""}
      </span>
      {shown.map((unit) => (
        <span key={unit} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_CLASSES.active}`}
          />
          <span className="font-mono text-text-body">{unit}</span>
        </span>
      ))}
      {more > 0 && <span className="text-text-secondary">and {more} more</span>}
    </footer>
  );
}
