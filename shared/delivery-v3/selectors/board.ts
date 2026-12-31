// The stack board of the v3 Delivery tab (DCB-WU-002): each stack of the
// record as a column on the trunk, with the state, the wait and the obligation
// of each layer.
//
// Each fact comes from the record. The board reads no event, so a delivery
// whose events never reached the bench shows the same board (DCB-TC-009).
//
//   Order     The layers of a stack go up from the trunk in the order of the
//             record: the first layer of `stack.layers` stands lowest. A
//             merged layer leaves the column and the trunk counts it. The
//             stacks that hold a layer that can merge come first, and the
//             rest keep the order of the record (DCB-TC-029).
//   Fold      A column shows its first planned layer and folds each planned
//             layer above it, so a long plan does not push the open layers
//             out of sight (DCB-TC-029).
//   Wait      Each wait reason of the closed list reads as text, with its age
//             from `since` and each unit, check or person in `on`. A reason of
//             a later minor reads by its name (DCB-TC-026, DCB-TC-006).
//   First     A ready layer that does not stand on the trunk names the layers
//             under it that must merge first, across stacks too. When each of
//             them merged and `base` is still set, the kernel must still move
//             the layer onto the trunk (DCB-TC-027).
//   Merge     A layer that can merge has the offer of its merge on the forge,
//             and each layer has its forge facts (DCB-WU-029, see
//             ./can-merge). While nothing moves the layers above, the
//             board says that the operator can still merge (see
//             selectMergeHeld in ./host).
//   Trunk     One trunk for the board: each merged unit of the record, in
//             record order.
//   Live      A layer is live while an agent works on its unit, not while
//             that agent waits (see ./unattended).

import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import {
  V3_WAIT_REASONS,
  type DeliveryV3Layer,
  type DeliveryV3LayerState,
  type DeliveryV3Record,
} from "../contract";
import { ageText } from "../view";
import {
  canMerge,
  selectForgeFacts,
  selectMergeOffer,
  type ForgeFacts,
  type MergeOffer,
} from "./can-merge";
import { judgeHasIt } from "./decisions";
import { owedText } from "./owed";
import { pauseOf } from "./unattended";

export type V3WaitReason = (typeof V3_WAIT_REASONS)[number];

/** Each wait reason of the closed list of contract 3.0.0, as text. */
export const WAIT_REASON_TEXT: Record<V3WaitReason, string> = {
  ledger_change: "waits for you to accept a change of the ledger",
  paused: "waits while the delivery is paused",
  fault: "waits for a fault to clear",
  operator_confirmation: "waits for you to confirm",
  dependency: "waits for the units it depends on",
  cap: "waits for a place under the open cap",
  slot: "waits for a free place to run its agent",
  agent: "waits for its agent",
  conflict: "waits for a conflict to be resolved",
  forge: "waits for the forge",
  approval: "waits for an approval",
  operator_merge: "waits for you to merge it",
  operator_decision: "waits for your decision",
};

function isKnownReason(reason: string): reason is V3WaitReason {
  return Object.hasOwn(WAIT_REASON_TEXT, reason);
}

export interface BoardWait {
  reason: string;
  // False for a reason of a later minor, which reads by its name.
  known: boolean;
  text: string;
  since: string;
  age: string;
  on: string[];
}

const JUDGE_WAIT_TEXT = "waits for the answer of the judge";

/** A wait of a layer or a unit in words, or null when it waits on nothing. */
export function selectWait(
  record: Pick<DeliveryV3Record, "decisions">,
  wait: DeliveryV3Layer["wait"],
  now: string,
): BoardWait | null {
  if (wait === null) return null;
  const known = isKnownReason(wait.reason);
  const text = known ? WAIT_REASON_TEXT[wait.reason as V3WaitReason] : `waits: ${wait.reason}`;
  return {
    reason: wait.reason,
    known,
    text: judgeHasIt(record, wait) ? JUDGE_WAIT_TEXT : text,
    since: wait.since,
    age: ageText(wait.since, now),
    on: [...wait.on],
  };
}

/** The wait in one line: `waits for the forge · 6 min ago · on test, WU-002`. */
export function waitLine(wait: BoardWait): string {
  const on = wait.on.length > 0 ? ` · on ${wait.on.join(", ")}` : "";
  return `${wait.text} · ${wait.age}${on}`;
}

export interface BoardBlocker {
  unit: string;
  // The stack of the blocker when it is not the stack of the layer, else null.
  stack: string | null;
}

export type BoardMergeFirst =
  { kind: "layers"; layers: BoardBlocker[]; text: string } | { kind: "move"; text: string };

export const MOVE_TEXT = "each layer under it merged: the kernel must still move it onto the trunk";

export interface BoardLayer {
  unit: string;
  title: string | null;
  stack: string;
  state: DeliveryV3LayerState;
  base: string | null;
  pr: DeliveryV3Layer["pr"];
  checks: DeliveryV3Layer["checks"];
  canMerge: boolean;
  // The offer of the merge of a layer that can merge, else null.
  merge: MergeOffer | null;
  forge: ForgeFacts;
  wait: BoardWait | null;
  owed: string | null;
  // True when the operator discharges the obligation.
  owedByOperator: boolean;
  mergeFirst: BoardMergeFirst | null;
  // True while an agent of the host runs for the unit.
  live: boolean;
  // The model and the effort of the unit in the plan, `opus, high`, or null
  // when the plan names neither.
  agent: string | null;
}

export interface BoardStack {
  id: string;
  repo: string;
  status: DeliveryV3Record["stacks"][number]["status"];
  canMerge: boolean;
  // The merged layers, in the order of the record.
  merged: string[];
  // The layers that are not merged, lowest first.
  layers: BoardLayer[];
  // The units of the planned layers that the fold hides while it is closed:
  // each planned layer above the first one.
  folded: string[];
}

export interface BoardModel {
  stacks: BoardStack[];
  roundLimit: number;
  // Each merged unit of the record, in record order: the trunk of the board.
  merged: string[];
}

export interface LayerPlace {
  layer: DeliveryV3Layer;
  stack: string;
}

/** Each layer of the record by its unit, with the stack it stands in. */
export function placesOf(record: DeliveryV3Record): Map<string, LayerPlace> {
  const places = new Map<string, LayerPlace>();
  for (const stack of record.stacks) {
    for (const layer of stack.layers) places.set(layer.unit, { layer, stack: stack.id });
  }
  return places;
}

/** The units that merged: a merged unit or a merged layer of the record. */
export function mergedUnitsOf(record: DeliveryV3Record): Set<string> {
  const merged = new Set<string>();
  for (const unit of record.units) if (unit.status === "merged") merged.add(unit.id);
  for (const stack of record.stacks) {
    for (const layer of stack.layers) if (layer.state === "merged") merged.add(layer.unit);
  }
  return merged;
}

/**
 * The layers that must merge before a ready layer can, lowest first: its base
 * and each layer under the base, in any stack, until the trunk or a merged
 * layer. Null for a layer that is not ready or stands on the trunk.
 */
export function selectMergeFirst(
  layer: DeliveryV3Layer,
  stack: string,
  places: ReadonlyMap<string, LayerPlace>,
  merged: ReadonlySet<string>,
): BoardMergeFirst | null {
  if (layer.state !== "ready" || layer.base === null) return null;
  const chain: BoardBlocker[] = [];
  const seen = new Set<string>([layer.unit]);
  let next: string | null = layer.base;
  while (next !== null && !merged.has(next) && !seen.has(next)) {
    seen.add(next);
    const place = places.get(next);
    chain.push({
      unit: next,
      stack: place !== undefined && place.stack !== stack ? place.stack : null,
    });
    next = place?.layer.base ?? null;
  }
  if (chain.length === 0) return { kind: "move", text: MOVE_TEXT };
  const layers = chain.reverse();
  const names = layers.map((blocker) =>
    blocker.stack === null ? blocker.unit : `${blocker.unit} of ${blocker.stack}`,
  );
  return { kind: "layers", layers, text: `${names.join(", ")} must merge first` };
}

/** The board of the record at `now`, the server time of the view. */
export function selectBoard(
  record: DeliveryV3Record,
  now: string,
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
): BoardModel {
  const places = placesOf(record);
  const merged = mergedUnitsOf(record);
  const titles = new Map(record.plan.units.map((unit) => [unit.id, unit.title]));
  const agents = new Map(
    record.plan.units.map((unit) => [
      unit.id,
      [unit.model, unit.effort].filter((part): part is string => part !== null).join(", "),
    ]),
  );
  const live = new Set(
    record.host.agents.flatMap((agent) =>
      agent.kind === "running" && agent.unit !== null && pauseOf(agent) === null
        ? [agent.unit]
        : [],
    ),
  );
  const roundLimit = record.settings.round_limit;

  const stacks = record.stacks.map((stack): BoardStack => {
    const layers: BoardLayer[] = [];
    const mergedUnits: string[] = [];
    for (const layer of stack.layers) {
      if (layer.state === "merged") {
        mergedUnits.push(layer.unit);
        continue;
      }
      layers.push({
        unit: layer.unit,
        title: titles.get(layer.unit) ?? null,
        stack: stack.id,
        state: layer.state,
        base: layer.base,
        pr: layer.pr,
        checks: layer.checks,
        // A unit that the record shows as merged has no merge left, also
        // while its layer is still ready.
        canMerge: canMerge(layer) && !merged.has(layer.unit),
        merge: selectMergeOffer(layer, now, merged, forgeOrigin),
        forge: selectForgeFacts(layer),
        wait: selectWait(record, layer.wait, now),
        owed: owedText(layer.owed, roundLimit, judgeHasIt(record, layer.wait)),
        owedByOperator: layer.owed?.by === "operator" && !judgeHasIt(record, layer.wait),
        mergeFirst: selectMergeFirst(layer, stack.id, places, merged),
        live: live.has(layer.unit),
        agent: agents.get(layer.unit) || null,
      });
    }
    const planned = layers.filter((layer) => layer.state === "planned");
    return {
      id: stack.id,
      repo: stack.repo,
      status: stack.status,
      canMerge: layers.some((layer) => layer.canMerge),
      merged: mergedUnits,
      layers,
      folded: planned.slice(1).map((layer) => layer.unit),
    };
  });

  // A stable sort: the stacks that can merge first, each group in record order.
  const ordered = [
    ...stacks.filter((stack) => stack.canMerge),
    ...stacks.filter((stack) => !stack.canMerge),
  ];
  return { stacks: ordered, roundLimit, merged: [...merged] };
}
