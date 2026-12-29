// The dependency map of the v3 Delivery tab (DCB-WU-020, the `map` screen):
// each unit of the plan as a node in the lane of its stack, with the work from
// left to right, and the path of a selected unit.
//
// Each fact comes from the record. The map reads no event.
//
//   Lanes     One lane for each stack, in the order of `stacks` of the record,
//             then each stack that only the plan names, in plan order. The
//             units with no stack (a gate, for one) share a last lane.
//   Columns   A unit stands one column to the right of each unit it depends
//             on, so the work goes from left to right. Two units of one lane
//             never share a column: the later one moves right, and each unit
//             that depends on it moves with it.
//   Fold      A run of two or more planned units in a row of one lane, where
//             no unit of the run depends on a unit of another lane and no unit
//             of another lane depends on a unit of the run, is one node
//             (DCB-TC-034). The fold opens to show each unit of the run.
//   Path      The path of a selected unit is each unit it needs, directly or
//             not, and each unit that needs it. The bar of the map names them
//             in text: the units it needs that are not merged, and each unit
//             that needs it with the count in other stacks (DCB-TC-036).
//   Merge     A unit whose layer can merge has the offer of its merge on the
//             forge (see ./can-merge). A unit that cannot merge says why
//             (DCB-TC-035).

import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import type { DeliveryV3Record } from "../contract";
import { mergedUnitsOf, placesOf, selectMergeFirst, selectWait } from "./board";
import { mergedText, selectMergeOffer, type MergeOffer } from "./can-merge";

/** The id of the lane of the units with no stack. */
export const NO_STACK_LANE = "";

/** The name of the lane of the units with no stack. */
export const NO_STACK_LABEL = "no stack";

/** The text of a unit that needs no unit that is not merged. */
export const NEEDS_NOTHING_TEXT = "nothing that is open";

/** The text of a unit that no unit needs. */
export const NEEDED_BY_NOTHING_TEXT = "no unit";

/** The text of the bar of the map while no unit is selected. */
export const SELECT_A_UNIT_TEXT = "Select a unit to see what it needs and what needs it.";

export interface MapLane {
  // The id of the stack, or NO_STACK_LANE.
  id: string;
  label: string;
  // The repository of the stack, or null when the record does not hold it.
  repo: string | null;
}

/** The state of a node: the state of its layer, of its gate, or of its unit. */
export type MapNodeTone = "active" | "preparing" | "error" | "idle";

export interface MapNode {
  unit: string;
  title: string | null;
  kind: string | null;
  lane: string;
  column: number;
  // The state of the layer of the unit, else the status of its gate, else the
  // status of the unit, else `planned`.
  state: string;
  tone: MapNodeTone;
  planned: boolean;
  merged: boolean;
  // The units it depends on that the map holds, in plan order.
  needs: string[];
  // The units of `needs` that are not merged.
  openNeeds: string[];
  // The units that depend on it, in plan order.
  neededBy: string[];
  // Each unit it needs, directly or not, and each unit that needs it.
  upstream: string[];
  downstream: string[];
  // The offer of the merge of a layer that can merge, else null.
  merge: MergeOffer | null;
  // Why the unit cannot merge now, or null for a unit with a merge offer.
  cannot: string | null;
}

export interface MapFold {
  // `fold:` and the first unit of the run.
  id: string;
  lane: string;
  // The units of the run, from left to right.
  units: string[];
  // The column of the first and of the last unit of the run.
  from: number;
  to: number;
}

export interface MapEdge {
  from: string;
  to: string;
}

export interface DependencyMapModel {
  lanes: MapLane[];
  // The nodes in plan order.
  nodes: MapNode[];
  folds: MapFold[];
  // From the unit it depends on to the unit that depends on it.
  edges: MapEdge[];
  // The number of columns.
  columns: number;
}

const LAYER_TONE: Record<string, MapNodeTone> = {
  planned: "idle",
  open: "preparing",
  published: "preparing",
  ready: "active",
  merged: "idle",
  conflict: "error",
  // The statuses of a unit with no layer.
  started: "preparing",
  done: "active",
  skipped: "idle",
  retired: "idle",
  // The statuses of a gate.
  pending: "idle",
  running: "preparing",
  passed: "active",
  provisional: "preparing",
  failed: "error",
  stale: "idle",
};

function toneOf(state: string): MapNodeTone {
  return LAYER_TONE[state] ?? "idle";
}

interface Entry {
  unit: string;
  title: string | null;
  kind: string | null;
  lane: string;
  needs: string[];
  order: number;
}

// Each unit of the map: each unit of the plan, then each layer that the plan
// does not hold, on its base.
function entriesOf(record: DeliveryV3Record): Entry[] {
  const places = placesOf(record);
  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const unit of record.plan.units) {
    if (seen.has(unit.id)) continue;
    seen.add(unit.id);
    entries.push({
      unit: unit.id,
      title: unit.title,
      kind: unit.kind,
      lane: places.get(unit.id)?.stack ?? unit.stack ?? NO_STACK_LANE,
      needs: [...unit.depends_on],
      order: entries.length,
    });
  }
  for (const stack of record.stacks) {
    for (const layer of stack.layers) {
      if (seen.has(layer.unit)) continue;
      seen.add(layer.unit);
      entries.push({
        unit: layer.unit,
        title: null,
        kind: null,
        lane: stack.id,
        needs: layer.base === null ? [] : [layer.base],
        order: entries.length,
      });
    }
  }
  // A unit depends only on units of the map, each once, never on itself.
  for (const entry of entries) {
    entry.needs = [...new Set(entry.needs)].filter((need) => need !== entry.unit && seen.has(need));
  }
  return entries;
}

function lanesOf(record: DeliveryV3Record, entries: readonly Entry[]): MapLane[] {
  const lanes: MapLane[] = [];
  const known = new Set<string>();
  for (const stack of record.stacks) {
    if (known.has(stack.id)) continue;
    known.add(stack.id);
    lanes.push({ id: stack.id, label: stack.id, repo: stack.repo });
  }
  const repos = new Map(record.plan.units.map((unit) => [unit.id, unit.repo]));
  let noStack = false;
  for (const entry of entries) {
    if (entry.lane === NO_STACK_LANE) {
      noStack = true;
      continue;
    }
    if (known.has(entry.lane)) continue;
    known.add(entry.lane);
    lanes.push({ id: entry.lane, label: entry.lane, repo: repos.get(entry.unit) ?? null });
  }
  if (noStack) lanes.push({ id: NO_STACK_LANE, label: NO_STACK_LABEL, repo: null });
  return lanes;
}

// The units in an order where each unit comes after each unit it needs. A
// cycle in the plan is broken at the unit that closes it.
function topologicalOrder(entries: readonly Entry[]): Entry[] {
  const byId = new Map(entries.map((entry) => [entry.unit, entry]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  const order: Entry[] = [];
  const visit = (entry: Entry): void => {
    if (done.has(entry.unit) || visiting.has(entry.unit)) return;
    visiting.add(entry.unit);
    for (const need of entry.needs) {
      const next = byId.get(need);
      if (next !== undefined) visit(next);
    }
    visiting.delete(entry.unit);
    done.add(entry.unit);
    order.push(entry);
  };
  for (const entry of entries) visit(entry);
  return order;
}

// The column of each unit (see Columns above).
function columnsOf(entries: readonly Entry[]): Map<string, number> {
  const columns = new Map<string, number>();
  const taken = new Map<string, Set<number>>();
  for (const entry of topologicalOrder(entries)) {
    let column = 0;
    for (const need of entry.needs) {
      const at = columns.get(need);
      if (at !== undefined) column = Math.max(column, at + 1);
    }
    const lane = taken.get(entry.lane) ?? new Set<number>();
    while (lane.has(column)) column += 1;
    lane.add(column);
    taken.set(entry.lane, lane);
    columns.set(entry.unit, column);
  }
  return columns;
}

// Each unit reached from `unit` along `next`, nearest first.
function reach(unit: string, next: ReadonlyMap<string, readonly string[]>): string[] {
  const found: string[] = [];
  const seen = new Set<string>([unit]);
  let wave = [unit];
  while (wave.length > 0) {
    const following: string[] = [];
    for (const current of wave) {
      for (const other of next.get(current) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other);
        found.push(other);
        following.push(other);
      }
    }
    wave = following;
  }
  return found;
}

/** The dependency map of the record at `now`, the server time of the view. */
export function selectDependencyMap(
  record: DeliveryV3Record,
  now: string,
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
): DependencyMapModel {
  const entries = entriesOf(record);
  const lanes = lanesOf(record, entries);
  const columns = columnsOf(entries);
  const places = placesOf(record);
  const merged = mergedUnitsOf(record);
  const statuses = new Map(record.units.map((unit) => [unit.id, unit]));
  const gates = new Map(record.gates.map((gate) => [gate.unit, gate.status]));

  const neededBy = new Map<string, string[]>();
  const needs = new Map<string, string[]>();
  for (const entry of entries) {
    needs.set(entry.unit, entry.needs);
    for (const need of entry.needs) {
      const list = neededBy.get(need) ?? [];
      list.push(entry.unit);
      neededBy.set(need, list);
    }
  }

  const nodes = entries.map((entry): MapNode => {
    const place = places.get(entry.unit);
    const status = statuses.get(entry.unit);
    const isMerged = merged.has(entry.unit);
    const state = isMerged
      ? "merged"
      : (place?.layer.state ?? gates.get(entry.unit) ?? status?.status ?? "planned");
    const openNeeds = entry.needs.filter((need) => !merged.has(need));
    const merge =
      place === undefined ? null : selectMergeOffer(place.layer, now, merged, forgeOrigin);
    return {
      unit: entry.unit,
      title: entry.title,
      kind: entry.kind,
      lane: entry.lane,
      column: columns.get(entry.unit) ?? 0,
      state,
      tone: toneOf(state),
      planned: state === "planned",
      merged: isMerged,
      needs: entry.needs,
      openNeeds,
      neededBy: neededBy.get(entry.unit) ?? [],
      upstream: reach(entry.unit, needs),
      downstream: reach(entry.unit, neededBy),
      merge,
      cannot:
        merge !== null
          ? null
          : cannotMergeText(entry.unit, {
              merged: isMerged,
              state,
              openNeeds,
              mergeFirst:
                place === undefined
                  ? null
                  : (selectMergeFirst(place.layer, place.stack, places, merged)?.text ?? null),
              wait:
                selectWait(record, place?.layer.wait ?? status?.wait ?? null, now)?.text ?? null,
              hasLayer: place !== undefined,
            }),
    };
  });

  const edges: MapEdge[] = entries.flatMap((entry) =>
    entry.needs.map((need) => ({ from: need, to: entry.unit })),
  );
  const folds = foldsOf(nodes);
  const width = nodes.reduce((most, node) => Math.max(most, node.column + 1), 0);
  return { lanes, nodes, folds, edges, columns: width };
}

/** Why a unit with no merge offer cannot merge now, as one sentence. */
export function cannotMergeText(
  unit: string,
  facts: {
    merged: boolean;
    state: string;
    openNeeds: readonly string[];
    // The layers that must merge first, in words, or null.
    mergeFirst: string | null;
    // The wait of the unit in words, or null.
    wait: string | null;
    hasLayer: boolean;
  },
): string {
  if (facts.merged) return mergedText(unit);
  const reason =
    facts.mergeFirst ??
    (facts.openNeeds.length > 0
      ? `it waits for ${facts.openNeeds.join(", ")}`
      : (facts.wait ?? (facts.hasLayer ? `it is ${facts.state}` : "it has no layer on the forge")));
  return `${unit} cannot merge now: ${reason}.`;
}

// The runs of planned units (see Fold above).
function foldsOf(nodes: readonly MapNode[]): MapFold[] {
  const laneOf = new Map(nodes.map((node) => [node.unit, node.lane]));
  const foldable = (node: MapNode): boolean =>
    node.planned &&
    node.needs.every((need) => laneOf.get(need) === node.lane) &&
    node.neededBy.every((other) => laneOf.get(other) === node.lane);

  const byLane = new Map<string, MapNode[]>();
  for (const node of nodes) {
    const list = byLane.get(node.lane) ?? [];
    list.push(node);
    byLane.set(node.lane, list);
  }
  const folds: MapFold[] = [];
  for (const [lane, laneNodes] of byLane) {
    const sorted = [...laneNodes].sort((a, b) => a.column - b.column);
    let run: MapNode[] = [];
    const close = (): void => {
      const first = run[0];
      const last = run.at(-1);
      if (run.length >= 2 && first !== undefined && last !== undefined) {
        folds.push({
          id: `fold:${first.unit}`,
          lane,
          units: run.map((node) => node.unit),
          from: first.column,
          to: last.column,
        });
      }
      run = [];
    };
    for (const node of sorted) {
      if (foldable(node)) run.push(node);
      else close();
    }
    close();
  }
  return folds;
}

// ── What the map shows ──

export type MapItem =
  | { kind: "node"; id: string; lane: number; from: number; to: number; node: MapNode }
  | { kind: "fold"; id: string; lane: number; from: number; to: number; fold: MapFold };

export interface MapLink {
  from: string;
  to: string;
  // True when the edge starts at a merged unit.
  merged: boolean;
}

export interface MapView {
  items: MapItem[];
  // The edges between the items, each once.
  links: MapLink[];
}

/**
 * The items and the edges that the map shows with the folds of `open` open:
 * each unit outside a closed fold is a node, and each closed fold is one item
 * over the columns of its run. An edge into or out of a closed fold starts or
 * ends at the fold, and an edge inside one does not show.
 */
export function selectMapView(
  model: DependencyMapModel,
  open: ReadonlySet<string> = new Set(),
): MapView {
  const laneIndex = new Map(model.lanes.map((lane, index) => [lane.id, index]));
  const itemOf = new Map<string, string>();
  const items: MapItem[] = [];
  for (const fold of model.folds) {
    if (open.has(fold.id)) continue;
    for (const unit of fold.units) itemOf.set(unit, fold.id);
    items.push({
      kind: "fold",
      id: fold.id,
      lane: laneIndex.get(fold.lane) ?? 0,
      from: fold.from,
      to: fold.to,
      fold,
    });
  }
  for (const node of model.nodes) {
    if (itemOf.has(node.unit)) continue;
    itemOf.set(node.unit, node.unit);
    items.push({
      kind: "node",
      id: node.unit,
      lane: laneIndex.get(node.lane) ?? 0,
      from: node.column,
      to: node.column,
      node,
    });
  }
  // Left to right, then lane by lane, so the order of the document is the
  // order of the work.
  items.sort((a, b) => a.from - b.from || a.lane - b.lane);

  const mergedUnits = new Set(model.nodes.filter((node) => node.merged).map((node) => node.unit));
  const links: MapLink[] = [];
  const seen = new Set<string>();
  for (const edge of model.edges) {
    const from = itemOf.get(edge.from);
    const to = itemOf.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}\u0000${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ from, to, merged: mergedUnits.has(edge.from) });
  }
  return { items, links };
}

// ── The path of the selected unit ──

export interface MapPath {
  unit: string;
  // The item ids on the path of the unit: the unit, each unit it needs and
  // each unit that needs it, or the fold that holds one of them.
  upstream: ReadonlySet<string>;
  downstream: ReadonlySet<string>;
}

/** The path of `unit`, or null for no unit or a unit the map does not hold. */
export function selectMapPath(
  model: DependencyMapModel,
  unit: string | null,
  open: ReadonlySet<string> = new Set(),
): MapPath | null {
  if (unit === null) return null;
  const node = model.nodes.find((candidate) => candidate.unit === unit);
  if (node === undefined) return null;
  const itemOf = new Map<string, string>();
  for (const fold of model.folds) {
    if (open.has(fold.id)) continue;
    for (const member of fold.units) itemOf.set(member, fold.id);
  }
  const item = (id: string): string => itemOf.get(id) ?? id;
  return {
    unit,
    upstream: new Set([item(unit), ...node.upstream.map(item)]),
    downstream: new Set([item(unit), ...node.downstream.map(item)]),
  };
}

/** Whether an edge between two items lies on the path. */
export function onPath(path: MapPath | null, link: Pick<MapLink, "from" | "to">): boolean {
  if (path === null) return false;
  return (
    (path.upstream.has(link.from) && path.upstream.has(link.to)) ||
    (path.downstream.has(link.from) && path.downstream.has(link.to))
  );
}

// ── The path in text ──

/** The units that a unit needs and that are not merged, in words. */
export function needsText(node: Pick<MapNode, "openNeeds">): string {
  return node.openNeeds.length === 0 ? NEEDS_NOTHING_TEXT : node.openNeeds.join(", ");
}

/**
 * The count of the units that need a unit, directly or not: `12 units, 5 in
 * other stacks`, `2 units, all in s1`, or `no unit`.
 */
export function neededByCountText(
  model: Pick<DependencyMapModel, "nodes" | "lanes">,
  node: Pick<MapNode, "downstream" | "lane">,
): string {
  const count = node.downstream.length;
  if (count === 0) return NEEDED_BY_NOTHING_TEXT;
  const laneOf = new Map(model.nodes.map((candidate) => [candidate.unit, candidate.lane]));
  const other = node.downstream.filter((unit) => laneOf.get(unit) !== node.lane).length;
  const units = count === 1 ? "1 unit" : `${count} units`;
  if (other > 0) return `${units}, ${other} in other stacks`;
  const lane = model.lanes.find((candidate) => candidate.id === node.lane);
  return lane === undefined || lane.id === NO_STACK_LANE
    ? `${units}, all with no stack`
    : `${units}, all in ${lane.label}`;
}
