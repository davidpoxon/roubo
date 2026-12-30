import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator as MenuSeparator,
  Tooltip,
  TooltipTrigger,
} from "react-aria-components";
import { Ellipsis } from "lucide-react";
import {
  moveSeparator,
  placeSplit,
  type Rect,
  type SeparatorPlace,
  type SplitNode,
  type SplitSide,
} from "../lib/split-layout";

const STRINGS = {
  resize: "Resize panes",
  menu: "Pane menu",
  tearOff: "Tear off",
  toTab: "To tab",
};

const SPLIT_ACTIONS: Array<{ side: SplitSide; label: string }> = [
  { side: "left", label: "Split left" },
  { side: "right", label: "Split right" },
  { side: "up", label: "Split up" },
  { side: "down", label: "Split down" },
];

/**
 * The shortest time between two sizes of the panes in a drag. A terminal sends its size to
 * its PTY each time that its pane changes, and a PTY gets at most 20 sizes in a second: one
 * at the start, 18 more, and the one of the release.
 */
const RESIZE_INTERVAL_MS = 55;

const KEY_STEP = 0.02;
const KEY_STEP_WITH_SHIFT = 0.1;

const percent = (share: number) => `${share * 100}%`;

const placeStyle = ({ left, top, width, height }: Rect): CSSProperties => ({
  left: percent(left),
  top: percent(top),
  width: percent(width),
  height: percent(height),
});

function PaneMenu({
  label,
  onlyPane,
  onSplit,
  onTearOff,
  onToTab,
}: {
  label: string;
  onlyPane: boolean;
  onSplit: (side: SplitSide) => void;
  onTearOff: (() => void) | undefined;
  onToTab: () => void;
}) {
  const itemClass = ({ isFocused, isDisabled }: { isFocused: boolean; isDisabled: boolean }) =>
    `px-3 py-1.5 rounded-control text-12 text-text-body cursor-default outline-none transition-colors ${
      isFocused ? "bg-bg-hover" : ""
    } ${isDisabled ? "opacity-40" : ""}`;
  return (
    <MenuTrigger>
      <TooltipTrigger delay={500}>
        <Button
          aria-label={`${STRINGS.menu} for ${label}`}
          className="z-20 ml-auto p-1.5 rounded-control text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Ellipsis size={14} />
        </Button>
        <Tooltip className="bg-bg-inverse text-text-on-inverse text-12 px-3 py-1.5 rounded-control shadow-elevation-0">
          {STRINGS.menu}
        </Tooltip>
      </TooltipTrigger>
      <Popover
        placement="bottom end"
        offset={6}
        className="animate-rise-in bg-bg-surface border border-border rounded-control shadow-elevation-0 p-1 min-w-[10rem]"
      >
        <Menu className="outline-none">
          {SPLIT_ACTIONS.map(({ side, label: action }) => (
            <MenuItem key={side} className={itemClass} onAction={() => onSplit(side)}>
              {action}
            </MenuItem>
          ))}
          <MenuSeparator className="my-1 border-t border-border" />
          <MenuItem className={itemClass} isDisabled={!onTearOff} onAction={onTearOff}>
            {STRINGS.tearOff}
          </MenuItem>
          <MenuItem className={itemClass} isDisabled={onlyPane} onAction={onToTab}>
            {STRINGS.toTab}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** True for a separator with the pane of a torn-off terminal on one of its sides. */
function isBesideTornOff(
  root: SplitNode,
  { path, index }: SeparatorPlace,
  tornOff: ReadonlySet<string>,
): boolean {
  const split = path.reduce((node, at) => (node.type === "split" ? node.children[at] : node), root);
  return (
    split.type === "split" &&
    split.children
      .slice(index, index + 2)
      .some((child) => child.type === "pane" && tornOff.has(child.sessionId))
  );
}

/** A drag of a separator: the tree that it began with, and the tree that it gives now. */
interface Drag {
  place: SeparatorPlace;
  from: SplitNode;
  to: SplitNode;
  start: number;
  /** The length of the split in pixels, along its direction. */
  length: number;
}

/**
 * The terminal area of a bench: the panes of `root`, and each other session hidden.
 *
 * All sessions are siblings, and a pane only has a place. So a session keeps its terminal,
 * with its scrollback and its connection, when a split, a close or a tab moves it.
 */
export default function SplitLayout({
  root,
  sessions,
  activeSessionId,
  tornOff,
  onChange,
  onSplit,
  onTearOff,
  onToTab,
  renderSession,
}: {
  root: SplitNode | null;
  sessions: Array<{ id: string; label: string }>;
  activeSessionId: string | null;
  /** The sessions in a window of their own, whose pane has no terminal. */
  tornOff: ReadonlySet<string>;
  /** The user moved a separator. In a drag it comes one time, on the release. */
  onChange: (root: SplitNode) => void;
  onSplit: (sessionId: string, side: SplitSide) => void;
  /** Without it, a terminal cannot have a window of its own, as in a browser. */
  onTearOff: ((sessionId: string) => void) | undefined;
  onToTab: (sessionId: string) => void;
  renderSession: (sessionId: string) => ReactNode;
}) {
  // A drag ends without a change when the tree that it began with goes: its separator can be
  // gone, and then no release comes, or its path can name another one.
  const [draft, setDraft] = useState<{ from: SplitNode; to: SplitNode } | null>(null);
  if (draft !== null && draft.from !== root) setDraft(null);
  const shownRoot = draft?.to ?? root;
  const places = shownRoot ? placeSplit(shownRoot) : [];
  const panes = new Map(
    places.flatMap((place) => (place.type === "pane" ? [[place.sessionId, place.rect]] : [])),
  );
  const labels = new Map(sessions.map(({ id, label }) => [id, label]));

  const dragRef = useRef<Drag | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastKeyStepRef = useRef(0);

  const stopDrag = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    dragRef.current = null;
  };
  useLayoutEffect(() => stopDrag, [root]);

  const startDrag = (event: ReactPointerEvent<HTMLElement>, place: SeparatorPlace) => {
    const area = event.currentTarget.parentElement?.getBoundingClientRect();
    if (event.button !== 0 || !root || !area) return;
    // The terminals under the pointer then get none of its events.
    event.currentTarget.setPointerCapture(event.pointerId);
    const inRow = place.dir === "row";
    dragRef.current = {
      place,
      from: root,
      to: root,
      start: inRow ? event.clientX : event.clientY,
      length: inRow ? area.width * place.splitRect.width : area.height * place.splitRect.height,
    };
  };

  const showDrag = (drag: Drag) => {
    const { from, to } = drag;
    setDraft({ from, to });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (drag.to !== to) showDrag(drag);
    }, RESIZE_INTERVAL_MS);
  };

  const moveDrag = (event: ReactPointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const { path, index, dir, size } = drag.place;
    const moved = (dir === "row" ? event.clientX : event.clientY) - drag.start;
    drag.to = moveSeparator(drag.from, path, index, size + moved / drag.length);
    if (timerRef.current === null) showDrag(drag);
  };

  const endDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    stopDrag();
    setDraft(null);
    if (drag.to !== drag.from) onChange(drag.to);
  };

  const moveByKey = (event: ReactKeyboardEvent, { path, index, dir, size }: SeparatorPlace) => {
    const [back, forward] = dir === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (!root || (event.key !== back && event.key !== forward)) return;
    event.preventDefault();
    // A key that the user holds down repeats faster than a PTY may get a new size.
    if (event.repeat && event.timeStamp - lastKeyStepRef.current < RESIZE_INTERVAL_MS) return;
    lastKeyStepRef.current = event.timeStamp;
    const step = event.shiftKey ? KEY_STEP_WITH_SHIFT : KEY_STEP;
    onChange(moveSeparator(root, path, index, size + (event.key === forward ? step : -step)));
  };

  // The controls of all panes come before the terminals, because a terminal takes the Tab
  // key for its program. The key that leaves a terminal goes to its tab, which is before the
  // controls, so Tab reaches each of them with no terminal on the way.
  return (
    <div className="relative h-full w-full">
      {places.map((place) => {
        if (place.type === "separator") {
          if (shownRoot && isBesideTornOff(shownRoot, place, tornOff)) return null;
          return (
            <div
              key={`separator-${[...place.path, place.index].join("-")}`}
              role="separator"
              tabIndex={0}
              aria-label={STRINGS.resize}
              // The line of a `row` is vertical.
              aria-orientation={place.dir === "row" ? "vertical" : "horizontal"}
              aria-valuenow={Math.round(place.size * 100)}
              aria-valuemin={Math.round(place.min * 100)}
              aria-valuemax={Math.round(place.max * 100)}
              // `before` makes the line wide enough for the pointer.
              className={`absolute z-20 touch-none bg-border hover:bg-border-strong active:bg-border-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring before:absolute before:content-[''] ${
                place.dir === "row"
                  ? "min-w-px cursor-col-resize before:inset-y-0 before:-inset-x-1"
                  : "min-h-px cursor-row-resize before:inset-x-0 before:-inset-y-1"
              }`}
              style={placeStyle(place.rect)}
              // The terminal in use keeps the focus.
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => startDrag(event, place)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onKeyDown={(event) => moveByKey(event, place)}
            />
          );
        }
        const { sessionId, rect } = place;
        const label = labels.get(sessionId);
        // The session of a new pane is not in the list yet.
        if (label === undefined) return null;
        // This bar has the space at the top of a terminal that its strips use. A strip
        // covers the name, and leaves the menu free (see the padding of the pane below).
        return (
          <div
            key={`controls-${sessionId}`}
            className="absolute flex h-9 items-center gap-2 pl-3 pr-1"
            style={{ left: percent(rect.left), top: percent(rect.top), width: percent(rect.width) }}
          >
            {panes.size > 1 && (
              <span
                className={`min-w-0 truncate text-12 ${
                  sessionId === activeSessionId ? "text-text-primary" : "text-text-secondary"
                }`}
              >
                {label}
              </span>
            )}
            <PaneMenu
              label={label}
              onlyPane={panes.size === 1}
              onSplit={(side) => onSplit(sessionId, side)}
              onTearOff={onTearOff && (() => onTearOff(sessionId))}
              onToTab={() => onToTab(sessionId)}
            />
          </div>
        );
      })}
      {sessions.map(({ id, label }) => {
        const rect = panes.get(id);
        return (
          <div
            key={id}
            role="group"
            aria-label={label}
            className={`absolute [&_[role=status]]:pr-10 ${rect ? "" : "hidden"}`}
            style={placeStyle(rect ?? { left: 0, top: 0, width: 1, height: 1 })}
          >
            {renderSession(id)}
          </div>
        );
      })}
    </div>
  );
}
