// The adjustments of a delivery of contract 3.1.0 (DCB-WU-036): the bugs, the
// findings, the changed units, the changed cases and the proposed plans that
// did not come from the plan, as the screen "Adjustments" lists them.
//
// The effect of an adjustment, and for some effects its kind, says which state
// filter holds it:
//
//   open      a plan `proposed` or `refused`, an entry `asked`, a bug
//             `fix_unit`, and a finding `issue` with no `ref`
//   notices   an entry `notice`
//   closed    each other entry, also one with an effect of a later minor version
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

type State = Exclude<AdjustmentFilter, "all">;

function isOpen({ kind, effect, ref }: DeliveryV3Adjustment): boolean {
  if (effect === "asked") return true;
  if (kind === "plan") return effect === "proposed" || effect === "refused";
  if (kind === "bug") return effect === "fix_unit";
  return kind === "finding" && effect === "issue" && ref === null;
}

function stateOf(adjustment: DeliveryV3Adjustment): State {
  if (isOpen(adjustment)) return "open";
  return adjustment.effect === "notice" ? "notices" : "closed";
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
  // The whole title, or null, and its first line, which a closed row shows.
  title: string | null;
  titleLine: string | null;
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
    title: adjustment.title,
    titleLine: adjustment.title?.split("\n", 1)[0] ?? null,
    state: stateOf(adjustment),
    facts: facts.flatMap(([label, value]) => (value === null ? [] : [{ label, value }])),
  };
}

// Ids in the order of their numbers, so adj-2 is before adj-10.
const BY_ID = new Intl.Collator("en", { numeric: true });

export interface AdjustmentsModel {
  // The newest `at` first; of two with one time, by the id.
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
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || BY_ID.compare(a.id, b.id));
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
