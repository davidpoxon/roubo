// The strip of what needs the operator (DCB-WU-004, DCB-TC-014): each thing
// that waits for the operator, in order of urgency.
//
//   1. permission  the main session asks for a permission (the attention of
//                  the session of the view)
//   2. stopped     the host stopped (see hostStopped in ./session-line)
//   3. ledger      the ledger changed outside the kernel (`ledger.pending`):
//                  accept it, or correct or restore a file with an error
//   4. cap         the prompt at the open cap (DCB-WU-016, see ./open-cap):
//                  each ready layer, from the lowest layer up, with its merge
//   5. merge       each layer that can merge, in record order, that the
//                  prompt at the open cap does not name
//   6. decision    each open decision, the oldest first: raised, or taken by
//                  an agent or the judge and waiting for the review of the
//                  operator (see isOpenDecision in ./decisions)
//   7. approval    the final approval, in the phase `awaiting_approval`
//
// The first three stop the delivery until the operator acts, so they come
// first. The prompt at the open cap and a layer that can merge come before a
// decision: the merge frees a place under the open cap at once. The prompt
// names the layers it offers to merge, so a layer that it names has no merge
// item of its own, and the strip offers each merge once. The final approval
// comes last, as it is the last act of a delivery. With no item, the strip
// says that nothing needs the operator.
//
// Each item has a label that names its kind in text, so the strip reads the
// same with each color set to gray (DCB-TC-021).

import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import type { DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { ageText } from "../view";
import { mergedUnitsOf } from "./board";
import { selectMergeOffer, type MergeOffer } from "./can-merge";
import { controlAvailability } from "./controls";
import { isOpenDecision } from "./decisions";
import { visibleText } from "./ledger";
import { selectOpenCapPrompt, type OpenCapPrompt } from "./open-cap";
import { hostStopped } from "./session-line";

export const STRIP_KINDS = [
  "permission",
  "stopped",
  "ledger",
  "cap",
  "merge",
  "decision",
  "approval",
] as const;
export type StripKind = (typeof STRIP_KINDS)[number];

/** The label of each kind of item: the text that names it. */
export const STRIP_LABEL: Record<StripKind, string> = {
  permission: "permission request",
  stopped: "host stopped",
  ledger: "ledger changed",
  cap: "open cap reached",
  merge: "can merge",
  decision: "open decision",
  approval: "final approval",
};

/** The text of the strip with no item. */
export const NOTHING_NEEDS_YOU = "Nothing needs you now";

export interface StripItem {
  kind: StripKind;
  // A key unique in the strip.
  key: string;
  label: string;
  text: string;
  // The time the item began, with its age, or null when the record has none.
  since: string | null;
  age: string | null;
  // The unit of a merge or a decision, else null.
  unit: string | null;
  // The id of the decision of a decision item, else null: its action opens
  // the card of the decision (DCB-WU-010).
  decision: string | null;
  // The PR of a merge. `url` is null when it fails the check of a URL of a
  // pull request (see ./pr-url), so the strip names the PR and gives no link.
  pr: { number: number; url: string | null } | null;
  // The offer of the merge of a merge item, else null (DCB-WU-029): the
  // button "Merge on GitHub" of the strip opens its URL.
  merge: MergeOffer | null;
  // The prompt of the cap item, else null (DCB-WU-016): each ready layer with
  // its button "Merge on GitHub".
  cap: OpenCapPrompt | null;
}

function item(
  kind: StripKind,
  key: string,
  text: string,
  since: string | null,
  now: string,
  extra: Partial<Pick<StripItem, "unit" | "pr" | "decision" | "merge" | "cap">> = {},
): StripItem {
  return {
    kind,
    key,
    label: STRIP_LABEL[kind],
    text,
    since,
    age: since === null ? null : ageText(since, now),
    unit: extra.unit ?? null,
    decision: extra.decision ?? null,
    pr: extra.pr ?? null,
    merge: extra.merge ?? null,
    cap: extra.cap ?? null,
  };
}

function changesText(count: number): string {
  return count === 1 ? "1 change" : `${count} changes`;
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
        "The main session asks for a permission. Answer it in its terminal.",
        session.attention.since,
        now,
      ),
    );
  }

  if (hostStopped(record, now)) {
    items.push(
      item(
        "stopped",
        "stopped",
        `The main session stopped: its last sign of life was ${ageText(record.host.run_seen_at, now)}. Start it again to go on.`,
        record.host.run_seen_at,
        now,
      ),
    );
  }

  const pending = record.ledger.pending;
  if (pending !== null) {
    // The last sentence says what lets the kernel go on: the accept, or for a
    // change that the kernel cannot read, a corrected or restored file, with
    // the error after it. A phase that does not permit ledger.accept gets no
    // accept sentence, as the change view offers no accept there. The error
    // shows each character that a reader cannot see as its escape, as in the
    // change view (see ./ledger).
    let text = `The ledger changed outside the kernel (${changesText(pending.changes.length)}).`;
    if (pending.error !== null) {
      text += ` Correct or restore the file for the kernel to go on. ${visibleText(pending.error, true)}`;
    } else if (controlAvailability(record.phase, "ledger.accept").available) {
      text += " Accept the change for the kernel to go on.";
    }
    items.push(item("ledger", `ledger-${pending.digest}`, text, pending.since, now));
  }

  const cap = selectOpenCapPrompt(record, now, forgeOrigin);
  if (cap !== null) {
    items.push(item("cap", "cap", cap.text, cap.since, now, { cap }));
  }
  const named = new Set(cap?.layers.map((layer) => layer.unit) ?? []);

  const merged = mergedUnitsOf(record);
  for (const stack of record.stacks) {
    for (const layer of stack.layers) {
      if (named.has(layer.unit)) continue;
      const offer = selectMergeOffer(layer, now, merged, forgeOrigin);
      if (offer === null) continue;
      const pr = layer.pr === null ? "" : ` with PR #${layer.pr.number}`;
      items.push(
        item(
          "merge",
          `merge-${layer.unit}`,
          `${layer.unit} can merge${pr}.`,
          layer.wait?.since ?? null,
          now,
          {
            unit: layer.unit,
            pr: layer.pr === null ? null : { number: layer.pr.number, url: offer.url },
            merge: offer,
          },
        ),
      );
    }
  }

  const open = record.decisions
    .filter(isOpenDecision)
    .sort((a, b) => Date.parse(a.raised_at) - Date.parse(b.raised_at));
  for (const decision of open) {
    const subject = decision.unit ?? decision.id;
    items.push(
      item(
        "decision",
        `decision-${decision.id}`,
        decision.status === "taken"
          ? `${subject}: ${decision.question} Taken, it waits for your review.`
          : `${subject}: ${decision.question}`,
        decision.raised_at,
        now,
        { unit: decision.unit, decision: decision.id },
      ),
    );
  }

  if (record.phase === "awaiting_approval") {
    items.push(
      item("approval", "approval", "The delivery waits for your final approval.", null, now),
    );
  }

  return items;
}
