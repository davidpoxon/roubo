import { useId, useRef, useState } from "react";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  DECISION_CONTROL_KINDS,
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
  type DecisionControlKind,
  type DecisionRequestBuild,
  type SentControl,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { useTestbenchPlan } from "../../hooks/useTestbenchPlan";
import { useV3Control } from "../../hooks/useV3Control";
import { ApiError } from "../../lib/api";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import CaseImages from "./CaseImage";

// The card of one decision of a delivery of contract 3 (DCB-WU-010), after the
// Decision item and the Review card of DESIGN.md. It is one item of a panel:
// the mark of its state with its kind, its id and its units on one line, the
// question, then the rationale and the evidence as prose (each only when the
// record has one), and the action that the status of the decision permits
// (see selectors/decisions.ts):
//
//   raised      one small button per option, the recorded default of the
//               opened card as the primary; an option of a fix_rounds
//               decision names what it does, with a line about a skip when it
//               has one. A decision with no option has the field "Answer". A
//               gate case shows its case when it has one, and has Met and
//               Not met with the field of the reason that Not met needs
//   taken       "Accept the review" for a decision of the agent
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
// it was. "Ask about this decision" points the talk at the decision. It
// stands on a decision with options and on a decision for review; a gate
// case and a decision with no option have none.

// DESIGN.md Count badge colours, for the mark of a decision that waits.
const MARK =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";
const BADGE =
  "shrink-0 rounded-sm border border-border px-1.5 py-0.5 font-mono text-11 text-text-secondary";
const PROSE = "whitespace-pre-wrap break-words text-12 text-text-secondary";

const CONTROL_TONE = { sent: "preparing", applied: "active", refused: "error" } as const;

export default function DecisionCard({
  card,
  record,
  controls,
  projectId,
  benchId,
  primary = false,
  onAsk,
}: {
  card: DecisionCardModel;
  record: Pick<DeliveryV3Record, "delivery_id" | "phase" | "controls" | "settings">;
  controls: readonly DeliveryV3Control[];
  projectId: string;
  benchId: number;
  // The card holds the one primary action of the view.
  primary?: boolean;
  // Asks the talk about this decision.
  onAsk?: ((decision: string) => void) | undefined;
}) {
  const titleId = useId();
  const reasonId = useId();
  const textId = useId();
  const errorId = useId();
  const { send, sending, error, setError, sent } = useV3Control(projectId, benchId);
  const [reason, setReason] = useState("");
  const [text, setText] = useState("");
  // The choice of an overturn shows once the operator asks for it.
  const [overturning, setOverturning] = useState(false);
  const overturnButton = useRef<HTMLButtonElement>(null);
  const overturnForm = useRef<HTMLDivElement>(null);

  // The controls that the bench sent about this decision, kept by the tab, so
  // a refusal still shows after the card unmounts and opens again.
  const own: SentControl[] = sent
    .filter(
      (control) =>
        control.request.target === card.id &&
        (DECISION_CONTROL_KINDS as readonly string[]).includes(control.request.kind),
    )
    .map((control) => ({ seq: control.seq, kind: control.request.kind }));
  const last = lastDecisionControl(record, controls, card.id, own);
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
    setReason("");
    setText("");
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
  // The talk takes a question about a decision with options and about a
  // decision for review.
  const asks =
    card.status === "taken" ||
    (card.answerMode === "options" && card.kind !== "gate_case" && card.options.length > 0);
  // The options of an overturn that need a reason. The answer of now is no
  // option of an overturn, so a case answered Not met names none.
  const overturnNeedsReason = card.reasonRequired.filter((option) =>
    card.overturnOptions.includes(option),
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
      tabIndex={primary ? -1 : undefined}
      className={`flex min-w-0 flex-col items-start gap-2 rounded-sm ${focusRing}`}
    >
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span data-testid="decision-status" className={card.status === "raised" ? MARK : BADGE}>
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
      </p>
      <h4 id={titleId} className="break-words text-14 font-medium text-text-primary">
        {card.question}
      </h4>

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

      {(card.answerMode !== null || card.canAcceptReview || card.canOverturn) && (
        <div data-testid="decision-actions" className="flex flex-wrap items-center gap-2">
          {card.answerMode === "options" &&
            card.options.map((option) => (
              <Button
                key={option}
                size="sm"
                variant={primary && option === card.defaultOption ? "primary" : "secondary"}
                isDisabled={blockedReason !== null}
                isHeld={waits}
                data-testid="decision-answer-option"
                data-option={option}
                onPress={() => void sendBuilt(answerRequest(card, { option, reason }))}
              >
                {decisionOptionText(card, option, record.settings.round_limit)}
              </Button>
            ))}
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
          <div className="flex flex-wrap items-center gap-2">
            {card.options.length > 0 ? (
              card.overturnOptions.map((option) => (
                <Button
                  key={option}
                  size="sm"
                  isDisabled={blockedReason !== null}
                  isHeld={waits}
                  data-testid="decision-overturn"
                  data-option={option}
                  onPress={() => void sendBuilt(overturnRequest(card, { option, reason }))}
                >
                  Overturn to: {option}
                </Button>
              ))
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
        </div>
      )}

      {onAsk !== undefined && asks && (
        <Button size="sm" data-testid="decision-ask" onPress={() => onAsk(card.id)}>
          Ask about this decision
        </Button>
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
    </article>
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
