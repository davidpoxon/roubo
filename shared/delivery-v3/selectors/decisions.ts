// The decisions of a delivery of contract 3 (DCB-WU-010): the card of each
// decision and the controls that the card sends.
//
// The card of a decision. Each card shows the question, the options, the
// evidence, the rationale (only when the record has one) and the affected
// units. What the operator can do follows the status and the author:
//
//   raised                 answer it: with an option, or with a text when the
//                          decision has no option (decision.answer)
//   raised gate_case       answer Met or Not met. Not met needs a reason. A
//                          bug that waits for a verdict has no case
//   taken                  accept it (review.accept), or overturn it with
//                          another option, and a reason if the operator gives
//                          one (decision.overturn)
//   answered, overturned,
//   withdrawn              nothing: the card shows the answer and its author
//
// A gate case of the class `visual` compares the built screen with the prototype
// (contract 3.2.0). Its card has the file of each image, or the reason for
// their absence, in each status.
//
// A decision is open while it is raised or taken. The record says who an open one
// waits for (`waits_for`, contract 3.3.0): the operator, or the judge, who
// answers in auto mode. In an older record it waits for the operator while it is
// raised, or while it is a taken Met that holds its gate (see holdsItsGate). The
// strip shows the ones that wait for the operator, one at a time. One that waits
// for the judge is on the decisions screen only, where the operator can still
// answer it first. The work went on with each other taken decision, so it is in the list "Decided for you", which
// the operator can accept or overturn (#2196).
//
// Beside the question, a decision of contract 3.3.0 has a title, the context, the
// recommended option with its reason and what each option does. An older one has
// none of them: its card shows the question as the title, and marks the recorded
// default as the recommended option.
//
// The control of a card. The card shows the last control that the bench sent
// about its decision as `sent`, `applied` or `refused` (see controlStatus in
// ./controls). The Delivery tab keeps the sent controls, so the card shows
// the refusal also after it mounts again. A refused control keeps the old
// answer of the record, and the card shows the reason.

import type { DeliveryV3Control, DeliveryV3Decision, DeliveryV3Record } from "../contract";
import { DELIVERY_V3_TEXT_MAX } from "../contract";
import { controlStatus, type V3ControlStatus } from "./controls";
import type { V3ControlRequest } from "./plan";

// ── The card ──

/** The answers of a `gate_case` decision. */
export const GATE_CASE_MET = "Met";
export const GATE_CASE_NOT_MET = "Not met";
export const GATE_CASE_OPTIONS = [GATE_CASE_MET, GATE_CASE_NOT_MET] as const;

export const DECISION_KIND_LABEL: Record<DeliveryV3Decision["kind"], string> = {
  choice: "choice",
  fix_rounds: "fix rounds",
  fault: "fault",
  gate_case: "gate case",
};

const DECISION_STATUS_LABEL: Record<DeliveryV3Decision["status"], string> = {
  raised: "open",
  answered: "answered",
  taken: "taken, waits for your review",
  overturned: "overturned",
  withdrawn: "withdrawn",
};

const AUTHOR_TEXT: Record<NonNullable<DeliveryV3Decision["by"]>, string> = {
  operator: "you",
  agent: "the agent",
  judge: "the judge",
};

/** The class of a gate case that compares the built screen with the prototype. */
export const VISUAL_CLASS = "visual";

/** The two images of a visual case, in the order that the card shows them. */
export const CASE_IMAGE_SIDES = ["built", "prototype"] as const;
export type CaseImageSide = (typeof CASE_IMAGE_SIDES)[number];

/** The images of a visual case: the path of each file, or null for a side with no image. */
export interface CaseImages extends Record<CaseImageSide, string | null> {
  // Why an image is absent, or null when the record gives no reason.
  reason: string | null;
}

/** How the operator answers a raised decision, or null when it is not raised. */
export type DecisionAnswerMode = "options" | "text";

export interface DecisionCardModel {
  id: string;
  kind: DeliveryV3Decision["kind"];
  kindLabel: string;
  unit: string | null;
  // The case of a `gate_case` decision, else null.
  caseId: string | null;
  // The images of a visual case, or null for each other decision.
  images: CaseImages | null;
  question: string;
  // The title of the decision: its question when the record gives no other one.
  title: string;
  // What the operator must know to answer, or null.
  context: string | null;
  // Each option with what it does, the recommended one first.
  choices: DecisionChoice[];
  // Why the recommended option is the recommended one, or null.
  recommendedReason: string | null;
  // The options of the record. A `gate_case` decision with no option of its
  // own has Met and Not met.
  options: string[];
  evidence: string | null;
  // Whether the evidence names an image file, such as a screenshot.
  evidenceIsImage: boolean;
  rationale: string | null;
  affectedUnits: string[];
  status: DeliveryV3Decision["status"];
  answer: string | null;
  // The author of the answer in words (`you`, `the agent`, `the judge`), or
  // null when the decision has no answer yet.
  authorText: string | null;
  note: string | null;
  raisedAt: string;
  // Raised or taken: the operator still acts on it.
  open: boolean;
  // Raised, and auto mode answers it: the operator can, and need not.
  judging: boolean;
  // How a raised decision takes its answer, or null.
  answerMode: DecisionAnswerMode | null;
  // The options that need a reason with the answer: Not met of a gate case.
  reasonRequired: string[];
  // A taken decision: the operator can accept it.
  canAcceptReview: boolean;
  // A taken decision: the operator can overturn it.
  canOverturn: boolean;
  // The options an overturn can take: each option but the answer.
  overturnOptions: string[];
}

/** An option of a decision as its row shows it. */
export interface DecisionChoice {
  option: string;
  // What the option does, or null when the record does not say.
  consequence: string | null;
  recommended: boolean;
}

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"];

/**
 * Whether the evidence names an image: its last word ends with an image
 * extension, or has one just before a query (`shot.png?size=2`). The record
 * is not trusted, so the scan is linear in the length of the text; a regular
 * expression with no anchor at its start took a time quadratic in it.
 */
export function isImageEvidence(evidence: string): boolean {
  const text = evidence.trim();
  let start = text.length;
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start -= 1;
  const word = text.slice(start).toLowerCase();
  const before = (end: number) => IMAGE_EXTENSIONS.some((ext) => word.endsWith(ext, end));
  if (before(word.length)) return true;
  for (let index = word.indexOf("?"); index !== -1; index = word.indexOf("?", index + 1)) {
    if (before(index)) return true;
  }
  return false;
}

/** Whether a decision is open: raised, or taken with no word of the operator yet. */
export function isOpenDecision(decision: Pick<DeliveryV3Decision, "status">): boolean {
  return decision.status === "raised" || decision.status === "taken";
}

/** What the record says about the decisions that need the operator. */
export type DecisionFacts = Pick<DeliveryV3Record, "decisions" | "gates" | "adjustments">;

// A bug of a gate that no answer closed. An answer gives the effect `met` or `accepted`.
const isOpenBug = (one: DeliveryV3Record["adjustments"][number]) =>
  one.kind === "bug" && one.effect === "fix_unit";

/**
 * Whether a taken Met holds its gate until the operator accepts it, by the rule
 * of the kernel. The Met of a bug, which has no case, holds it while the bug is
 * open and names this decision as its last one. The last Met of a case holds a
 * provisional gate, or a gate with an open bug.
 */
function holdsItsGate(record: DecisionFacts, decision: DeliveryV3Decision): boolean {
  if (decision.status !== "taken" || decision.kind !== "gate_case") return false;
  if (decision.answer !== GATE_CASE_MET) return false;
  const gate = record.gates.find((one) => one.unit === decision.unit);
  if (gate === undefined || gate.status === "passed") return false;
  const bugs = record.adjustments.filter(isOpenBug);
  if (decision.case === null) return bugs.some((bug) => bug.decision === decision.id);
  if (gate.status !== "provisional" && !bugs.some((bug) => bug.gate === gate.unit)) return false;
  return !record.decisions.some(
    (one) =>
      one.kind === "gate_case" &&
      one.unit === decision.unit &&
      one.case === decision.case &&
      Date.parse(one.raised_at) > Date.parse(decision.raised_at),
  );
}

/** Whether auto mode answers a raised decision, so that it does not wait for the operator. */
export function waitsForJudge(decision: Pick<DeliveryV3Decision, "status" | "waits_for">): boolean {
  return decision.status === "raised" && decision.waits_for === "judge";
}

/** Whether a wait for a decision is one for the judge: each decision that it names waits for the judge. */
export function judgeHasIt(
  record: Pick<DeliveryV3Record, "decisions">,
  wait: { reason: string; on: readonly string[] } | null,
): boolean {
  if (wait === null || wait.reason !== "operator_decision" || wait.on.length === 0) return false;
  return wait.on.every((id) => record.decisions.some((one) => one.id === id && waitsForJudge(one)));
}

/** Whether the delivery needs the operator for a decision, by the record or by its status and its gate. */
export function waitsForOperator(record: DecisionFacts, decision: DeliveryV3Decision): boolean {
  if (decision.status === "raised") return !waitsForJudge(decision);
  if (decision.waits_for !== undefined) return decision.waits_for === "operator";
  return holdsItsGate(record, decision);
}

function optionsOf(decision: DeliveryV3Decision): string[] {
  if (decision.kind === "gate_case" && decision.options.length === 0) {
    return [...GATE_CASE_OPTIONS];
  }
  return decision.options;
}

/** The name of the file of an image: the last part of its path. */
export function caseImageName(path: string): string {
  return path.split(/[\\/]/).at(-1) || path;
}

function caseImagesOf(decision: DeliveryV3Decision): CaseImages | null {
  if (decision.kind !== "gate_case" || decision.class !== VISUAL_CLASS) return null;
  return {
    built: decision.images?.built ?? null,
    prototype: decision.images?.prototype ?? null,
    reason: decision.images?.reason?.trim() || null,
  };
}

function filled(text: string | null | undefined): string | null {
  return text == null || text.trim() === "" ? null : text;
}

// Each option with what it does. The recommended one stands first, and the others
// keep the order of the record.
function choicesOf(
  decision: DeliveryV3Decision,
  options: readonly string[],
  recommended: string | null,
): DecisionChoice[] {
  const effects = new Map(decision.consequences?.map((one) => [one.option, one.text]));
  return [
    ...options.filter((option) => option === recommended),
    ...options.filter((option) => option !== recommended),
  ].map((option) => ({
    option,
    consequence: filled(effects.get(option)),
    recommended: option === recommended,
  }));
}

export function selectDecisionCard(decision: DeliveryV3Decision): DecisionCardModel {
  const options = optionsOf(decision);
  const known = (option: string | null | undefined) =>
    option != null && options.includes(option) ? option : null;
  const recommended = known(
    decision.recommended === undefined ? decision.default : decision.recommended,
  );
  const raised = decision.status === "raised";
  const taken = decision.status === "taken";
  const answered = decision.answer !== null && decision.by !== null;
  const evidence =
    decision.evidence === null || decision.evidence.trim() === "" ? null : decision.evidence;
  return {
    id: decision.id,
    kind: decision.kind,
    kindLabel: DECISION_KIND_LABEL[decision.kind],
    unit: decision.unit,
    caseId: decision.kind === "gate_case" ? decision.case : null,
    images: caseImagesOf(decision),
    question: decision.question,
    title: filled(decision.title) ?? decision.question,
    context: filled(decision.context),
    choices: choicesOf(decision, options, recommended),
    recommendedReason:
      recommended !== null && recommended === decision.recommended ? filled(decision.reason) : null,
    options,
    evidence,
    evidenceIsImage: evidence !== null && isImageEvidence(evidence),
    rationale:
      decision.rationale === null || decision.rationale.trim() === "" ? null : decision.rationale,
    affectedUnits: decision.affected_units,
    status: decision.status,
    answer: decision.answer,
    authorText: answered && decision.by !== null ? AUTHOR_TEXT[decision.by] : null,
    note: decision.note,
    raisedAt: decision.raised_at,
    open: isOpenDecision(decision),
    judging: waitsForJudge(decision),
    answerMode: raised ? (options.length > 0 ? "options" : "text") : null,
    reasonRequired: decision.kind === "gate_case" ? [GATE_CASE_NOT_MET] : [],
    canAcceptReview: taken,
    canOverturn: taken,
    overturnOptions: options.filter((option) => option !== decision.answer),
  };
}

export interface DecisionCards {
  // The ones that need the operator (see waitsForOperator), the oldest first.
  waiting: DecisionCardModel[];
  // The raised ones that the judge answers, the oldest first.
  judging: DecisionCardModel[];
  // The taken ones that hold nothing, the oldest first.
  decided: DecisionCardModel[];
  // The answered, the overturned and the withdrawn ones, the newest first.
  closed: DecisionCardModel[];
}

/** The decisions of the record as cards, by what the operator does with them. */
export function selectDecisionCards(record: DecisionFacts): DecisionCards {
  const byRaised = (a: DeliveryV3Decision, b: DeliveryV3Decision) =>
    Date.parse(a.raised_at) - Date.parse(b.raised_at);
  const open = record.decisions.filter(isOpenDecision).sort(byRaised);
  const closed = record.decisions
    .filter((decision) => !isOpenDecision(decision))
    .sort((a, b) => byRaised(b, a));
  const cards = (list: DeliveryV3Decision[]) => list.map(selectDecisionCard);
  return {
    waiting: cards(open.filter((decision) => waitsForOperator(record, decision))),
    judging: cards(open.filter(waitsForJudge)),
    decided: cards(
      open.filter((decision) => decision.status === "taken" && !waitsForOperator(record, decision)),
    ),
    closed: cards(closed),
  };
}

// ── The words of a card ──

/**
 * The answers of the `fix_rounds` decision of a unit, as the kernel names them.
 * The one of a bug has other options, which show as the record has them.
 */
export const FIX_ROUNDS_MORE = "more rounds";
export const FIX_ROUNDS_SKIP = "skip";

/** Ids in words: `WU-005`, `WU-005 and WU-008`, `WU-005, WU-007 and WU-008`. */
export function unitListText(units: readonly string[]): string {
  if (units.length <= 1) return units.join("");
  return `${units.slice(0, -1).join(", ")} and ${units.at(-1) ?? ""}`;
}

/** The most units that a card names on its line. It counts a longer list. */
export const NAMED_UNITS = 2;

/**
 * The subject of a card: its id, the unit that raised it, then its case for a
 * gate case, or else the units that it affects
 * (`D-2 · WU-005, affects WU-005 and WU-008`). A list of more than NAMED_UNITS
 * is not in the text: the card counts it, and opens it on demand.
 */
export function decisionSubjectText(
  card: Pick<DecisionCardModel, "id" | "unit" | "caseId" | "affectedUnits">,
): string {
  const parts: string[] = [];
  if (card.unit !== null) parts.push(card.unit);
  if (card.caseId !== null) parts.push(`case ${card.caseId}`);
  else if (card.affectedUnits.length > 0 && card.affectedUnits.length <= NAMED_UNITS) {
    parts.push(`affects ${unitListText(card.affectedUnits)}`);
  }
  return parts.length === 0 ? card.id : `${card.id} · ${parts.join(", ")}`;
}

/** The units that a skip of the decision skips: the affected ones, or its own unit. */
function skippedUnits(card: Pick<DecisionCardModel, "unit" | "affectedUnits">): string[] {
  if (card.affectedUnits.length > 0) return card.affectedUnits;
  return card.unit === null ? [] : [card.unit];
}

/**
 * The text of the button of an option. An option of a `fix_rounds` decision
 * names what it does: `more rounds` gives the round limit again
 * (`More rounds, 3 more`), and `skip` names each unit that it skips
 * (`Skip WU-005 and WU-008`). Each other option shows as the record has it.
 */
export function decisionOptionText(
  card: Pick<DecisionCardModel, "kind" | "unit" | "affectedUnits">,
  option: string,
  roundLimit: number,
): string {
  if (card.kind !== "fix_rounds") return option;
  if (option === FIX_ROUNDS_MORE) return `More rounds, ${roundLimit} more`;
  if (option === FIX_ROUNDS_SKIP) {
    const units = skippedUnits(card);
    return units.length === 0 ? "Skip" : `Skip ${unitListText(units)}`;
  }
  return option;
}

/**
 * What the answers of a `fix_rounds` decision with a skip do, or null for
 * another one: the units that a skip takes with its unit, and that no answer
 * gets a failed required check past the forge. The `fix_rounds` decision of a
 * bug has no skip and no check, so it has no such note (DCB-WU-038).
 */
export function fixRoundsNote(
  card: Pick<DecisionCardModel, "kind" | "unit" | "affectedUnits" | "options">,
): string | null {
  if (card.kind !== "fix_rounds" || !card.options.includes(FIX_ROUNDS_SKIP)) return null;
  const others = card.affectedUnits.filter((unit) => unit !== card.unit);
  const also =
    card.unit !== null && others.length > 0
      ? `A skip also skips ${unitListText(others)}, which ${others.length === 1 ? "needs" : "need"} ${card.unit} and ${others.length === 1 ? "has" : "have"} not merged. `
      : "";
  return `${also}No option accepts a failed required check, because the forge holds that merge.`;
}

/** The mark of a card: who its answer waits for, or what became of it. */
export function decisionMarkText(
  card: Pick<DecisionCardModel, "status" | "authorText" | "judging">,
): string {
  if (card.status === "raised") return card.judging ? "the judge decides" : "waits for you";
  if (card.status === "taken") {
    return card.authorText === null ? "taken" : `decided by ${card.authorText}`;
  }
  return DECISION_STATUS_LABEL[card.status];
}

// ── The controls of a card ──

export type DecisionControlKind = "decision.answer" | "decision.overturn" | "review.accept";

export const DECISION_CONTROL_KINDS: readonly DecisionControlKind[] = [
  "decision.answer",
  "decision.overturn",
  "review.accept",
];

export type DecisionRequestBuild =
  { ok: true; request: V3ControlRequest } | { ok: false; error: string };

export const EMPTY_ANSWER_ERROR = "Write an answer first.";
export const NO_OPTION_ERROR = "Choose an option first.";
export const TEXT_TOO_LONG_ERROR = `A text has at most ${DELIVERY_V3_TEXT_MAX} characters.`;

function reasonError(option: string): string {
  return `${option} needs a reason.`;
}

export interface DecisionInput {
  // The chosen option, for a decision with options.
  option?: string | null;
  // The answer as text, for a decision with no option.
  text?: string;
  // The reason that goes with the answer, if any.
  reason?: string;
}

function trimmedOrUndefined(text: string | undefined): string | undefined {
  const trimmed = text?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}

function tooLong(...texts: Array<string | undefined>): boolean {
  return texts.some((text) => text !== undefined && text.length > DELIVERY_V3_TEXT_MAX);
}

// The data of an answer or an overturn: an option with its reason, or a text.
function answerData(
  card: DecisionCardModel,
  options: readonly string[],
  input: DecisionInput,
  withTextReason: boolean,
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const reason = trimmedOrUndefined(input.reason);
  if (options.length > 0) {
    const option = input.option ?? null;
    if (option === null || !options.includes(option)) return { ok: false, error: NO_OPTION_ERROR };
    if (card.reasonRequired.includes(option) && reason === undefined) {
      return { ok: false, error: reasonError(option) };
    }
    if (tooLong(reason)) return { ok: false, error: TEXT_TOO_LONG_ERROR };
    return { ok: true, data: reason === undefined ? { option } : { option, reason } };
  }
  const text = trimmedOrUndefined(input.text);
  if (text === undefined) return { ok: false, error: EMPTY_ANSWER_ERROR };
  if (tooLong(text, reason)) return { ok: false, error: TEXT_TOO_LONG_ERROR };
  return {
    ok: true,
    data: withTextReason && reason !== undefined ? { text, reason } : { text },
  };
}

/**
 * The `decision.answer` of a raised decision: the option (with its reason,
 * when it has one), or the text for a decision with no option. An empty text,
 * no option or a Not met with no reason gives no control.
 */
export function answerRequest(card: DecisionCardModel, input: DecisionInput): DecisionRequestBuild {
  if (card.answerMode === null)
    return { ok: false, error: "The decision is not open to an answer." };
  const built = answerData(card, card.answerMode === "options" ? card.options : [], input, false);
  if (!built.ok) return built;
  return { ok: true, request: { kind: "decision.answer", target: card.id, data: built.data } };
}

/**
 * The `decision.overturn` of a taken decision: another option, or a text for a
 * decision with no option, each with the reason when the operator gives one.
 * The contract takes an overturn with no reason.
 */
export function overturnRequest(
  card: DecisionCardModel,
  input: DecisionInput,
): DecisionRequestBuild {
  if (!card.canOverturn) return { ok: false, error: "Only a taken decision can be overturned." };
  const options = card.options.length > 0 ? card.overturnOptions : [];
  if (card.options.length > 0 && options.length === 0) {
    return { ok: false, error: "The decision has no other option." };
  }
  const built = answerData(card, options, input, true);
  if (!built.ok) return built;
  return { ok: true, request: { kind: "decision.overturn", target: card.id, data: built.data } };
}

/** The `review.accept` of a decision that an agent or the judge took. */
export function reviewAcceptRequest(card: DecisionCardModel): DecisionRequestBuild {
  if (!card.canAcceptReview) {
    return { ok: false, error: "Only a taken decision can be accepted." };
  }
  return { ok: true, request: { kind: "review.accept", target: card.id, data: {} } };
}

/** A control that the bench sent: its number and its kind. */
export interface SentControl {
  seq: number;
  kind: string;
}

export type SentControlState = SentControl & V3ControlStatus;

/**
 * The last control about the decision `decisionId`: `own`, the ones that the
 * bench sent about it, and the ones of the view that wait for the kernel.
 * Null with none.
 */
export function lastDecisionControl(
  record: Pick<DeliveryV3Record, "controls">,
  controls: readonly DeliveryV3Control[],
  decisionId: string,
  own: readonly SentControl[],
): SentControlState | null {
  const waiting = controls
    .filter(
      (control) =>
        control.target === decisionId &&
        (DECISION_CONTROL_KINDS as readonly string[]).includes(control.kind),
    )
    .map((control) => ({ seq: control.control_seq, kind: control.kind }));
  const last = [...own, ...waiting].reduce<SentControl | null>(
    (best, control) => (best === null || control.seq > best.seq ? control : best),
    null,
  );
  if (last === null) return null;
  return { ...last, ...controlStatus(record, last.seq) };
}

/**
 * The decisions whose last control waits for the kernel: `own` holds the ones that
 * the bench sent, each with its target. The operator is done with them for now.
 */
export function sentDecisions(
  record: Pick<DeliveryV3Record, "controls" | "decisions">,
  controls: readonly DeliveryV3Control[],
  own: readonly (SentControl & { target: string | null })[],
): Set<string> {
  const ids = record.decisions
    .filter(isOpenDecision)
    .map((decision) => decision.id)
    .filter((id) => {
      const sent = own.filter(
        (control) =>
          control.target === id &&
          (DECISION_CONTROL_KINDS as readonly string[]).includes(control.kind),
      );
      return lastDecisionControl(record, controls, id, sent)?.status === "sent";
    });
  return new Set(ids);
}

/** The words of the state of a control: what the operator reads on the card. */
export function sentControlText(state: SentControlState): string {
  switch (state.status) {
    case "sent":
      return `${state.kind} sent. The kernel applies it at its next read.`;
    case "applied":
      return `${state.kind} applied.`;
    case "refused":
      return `The kernel refused ${state.kind}: ${state.reason}`;
  }
}
