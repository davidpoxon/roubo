import { useEffect, useRef, useState } from "react";
import type { DecisionCardModel } from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import Button from "../ui/Button";
import DecisionCard from "./DecisionCard";
import { NO_DRAFT, type DecisionDraft } from "./decision-draft";

// The decisions that wait for the operator, one at a time (#2196). It fills the
// row of the decision item in the strip (see the grid of NeedsYouStrip): beside
// the title, the place in the queue with a button to the one before and the next
// one, and under them the card of one decision.
//
// An answer takes its decision out of `cards`, and the one that stood behind it
// takes its place. The focus goes with it, so the operator answers one after the
// other with the keyboard. A new decision does not move the one that shows. The queue
// keeps what the operator typed on each card, so a step to another one loses nothing.

export default function DecisionQueue({
  cards,
  view,
  projectId,
  benchId,
  primary,
}: {
  // The decisions, the oldest first. There is one or more.
  cards: readonly DecisionCardModel[];
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  // The queue holds the one primary action of the tab.
  primary: boolean;
}) {
  // The decision that shows, with its place, for the time that it is gone.
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const found = cards.findIndex((card) => card.id === shown.id);
  const index = found === -1 ? Math.min(shown.index, cards.length - 1) : found;
  const card = cards[index];
  const id = card?.id ?? null;
  if (id !== shown.id || index !== shown.index) setShown({ id, index });

  const [drafts, setDrafts] = useState<Readonly<Record<string, DecisionDraft>>>({});

  const queue = useRef<HTMLDivElement>(null);
  // Whether the queue has the focus. React sends no blur for a button that it
  // removes, so this stays true when the answered card leaves with the focus.
  const focused = useRef(false);
  useEffect(() => {
    const element = queue.current;
    if (!focused.current || element === null || element.contains(document.activeElement)) return;
    element.querySelector<HTMLElement>("article")?.focus();
  }, [id]);

  if (card === undefined) return null;
  const step = (to: number) => setShown({ id: cards[to]?.id ?? null, index: to });
  return (
    <div
      ref={queue}
      data-testid="decision-queue"
      className="contents"
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
      }}
    >
      {cards.length > 1 && (
        <div
          role="group"
          aria-label="Decisions"
          className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:row-start-1"
        >
          <Button size="sm" isHeld={index === 0} onPress={() => step(index - 1)}>
            Previous
          </Button>
          <span aria-live="polite" className="font-mono text-12 text-text-secondary">
            {index + 1} of {cards.length}
          </span>
          <Button size="sm" isHeld={index === cards.length - 1} onPress={() => step(index + 1)}>
            Next
          </Button>
        </div>
      )}
      <div className="col-start-2 min-w-0 sm:col-span-2 sm:col-start-2">
        <DecisionCard
          key={card.id}
          card={card}
          record={view.record}
          controls={view.controls}
          projectId={projectId}
          benchId={benchId}
          primary={primary}
          draft={drafts[card.id] ?? NO_DRAFT}
          onDraft={(draft) => setDrafts((kept) => ({ ...kept, [card.id]: draft }))}
        />
      </div>
    </div>
  );
}
