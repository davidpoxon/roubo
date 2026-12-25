import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  DECISION_CONTROL_KINDS,
  answerRequest,
  decisionOptionText,
  fixRoundsNote,
  lastDecisionControl,
  selectDecisionCards,
  sentControlText,
  type DecisionCardModel,
  type SentControl,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { useV3Control } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import CostTime from "./CostTime";
import { RAIL_COLUMN, RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";
import V3Talk from "./V3Talk";

// The rail beside the stack board of the v3 Delivery tab (DCB-FR-007): three
// panels, each a card with a header bar (see ./panel-classes). They are the
// open decisions (DCB-WU-010), the talk with the host session (DCB-WU-010),
// then "Cost and time" (DCB-WU-003).
//
// An open decision is raised, or taken and waiting for the review of the
// operator. Each one shows as a short card, after the Decision item of
// DESIGN.md: its mark, its unit, the question, and the rationale when the
// record has one. A raised decision with options has one small button for
// each option, which sends the answer from the rail. An option of a decision
// about the round limit names what it does, with the line about a skip, as on
// the full card. A gate case takes no
// answer from the rail: its case and its evidence are on the full card, and
// Not met needs the reason field of that card (DCB-FR-047). Its one button
// opens the card on the `decisions` screen, and so does the one button of a
// decision with no option, of a taken decision, and of a decision in a phase
// that takes no answer. The evidence and the affected units are on the full
// card. The buttons of the rail are
// secondary only, so the view keeps one primary (DESIGN.md Attention item).
//
// Beside the board, the rail is no taller than the board's row and scrolls
// inside, so the tab panel grows no scrollbar of its own (DCB-TC-028). It
// takes the focus, as the board's scroller does, so the keyboard scrolls it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const BADGE =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";
// DESIGN.md Count badge: accent-text on accent-muted.
const COUNT =
  "rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

/** What the rail needs to send a control: an answer or a message. */
export interface V3RailBench {
  controls: readonly DeliveryV3Control[];
  projectId: string;
  benchId: number;
}

export default function V3Rail({
  record,
  now,
  onOpenDecision,
  bench,
  atEnd = false,
}: {
  record: DeliveryV3Record;
  // The time of the server: the base of the run time.
  now: string;
  // Opens the `decisions` screen on the card of a decision, or on the
  // oldest open card for null.
  onOpenDecision?: ((decision: string | null) => void) | undefined;
  // The bench of the delivery. Without it the rail sends no answer and shows
  // no talk.
  bench?: V3RailBench | undefined;
  // The rail beside the summary of a delivery at its end. It has no panel of
  // decisions: the strip holds what is left to do. It has the talk while the
  // phase takes a message, which is before the final approval (DCB-FR-052),
  // then the cost and the time.
  atEnd?: boolean;
}) {
  const waiting = selectDecisionCards(record).open;
  const answers = controlAvailability(record.phase, "decision.answer").available;
  if (atEnd) {
    const talks = controlAvailability(record.phase, "thread.message").available;
    return (
      <aside
        data-region="rail"
        aria-label="Rail"
        tabIndex={0}
        className={`${RAIL_COLUMN} ${focusRing}`}
      >
        {bench !== undefined && talks && (
          <V3Talk
            record={record}
            controls={bench.controls}
            projectId={bench.projectId}
            benchId={bench.benchId}
          />
        )}
        <CostTime record={record} now={now} />
      </aside>
    );
  }
  return (
    <aside
      data-region="rail"
      aria-label="Rail"
      tabIndex={0}
      className={`${RAIL_COLUMN} ${focusRing}`}
    >
      <section
        aria-labelledby="v3-rail-decisions-title"
        data-testid="v3-rail-decisions"
        className={RAIL_PANEL}
      >
        <header className={RAIL_PANEL_HEADER}>
          <h3 id="v3-rail-decisions-title" className={`flex items-center gap-2 ${EYEBROW}`}>
            Decisions{" "}
            <span data-testid="v3-rail-decisions-count" className={COUNT}>
              {waiting.length}
            </span>
          </h3>
        </header>
        <div className={RAIL_PANEL_BODY}>
          {waiting.length === 0 ? (
            <p data-testid="v3-rail-no-decision" className="text-13 text-text-secondary">
              No decision waits for you.
            </p>
          ) : (
            <ul aria-label="Open decisions" className="flex flex-col gap-3">
              {waiting.map((decision) => (
                <li
                  key={decision.id}
                  data-testid="v3-rail-decision"
                  data-decision={decision.id}
                  className="flex min-w-0 flex-col gap-1"
                >
                  <p className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <span className={BADGE}>
                      {decision.status === "raised" ? "waits for you" : decision.statusLabel}
                    </span>
                    <span className="font-mono text-11 text-text-secondary">
                      {decision.unit ?? decision.id}
                    </span>
                  </p>
                  <p
                    data-testid="v3-rail-decision-question"
                    className="break-words text-13 font-medium text-text-primary"
                  >
                    {decision.question}
                  </p>
                  {decision.rationale !== null && (
                    <p
                      data-testid="v3-rail-decision-rationale"
                      className="line-clamp-2 min-w-0 whitespace-pre-wrap break-words text-12 text-text-secondary"
                    >
                      {decision.rationale}
                    </p>
                  )}
                  {bench !== undefined && answers && answersFromRail(decision) ? (
                    <RailAnswer card={decision} record={record} bench={bench} />
                  ) : (
                    onOpenDecision !== undefined && (
                      <div>
                        <Button
                          size="sm"
                          onPress={() => onOpenDecision(decision.id)}
                          // The name starts with the text of the button (WCAG 2.1
                          // SC 2.5.3).
                          aria-label={`${decision.status === "taken" ? "Review" : "Answer"} decision ${decision.id}`}
                          data-testid="v3-rail-open-decision"
                          data-opens={`rail:${decision.id}`}
                        >
                          {decision.status === "taken" ? "Review" : "Answer"}
                        </Button>
                      </div>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}
          {onOpenDecision !== undefined && record.decisions.length > 0 && (
            <div>
              <Button
                size="sm"
                onPress={() => onOpenDecision(null)}
                data-testid="v3-open-decisions"
                data-opens="rail:all"
              >
                Open each decision
              </Button>
            </div>
          )}
        </div>
      </section>
      {bench !== undefined && (
        <V3Talk
          record={record}
          controls={bench.controls}
          projectId={bench.projectId}
          benchId={bench.benchId}
        />
      )}
      <CostTime record={record} now={now} />
    </aside>
  );
}

// Whether the rail takes the answer of a decision: a raised one with options
// that the short card shows in full. A gate case shows its case and its
// evidence only on the full card, and an option that needs a reason needs the
// field of that card.
function answersFromRail(card: DecisionCardModel): boolean {
  return card.answerMode === "options" && card.caseId === null && card.reasonRequired.length === 0;
}

// The options of a raised decision as buttons of the rail. An option sends
// `decision.answer` at once. While an answer waits for the kernel, the
// buttons are off, and the line under them says what was sent; a refused
// answer shows the reason of the kernel.
function RailAnswer({
  card,
  record,
  bench,
}: {
  card: DecisionCardModel;
  record: Pick<DeliveryV3Record, "controls" | "settings">;
  bench: V3RailBench;
}) {
  const { send, sending, error, setError, sent } = useV3Control(bench.projectId, bench.benchId);
  const skipNote = fixRoundsNote(card);
  const own: SentControl[] = sent
    .filter(
      (control) =>
        control.request.target === card.id &&
        (DECISION_CONTROL_KINDS as readonly string[]).includes(control.request.kind),
    )
    .map((control) => ({ seq: control.seq, kind: control.request.kind }));
  const last = lastDecisionControl(record, bench.controls, card.id, own);
  const waiting = last?.status === "sent";

  async function answer(option: string) {
    const built = answerRequest(card, { option });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    await send(built.request);
  }

  return (
    <>
      <div className="flex min-w-0 flex-wrap gap-1.5" data-testid="v3-rail-answer">
        {card.options.map((option) => {
          // An option of a `fix_rounds` decision names what it does, as on
          // the full card: a skip names each unit that it skips.
          const text = decisionOptionText(card, option, record.settings.round_limit);
          return (
            <Button
              key={option}
              size="sm"
              data-testid="v3-rail-answer-option"
              data-option={option}
              isDisabled={sending || waiting}
              // The name starts with the text of the button (WCAG 2.1 SC
              // 2.5.3).
              aria-label={`${text}: answer of decision ${card.id}`}
              onPress={() => void answer(option)}
            >
              {text}
            </Button>
          );
        })}
      </div>
      {skipNote !== null && (
        <p
          data-testid="v3-rail-answer-note"
          className="min-w-0 break-words text-12 text-text-secondary"
        >
          {skipNote}
        </p>
      )}
      {error !== null && (
        <p role="alert" data-testid="v3-rail-answer-error" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
      {last !== null && (
        <p
          data-testid="v3-rail-answer-control"
          data-control-status={last.status}
          className={`min-w-0 break-words text-12 ${last.status === "refused" ? "text-danger-text" : "text-text-secondary"}`}
        >
          {sentControlText(last)}
        </p>
      )}
    </>
  );
}
