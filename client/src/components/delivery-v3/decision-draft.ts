/** What the operator typed on a decision card and did not send: a reason, or the text of an answer. */
export interface DecisionDraft {
  reason: string;
  text: string;
}

export const NO_DRAFT: DecisionDraft = { reason: "", text: "" };
