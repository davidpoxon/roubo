// Whether the operator can merge a layer now (DCB-WU-002), and what the bench
// offers for the merge (DCB-WU-029).
//
// A layer can merge when the kernel marks it `ready` and it stands on the
// trunk (`base` is null). Nothing else of the record changes the answer: a
// stopped host or the phase `wound_down` leaves a ready layer on the trunk
// mergeable, since the merge is the operator's act on the forge, not the
// kernel's.
//
// The merge offer. Roubo runs no merge command and has no merge route. For a
// layer that can merge, the bench shows the button "Merge on GitHub", a link
// that opens the pull request of the layer in the browser, with the note to
// merge one layer at a time and the wait for the merge. The offer ends when
// the record shows the unit as merged. A `pr.url` that fails the check of
// ./pr-url gives no button, and the bench says that the record gives no valid
// URL.

import type { DeliveryV3Layer } from "../contract";
import { ageText } from "../view";
import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import { parsePrUrl } from "./pr-url";

export function canMerge(layer: Pick<DeliveryV3Layer, "state" | "base">): boolean {
  return layer.state === "ready" && layer.base === null;
}

/** The text of the button. */
export const MERGE_BUTTON_TEXT = "Merge on GitHub";

/**
 * The accessible name of the button of a unit. It starts with the text of the
 * button, so a person who speaks the visible label names the button (WCAG 2.1
 * SC 2.5.3, the axe rule `label-content-name-mismatch`).
 */
export function mergeButtonLabel(unit: string): string {
  return `Merge on GitHub: ${unit}, opens in the browser`;
}

/** The text of the button in the strip, which names its unit: `Merge WU-002 on GitHub`. */
export function mergeUnitButtonText(unit: string): string {
  return `Merge ${unit} on GitHub`;
}

/** The accessible name of the button in the strip. It starts with its text. */
export function mergeUnitButtonLabel(unit: string): string {
  return `${mergeUnitButtonText(unit)}, opens in the browser`;
}

/**
 * The accessible name of the short button of a later layer in the strip,
 * whose text is the unit alone. It starts with that text.
 */
export function mergeShortButtonLabel(unit: string): string {
  return `${unit}: merge on GitHub, opens in the browser`;
}

/** What the operator can do while the delivery cannot move the layers above. */
export function mergeNowText(until: "host" | "ledger"): string {
  return until === "host"
    ? "You can merge now. The kernel moves the layers above when a host runs again."
    : "You can merge now. The kernel moves the layers above when you accept the ledger.";
}

/** The note beside the button: in full in the strip and the unit view, the tooltip on the board. */
export const MERGE_NOTE = "Merge one layer at a time. The kernel moves each layer above.";

/** The wait of a layer that can merge. */
export const MERGE_WAIT_TEXT = "Waits for the merge";

/** Why the merge can come later than the press of the button. */
export const MERGE_QUEUE_TEXT =
  "A merge queue or an automatic merge on the forge can delay the merge. The layer stays ready until the record shows it merged.";

/** What the button does. */
export const MERGE_HINT = "Opens the pull request in your browser. Roubo runs no merge command.";

/** The text of a unit that the record shows as merged. */
export function mergedText(unit: string): string {
  return `The record shows ${unit} as merged.`;
}

/** The text in place of the button when the URL fails the check. */
export const NO_VALID_PR_URL_TEXT = "The record gives no valid pull request URL";

export interface MergeWait {
  since: string;
  // The age of the wait with no "ago": `12 min`.
  age: string;
}

export interface MergeOffer {
  unit: string;
  // The number of the pull request, or null when the layer has none.
  pr: number | null;
  // The URL that the button opens, or null when the record gives no valid URL.
  url: string | null;
  // The wait for the merge, from the `since` of the wait of the layer, or null
  // when the layer has no wait.
  wait: MergeWait | null;
}

/** The age of a wait with no "ago": `12 min`, `40 s`, `2 h`. */
export function waitAgeText(since: string, now: string): string {
  return ageText(since, now).replace(/ ago$/, "");
}

/**
 * The offer of the merge of a layer at `now`, or null for a layer that cannot
 * merge or a unit that the record shows as merged.
 */
export function selectMergeOffer(
  layer: DeliveryV3Layer,
  now: string,
  merged: ReadonlySet<string> = new Set(),
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
): MergeOffer | null {
  if (!canMerge(layer) || merged.has(layer.unit)) return null;
  // The button opens the PR that the bench names: a URL of another number
  // than `pr.number` is no valid URL of this PR.
  const parts = parsePrUrl(layer.pr?.url, forgeOrigin);
  return {
    unit: layer.unit,
    pr: layer.pr?.number ?? null,
    url: parts !== null && parts.number === layer.pr?.number ? parts.url : null,
    wait:
      layer.wait === null
        ? null
        : { since: layer.wait.since, age: waitAgeText(layer.wait.since, now) },
  };
}

// ── The forge facts ──

export interface ForgeContext {
  name: string;
  // `check_run` or `status`: the forge can report a check and a status of one name.
  source: string;
  result: string;
}

export interface ForgeFacts {
  pr: number | null;
  // The merge state of the forge, or null when the record has no forge facts.
  mergeState: string | null;
  // "yes", "no", or null when the forge does not say.
  draft: "yes" | "no" | null;
  // The first 7 characters of the head, or null.
  head: string | null;
  required: ForgeContext[];
  passed: number;
}

/** The length of a short head. */
export const SHORT_HEAD = 7;

/** The forge facts of a layer: `layers[].forge`, its PR and its head. */
export function selectForgeFacts(
  layer: Pick<DeliveryV3Layer, "pr" | "head" | "forge">,
): ForgeFacts {
  const forge = layer.forge;
  const required = (forge?.required ?? []).map((context) => ({
    name: context.name,
    source: context.source,
    result: context.result,
  }));
  return {
    pr: layer.pr?.number ?? null,
    mergeState: forge?.merge_state ?? null,
    draft: forge === null || forge.draft === null ? null : forge.draft ? "yes" : "no",
    head: layer.head === null ? null : layer.head.slice(0, SHORT_HEAD),
    required,
    passed: required.filter((context) => context.result === "passed").length,
  };
}
