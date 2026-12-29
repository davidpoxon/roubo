// The obligation of a layer in words (DCB-WU-002, DCB-TC-120): what the layer
// owes, who discharges it and its round against the round limit of the
// delivery, such as `owes rework · coder, round 1 of 3`.
//
// The limit is `settings.round_limit` of the record, so a change of the
// setting shows on each layer at once. The owner is left out when it only
// repeats the kind (`owes forge`) or when no one owes it (`none`), and the
// operator reads `you`. Round 0 is no round, so it shows none. The operator can
// give a unit more rounds than the limit, so a round above it shows alone.

import type { DeliveryV3Layer } from "../contract";

type Owed = NonNullable<DeliveryV3Layer["owed"]>;

/** The name of the one who discharges an obligation, or null to leave it out. */
export function owedByText(owed: Pick<Owed, "kind" | "by">): string | null {
  if (owed.by === "none" || owed.by === owed.kind) return null;
  return owed.by === "operator" ? "you" : owed.by;
}

/** A key of a closed list in words: `clean_state` reads `clean state`. */
export function keyText(key: string): string {
  return key.replaceAll("_", " ");
}

// The kinds whose key is not a word of the product: the brand retires
// "slot", so the kind `slot` reads as the place an agent runs in.
const OWED_KIND_TEXT: Partial<Record<Owed["kind"], string>> = { slot: "a place to run" };

/** The kind of an obligation in words: `clean_state` reads `clean state`. */
export function owedKindText(kind: Owed["kind"]): string {
  return OWED_KIND_TEXT[kind] ?? keyText(kind);
}

/** A round against the limit of the delivery: `round 1 of 3`, or null with no round. */
export function roundText(round: number, limit: number): string | null {
  if (round <= 0) return null;
  return round > limit ? `round ${round}` : `round ${round} of ${limit}`;
}

/** The obligation in words, or null when the layer owes nothing. `judge` is a decision that the judge takes. */
export function owedText(owed: Owed | null, roundLimit: number, judge = false): string | null {
  if (owed === null) return null;
  const by = judge && owed.kind === "decide" ? "the judge" : owedByText(owed);
  const round = roundText(owed.round, roundLimit);
  let text = `owes ${owedKindText(owed.kind)}`;
  if (by !== null) text += ` · ${by}`;
  if (round !== null) text += by !== null ? `, ${round}` : ` · ${round}`;
  return text;
}
