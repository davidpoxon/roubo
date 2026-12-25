// The strip of what needs the operator (DCB-WU-004, DCB-TC-014): each thing
// that waits for the operator, numbered in order of urgency.
//
//   1. permission  the main session asks for a permission (the attention of
//                  the session of the view)
//   2. stopped     the host stopped (see hostStopped in ./session-line)
//   3. ledger      the ledger changed outside the kernel (`ledger.pending`):
//                  accept it, or correct or restore a file with an error
//   4. paused      the delivery is paused: the resume starts new work again
//   5. wound_down  the delivery is wound down: the resume writes the control
//                  and starts the host session again
//   6. cap         the prompt at the open cap (DCB-WU-016, see ./open-cap):
//                  each ready layer, from the lowest layer up, with its merge
//   7. merge       the layers that can merge and that the prompt at the open
//                  cap does not name, in record order, as one item
//   8. plan        a plan that a change of the spec proposes during a run
//                  (DCB-WU-039, see ./proposal)
//   9. decision    the open decisions, the oldest first, as one item: raised,
//                  or taken by an agent or the judge and waiting for the
//                  review of the operator (see isOpenDecision in ./decisions)
//  10. approval    the final approval, in the phase `awaiting_approval`
//
// The first five stop the delivery until the operator acts, so they come
// first. The prompt at the open cap and the layers that can merge come before
// the decisions: a merge frees a place under the open cap at once. A proposed
// plan comes between them: the units of its change wait for it, and the
// confirmed plan runs on. The prompt
// names the layers it offers to merge, so a layer that it names is not in the
// merge item, and the strip offers each merge once. The final approval comes
// last, as it is the last act of a delivery.
//
// A layer that can merge keeps its place in the strip while the host is
// stopped, the delivery is wound down or the ledger waits for its accept: the
// merge is the act of the operator on the forge (DCB-FR-056).
//
// Each item has a title that names it in text, so the strip reads the same
// with each color set to gray (DCB-TC-021). With no item, the strip says that
// nothing needs the operator, and what the delivery does meanwhile.

import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import type { DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { mergedUnitsOf } from "./board";
import { MERGE_NOTE, selectMergeOffer, type MergeOffer } from "./can-merge";
import { controlAvailability } from "./controls";
import { isOpenDecision } from "./decisions";
import { silenceText } from "./host";
import { visibleText } from "./ledger";
import { NO_READY_LAYER_TEXT, selectOpenCapPrompt, type OpenCapPrompt } from "./open-cap";
import { PROPOSAL_TITLE, selectProposal } from "./proposal";
import { hostStopped } from "./session-line";

export const STRIP_KINDS = [
  "permission",
  "stopped",
  "ledger",
  "paused",
  "wound_down",
  "cap",
  "merge",
  "plan",
  "decision",
  "approval",
] as const;
export type StripKind = (typeof STRIP_KINDS)[number];

/** The text of the strip with no item. */
export const NOTHING_NEEDS_YOU = "Nothing needs you";

export interface StripItem {
  kind: StripKind;
  // A key unique in the strip.
  key: string;
  // What the item is, in one short sentence.
  title: string;
  // What it holds, one line of text each.
  lines: string[];
  // The time the item began, or null when the record has none.
  since: string | null;
  // The units of a merge item or of the decisions of a decision item, in the
  // order of the item.
  units: string[];
  // The id of the decision that the action of a decision item opens, else
  // null (DCB-WU-010): the oldest raised decision, or the oldest open one
  // when each waits for the review only.
  decision: string | null;
  // The ids of each decision of a decision item, the oldest first.
  decisions: string[];
  // True for a decision item whose decisions are all taken: its action reads
  // "Review".
  review: boolean;
  // The offers of a merge item, in record order (DCB-WU-029). The button of
  // the item opens the first offer with a URL that passes its check (see
  // ./pr-url). Beside it, the item names each layer whose URL fails the
  // check, with the text that the record gives no valid URL. An item with no
  // offer that passes shows that text alone.
  merges: MergeOffer[];
  // The prompt of the cap item, else null (DCB-WU-016).
  cap: OpenCapPrompt | null;
}

function item(
  kind: StripKind,
  key: string,
  title: string,
  lines: string[],
  since: string | null,
  extra: Partial<
    Pick<StripItem, "units" | "decision" | "decisions" | "review" | "merges" | "cap">
  > = {},
): StripItem {
  return {
    kind,
    key,
    title,
    lines,
    since,
    units: extra.units ?? [],
    decision: extra.decision ?? null,
    decisions: extra.decisions ?? [],
    review: extra.review ?? false,
    merges: extra.merges ?? [],
    cap: extra.cap ?? null,
  };
}

function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** The first offer of a merge item that the button can open, or null. */
export function firstMergeWithUrl(offers: readonly MergeOffer[]): MergeOffer | null {
  return offers.find((offer) => offer.url !== null) ?? null;
}

/** The items of the strip, the most urgent first. */
export function selectStrip(
  record: DeliveryV3Record,
  session: DeliveryV3SessionView,
  now: string,
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
): StripItem[] {
  const items: StripItem[] = [];

  if (session.attention?.kind === "asks") {
    items.push(
      item(
        "permission",
        "permission",
        "The main session asks for a permission",
        ["It can do no new work until you answer in the terminal."],
        session.attention.since,
      ),
    );
  }

  if (hostStopped(record, now)) {
    items.push(
      item(
        "stopped",
        "stopped",
        "The host session stopped",
        [
          `No sign of life for ${silenceText(record.host.run_seen_at, now)}. Controls wait until a host runs again. You can still merge a layer on the forge.`,
        ],
        record.host.run_seen_at,
      ),
    );
  }

  const pending = record.ledger.pending;
  if (pending !== null) {
    // The line says what lets the kernel go on: the accept, or for a change
    // that the kernel cannot read, a corrected or restored file, with the
    // error on a line of its own. A phase that does not permit ledger.accept
    // names no accept, as the change view offers none there. The error shows
    // each character that a reader cannot see as its escape, as in the change
    // view (see ./ledger).
    const differ = `${count(pending.changes.length, "field differs", "fields differ")}.`;
    const lines =
      pending.error !== null
        ? [
            `${differ} Nothing starts or moves until you correct or restore the file.`,
            visibleText(pending.error, true),
          ]
        : controlAvailability(record.phase, "ledger.accept").available
          ? [`${differ} Nothing starts or moves until you accept the change or restore the file.`]
          : [`${differ} Nothing starts or moves until you restore the file.`];
    items.push(
      item(
        "ledger",
        `ledger-${pending.digest}`,
        "The ledger changed outside the kernel",
        lines,
        pending.since,
      ),
    );
  }

  if (record.phase === "paused") {
    items.push(
      item(
        "paused",
        "paused",
        "The delivery is paused",
        ["No new work starts until you resume it."],
        null,
      ),
    );
  }

  if (record.phase === "wound_down") {
    items.push(
      item(
        "wound_down",
        "wound_down",
        "The delivery is wound down",
        ["A resume writes the control and starts the host session again."],
        null,
      ),
    );
  }

  const cap = selectOpenCapPrompt(record, now, forgeOrigin);
  if (cap !== null) {
    const lines = [cap.note];
    for (const layer of cap.layers) {
      if (layer.merge === null) lines.push(`${layer.unit} cannot merge yet: ${layer.cannot}.`);
    }
    lines.push(cap.layers.length === 0 ? NO_READY_LAYER_TEXT : MERGE_NOTE);
    items.push(
      item("cap", "cap", cap.text, lines, cap.since, {
        cap,
        units: cap.layers.map((layer) => layer.unit),
      }),
    );
  }
  const named = new Set(cap?.layers.map((layer) => layer.unit) ?? []);

  const merged = mergedUnitsOf(record);
  const merges: MergeOffer[] = [];
  let mergeSince: string | null = null;
  for (const stack of record.stacks) {
    for (const layer of stack.layers) {
      if (named.has(layer.unit)) continue;
      const offer = selectMergeOffer(layer, now, merged, forgeOrigin);
      if (offer === null) continue;
      merges.push(offer);
      const since = layer.wait?.since ?? null;
      if (since !== null && (mergeSince === null || Date.parse(since) < Date.parse(mergeSince))) {
        mergeSince = since;
      }
    }
  }
  if (merges.length > 0) {
    items.push(
      item(
        "merge",
        "merge",
        `${count(merges.length, "layer", "layers")} can merge now`,
        [merges.map((offer) => offer.unit).join(", "), MERGE_NOTE],
        mergeSince,
        { units: merges.map((offer) => offer.unit), merges },
      ),
    );
  }

  const proposal = selectProposal(record);
  if (proposal !== null) {
    // The key stays when another plan takes the place of this one, so the
    // button that opened the dialog takes the focus back once it closes.
    items.push(item("plan", "plan", PROPOSAL_TITLE, proposal.notes, proposal.since));
  }

  const open = record.decisions
    .filter(isOpenDecision)
    .sort((a, b) => Date.parse(a.raised_at) - Date.parse(b.raised_at));
  const first = open[0];
  if (first !== undefined) {
    const review = open.every((decision) => decision.status === "taken");
    // The action reads "Answer" while one decision is raised, so it opens a
    // raised decision, and never a taken one that is older.
    const target = open.find((decision) => decision.status === "raised") ?? first;
    items.push(
      item(
        "decision",
        "decision",
        review
          ? `${count(open.length, "decision waits", "decisions wait")} for your review`
          : `${count(open.length, "decision waits", "decisions wait")} for you`,
        open.map((decision) => {
          const subject = decision.unit ?? decision.id;
          return decision.status === "taken" && !review
            ? `${subject}: ${decision.question} Taken, it waits for your review.`
            : `${subject}: ${decision.question}`;
        }),
        first.raised_at,
        {
          units: open.flatMap((decision) => (decision.unit === null ? [] : [decision.unit])),
          decision: target.id,
          decisions: open.map((decision) => decision.id),
          review,
        },
      ),
    );
  }

  if (record.phase === "awaiting_approval") {
    items.push(
      item(
        "approval",
        "approval",
        "The delivery waits for your final approval",
        ["Each unit is merged and each gate is met. The approval ends the delivery."],
        null,
      ),
    );
  }

  return items;
}

/**
 * What the delivery does while nothing needs the operator: `2 agents work, 4
 * layers wait for checks`. Null when no agent works and no layer waits for
 * the forge.
 */
export function selectNothingNote(record: DeliveryV3Record): string | null {
  const agents = record.host.agents.filter((agent) => agent.kind === "running").length;
  let checks = 0;
  for (const stack of record.stacks) {
    for (const layer of stack.layers) {
      if (layer.state !== "merged" && layer.wait?.reason === "forge") checks += 1;
    }
  }
  const parts: string[] = [];
  if (agents > 0) parts.push(count(agents, "agent works", "agents work"));
  if (checks > 0) parts.push(count(checks, "layer waits for checks", "layers wait for checks"));
  return parts.length === 0 ? null : parts.join(", ");
}
