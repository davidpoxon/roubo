// The decisions and the talk of a delivery of contract 3 (DCB-WU-010): the
// card of each decision, the controls that the card sends, and the talk with
// the agent.
//
// The card of a decision. Each card shows the question, the options, the
// evidence, the rationale (only when the record has one) and the affected
// units. What the operator can do follows the status and the author:
//
//   raised                 answer it: with an option, or with a text when the
//                          decision has no option (decision.answer)
//   raised gate_case       answer Met or Not met. Not met needs a reason. A
//                          bug that waits for a verdict has no case
//   taken, by agent        accept the review (review.accept), or overturn it
//   taken, by judge        overturn it with another option, and a reason
//                          if the operator gives one (decision.overturn)
//   answered, overturned,
//   withdrawn              nothing: the card shows the answer and its author
//
// A gate case of the class `visual` compares the built screen with the prototype
// (contract 3.2.0). Its card has the file of each image, or the reason for
// their absence, in each status.
//
// A decision is open while it is raised or taken: a taken decision waits for
// the review of the operator. The rail lists the open ones, the oldest first.
//
// The control of a card. The card shows the last control that the bench sent
// about its decision as `sent`, `applied` or `refused` (see controlStatus in
// ./controls). The Delivery tab keeps the sent controls, so the card shows
// the refusal also after it mounts again. A refused control keeps the old
// answer of the record, and the card shows the reason.
//
// The talk. Each entry of `thread` in the record, oldest first, with the
// decision that it is about. A `thread.message` that the kernel has not
// handled yet shows under them as sent: it arrives at the next yield.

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

export const DECISION_STATUS_LABEL: Record<DeliveryV3Decision["status"], string> = {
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

/** The images of a visual case: the name of each file, or null for a side with no image. */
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
  // The options of the record. A `gate_case` decision with no option of its
  // own has Met and Not met.
  options: string[];
  defaultOption: string | null;
  evidence: string | null;
  // Whether the evidence names an image file, such as a screenshot.
  evidenceIsImage: boolean;
  rationale: string | null;
  affectedUnits: string[];
  status: DeliveryV3Decision["status"];
  statusLabel: string;
  answer: string | null;
  // The author of the answer in words (`you`, `the agent`, `the judge`), or
  // null when the decision has no answer yet.
  authorText: string | null;
  note: string | null;
  raisedAt: string;
  // Raised or taken: the operator still acts on it.
  open: boolean;
  // How a raised decision takes its answer, or null.
  answerMode: DecisionAnswerMode | null;
  // The options that need a reason with the answer: Not met of a gate case.
  reasonRequired: string[];
  // A taken decision of the agent: the operator can accept the review.
  canAcceptReview: boolean;
  // A taken decision: the operator can overturn it.
  canOverturn: boolean;
  // The options an overturn can take: each option but the answer.
  overturnOptions: string[];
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

/** Whether a decision waits for the operator: raised, or taken and not reviewed. */
export function isOpenDecision(decision: Pick<DeliveryV3Decision, "status">): boolean {
  return decision.status === "raised" || decision.status === "taken";
}

function optionsOf(decision: DeliveryV3Decision): string[] {
  if (decision.kind === "gate_case" && decision.options.length === 0) {
    return [...GATE_CASE_OPTIONS];
  }
  return decision.options;
}

// The last part of a path, with a separator of either kind.
function fileName(file: string | null | undefined): string | null {
  return file?.split(/[\\/]/).at(-1) || null;
}

function caseImagesOf(decision: DeliveryV3Decision): CaseImages | null {
  if (decision.kind !== "gate_case" || decision.class !== VISUAL_CLASS) return null;
  return {
    built: fileName(decision.images?.built),
    prototype: fileName(decision.images?.prototype),
    reason: decision.images?.reason?.trim() || null,
  };
}

export function selectDecisionCard(decision: DeliveryV3Decision): DecisionCardModel {
  const options = optionsOf(decision);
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
    options,
    defaultOption:
      decision.default !== null && options.includes(decision.default) ? decision.default : null,
    evidence,
    evidenceIsImage: evidence !== null && isImageEvidence(evidence),
    rationale:
      decision.rationale === null || decision.rationale.trim() === "" ? null : decision.rationale,
    affectedUnits: decision.affected_units,
    status: decision.status,
    statusLabel: DECISION_STATUS_LABEL[decision.status],
    answer: decision.answer,
    authorText: answered && decision.by !== null ? AUTHOR_TEXT[decision.by] : null,
    note: decision.note,
    raisedAt: decision.raised_at,
    open: isOpenDecision(decision),
    answerMode: raised ? (options.length > 0 ? "options" : "text") : null,
    reasonRequired: decision.kind === "gate_case" ? [GATE_CASE_NOT_MET] : [],
    canAcceptReview: taken && decision.by === "agent",
    canOverturn: taken,
    overturnOptions: options.filter((option) => option !== decision.answer),
  };
}

/**
 * The decisions of the record as cards: the open ones first, the oldest
 * first, then the closed ones, the newest first.
 */
export function selectDecisionCards(record: Pick<DeliveryV3Record, "decisions">): {
  open: DecisionCardModel[];
  closed: DecisionCardModel[];
} {
  const byRaised = (a: DeliveryV3Decision, b: DeliveryV3Decision) =>
    Date.parse(a.raised_at) - Date.parse(b.raised_at);
  const open = record.decisions.filter(isOpenDecision).sort(byRaised);
  const closed = record.decisions
    .filter((decision) => !isOpenDecision(decision))
    .sort((a, b) => byRaised(b, a));
  return { open: open.map(selectDecisionCard), closed: closed.map(selectDecisionCard) };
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

/**
 * The subject of a card: its id, the unit that raised it, then its case for a
 * gate case, or else the units that it affects
 * (`D-2 · WU-005, affects WU-005 and WU-008`).
 */
export function decisionSubjectText(
  card: Pick<DecisionCardModel, "id" | "unit" | "caseId" | "affectedUnits">,
): string {
  const parts: string[] = [];
  if (card.unit !== null) parts.push(card.unit);
  if (card.caseId !== null) parts.push(`case ${card.caseId}`);
  else if (card.affectedUnits.length > 0) {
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
export function decisionMarkText(card: Pick<DecisionCardModel, "status" | "authorText">): string {
  if (card.status === "raised") return "waits for you";
  if (card.status === "taken") {
    return card.authorText === null ? "taken" : `decided by ${card.authorText}`;
  }
  return DECISION_STATUS_LABEL[card.status];
}

/** A decision by its id in words: `D-1 · Where does the bench show ...?` */
export function decisionName(decision: Pick<DeliveryV3Decision, "id" | "question">): string {
  return `${decision.id} · ${decision.question}`;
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

/** The `review.accept` of a decision that the agent took. */
export function reviewAcceptRequest(card: DecisionCardModel): DecisionRequestBuild {
  if (!card.canAcceptReview) {
    return { ok: false, error: "Only a decision that the agent took waits for a review." };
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

// ── The talk ──

export const TALK_PENDING_TEXT = "Sent. It arrives at the next yield.";

export interface TalkEntry {
  key: string;
  from: "operator" | "agent";
  text: string;
  at: string | null;
  // The decision that the entry is about, by its name, or null.
  decision: { id: string; name: string } | null;
  // `recorded`: the record holds it. `sent`: the kernel has not handled it
  // yet. `refused`: the kernel refused it, with its reason.
  state: "recorded" | "sent" | "refused";
  reason: string | null;
}

/** A `thread.message` that the talk sent: its number, its text and its target. */
export interface SentMessage {
  seq: number;
  text: string;
  target: string | null;
}

function decisionRef(
  record: Pick<DeliveryV3Record, "decisions">,
  id: string | null,
): TalkEntry["decision"] {
  if (id === null) return null;
  const decision = record.decisions.find((entry) => entry.id === id);
  return { id, name: decision === undefined ? id : decisionName(decision) };
}

/**
 * The entries of the talk: the thread of the record, oldest first, then each
 * message that the bench sent and the kernel has not handled, and each one it
 * refused. A message that the kernel handled is in the thread of the record.
 */
export function selectTalk(
  record: Pick<DeliveryV3Record, "thread" | "decisions" | "controls">,
  controls: readonly DeliveryV3Control[],
  own: readonly SentMessage[] = [],
): TalkEntry[] {
  const recorded: TalkEntry[] = record.thread
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => Date.parse(a.entry.at) - Date.parse(b.entry.at) || a.index - b.index)
    .map(({ entry }) => ({
      key: `thread-${entry.id}`,
      from: entry.from,
      text: entry.text,
      at: entry.at,
      decision: decisionRef(record, entry.decision),
      state: "recorded" as const,
      reason: null,
    }));

  const sent = new Map<number, SentMessage>();
  for (const control of controls) {
    if (control.kind !== "thread.message") continue;
    sent.set(control.control_seq, {
      seq: control.control_seq,
      text: control.data.text,
      target: control.target,
    });
  }
  for (const message of own) if (!sent.has(message.seq)) sent.set(message.seq, message);

  const pending: TalkEntry[] = [];
  for (const message of [...sent.values()].sort((a, b) => a.seq - b.seq)) {
    const status = controlStatus(record, message.seq);
    if (status.status === "applied") continue;
    pending.push({
      key: `sent-${message.seq}`,
      from: "operator",
      text: message.text,
      at: null,
      decision: decisionRef(record, message.target),
      state: status.status,
      reason: status.status === "refused" ? status.reason : null,
    });
  }
  return [...recorded, ...pending];
}

/**
 * The `thread.message` of the talk, about the decision `target` or about the
 * delivery (null). An empty text gives no control.
 */
export function threadMessageRequest(text: string, target: string | null): DecisionRequestBuild {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, error: "Write a message first." };
  if (trimmed.length > DELIVERY_V3_TEXT_MAX) return { ok: false, error: TEXT_TOO_LONG_ERROR };
  return { ok: true, request: { kind: "thread.message", target, data: { text: trimmed } } };
}
