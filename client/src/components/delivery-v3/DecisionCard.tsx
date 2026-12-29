import { useId, useRef, useState, type ReactNode } from "react";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  NAMED_UNITS,
  VISUAL_CLASS,
  answerRequest,
  decisionMarkText,
  decisionOptionText,
  decisionSubjectText,
  fixRoundsNote,
  lastDecisionControl,
  overturnRequest,
  reviewAcceptRequest,
  sentControlText,
  type DecisionCardModel,
  type DecisionChoice,
  type DecisionControlKind,
  type DecisionRequestBuild,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { useTestbenchPlan } from "../../hooks/useTestbenchPlan";
import { sentAbout } from "../../hooks/useSentDecisions";
import { useV3Control } from "../../hooks/useV3Control";
import { ApiError } from "../../lib/api";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import { NO_DRAFT, type DecisionDraft } from "./decision-draft";
import CaseImages from "./CaseImage";

// The card of one decision of a delivery of contract 3 (DCB-WU-010, #2196). It
// says what is asked before it says why: the mark of its state with its kind, its
// id and its units on one line, the title, the question when it is not the title,
// the context, then each option in a row of its own with what it does. The
// recommended option stands first, with its mark and the reason. The rationale
// and the evidence of the record come after the options of an open question, and
// before the actions of a gate case or of an answer, which the operator judges by them. A long list of affected
// units is a count that opens the list.
//
// The status of the decision gives the action (see selectors/decisions.ts):
//
//   raised      one button for each option, the recommended one of the first
//               card as the primary; an option of a fix_rounds
//               decision names what it does, with a line about a skip when it
//               has one. A decision with no option has the field "Answer". A
//               gate case shows its case when it has one, and has Met and
//               Not met with the field of the reason that Not met needs
//   taken       "Accept the review" for a decision of the agent or the judge
//               (review.accept), the primary of the opened card, and
//               "Overturn", which opens the choice of another option with a
//               reason (decision.overturn); the reason is needed for an
//               overturn to Not met
//   closed      the answer and its author
//
// A gate case of the class `visual` has the badge `visual` and its two images,
// the built screen and the prototype (DCP-WU-020). They stay on the closed
// card, smaller. With no image at all, a note gives the reason (see CaseImage).
//
// An empty answer or a Not met with no reason sends no control. The last
// control of the card shows as sent, then as applied or refused with the
// reason of the kernel; a refused control leaves the answer of the record as
// it was.

// DESIGN.md Count badge colours, for the mark of a decision that waits.
const MARK =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";
const BADGE =
  "shrink-0 rounded-sm border border-border px-1.5 py-0.5 font-mono text-11 text-text-secondary";
const PROSE = "whitespace-pre-wrap break-words text-12 text-text-secondary";

// The text of an option can be long, so its button wraps.
const OPTION_BUTTON = "min-w-0 max-w-full justify-start break-words text-left";

const CONTROL_TONE = { sent: "preparing", applied: "active", refused: "error" } as const;

export default function DecisionCard({
  card,
  record,
  controls,
  projectId,
  benchId,
  primary = false,
  draft: keptDraft,
  onDraft,
}: {
  card: DecisionCardModel;
  record: Pick<DeliveryV3Record, "delivery_id" | "phase" | "controls" | "settings">;
  controls: readonly DeliveryV3Control[];
  projectId: string;
  benchId: number;
  // The card holds the one primary action of the view.
  primary?: boolean;
  // The draft of a card whose parent keeps it, and its change. Else the card keeps it.
  draft?: DecisionDraft;
  onDraft?: (draft: DecisionDraft) => void;
}) {
  const titleId = useId();
  const reasonId = useId();
  const textId = useId();
  const errorId = useId();
  const { send, sending, error, setError, sent } = useV3Control(projectId, benchId);
  const [ownDraft, setOwnDraft] = useState(NO_DRAFT);
  const draft = keptDraft ?? ownDraft;
  const setDraft = onDraft ?? setOwnDraft;
  const { reason, text } = draft;
  const setReason = (typed: string) => setDraft({ ...draft, reason: typed });
  const setText = (typed: string) => setDraft({ ...draft, text: typed });
  // The choice of an overturn shows once the operator asks for it.
  const [overturning, setOverturning] = useState(false);
  const [unitsShown, setUnitsShown] = useState(false);
  const overturnButton = useRef<HTMLButtonElement>(null);
  const overturnForm = useRef<HTMLDivElement>(null);

  // The controls that the bench sent about this decision, kept by the tab, so
  // a refusal still shows after the card unmounts and opens again.
  const last = lastDecisionControl(record, controls, card.id, sentAbout(sent, card.id));
  const waiting = last?.status === "sent";

  function availabilityOf(kind: DecisionControlKind): string | null {
    const availability = controlAvailability(record.phase, kind);
    return availability.available ? null : availability.reason;
  }

  async function sendBuilt(built: DecisionRequestBuild) {
    if (!built.ok) {
      setError(built.error);
      return;
    }
    const seq = await send(built.request);
    if (seq === null) return;
    setDraft(NO_DRAFT);
    // The form of the overturn leaves the page with the button that sent it.
    if (overturnForm.current?.contains(document.activeElement)) overturnButton.current?.focus();
    setOverturning(false);
  }

  const blockedReason =
    card.answerMode !== null
      ? availabilityOf("decision.answer")
      : card.canOverturn
        ? availabilityOf("decision.overturn")
        : null;
  // While a control of the card waits, its buttons are held and not disabled,
  // so the pressed one keeps the focus (see Button).
  const waits = sending || waiting;
  const disabled = waits || blockedReason !== null;
  const needsReason = card.answerMode === "options" && card.reasonRequired.length > 0;
  const skipNote = card.answerMode === "options" ? fixRoundsNote(card) : null;
  const describedBy = error !== null ? errorId : undefined;
  // The options of an overturn that need a reason. The answer of now is no
  // option of an overturn, so a case answered Not met names none.
  const overturnNeedsReason = card.reasonRequired.filter((option) =>
    card.overturnOptions.includes(option),
  );

  // The operator judges a gate case by its evidence, and an answer by its reason.
  const proseFirst = card.kind === "gate_case" || card.status !== "raised";
  const prose = (
    <>
      {card.rationale !== null && (
        <p data-testid="decision-rationale" className={PROSE}>
          Rationale: {card.rationale}
        </p>
      )}
      {card.evidence !== null && (
        <p
          data-testid="decision-evidence"
          data-evidence-kind={card.evidenceIsImage ? "image" : "text"}
          className={PROSE}
        >
          {card.evidenceIsImage ? "Evidence, a screenshot: " : "Evidence: "}
          {card.evidence}
        </p>
      )}
      {card.note !== null && (
        <p data-testid="decision-note" className={PROSE}>
          Note: {card.note}
        </p>
      )}
    </>
  );

  return (
    <article
      data-testid="decision-card"
      data-decision={card.id}
      data-status={card.status}
      data-kind={card.kind}
      aria-labelledby={titleId}
      // The card that the screen opens on takes the focus then (see focusScreen
      // in V3DeliveryTab).
      data-screen-start={primary || undefined}
      // The queue of the strip gives the focus to the next card (see DecisionQueue).
      tabIndex={-1}
      className={`flex min-w-0 flex-col items-start gap-2 rounded-sm ${focusRing}`}
    >
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span
          data-testid="decision-status"
          className={card.status === "raised" && !card.judging ? MARK : BADGE}
        >
          {decisionMarkText(card)}
        </span>
        {card.kind !== "choice" && (
          <span data-testid="decision-kind" className={BADGE}>
            {card.kindLabel}
          </span>
        )}
        {card.images !== null && (
          <span data-testid="decision-class" className={BADGE}>
            {VISUAL_CLASS}
          </span>
        )}
        <span data-testid="decision-affected" className="font-mono text-11 text-text-secondary">
          {decisionSubjectText(card)}
        </span>
        {card.caseId === null && card.affectedUnits.length > NAMED_UNITS && (
          <button
            type="button"
            aria-expanded={unitsShown}
            onClick={() => setUnitsShown((shown) => !shown)}
            className={`rounded-control px-1 text-11 text-text-secondary underline hover:bg-bg-hover ${focusRing}`}
          >
            affects {card.affectedUnits.length} units
          </button>
        )}
      </p>
      {unitsShown && (
        <p data-testid="decision-units" className="break-words font-mono text-11 text-text-body">
          {card.affectedUnits.join(", ")}
        </p>
      )}
      <h4 id={titleId} className="break-words text-14 font-medium text-text-primary">
        {card.title}
      </h4>
      {card.question !== card.title && (
        <p
          data-testid="decision-question"
          className="whitespace-pre-wrap break-words text-13 text-text-body"
        >
          {card.question}
        </p>
      )}
      {card.context !== null && (
        <p data-testid="decision-context" className={PROSE}>
          {card.context}
        </p>
      )}

      {card.caseId !== null && (
        <div data-testid="decision-case" className="flex min-w-0 flex-col gap-1 text-13">
          <GateCaseSteps projectId={projectId} benchId={benchId} caseId={card.caseId} />
        </div>
      )}
      {card.images !== null && (
        <CaseImages
          images={card.images}
          name={card.caseId ?? card.id}
          deliveryId={record.delivery_id}
          decisionId={card.id}
          projectId={projectId}
          benchId={benchId}
          isSmall={!card.open}
        />
      )}
      {card.answer !== null && (
        <p data-testid="decision-answer" className="break-words text-13 text-text-body">
          Answer: <span className="text-text-primary">{card.answer}</span>
          {card.status !== "taken" && card.authorText !== null && (
            <span data-testid="decision-author" className="text-text-secondary">
              {" "}
              · by {card.authorText}
            </span>
          )}
        </p>
      )}
      {proseFirst && prose}

      {card.answerMode === "text" && (
        <>
          <p className="text-12 text-text-secondary">
            This decision has no option. Write the answer.
          </p>
          <div className="flex w-full flex-col">
            <label htmlFor={textId} className={FIELD_LABEL_CLASS}>
              Answer
            </label>
            <input
              id={textId}
              type="text"
              data-testid="decision-text"
              value={text}
              disabled={disabled}
              aria-describedby={describedBy}
              onChange={(event) => setText(event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </>
      )}
      {needsReason && (
        <div className="flex w-full flex-col">
          <label htmlFor={reasonId} className={FIELD_LABEL_CLASS}>
            Reason, needed for {card.reasonRequired.join(" and ")}
          </label>
          <textarea
            id={reasonId}
            data-testid="decision-reason"
            rows={2}
            value={reason}
            disabled={disabled}
            aria-describedby={describedBy}
            onChange={(event) => setReason(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
      )}

      {card.answerMode === "options" && (
        <ul aria-label="Options" className="flex w-full min-w-0 flex-col gap-1.5">
          {card.choices.map((choice) => (
            <OptionRow
              key={choice.option}
              choice={choice}
              reason={choice.recommended ? card.recommendedReason : null}
            >
              {(effectId) => (
                <Button
                  size="sm"
                  variant={primary && choice.recommended ? "primary" : "secondary"}
                  className={OPTION_BUTTON}
                  isDisabled={blockedReason !== null}
                  isHeld={waits}
                  aria-describedby={effectId}
                  data-testid="decision-answer-option"
                  data-option={choice.option}
                  onPress={() =>
                    void sendBuilt(answerRequest(card, { option: choice.option, reason }))
                  }
                >
                  {decisionOptionText(card, choice.option, record.settings.round_limit)}
                </Button>
              )}
            </OptionRow>
          ))}
        </ul>
      )}
      {(card.answerMode === "text" || card.canAcceptReview || card.canOverturn) && (
        <div data-testid="decision-actions" className="flex flex-wrap items-center gap-2">
          {card.answerMode === "text" && (
            <Button
              size="sm"
              variant={primary ? "primary" : "secondary"}
              isDisabled={blockedReason !== null}
              isHeld={waits}
              data-testid="decision-answer-text"
              onPress={() => void sendBuilt(answerRequest(card, { text }))}
            >
              Send the answer
            </Button>
          )}
          {card.canAcceptReview && (
            <Button
              size="sm"
              variant={primary ? "primary" : "secondary"}
              isDisabled={blockedReason !== null || availabilityOf("review.accept") !== null}
              isHeld={waits}
              data-testid="decision-accept"
              onPress={() => void sendBuilt(reviewAcceptRequest(card))}
            >
              Accept the review
            </Button>
          )}
          {card.canOverturn && (
            <Button
              size="sm"
              isDisabled={blockedReason !== null}
              isHeld={waits}
              ref={overturnButton}
              aria-expanded={overturning}
              data-testid="decision-overturn-open"
              onPress={() => setOverturning((open) => !open)}
            >
              Overturn
            </Button>
          )}
        </div>
      )}
      {skipNote !== null && (
        <p data-testid="decision-skip-note" className="text-12 text-text-secondary">
          {skipNote}
        </p>
      )}

      {card.canOverturn && overturning && (
        <div
          ref={overturnForm}
          data-testid="decision-overturn-form"
          className="flex w-full min-w-0 flex-col gap-2 rounded-control bg-bg-base p-3"
        >
          {card.options.length === 0 && (
            <div className="flex flex-col">
              <label htmlFor={textId} className={FIELD_LABEL_CLASS}>
                New answer
              </label>
              <input
                id={textId}
                type="text"
                data-testid="decision-text"
                value={text}
                disabled={disabled}
                aria-describedby={describedBy}
                onChange={(event) => setText(event.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}
          <div className="flex flex-col">
            <label htmlFor={reasonId} className={FIELD_LABEL_CLASS}>
              {overturnNeedsReason.length > 0
                ? `Reason, needed for ${overturnNeedsReason.join(" and ")}`
                : "Reason for the overturn, if any"}
            </label>
            <textarea
              id={reasonId}
              data-testid="decision-reason"
              rows={2}
              value={reason}
              disabled={disabled}
              aria-describedby={describedBy}
              onChange={(event) => setReason(event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          {card.options.length > 0 ? (
            <ul aria-label="Other options" className="flex w-full min-w-0 flex-col gap-1.5">
              {card.choices
                .filter(({ option }) => card.overturnOptions.includes(option))
                .map((choice) => (
                  <OptionRow
                    key={choice.option}
                    choice={choice}
                    reason={choice.recommended ? card.recommendedReason : null}
                  >
                    {(effectId) => (
                      <Button
                        size="sm"
                        className={OPTION_BUTTON}
                        isDisabled={blockedReason !== null}
                        isHeld={waits}
                        aria-describedby={effectId}
                        data-testid="decision-overturn"
                        data-option={choice.option}
                        onPress={() =>
                          void sendBuilt(overturnRequest(card, { option: choice.option, reason }))
                        }
                      >
                        Overturn to: {choice.option}
                      </Button>
                    )}
                  </OptionRow>
                ))}
            </ul>
          ) : (
            <Button
              size="sm"
              isDisabled={blockedReason !== null}
              isHeld={waits}
              data-testid="decision-overturn"
              onPress={() => void sendBuilt(overturnRequest(card, { text, reason }))}
            >
              Send the overturn
            </Button>
          )}
        </div>
      )}

      {blockedReason !== null && (card.answerMode !== null || card.canOverturn) && (
        <p data-testid="decision-blocked" className="text-12 text-text-secondary">
          {blockedReason}
        </p>
      )}
      {error !== null && (
        <p id={errorId} role="alert" data-testid="decision-error" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
      {last !== null && (
        <p
          data-testid="decision-control"
          data-control-status={last.status}
          data-control-kind={last.kind}
          className="flex min-w-0 flex-wrap items-center gap-2 text-12"
        >
          <StatusIndicator tone={CONTROL_TONE[last.status]} label={last.status} pulse={false} />
          <span
            className={`min-w-0 break-words ${last.status === "refused" ? "text-danger-text" : "text-text-secondary"}`}
          >
            {sentControlText(last)}
          </span>
        </p>
      )}
      {!proseFirst && prose}
    </article>
  );
}

// One option of a decision: its button, the mark of the recommended one, what the
// option does and why it is recommended. The words are the description of the
// button, so a screen reader reads them with it.
function OptionRow({
  choice,
  reason,
  children,
}: {
  choice: DecisionChoice;
  reason: string | null;
  // The button, with the id of the words that describe it, if any.
  children: (effectId: string | undefined) => ReactNode;
}) {
  const effectId = useId();
  const described = choice.recommended || choice.consequence !== null;
  return (
    <li
      data-testid="decision-option"
      data-recommended={choice.recommended}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-border px-2 py-1.5"
    >
      {children(described ? effectId : undefined)}
      {described && (
        <span
          id={effectId}
          className="min-w-0 flex-[1_1_16rem] break-words text-12 text-text-secondary"
        >
          {choice.recommended && (
            <>
              <span className={`${MARK} mr-1`}>Recommended</span>{" "}
            </>
          )}
          {choice.consequence} {reason !== null && <span className="text-text-body">{reason}</span>}
        </span>
      )}
    </li>
  );
}

// The steps of the case of a gate case, from the test plan of the workspace
// (GET .../testbench/plan): the record names the case by its id only.
function GateCaseSteps({
  projectId,
  benchId,
  caseId,
}: {
  projectId: string;
  benchId: number;
  caseId: string;
}) {
  const plan = useTestbenchPlan(projectId, benchId);
  if (plan.isPending) {
    return (
      <p role="status" className="text-12 text-text-secondary">
        Reading the steps of {caseId}...
      </p>
    );
  }
  const found = plan.data?.plan.cases.find((planCase) => planCase.id === caseId);
  if (found === undefined) {
    return (
      <p data-testid="decision-case-unread" className="text-12 text-text-secondary">
        {plan.isError && !(plan.error instanceof ApiError && plan.error.status === 404)
          ? "The test plan of the workspace cannot be read now."
          : `The test plan of the workspace has no case ${caseId}.`}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <p data-testid="decision-case-title" className="text-text-primary">
        {found.title}
      </p>
      <ol data-testid="decision-case-steps" className="flex list-decimal flex-col gap-1 pl-5">
        {found.steps.map((step) => (
          <li key={step.id} className="text-text-body">
            {step.instruction}
            {step.observations.length > 0 && (
              <ul className="text-12 text-text-secondary">
                {step.observations.map((observation) => (
                  <li key={observation.id}>Expected: {observation.expected}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
