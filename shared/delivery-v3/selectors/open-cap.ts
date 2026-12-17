// The prompt at the open cap (DCB-WU-016, DCB-TC-015, DCB-TC-016): when the
// open layers fill the open cap, no new layer opens until a layer merges. The
// strip then names each ready layer, with the button of its merge on the
// forge, and each unit that the cap holds.
//
//   Shows     The record sets a cap (`open.cap` above 0; a cap of 0 is no cap
//             and never prompts) and asks for the prompt. A record that holds
//             `open.prompt` (a later minor) asks with it. A record of contract
//             3.0.0 has no such key, so the bench derives the prompt: it shows
//             while `open.count` reaches `open.cap` and `open.ready_units`
//             names a layer that is not merged. A prompt with no such layer
//             says that no layer is ready to merge yet.
//   Order     The layers go from the lowest layer up: first the layers that
//             stand on the trunk, then each layer by the number of layers
//             that must merge under it. Layers of one height keep the order of
//             the record.
//   Merge     A layer that can merge has the offer of its merge on the forge
//             (see ./can-merge). A ready layer that does not stand on the
//             trunk has no button, and names the layers that must merge first
//             (see selectMergeFirst in ./board), as the board does: a merge of
//             its PR before them would merge it into the branch of its base.
//
// The header counts the open layers against the cap (see openLayersText in
// ../view), so it says `5 of 5 open · 2 ready` beside the prompt.

import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import type { DeliveryV3Record } from "../contract";
import { mergedUnitsOf, placesOf, selectMergeFirst, type LayerPlace } from "./board";
import { selectMergeOffer, type MergeOffer } from "./can-merge";

export interface OpenCapLayer {
  unit: string;
  // The title of the unit in the plan, or null.
  title: string | null;
  // The stack of the layer, or null when no stack of the record holds it.
  stack: string | null;
  // The offer of the merge of a layer that can merge, else null.
  merge: MergeOffer | null;
  // Why a layer with no offer cannot merge now, else null.
  cannot: string | null;
}

export interface OpenCapPrompt {
  count: number;
  cap: number;
  // The title of the prompt: `The open cap is reached: 5 of 5 layers are open`.
  text: string;
  // What the cap holds: `No new unit starts until a layer merges. The cap holds WU-008.`
  note: string;
  // The units that wait for a place under the cap, in record order.
  held: string[];
  // The time of the oldest wait for a place under the cap, or null.
  since: string | null;
  // The ready layers, from the lowest layer up.
  layers: OpenCapLayer[];
}

/** The title of the prompt: `The open cap is reached: 5 of 5 layers are open`. */
export function openCapText(count: number, cap: number): string {
  return `The open cap is reached: ${count} of ${cap} layers are open`;
}

/** What the cap holds, with each unit that waits for a place under it. */
export function openCapNote(held: readonly string[]): string {
  const note = "No new unit starts until a layer merges.";
  return held.length === 0 ? note : `${note} The cap holds ${held.join(", ")}.`;
}

/** The text of a prompt with no ready layer to name. */
export const NO_READY_LAYER_TEXT = "No layer is ready to merge yet.";

/** The ready units of the record that are not merged, each once. */
function readyUnitsOf(record: DeliveryV3Record, merged: ReadonlySet<string>): string[] {
  return [...new Set(record.open.ready_units)].filter((unit) => !merged.has(unit));
}

/** Whether the record asks for the prompt at the open cap (see Shows above). */
export function openCapPromptShows(
  record: DeliveryV3Record,
  merged: ReadonlySet<string> = mergedUnitsOf(record),
): boolean {
  const { open } = record;
  if (open.cap <= 0) return false;
  if (open.prompt !== undefined) return open.prompt;
  return open.count >= open.cap && readyUnitsOf(record, merged).length > 0;
}

// The number of layers under a layer that are not merged, along its bases.
function heightOf(
  unit: string,
  places: ReadonlyMap<string, LayerPlace>,
  merged: ReadonlySet<string>,
): number {
  const seen = new Set<string>([unit]);
  let height = 0;
  let next = places.get(unit)?.layer.base ?? null;
  while (next !== null && !merged.has(next) && !seen.has(next)) {
    seen.add(next);
    height += 1;
    next = places.get(next)?.layer.base ?? null;
  }
  return height;
}

// The waits for a place under the cap, of a layer or a unit: the oldest
// `since`, and each unit that waits, once, in record order.
function capWaitsOf(record: DeliveryV3Record): { since: string | null; held: string[] } {
  let oldest: string | null = null;
  const held = new Set<string>();
  const consider = (unit: string, wait: { reason: string; since: string } | null) => {
    if (wait?.reason !== "cap") return;
    held.add(unit);
    if (oldest === null || Date.parse(wait.since) < Date.parse(oldest)) oldest = wait.since;
  };
  for (const stack of record.stacks) {
    for (const layer of stack.layers) consider(layer.unit, layer.wait);
  }
  for (const unit of record.units) consider(unit.id, unit.wait);
  return { since: oldest, held: [...held] };
}

/**
 * The prompt at the open cap at `now`, the server time of the view, or null
 * when the strip shows no prompt.
 */
export function selectOpenCapPrompt(
  record: DeliveryV3Record,
  now: string,
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
): OpenCapPrompt | null {
  const { open } = record;
  const merged = mergedUnitsOf(record);
  if (!openCapPromptShows(record, merged)) return null;
  const places = placesOf(record);
  const titles = new Map(record.plan.units.map((unit) => [unit.id, unit.title]));
  // The place of each layer in the record, for the order of one height.
  const order = new Map([...places.keys()].map((unit, index) => [unit, index]));

  const sorted = readyUnitsOf(record, merged)
    .map((unit, index) => ({
      unit,
      height: places.has(unit) ? heightOf(unit, places, merged) : Number.MAX_SAFE_INTEGER,
      index: order.get(unit) ?? places.size + index,
    }))
    .sort((a, b) => a.height - b.height || a.index - b.index);

  const layers = sorted.map(({ unit }): OpenCapLayer => {
    const place = places.get(unit);
    const title = titles.get(unit) ?? null;
    if (place === undefined) {
      return {
        unit,
        title,
        stack: null,
        merge: null,
        cannot: `no layer of ${unit} is in the record`,
      };
    }
    const merge = selectMergeOffer(place.layer, now, merged, forgeOrigin);
    let cannot: string | null = null;
    if (merge === null) {
      cannot =
        selectMergeFirst(place.layer, place.stack, places, merged)?.text ??
        `it is ${place.layer.state}`;
    }
    return { unit, title, stack: place.stack, merge, cannot };
  });

  const waits = capWaitsOf(record);
  return {
    count: open.count,
    cap: open.cap,
    text: openCapText(open.count, open.cap),
    note: openCapNote(waits.held),
    held: waits.held,
    since: waits.since,
    layers,
  };
}
