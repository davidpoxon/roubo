// The plan that a change of the spec proposes during a run (DCB-WU-039): the
// adjustment of the kind `plan` with the effect `proposed`. The confirmed plan
// runs on, and the units of the change wait until the operator confirms the
// new plan with a `plan.confirm` that has its hash.
//
// The hash. The record has no field for the hash of a proposed plan: the
// kernel writes it at the end of the `title` of the adjustment (TITLE_FORM).
// When the confirmed plan changes later, the kernel writes the new hash of the
// proposal in the `reason` (REASON_FORM), so the reason goes before the title.
// The bench matches these two forms in full and never guesses a hash from
// another text: with none, the operator confirms the plan in the main session.
//
// The phases. A proposal takes a confirmation in PROPOSAL_PHASES. The phase
// `awaiting_confirmation` has the first confirmation of the plan of the
// record, which is not a proposal (see ./plan).

import type { DeliveryV3Phase, DeliveryV3Record } from "../contract";
import { phaseLabel } from "../view";
import { visibleText } from "./ledger";
import { shortId } from "./lifecycle";

/** The phases in which the bench confirms a proposed plan. */
export const PROPOSAL_PHASES: readonly DeliveryV3Phase[] = ["running", "paused"];

export const PROPOSAL_TITLE = "A new plan waits for you";

export const PROPOSAL_RUNS_ON_TEXT =
  "The confirmed plan runs on, and the units of the change wait until you confirm the new plan.";

export const PROPOSAL_UNREAD_TEXT =
  "Roubo cannot read the full hash of this plan, so it cannot confirm it. Confirm the plan in the main session with plan.confirm.";

export const PROPOSAL_MODE_WAITS_TEXT =
  "The kernel applies your change of the mode first. You can confirm the plan after that.";

const TITLE_FORM = /\bIts hash is (sha256:[0-9a-f]{64})\.$/;
const REASON_FORM =
  /^the hash is now (sha256:[0-9a-f]{64}), because the confirmed plan changed\.?$/;

export interface ProposalModel {
  // The id of the adjustment.
  id: string;
  // The texts of the adjustment, with each character that a reader cannot see
  // as its escape. Null when the record has none.
  title: string | null;
  text: string | null;
  reason: string | null;
  // The hash of the plan, or null when neither text gives one in full.
  hash: string | null;
  // The first characters of the hash, for the button.
  shortHash: string | null;
  // What the plan means now, one line of text each.
  notes: string[];
  // Whether the bench offers the confirmation.
  canConfirm: boolean;
  // When the record got the proposal.
  since: string;
}

function proposalHash(title: string | null, reason: string | null): string | null {
  return REASON_FORM.exec(reason ?? "")?.[1] ?? TITLE_FORM.exec(title ?? "")?.[1] ?? null;
}

/** Whether the phase takes the confirmation of a proposed plan. */
export function proposalPhasePermits(phase: DeliveryV3Phase): boolean {
  return PROPOSAL_PHASES.includes(phase);
}

/** Why a phase outside PROPOSAL_PHASES takes no confirmation of a proposed plan. */
export function proposalPhaseText(phase: DeliveryV3Phase): string {
  return `The phase ${phaseLabel(phase)} takes no confirmation of a new plan. It is open in the phases ${PROPOSAL_PHASES.map(phaseLabel).join(" and ")}.`;
}

/** The open proposal of the record, the newest when it has more than one, or null. */
export function selectProposal(
  record: Pick<DeliveryV3Record, "adjustments" | "phase">,
): ProposalModel | null {
  const open = record.adjustments
    .filter((entry) => entry.kind === "plan" && entry.effect === "proposed")
    .at(-1);
  if (open === undefined) return null;
  const shown = (text: string | null) => (text === null ? null : visibleText(text, true));
  const hash = proposalHash(open.title, open.reason);
  const permitted = proposalPhasePermits(record.phase);
  return {
    id: open.id,
    title: shown(open.title),
    text: shown(open.text),
    reason: shown(open.reason),
    hash,
    shortHash: hash === null ? null : shortId(hash),
    notes: !permitted
      ? [proposalPhaseText(record.phase)]
      : hash === null
        ? [PROPOSAL_RUNS_ON_TEXT, PROPOSAL_UNREAD_TEXT]
        : [PROPOSAL_RUNS_ON_TEXT],
    canConfirm: permitted && hash !== null,
    since: open.at,
  };
}
