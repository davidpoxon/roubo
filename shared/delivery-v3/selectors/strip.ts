// The strip of what needs the operator (DCB-WU-004, DCB-TC-014): each thing
// that waits for the operator, numbered in order of urgency.
//
//   1. permission  the main session asks for a permission (the attention of
//                  the session of the view)
//   2. stopped     the host stopped (see hostStopped in ./session-line)
//   3. login       an agent waits for a login of the operator (see ./unattended)
//   4. ledger      the ledger changed outside the kernel (`ledger.pending`):
//                  accept it, or correct or restore a file with an error
//   5. paused      the delivery is paused: the resume starts new work again
//   6. wound_down  the delivery is wound down: the resume writes the control
//                  and starts the host session again
//   7. cap         the prompt at the open cap (DCB-WU-016, see ./open-cap):
//                  each ready layer, from the lowest layer up, with its merge
//   8. merge       the layers that can merge and that the prompt at the open
//                  cap does not name, in record order, as one item
//   9. plan        a plan that a change of the spec proposes during a run
//                  (DCB-WU-039, see ./proposal)
//  10. decision    the decisions that need the operator, the oldest first, as
//                  one item that shows one of them at a time (#2196). A
//                  decision that an agent or the judge took is not one of them,
//                  unless it holds its gate (see waitsForOperator in
//                  ./decisions)
//  11. approval    the final approval, in the phase `awaiting_approval`
//
// The first six stop the delivery, or an agent of it, until the operator acts,
// so they come first. The prompt at the open cap and the layers that can merge come before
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
import { selectDecisionCards, type DecisionCardModel } from "./decisions";
import { selectHost, silenceText } from "./host";
import { visibleText } from "./ledger";
import { NO_READY_LAYER_TEXT, selectOpenCapPrompt, type OpenCapPrompt } from "./open-cap";
import { PROPOSAL_TITLE, selectProposal } from "./proposal";
import { HOSTLESS_PHASES, hostStopped } from "./session-line";
import { pauseOf, pausesText, pauseUntilText, selectPauses } from "./unattended";

export const STRIP_KINDS = [
  "permission",
  "stopped",
  "login",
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
  // The cards of a decision item, the oldest first.
  decisions: DecisionCardModel[];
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
  extra: Partial<Pick<StripItem, "units" | "decisions" | "merges" | "cap">> = {},
): StripItem {
  return {
    kind,
    key,
    title,
    lines,
    since,
    units: extra.units ?? [],
    decisions: extra.decisions ?? [],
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

/** What the strip says about the answers that the kernel has not read. */
export function answersSentText(sent: number): string {
  return `${count(sent, "answer is", "answers are")} sent. The kernel applies ${sent === 1 ? "it" : "them"} at its next read.`;
}

/** The items of the strip, the most urgent first. */
export function selectStrip(
  record: DeliveryV3Record,
  session: DeliveryV3SessionView,
  now: string,
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
  // The decisions whose answer waits for the kernel (see sentDecisions).
  sent: ReadonlySet<string> = new Set(),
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

  const logins = selectPauses(record).filter((pause) => pause.kind === "login");
  const login = logins[0];
  if (login !== undefined && !hostStopped(record, now) && !HOSTLESS_PHASES.includes(record.phase)) {
    items.push(
      item(
        "login",
        "login",
        "The login of the agents expired",
        [
          `${pausesText(logins) ?? ""}. ${selectHost(record, session, now).offersTerminal ? "Log in again in the terminal" : "Log in again where the host session runs"}, and the work goes on by itself. ${pauseUntilText(login)}.`,
        ],
        login.since,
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

  // A decision whose answer waits for the kernel is out of the hands of the
  // operator. A refused answer brings it back.
  const waiting = selectDecisionCards(record).waiting;
  const open = waiting.filter((card) => !sent.has(card.id));
  const first = open[0];
  if (first !== undefined) {
    const answered = waiting.length - open.length;
    items.push(
      item(
        "decision",
        "decision",
        `${count(open.length, "decision waits", "decisions wait")} for you`,
        answered === 0 ? [] : [answersSentText(answered)],
        first.raisedAt,
        {
          units: open.flatMap((card) => (card.unit === null ? [] : [card.unit])),
          decisions: open,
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
 * the forge. With answers that the kernel has not read (`sent`, see sentDecisions),
 * it says that first.
 */
export function selectNothingNote(
  record: DeliveryV3Record,
  sent: ReadonlySet<string> = new Set(),
): string | null {
  const agents = record.host.agents.filter(
    (agent) => agent.kind === "running" && pauseOf(agent) === null,
  ).length;
  const pauses = pausesText(selectPauses(record));
  let checks = 0;
  for (const stack of record.stacks) {
    for (const layer of stack.layers) {
      if (layer.state !== "merged" && layer.wait?.reason === "forge") checks += 1;
    }
  }
  const parts: string[] = [];
  if (agents > 0) parts.push(count(agents, "agent works", "agents work"));
  if (pauses !== null) parts.push(pauses);
  if (checks > 0) parts.push(count(checks, "layer waits for checks", "layers wait for checks"));
  const answered = selectDecisionCards(record).waiting.filter((card) => sent.has(card.id)).length;
  const work = parts.length === 0 ? null : parts.join(", ");
  if (answered === 0) return work;
  return [answersSentText(answered), work].filter((text) => text !== null).join(" ");
}
