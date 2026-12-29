import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { MERGE_NOTE } from "@roubo/shared/delivery-v3/selectors/can-merge";
import {
  NEEDED_BY_NOTHING_TEXT,
  SELECT_A_UNIT_TEXT,
  needsText,
  neededByCountText,
  onPath,
  selectDependencyMap,
  selectMapPath,
  selectMapView,
  type DependencyMapModel,
  type MapItem,
  type MapLink,
  type MapNode,
  type MapPath,
} from "@roubo/shared/delivery-v3/selectors/map";
import Button from "../ui/Button";
import StatusIndicator from "../ui/StatusIndicator";
import { focusRing } from "../ui/focus-ring";
import { MergeAction } from "./MergeOnForge";

// The dependency map of the v3 Delivery tab (DCB-WU-020, the `map` screen).
// The link "Dependencies" of the header opens it in place of the strip, the
// board and the rail. Each stack has a lane, and the work goes from left to
// right (see selectors/map.ts for the lanes, the columns and the folds).
//
// A node is a button. A press, Enter or Space selects its unit: the map marks
// the path of the unit, and the bar under the map names in text the units
// that it needs and each unit that needs it. The bar holds the button "Merge
// on GitHub" when the layer of the unit can merge, and else says why it
// cannot. A run of planned units is one node, and a press opens it. A press
// on the selected node, or on the empty ground of the map, clears the
// selection.
//
// Keyboard. The map is one stop of the Tab key. The arrow keys move between
// the nodes and select the node they reach, Home and End go to the first and
// the last node. Escape clears the selection, and with none selected it
// closes the map, as "Back to the board" does. The tab then puts the focus
// back on the link of the header.
//
// The places are fixed sizes, so the map draws its edges with no measure of
// the page: an edge between lanes runs in the gaps between the columns and
// in the band at the edge of a lane, never behind a node.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

const LABEL_W = 96;
const COL_W = 180;
const NODE_W = 140;
const GAP = COL_W - NODE_W;
const LANE_H = 62;
const NODE_TOP = 9;
const NODE_H = 44;
const BAND = 4;

interface Box {
  x: number;
  y: number;
  w: number;
}

function boxOf(item: Pick<MapItem, "lane" | "from" | "to">): Box {
  return {
    x: LABEL_W + item.from * COL_W,
    y: item.lane * LANE_H + NODE_TOP,
    w: (item.to - item.from) * COL_W + NODE_W,
  };
}

// The path of an edge: out of the right side of `a`, into the left side of
// `b`, through the gap after `a`, the band of the lane of `b` and the gap
// before `b`.
function edgePath(a: MapItem, b: MapItem): string {
  const from = boxOf(a);
  const to = boxOf(b);
  const x1 = from.x + from.w;
  const y1 = from.y + NODE_H / 2;
  const x2 = to.x;
  const y2 = to.y + NODE_H / 2;
  const xa = x1 + GAP / 2;
  const xc = x2 - GAP / 2;
  if (b.from === a.to + 1) {
    return a.lane === b.lane ? `M${x1},${y1}H${x2}` : `M${x1},${y1}H${xa}V${y2}H${x2}`;
  }
  const yb = b.lane >= a.lane ? b.lane * LANE_H + BAND : (b.lane + 1) * LANE_H - BAND;
  return `M${x1},${y1}H${xa}V${yb}H${xc}V${y2}H${x2}`;
}

function arrowPath(b: MapItem): string {
  const to = boxOf(b);
  const y = to.y + NODE_H / 2;
  return `M${to.x - 6},${y - 4}L${to.x},${y}L${to.x - 6},${y + 4}`;
}

function edgeClass(link: MapLink, hot: boolean): string {
  if (hot) return "stroke-accent stroke-2";
  return link.merged ? "stroke-success-text stroke-1" : "stroke-border-control stroke-1";
}

// The item that an arrow key reaches from `from`, or null.
function nextItem(items: readonly MapItem[], from: MapItem, key: string): MapItem | null {
  const center = (item: MapItem) => {
    const box = boxOf(item);
    return { x: box.x + box.w / 2, y: box.y + NODE_H / 2 };
  };
  const here = center(from);
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const sign = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  let best: MapItem | null = null;
  let bestScore = Infinity;
  for (const item of items) {
    if (item.id === from.id) continue;
    const there = center(item);
    const dx = there.x - here.x;
    const dy = there.y - here.y;
    const along = (horizontal ? dx : dy) * sign;
    if (along <= 0) continue;
    const score = along + Math.abs(horizontal ? dy : dx) * 4;
    if (score < bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

export default function DependencyMap({
  record,
  now,
  forgeOrigin,
  initialUnit = null,
  backLabel = "Back to the board",
  onBack,
}: {
  record: DeliveryV3Record;
  now: string;
  // The forge origin of the project (see DeliveryV3View.forgeOrigin).
  forgeOrigin?: string | undefined;
  // The unit that the map opens on, or null for none.
  initialUnit?: string | null;
  // The text of the button that closes the map: it names what shows again.
  backLabel?: string;
  onBack: () => void;
}) {
  const model = useMemo(
    () => selectDependencyMap(record, now, forgeOrigin),
    [record, now, forgeOrigin],
  );
  const [selected, setSelected] = useState<string | null>(initialUnit);
  // The units of the folds that the operator opened, with the fold of the
  // first unit. A fold is open while it holds one of them. The id of a fold
  // comes from its first unit, so it changes when the kernel starts that
  // unit: the units keep the fold open over a new record.
  const [openUnits, setOpenUnits] = useState<ReadonlySet<string>>(() => {
    const fold = model.folds.find((candidate) => candidate.units.includes(initialUnit ?? ""));
    return new Set(fold?.units ?? []);
  });
  const openFolds = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        model.folds
          .filter((fold) => fold.units.some((unit) => openUnits.has(unit)))
          .map((fold) => fold.id),
      ),
    [model, openUnits],
  );
  const view = useMemo(() => selectMapView(model, openFolds), [model, openFolds]);
  const path = useMemo(
    () => selectMapPath(model, selected, openFolds),
    [model, selected, openFolds],
  );
  const node = model.nodes.find((candidate) => candidate.unit === selected) ?? null;

  // The item that holds the one stop of the Tab key in the map, with its
  // units. The id of a fold changes when the kernel starts its first unit,
  // so the item that holds one of the units takes the stop then.
  const [active, setActive] = useState<{ id: string; units: readonly string[] } | null>(null);
  const activeId =
    view.items.find((item) => item.id === active?.id)?.id ??
    heirOf(view.items, active?.units ?? [])?.id ??
    view.items.find((item) => item.id === selected)?.id ??
    view.items[0]?.id ??
    null;
  const activate = (item: MapItem) => setActive({ id: item.id, units: unitsOf(item) });
  const refs = useRef(new Map<string, HTMLButtonElement>());
  // The item to focus once it shows, after a fold opens or closes. The effect
  // runs after each render, and the button of the item exists once it shows.
  const focusNext = useRef<string | null>(null);
  // Whether an item of the map has the focus. A button that a new record
  // removes fires no blur, so the focus then goes to the item of the stop.
  const itemFocused = useRef(false);
  const canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusNext.current !== null) {
      refs.current.get(focusNext.current)?.focus();
      focusNext.current = null;
    } else if (
      itemFocused.current &&
      activeId !== null &&
      !(canvas.current?.contains(document.activeElement) ?? false)
    ) {
      refs.current.get(activeId)?.focus();
    }
  });

  const byId = new Map(view.items.map((item) => [item.id, item]));
  const width = LABEL_W + Math.max(model.columns, 1) * COL_W;
  const height = Math.max(model.lanes.length, 1) * LANE_H;

  function goTo(item: MapItem): void {
    activate(item);
    refs.current.get(item.id)?.focus();
    if (item.kind === "node") setSelected(item.node.unit);
  }

  function onItemKey(event: KeyboardEvent<HTMLButtonElement>, item: MapItem): void {
    let target: MapItem | null | undefined;
    if (event.key.startsWith("Arrow")) target = nextItem(view.items, item, event.key);
    else if (event.key === "Home") target = view.items[0];
    else if (event.key === "End") target = view.items.at(-1);
    else return;
    event.preventDefault();
    if (target !== null && target !== undefined) goTo(target);
  }

  function openFold(units: readonly string[], first: string): void {
    setOpenUnits((open) => new Set([...open, ...units]));
    setActive({ id: first, units: [first] });
    focusNext.current = first;
  }

  // Folds each open fold of the lane. The button Fold goes with them, so the
  // focus goes to the fold that holds the active unit, else the first one.
  function closeFolds(lane: string): void {
    const closing = model.folds.filter((fold) => fold.lane === lane && openFolds.has(fold.id));
    setOpenUnits((open) => {
      const next = new Set(open);
      for (const fold of closing) for (const unit of fold.units) next.delete(unit);
      return next;
    });
    const holder =
      closing.find((fold) => fold.units.some((unit) => active?.units.includes(unit))) ?? closing[0];
    if (holder === undefined) return;
    setActive({ id: holder.id, units: holder.units });
    focusNext.current = holder.id;
  }

  return (
    <section
      data-region="map"
      aria-labelledby="map-title"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (node === null) onBack();
        else setSelected(null);
      }}
      className="flex min-h-0 w-full flex-1 flex-col rounded-control border border-border bg-bg-surface"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2">
        <h3 id="map-title" className={EYEBROW}>
          Dependencies
        </h3>
        <span className="text-12 text-text-secondary">
          left to right in the order of the work, one lane for each stack
        </span>
        <Button size="sm" onPress={onBack} className="ml-auto" data-testid="map-back">
          {backLabel}
        </Button>
      </header>
      <div
        data-testid="map-scroll"
        role="presentation"
        onClick={(event) => {
          if ((event.target as Element).closest("button") !== null) return;
          setSelected(null);
          // The press took the focus out of the map, and Escape needs it there.
          if (activeId !== null) refs.current.get(activeId)?.focus({ preventScroll: true });
        }}
        className="min-h-0 flex-1 overflow-auto"
      >
        <div
          role="group"
          aria-label="Map of the dependencies"
          data-testid="map-canvas"
          ref={canvas}
          className="relative"
          style={{ width, height }}
        >
          {model.lanes.map((lane, index) => (
            <div
              key={lane.id}
              data-testid="map-lane"
              data-lane={lane.id}
              className="absolute left-0 flex border-b border-border"
              style={{ top: index * LANE_H, height: LANE_H, width }}
            >
              <div
                className="sticky left-0 z-10 flex h-full flex-col justify-center gap-1 bg-bg-surface px-3"
                style={{ width: LABEL_W }}
              >
                <span
                  className="truncate font-mono text-12 font-medium text-text-primary"
                  title={lane.repo === null ? lane.label : `${lane.label} in ${lane.repo}`}
                >
                  {lane.label}
                </span>
                {model.folds.some((fold) => fold.lane === lane.id && openFolds.has(fold.id)) && (
                  <button
                    type="button"
                    data-testid="map-fold-close"
                    onClick={() => closeFolds(lane.id)}
                    className={`self-start rounded-control px-1 text-11 text-text-secondary hover:bg-bg-hover ${focusRing}`}
                  >
                    Fold
                  </button>
                )}
              </div>
            </div>
          ))}
          <svg
            aria-hidden="true"
            width={width}
            height={height}
            className="pointer-events-none absolute left-0 top-0 fill-none"
          >
            {view.links.map((link) => {
              const a = byId.get(link.from);
              const b = byId.get(link.to);
              if (a === undefined || b === undefined) return null;
              const hot = onPath(path, link);
              const className = edgeClass(link, hot);
              return (
                <g
                  key={`${link.from}>${link.to}`}
                  data-testid="map-edge"
                  data-from={link.from}
                  data-to={link.to}
                  data-path={hot}
                >
                  <path d={edgePath(a, b)} className={className} />
                  <path d={arrowPath(b)} className={className} />
                </g>
              );
            })}
          </svg>
          {view.items.map((item) => (
            <MapItemButton
              key={item.id}
              item={item}
              path={path}
              selected={item.kind === "node" && item.node.unit === selected}
              tabStop={item.id === activeId}
              buttonRef={(element) => {
                if (element === null) refs.current.delete(item.id);
                else refs.current.set(item.id, element);
              }}
              onFocus={() => {
                itemFocused.current = true;
                activate(item);
              }}
              onBlur={() => {
                itemFocused.current = false;
              }}
              onKeyDown={(event) => onItemKey(event, item)}
              onPress={() => {
                if (item.kind === "fold") openFold(item.fold.units, item.fold.units[0] ?? item.id);
                else setSelected(item.node.unit === selected ? null : item.node.unit);
              }}
            />
          ))}
        </div>
      </div>
      <MapBar model={model} node={node} />
    </section>
  );
}

// The units of an item: the unit of a node, or each unit of a fold.
function unitsOf(item: MapItem): readonly string[] {
  return item.kind === "fold" ? item.fold.units : [item.node.unit];
}

// The item that holds the most of `units`, the first one on a tie, or
// undefined when no item holds one: the heir of a fold that a new record
// changed, such as the fold of the units left after its first unit started.
function heirOf(items: readonly MapItem[], units: readonly string[]): MapItem | undefined {
  let heir: MapItem | undefined;
  let most = 0;
  for (const item of items) {
    const held = unitsOf(item).filter((unit) => units.includes(unit)).length;
    if (held > most) {
      heir = item;
      most = held;
    }
  }
  return heir;
}

function MapItemButton({
  item,
  path,
  selected,
  tabStop,
  buttonRef,
  onFocus,
  onBlur,
  onKeyDown,
  onPress,
}: {
  item: MapItem;
  path: MapPath | null;
  selected: boolean;
  tabStop: boolean;
  buttonRef: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onPress: () => void;
}) {
  const box = boxOf(item);
  const style = { left: box.x, top: box.y, width: box.w, height: NODE_H };
  const hot = path !== null && (path.upstream.has(item.id) || path.downstream.has(item.id));
  const frame = `absolute flex flex-col justify-center gap-0.5 rounded-control border px-2 text-left transition-colors ${focusRing}`;
  if (item.kind === "fold") {
    const { fold } = item;
    const first = fold.units[0] ?? "";
    const last = fold.units.at(-1) ?? "";
    return (
      <button
        ref={buttonRef}
        type="button"
        data-testid="map-fold"
        data-fold={fold.id}
        data-units={fold.units.join(" ")}
        data-path={hot}
        aria-expanded={false}
        tabIndex={tabStop ? 0 : -1}
        title={fold.units.join(", ")}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        onClick={onPress}
        style={style}
        className={`${frame} border-dashed bg-bg-base hover:bg-bg-hover ${
          hot ? "border-accent" : "border-border-strong"
        }`}
      >
        <span className="truncate font-mono text-11 text-text-body">
          {first} to {last}
        </span>
        <span className="truncate text-12 text-text-primary">
          {fold.units.length} planned units
        </span>
      </button>
    );
  }
  const { node } = item;
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="map-node"
      data-unit={node.unit}
      data-state={node.state}
      data-path={hot}
      aria-pressed={selected}
      tabIndex={tabStop ? 0 : -1}
      title={node.title ?? node.unit}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      onClick={onPress}
      style={style}
      className={`${frame} ${node.planned ? "border-dashed" : ""} ${
        // The selected node keeps the ground of the others, so its text keeps
        // its contrast in both themes, and a ring marks it beside the border
        // of the path.
        selected
          ? "border-accent bg-bg-base ring-1 ring-accent"
          : `bg-bg-base hover:bg-bg-hover ${hot ? "border-accent" : "border-border-strong"}`
      }`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 font-mono text-11 text-text-body">{node.unit}</span>
        <StatusIndicator
          tone={node.tone}
          label={node.state}
          pulse={false}
          className="ml-auto min-w-0"
        />
      </span>
      <span data-testid="map-node-title" className="truncate text-12 text-text-primary">
        {node.title ?? node.unit}
      </span>
    </button>
  );
}

// The bar under the map: the selected unit, the path in text, and the merge.
// The first line has the unit, what it needs and what needs it, with the
// button of the merge at its right. The second line has the note of the
// merge, or why the layer cannot merge. The live region is there before the
// first selection, so a screen reader announces that selection too.
function MapBar({ model, node }: { model: DependencyMapModel; node: MapNode | null }) {
  const count = node === null ? "" : neededByCountText(model, node);
  const live = (
    <p className="sr-only" aria-live="polite" data-testid="map-bar-live">
      {node === null ? "" : `${node.unit} needs ${needsText(node)}. Needed by ${count}.`}
    </p>
  );
  if (node === null) {
    return (
      <div data-testid="map-bar" className="border-t border-border px-3 py-3">
        {live}
        <p className="text-13 text-text-secondary">{SELECT_A_UNIT_TEXT}</p>
      </div>
    );
  }
  return (
    <div
      data-testid="map-bar"
      data-unit={node.unit}
      className="flex max-h-56 flex-col gap-2 overflow-auto border-t border-border px-3 py-3"
    >
      {live}
      <div
        data-testid="map-bar-line"
        className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3"
      >
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1">
          <span className="flex items-center gap-3">
            <span className="font-mono text-12 text-text-body">{node.unit}</span>
            <StatusIndicator tone={node.tone} label={node.state} pulse={false} />
          </span>
          <span
            data-testid="map-bar-title"
            className="break-words text-13 font-medium text-text-primary"
          >
            {node.title ?? node.unit}
          </span>
        </div>
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1 text-12">
          <h4 className="text-text-secondary">Needs</h4>
          {node.openNeeds.length === 0 ? (
            <p data-testid="map-needs" className="text-text-body">
              {needsText(node)}
            </p>
          ) : (
            <ul data-testid="map-needs" aria-label={`Units that ${node.unit} needs`}>
              {node.openNeeds.map((unit, index) => (
                <li key={unit} className="inline font-mono text-text-body">
                  {unit}
                  {index < node.openNeeds.length - 1 && ", "}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1 text-12">
          <h4 className="text-text-secondary">Needed by</h4>
          <p data-testid="map-needed-by-count" className="text-text-body">
            {count}
          </p>
          {count !== NEEDED_BY_NOTHING_TEXT && (
            <ul data-testid="map-needed-by" aria-label={`Units that need ${node.unit}`}>
              {node.downstream.map((unit, index) => (
                <li key={unit} className="inline font-mono text-text-body">
                  {unit}
                  {index < node.downstream.length - 1 && ", "}
                </li>
              ))}
            </ul>
          )}
        </div>
        {node.merge !== null && (
          <div className="ml-auto shrink-0 self-center">
            <MergeAction offer={node.merge} variant="primary" />
          </div>
        )}
      </div>
      {node.merge !== null ? (
        <p data-testid="map-merge-note" className="text-12 text-text-secondary">
          {MERGE_NOTE}
        </p>
      ) : (
        <p data-testid="map-cannot" className="text-12 text-text-secondary">
          {node.cannot}
        </p>
      )}
    </div>
  );
}
