import { useState } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import {
  lastDecisionControl,
  selectDecisionCards,
  sentControlText,
  type DecisionCardModel,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { answersSentText } from "@roubo/shared/delivery-v3/selectors/strip";
import { sentAbout, useSentDecisions } from "../../hooks/useSentDecisions";
import { useV3Control } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import AcceptAll from "./AcceptAll";
import CostTime from "./CostTime";
import { RAIL_COLUMN, RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The rail beside the stack board of the v3 Delivery tab (DCB-FR-007): two
// panels, each a card with a header bar (see ./panel-classes). They are "Decided
// for you" (#2196), then "Cost and time" (DCB-WU-003).
//
// "Decided for you" is the list of the decisions that an agent or the judge took.
// The work went on with them, so none of them is in the strip, which holds the
// ones that need an answer. Each entry has the title, the answer and who gave it,
// and its button opens the card on the `decisions` screen, where the operator
// accepts or overturns it. "Accept all" accepts each of them. The buttons of the
// rail are secondary only, so the view keeps one primary (DESIGN.md Attention
// item).
//
// Beside the board, the rail is no taller than the board's row and scrolls
// inside, so the tab panel grows no scrollbar of its own (DCB-TC-028). It
// takes the focus, as the board's scroller does, so the keyboard scrolls it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
// DESIGN.md Count badge: accent-text on accent-muted.
const COUNT =
  "rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

// How many entries the list shows before "Show all".
const SHORT_LIST = 3;

export default function V3Rail({
  view,
  projectId,
  benchId,
  onOpenDecision,
  atEnd = false,
}: {
  // The view of the bench. Its `now` is the time of the server: the base of the
  // run time.
  view: Pick<DeliveryV3View, "record" | "controls" | "now">;
  projectId: string;
  benchId: number;
  // Opens the `decisions` screen on the card of a decision. For null, it opens on the
  // oldest open card with no answer on its way.
  onOpenDecision?: ((decision: string | null) => void) | undefined;
  // The rail beside the summary of a delivery at its end. Its panel of decisions
  // shows only while the operator can still review one, before the approval.
  atEnd?: boolean;
}) {
  const reviewable =
    !atEnd ||
    (view.record.phase === "awaiting_approval" &&
      selectDecisionCards(view.record).decided.length > 0);
  return (
    <aside
      data-region="rail"
      aria-label="Rail"
      tabIndex={0}
      className={`${RAIL_COLUMN} ${focusRing}`}
    >
      {reviewable && (
        <DecidedForYou
          view={view}
          projectId={projectId}
          benchId={benchId}
          onOpenDecision={onOpenDecision}
        />
      )}
      <CostTime record={view.record} now={view.now} />
    </aside>
  );
}

function DecidedForYou({
  view,
  projectId,
  benchId,
  onOpenDecision,
}: {
  view: Pick<DeliveryV3View, "record" | "controls">;
  projectId: string;
  benchId: number;
  onOpenDecision: ((decision: string | null) => void) | undefined;
}) {
  const { record } = view;
  const { sent } = useV3Control(projectId, benchId);
  const answered = useSentDecisions(view, sent);
  const [allShown, setAllShown] = useState(false);
  const decided = selectDecisionCards(record).decided;
  const left = decided.filter((card) => !answered.has(card.id));
  const waiting = decided.length - left.length;
  // Why the kernel refused the last control about a decision, or null.
  const refusalOf = (id: string) => {
    const last = lastDecisionControl(record, view.controls, id, sentAbout(sent, id));
    return last?.status === "refused" ? sentControlText(last) : null;
  };
  const listed = allShown ? left : left.slice(0, SHORT_LIST);
  return (
    <section
      aria-labelledby="v3-rail-decisions-title"
      data-testid="v3-rail-decisions"
      className={RAIL_PANEL}
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="v3-rail-decisions-title" className={`flex items-center gap-2 ${EYEBROW}`}>
          Decided for you{" "}
          <span data-testid="v3-rail-decisions-count" className={COUNT}>
            {left.length}
          </span>
        </h3>
      </header>
      <div className={RAIL_PANEL_BODY}>
        {left.length === 0 ? (
          <p data-testid="v3-rail-no-decision" className="text-13 text-text-secondary">
            No decision of an agent waits for your review.
          </p>
        ) : (
          <>
            <p className="text-12 text-text-secondary">
              The work went on with these. Accept them, or overturn one.
            </p>
            <ul aria-label="Decided for you" className="flex flex-col gap-3">
              {listed.map((card) => (
                <Decided
                  key={card.id}
                  card={card}
                  refusal={refusalOf(card.id)}
                  onOpenDecision={onOpenDecision}
                />
              ))}
            </ul>
          </>
        )}
        {waiting > 0 && <p className="text-12 text-text-secondary">{answersSentText(waiting)}</p>}
        <div className="flex flex-wrap items-start gap-2">
          <AcceptAll cards={left} record={record} projectId={projectId} benchId={benchId} />
          {left.length > SHORT_LIST && (
            <Button
              size="sm"
              aria-expanded={allShown}
              onPress={() => setAllShown((shown) => !shown)}
            >
              {allShown ? "Show fewer" : `Show all ${left.length}`}
            </Button>
          )}
          {onOpenDecision !== undefined && record.decisions.length > 0 && (
            <Button
              size="sm"
              onPress={() => onOpenDecision(null)}
              data-testid="v3-open-decisions"
              data-opens="rail:all"
            >
              Open each decision
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

// One entry of the list: the title, the answer with its author, the refusal of its
// last control, and the button that opens the card.
function Decided({
  card,
  refusal,
  onOpenDecision,
}: {
  card: DecisionCardModel;
  refusal: string | null;
  onOpenDecision: ((decision: string | null) => void) | undefined;
}) {
  return (
    <li
      data-testid="v3-rail-decision"
      data-decision={card.id}
      className="flex min-w-0 flex-col items-start gap-1"
    >
      <p className="line-clamp-2 min-w-0 break-words text-13 font-medium text-text-primary">
        {card.title}
      </p>
      <p className="line-clamp-2 min-w-0 break-words text-12 text-text-body">{card.answer}</p>
      {refusal !== null && (
        <p className="min-w-0 break-words text-12 text-danger-text">{refusal}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {onOpenDecision !== undefined && (
          <Button
            size="sm"
            onPress={() => onOpenDecision(card.id)}
            // The name starts with the text of the button (WCAG 2.1 SC 2.5.3).
            aria-label={`Review decision ${card.id}`}
            data-testid="v3-rail-open-decision"
            data-opens={`rail:${card.id}`}
          >
            Review
          </Button>
        )}
        <span className="font-mono text-11 text-text-secondary">
          {[card.unit ?? card.id, card.authorText].filter((text) => text !== null).join(" · ")}
        </span>
      </div>
    </li>
  );
}
