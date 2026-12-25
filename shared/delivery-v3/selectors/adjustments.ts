// The adjustments of a delivery of contract 3.1.0 (DCB-WU-036): the bugs, the
// findings, the changed units, the changed cases and the proposed plans that
// did not come from the plan, as the screen "Adjustments" lists them.
//
// The effect of an adjustment says which state filter holds it:
//
//   open      proposed, refused, asked, fix_unit, and issue with no `ref`
//   notices   notice
//   closed    each other effect, also one of a later minor version
//
// The kinds and the effects are open names (see contract.ts), so each one
// shows by its name.

import type { DeliveryV3Adjustment, DeliveryV3Record } from "../contract";
import { keyText } from "./owed";

export type AdjustmentFilter = "open" | "notices" | "closed" | "all";

export const ADJUSTMENT_FILTERS: ReadonlyArray<{ id: AdjustmentFilter; label: string }> = [
  { id: "open", label: "Open" },
  { id: "notices", label: "Notices" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];

/** The kind filter that holds each kind. */
export const EACH_KIND = "*";

// The kinds of contract 3.1.0, in the order of the kind filter.
const KNOWN_KINDS = ["bug", "unit", "case", "plan", "finding"];

const OPEN_EFFECTS: ReadonlySet<string> = new Set(["proposed", "refused", "asked", "fix_unit"]);

type State = Exclude<AdjustmentFilter, "all">;

function stateOf({ effect, ref }: Pick<DeliveryV3Adjustment, "effect" | "ref">): State {
  if (OPEN_EFFECTS.has(effect) || (effect === "issue" && ref === null)) return "open";
  return effect === "notice" ? "notices" : "closed";
}

/** One line of the screen, with the facts that the opened entry shows. */
export interface AdjustmentEntry {
  id: string;
  // The kind as the kind filter has it, and the kind and the effect in words.
  kind: string;
  kindText: string;
  effectText: string;
  authorText: string;
  at: string;
  // The title, or for an entry with no title its text, or else its id.
  heading: string;
  state: State;
  // Each other fact that the record has: a null field has no entry here.
  facts: Array<{ label: string; value: string }>;
}

function entryOf(adjustment: DeliveryV3Adjustment): AdjustmentEntry {
  const facts: Array<[string, string | null]> = [
    ["ID", adjustment.id],
    ["Source", adjustment.source],
    ["Unit", adjustment.unit],
    ["Gate", adjustment.gate],
    ["Case", adjustment.case],
    ["Reference", adjustment.ref],
    ["Severity", adjustment.severity],
    ["Place", adjustment.anchor],
    ["Text", adjustment.text],
    ["Decision", adjustment.decision],
    ["Reason", adjustment.reason],
  ];
  return {
    id: adjustment.id,
    kind: adjustment.kind,
    kindText: keyText(adjustment.kind),
    effectText: keyText(adjustment.effect),
    authorText: adjustment.author ?? "no author",
    at: adjustment.at,
    heading: adjustment.title ?? adjustment.text ?? adjustment.id,
    state: stateOf(adjustment),
    facts: facts.flatMap(([label, value]) => (value === null ? [] : [{ label, value }])),
  };
}

export interface AdjustmentsModel {
  // The newest `at` first; of two with one time, the later one of the record.
  entries: AdjustmentEntry[];
  counts: Record<AdjustmentFilter, number>;
  // The kinds of contract 3.1.0, then each other kind that the record has.
  kinds: string[];
}

/** How many adjustments of the record are open: the count of the header link. */
export function openAdjustmentCount(record: Pick<DeliveryV3Record, "adjustments">): number {
  return record.adjustments.filter((adjustment) => stateOf(adjustment) === "open").length;
}

export function selectAdjustments(record: Pick<DeliveryV3Record, "adjustments">): AdjustmentsModel {
  const entries = record.adjustments
    .map(entryOf)
    .reverse()
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const counts = { open: 0, notices: 0, closed: 0, all: entries.length };
  for (const entry of entries) counts[entry.state] += 1;
  const kinds = [...new Set([...KNOWN_KINDS, ...record.adjustments.map((entry) => entry.kind)])];
  return { entries, counts, kinds };
}

/** Whether the two filters hold the entry. */
export function inAdjustmentFilters(
  entry: AdjustmentEntry,
  filter: AdjustmentFilter,
  kind: string,
): boolean {
  return (
    (filter === "all" || entry.state === filter) && (kind === EACH_KIND || entry.kind === kind)
  );
}
