import { useId, useState, type ReactNode } from "react";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  DECISION_CONTROL_KINDS,
  answerRequest,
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
import StatusIndicator from "../ui/StatusIndicator";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS, type StatusTone } from "../ui/styles";

// The card of one decision of a delivery of contract 3 (DCB-WU-010), after the
// Decision item and the Review card of DESIGN.md. It shows the question, the
// options, the evidence, the rationale (only when the record has one) and the
// affected units, and the action that the status of the decision permits (see
// selectors/decisions.ts):
//
//   raised      one button per option, the recorded default as the primary,
//               with an optional reason; or a text field for a decision with
//               no option. A gate case has Met and Not met, and Not met
//               needs a reason
//   taken       Accept for a decision of the agent (review.accept), and one
//               Overturn for each other option, with an optional reason
//               (decision.overturn)
//   closed      the answer and its author
//
// An empty answer or a Not met with no reason sends no control. The last
// control of the card shows as sent, then as applied or refused with the
// reason of the kernel; a refused control leaves the answer of the record as
// it was. Discuss asks the talk about the decision.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const BADGE =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

const STATUS_TONE: Record<DecisionCardModel["status"], StatusTone> = {
  raised: "preparing",
  taken: "preparing",
  answered: "active",
  overturned: "active",
  withdrawn: "idle",
};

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
  record: Pick<DeliveryV3Record, "phase" | "controls">;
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
  }

  const blockedReason =
    card.answerMode !== null
      ? availabilityOf("decision.answer")
      : card.canOverturn
        ? availabilityOf("decision.overturn")
        : null;
  const disabled = sending || waiting || blockedReason !== null;
  const showReason = card.answerMode === "options" || card.canOverturn;
  const reasonLabel =
    card.reasonRequired.length > 0
      ? `Reason, needed for ${card.reasonRequired.join(" and ")}`
      : card.canOverturn
        ? "Reason for an overturn"
        : "Reason, if any";

  return (
    <article
      data-testid="decision-card"
      data-decision={card.id}
      data-status={card.status}
      data-kind={card.kind}
      aria-labelledby={titleId}
      className={`flex min-w-0 flex-col gap-3 rounded-control border border-border bg-bg-surface p-3 ${card.open ? "border-l-2 border-l-accent" : ""}`}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className={BADGE}>
          {card.id} · {card.kindLabel}
        </span>
        <StatusIndicator
          tone={STATUS_TONE[card.status]}
          label={card.statusLabel}
          pulse={false}
          data-testid="decision-status"
        />
        {card.unit !== null && (
          <span className="font-mono text-11 text-text-secondary">raised at {card.unit}</span>
        )}
      </header>
      <h4 id={titleId} className="break-words text-14 font-medium text-text-primary">
        {card.question}
      </h4>

      <dl className="flex min-w-0 flex-col gap-2 text-13">
        {card.caseId !== null && (
          <Fact label="Case" testId="decision-case">
            <span className="font-mono">{card.caseId}</span>
            <GateCaseSteps projectId={projectId} benchId={benchId} caseId={card.caseId} />
          </Fact>
        )}
        {card.options.length > 0 && (
          <Fact label="Options" testId="decision-options">
            <ul className="flex flex-wrap gap-x-3 gap-y-1">
              {card.options.map((option) => (
                <li key={option} data-testid="decision-option" className="text-text-body">
                  {option}
                  {option === card.defaultOption && (
                    <span className="text-text-secondary"> (default)</span>
                  )}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {card.evidence !== null && (
          <Fact
            label={card.evidenceIsImage ? "Evidence, a screenshot" : "Evidence"}
            testId="decision-evidence"
          >
            <p
              data-evidence-kind={card.evidenceIsImage ? "image" : "text"}
              className="whitespace-pre-wrap break-words text-text-body"
            >
              {card.evidence}
            </p>
          </Fact>
        )}
        {card.rationale !== null && (
          <Fact label="Rationale" testId="decision-rationale">
            <p className="whitespace-pre-wrap break-words text-text-body">{card.rationale}</p>
          </Fact>
        )}
        <Fact label="Affected units" testId="decision-affected">
          {card.affectedUnits.length === 0 ? (
            <span className="text-text-secondary">none</span>
          ) : (
            <span className="font-mono text-text-body">{card.affectedUnits.join(", ")}</span>
          )}
        </Fact>
        {card.answer !== null && (
          <Fact label="Answer" testId="decision-answer">
            <span className="text-text-primary">{card.answer}</span>
            {card.authorText !== null && (
              <span data-testid="decision-author" className="text-text-secondary">
                {" "}
                · by {card.authorText}
              </span>
            )}
          </Fact>
        )}
        {card.note !== null && (
          <Fact label="Note" testId="decision-note">
            <p className="whitespace-pre-wrap break-words text-text-body">{card.note}</p>
          </Fact>
        )}
      </dl>

      {card.answerMode === "text" && (
        <div className="flex flex-col">
          <label htmlFor={textId} className={FIELD_LABEL_CLASS}>
            Your answer
          </label>
          <textarea
            id={textId}
            data-testid="decision-text"
            rows={2}
            value={text}
            disabled={disabled}
            aria-describedby={error !== null ? errorId : undefined}
            onChange={(event) => setText(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
      )}
      {showReason && (
        <div className="flex flex-col">
          <label htmlFor={reasonId} className={FIELD_LABEL_CLASS}>
            {reasonLabel}
          </label>
          <textarea
            id={reasonId}
            data-testid="decision-reason"
            rows={2}
            value={reason}
            disabled={disabled}
            aria-describedby={error !== null ? errorId : undefined}
            onChange={(event) => setReason(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
      )}
      {card.canOverturn && card.options.length === 0 && (
        <div className="flex flex-col">
          <label htmlFor={textId} className={FIELD_LABEL_CLASS}>
            New answer for an overturn
          </label>
          <textarea
            id={textId}
            data-testid="decision-text"
            rows={2}
            value={text}
            disabled={disabled}
            onChange={(event) => setText(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
      )}

      <div data-testid="decision-actions" className="flex flex-wrap items-center gap-2">
        {card.answerMode === "options" &&
          card.options.map((option) => (
            <Button
              key={option}
              variant={primary && option === card.defaultOption ? "primary" : "secondary"}
              isDisabled={disabled}
              data-testid="decision-answer-option"
              onPress={() => void sendBuilt(answerRequest(card, { option, reason }))}
            >
              {option}
            </Button>
          ))}
        {card.answerMode === "text" && (
          <Button
            variant={primary ? "primary" : "secondary"}
            isDisabled={disabled}
            data-testid="decision-answer-text"
            onPress={() => void sendBuilt(answerRequest(card, { text }))}
          >
            Send the answer
          </Button>
        )}
        {card.canAcceptReview && (
          <Button
            variant={primary ? "primary" : "secondary"}
            isDisabled={disabled || availabilityOf("review.accept") !== null}
            data-testid="decision-accept"
            onPress={() => void sendBuilt(reviewAcceptRequest(card))}
          >
            Accept
          </Button>
        )}
        {card.canOverturn &&
          card.options.length > 0 &&
          card.overturnOptions.map((option) => (
            <Button
              key={option}
              isDisabled={disabled}
              data-testid="decision-overturn"
              onPress={() => void sendBuilt(overturnRequest(card, { option, reason }))}
            >
              Overturn: {option}
            </Button>
          ))}
        {card.canOverturn && card.options.length === 0 && (
          <Button
            isDisabled={disabled}
            data-testid="decision-overturn"
            onPress={() => void sendBuilt(overturnRequest(card, { text, reason }))}
          >
            Overturn
          </Button>
        )}
        {onAsk !== undefined && (
          <Button data-testid="decision-ask" onPress={() => onAsk(card.id)}>
            Discuss
          </Button>
        )}
      </div>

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

function Fact({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col gap-0.5">
      <dt className={EYEBROW}>{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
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
                  <li key={observation.id}>Expect: {observation.expected}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
