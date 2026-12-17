import type { ReactNode } from "react";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectDecisionCards } from "@roubo/shared/delivery-v3/selectors/decisions";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import CostTime from "./CostTime";
import V3Talk from "./V3Talk";

// The rail beside the stack board of the v3 Delivery tab (DCB-FR-007): the
// open decisions (DCB-WU-010), the talk with the agent (DCB-WU-010), then the
// part "Cost and time" (DCB-WU-003), and the button that opens the `digest`
// screen with the cases, the time of each unit and the digest.
//
// An open decision is raised, or taken and waiting for the review of the
// operator. Each one shows as a short card, after the Decision item of
// DESIGN.md: its status, its unit, the question, the options, the evidence,
// the rationale (only when the record has one) and the affected units. Its
// button opens the full card on the `decisions` screen, where the operator
// answers it. The buttons of the rail are secondary only, so the view
// keeps one primary (DESIGN.md Attention item).
//
// Beside the board, the rail is no taller than the board's row and scrolls
// inside, so the tab panel grows no scrollbar of its own (DCB-TC-028). It
// takes the focus, as the board's scroller does, so the keyboard scrolls it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const BADGE =
  "shrink-0 rounded-sm bg-accent-muted px-1.5 py-0.5 font-mono text-11 font-medium text-accent-text";

/** What the talk of the rail needs to send a message. */
export interface V3RailTalk {
  controls: readonly DeliveryV3Control[];
  projectId: string;
  benchId: number;
}

export default function V3Rail({
  record,
  now,
  onOpenDigest,
  onOpenDecision,
  talk,
}: {
  record: DeliveryV3Record;
  // The time of the server: the base of the run time.
  now: string;
  onOpenDigest?: (() => void) | undefined;
  // Opens the `decisions` screen on the card of a decision, or on the
  // oldest open card for null.
  onOpenDecision?: ((decision: string | null) => void) | undefined;
  // The talk with the agent; the rail shows no talk without it.
  talk?: V3RailTalk | undefined;
}) {
  const waiting = selectDecisionCards(record).open;
  return (
    <aside
      data-region="rail"
      aria-label="Rail"
      tabIndex={0}
      className={`flex w-full shrink-0 flex-col gap-3 rounded-control border border-border bg-bg-surface p-3 lg:max-h-full lg:w-80 lg:overflow-y-auto ${focusRing}`}
    >
      <section
        aria-labelledby="v3-rail-decisions-title"
        data-testid="v3-rail-decisions"
        className="flex flex-col gap-2"
      >
        <h3 id="v3-rail-decisions-title" className={EYEBROW}>
          Decisions <span className="text-text-primary">{waiting.length}</span>
        </h3>
        {waiting.length > 0 && (
          <ul aria-label="Open decisions" className="flex flex-col gap-2">
            {waiting.map((decision) => (
              <li
                key={decision.id}
                data-testid="v3-rail-decision"
                data-decision={decision.id}
                className="flex min-w-0 flex-col gap-1"
              >
                <p className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <span className={BADGE}>{decision.statusLabel}</span>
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
                <dl className="flex min-w-0 flex-col gap-1 text-12">
                  {decision.options.length > 0 && (
                    <RailFact label="Options" testId="v3-rail-decision-options">
                      {decision.options.join(" · ")}
                    </RailFact>
                  )}
                  {decision.evidence !== null && (
                    <RailFact label="Evidence" testId="v3-rail-decision-evidence">
                      {decision.evidence}
                    </RailFact>
                  )}
                  {decision.rationale !== null && (
                    <RailFact label="Rationale" testId="v3-rail-decision-rationale">
                      {decision.rationale}
                    </RailFact>
                  )}
                  <RailFact label="Affected units" testId="v3-rail-decision-affected">
                    {decision.affectedUnits.length === 0
                      ? "none"
                      : decision.affectedUnits.join(", ")}
                  </RailFact>
                </dl>
                {onOpenDecision !== undefined && (
                  <div>
                    <Button
                      onPress={() => onOpenDecision(decision.id)}
                      // The name starts with the text of the button (WCAG 2.1
                      // SC 2.5.3).
                      aria-label={`${decision.status === "taken" ? "Review" : "Answer"} decision ${decision.id}`}
                      data-testid="v3-rail-open-decision"
                    >
                      {decision.status === "taken" ? "Review" : "Answer"}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {onOpenDecision !== undefined && record.decisions.length > 0 && (
          <div>
            <Button onPress={() => onOpenDecision(null)} data-testid="v3-open-decisions">
              All decisions
            </Button>
          </div>
        )}
      </section>
      {talk !== undefined && (
        <V3Talk
          record={record}
          controls={talk.controls}
          projectId={talk.projectId}
          benchId={talk.benchId}
        />
      )}
      <CostTime record={record} now={now} />
      {onOpenDigest !== undefined && (
        <Button onPress={onOpenDigest} data-testid="v3-open-digest">
          Cases, time and digest
        </Button>
      )}
    </aside>
  );
}

// One fact of a decision in the rail. A long text stops at three lines; the
// full card on the `decisions` screen shows all of it.
function RailFact({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col">
      <dt className={EYEBROW}>{label}</dt>
      <dd className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words text-text-body">
        {children}
      </dd>
    </div>
  );
}
