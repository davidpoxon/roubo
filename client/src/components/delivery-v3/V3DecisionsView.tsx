import { useEffect, useRef, useState } from "react";
import {
  selectDecisionCards,
  type DecisionCardModel,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import DecisionCard from "./DecisionCard";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";
import V3Talk from "./V3Talk";

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
// DESIGN.md Count badge: accent-text on accent-muted.
const COUNT =
  "rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

// The `decisions` screen of the v3 Delivery tab (DCB-WU-010), in the
// `decisions` region under the header and the line "Main session": the button
// that goes back to the board, then two columns.
//
//   column 1   the panel "Decisions" with the count of the decisions that
//              wait for an answer, the oldest first. The closed decisions
//              follow them, the newest first, so a card stays in sight with
//              its answer and its author once the kernel applies the answer
//   column 2   the panel "For your review" with each decision that an agent
//              or the judge took, while one waits; then the talk
//
// The decision item of the strip and the decision of the rail open this
// screen on their decision: its card comes into view and holds the one
// primary action of the view (its recorded default, "Send the answer" or
// "Accept the review"). With no decision named, the oldest open card holds
// it. "Ask about this decision" on a card points the talk at that decision. The panels are as high as their content, and the region scrolls.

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
  const [target, setTarget] = useState<string | null>(null);
  const opened = useRef<HTMLLIElement | null>(null);
  const focus = decision ?? cards.open[0]?.id ?? null;

  useEffect(() => {
    opened.current?.scrollIntoView?.({ block: "nearest" });
  }, [decision]);

  const raised = cards.open.filter((card) => card.status === "raised");
  const taken = cards.open.filter((card) => card.status === "taken");
  const listed = [...raised, ...cards.closed];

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
              primary={card.id === focus}
              onAsk={setTarget}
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
              <span className="sr-only">Decisions that wait for an answer: </span>
              {raised.length}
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
        <div className="flex w-full min-w-0 shrink-0 flex-col gap-4 lg:w-96">
          {taken.length > 0 && (
            <section
              data-testid="v3-decisions-review"
              aria-labelledby="v3-decisions-review-title"
              className={RAIL_PANEL}
            >
              <header className={RAIL_PANEL_HEADER}>
                <h3 id="v3-decisions-review-title" className={EYEBROW}>
                  For your review
                </h3>
                <span className="text-12 text-text-secondary">the work went on</span>
              </header>
              <div className={RAIL_PANEL_BODY}>{items(taken, "Decisions for your review")}</div>
            </section>
          )}
          <V3Talk
            record={record}
            controls={controls}
            projectId={projectId}
            benchId={benchId}
            target={target}
            onClearTarget={() => setTarget(null)}
          />
        </div>
      </div>
    </section>
  );
}
