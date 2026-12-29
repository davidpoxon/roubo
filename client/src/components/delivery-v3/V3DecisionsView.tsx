import { useEffect, useRef } from "react";
import {
  selectDecisionCards,
  type DecisionCardModel,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useSentDecisions } from "../../hooks/useSentDecisions";
import { useV3Control } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import AcceptAll from "./AcceptAll";
import DecisionCard from "./DecisionCard";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
// DESIGN.md Count badge: accent-text on accent-muted.
const COUNT =
  "rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

// The `decisions` screen of the v3 Delivery tab (DCB-WU-010), in the
// `decisions` region under the header and the line "Main session": the button
// that goes back to the board, then two columns.
//
//   column 1   the panel "Decisions" with the count of the decisions that
//              need the operator, the oldest first. The ones that the judge
//              answers follow them, then the closed ones, the newest first, so a card stays in sight with
//              its answer and its author once the kernel applies the answer
//   column 2   the panel "Decided for you" with each decision that an agent
//              or the judge took, while one waits, and "Accept all" (#2196)
//
// An entry of the rail opens this screen on its decision: its card comes into
// view and holds the one primary action of the view (its recommended option,
// "Send the answer" or "Accept the review"). With no decision named, the oldest
// open card with no answer on its way holds it. The panels are as high as their content, and the region scrolls.

const ITEMS = "flex min-w-0 flex-col divide-y divide-border";
const ITEM = "py-3 first:pt-0 last:pb-0";

export default function V3DecisionsView({
  view,
  projectId,
  benchId,
  decision = null,
  onBack,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  // The decision the screen opens on, or null.
  decision?: string | null;
  onBack: () => void;
}) {
  const { record, controls } = view;
  const cards = selectDecisionCards(record);
  const opened = useRef<HTMLLIElement | null>(null);
  const { sent } = useV3Control(projectId, benchId);
  const answered = useSentDecisions(view, sent);
  // The ones whose answer the kernel has not read need nothing now.
  const waiting = cards.waiting.filter((card) => !answered.has(card.id));
  const toReview = cards.decided.filter((card) => !answered.has(card.id));
  const focus = decision ?? waiting[0]?.id ?? toReview[0]?.id ?? null;

  useEffect(() => {
    opened.current?.scrollIntoView?.({ block: "nearest" });
  }, [decision]);

  const taken = cards.decided;
  const listed = [...cards.waiting, ...cards.judging, ...cards.closed];

  function items(list: DecisionCardModel[], label: string) {
    return (
      <ol aria-label={label} className={ITEMS}>
        {list.map((card) => (
          <li
            key={card.id}
            ref={card.id === focus ? opened : undefined}
            data-opened={card.id === focus}
            className={ITEM}
          >
            <DecisionCard
              card={card}
              record={record}
              controls={controls}
              projectId={projectId}
              benchId={benchId}
              primary={card.id === focus && !card.judging}
            />
          </li>
        ))}
      </ol>
    );
  }

  return (
    <section
      data-region="decisions"
      aria-label="Decisions and gate cases"
      tabIndex={0}
      className={`flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto rounded-control ${focusRing}`}
    >
      <div>
        <Button size="sm" onPress={onBack} data-testid="v3-decisions-back">
          Back to the board
        </Button>
      </div>
      <div className="flex min-w-0 flex-col items-stretch gap-4 lg:flex-row lg:items-start">
        <section
          data-testid="v3-decisions"
          aria-labelledby="v3-decisions-title"
          className={`${RAIL_PANEL} flex-1`}
        >
          <header className={RAIL_PANEL_HEADER}>
            <h3 id="v3-decisions-title" className={EYEBROW}>
              Decisions
            </h3>
            <span data-testid="v3-decisions-count" className={COUNT}>
              <span className="sr-only">Decisions that wait for you: </span>
              {waiting.length}
            </span>
          </header>
          <div className={RAIL_PANEL_BODY}>
            {listed.length === 0 ? (
              <p className="text-13 text-text-secondary">
                {taken.length === 0
                  ? "The delivery has no decision."
                  : "No decision waits for an answer."}
              </p>
            ) : (
              items(listed, "Decisions")
            )}
          </div>
        </section>
        {taken.length > 0 && (
          <div className="flex w-full min-w-0 shrink-0 flex-col gap-4 lg:w-96">
            <section
              data-testid="v3-decisions-review"
              aria-labelledby="v3-decisions-review-title"
              className={RAIL_PANEL}
            >
              <header className={RAIL_PANEL_HEADER}>
                <h3 id="v3-decisions-review-title" className={EYEBROW}>
                  Decided for you
                </h3>
                <span className="text-12 text-text-secondary">the work went on</span>
              </header>
              <div className={RAIL_PANEL_BODY}>
                <AcceptAll
                  cards={toReview}
                  record={record}
                  projectId={projectId}
                  benchId={benchId}
                />
                {items(taken, "Decided for you")}
              </div>
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
