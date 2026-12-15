import type { DeliveryV3LayerState } from "@roubo/shared/delivery-v3/contract";
import type { BoardLayer } from "@roubo/shared/delivery-v3/selectors/board";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import type { StatusTone } from "../ui/styles";

// One layer of a column of the stack board (DCB-WU-002): its unit, its state,
// its title, its obligation, its wait with the age of the wait and what it
// waits on, and, for a ready layer off the trunk, the layers that must merge
// first. Pressing the layer opens the unit view.
//
// A long title is cut to the width of the column, and keeps its full text in
// the `title` of its line (DCB-TC-032).

const STATE_TONE: Record<DeliveryV3LayerState, StatusTone> = {
  planned: "idle",
  open: "preparing",
  published: "preparing",
  ready: "active",
  merged: "idle",
  conflict: "error",
};

export default function StackLayer({
  layer,
  onSelect,
}: {
  layer: BoardLayer;
  onSelect: (unit: string) => void;
}) {
  return (
    <li
      data-unit={layer.unit}
      data-state={layer.state}
      data-can-merge={layer.canMerge}
      data-testid="stack-layer"
    >
      <button
        type="button"
        onClick={() => onSelect(layer.unit)}
        className={`flex w-full min-w-0 flex-col gap-1 rounded-control border bg-bg-surface p-2 text-left transition-colors hover:bg-bg-hover ${
          layer.canMerge ? "border-success-border" : "border-border"
        } ${focusRing}`}
      >
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="shrink-0 font-mono text-12 text-text-primary">{layer.unit}</span>
          <StatusIndicator
            tone={STATE_TONE[layer.state]}
            label={layer.state}
            pulse={false}
            data-testid="layer-state"
          />
        </span>
        {layer.title !== null && (
          <span
            data-testid="layer-title"
            title={layer.title}
            className="block min-w-0 truncate text-12 text-text-body"
          >
            {layer.title}
          </span>
        )}
        {layer.canMerge && (
          <span data-testid="layer-can-merge" className="text-11 font-medium text-success-text">
            can merge
          </span>
        )}
        {layer.owed !== null && (
          <span data-testid="layer-owed" className="block text-11 text-text-secondary">
            {layer.owed}
          </span>
        )}
        {layer.wait !== null && (
          <span
            data-testid="layer-wait"
            data-reason={layer.wait.reason}
            className="block break-words text-11 text-text-secondary"
          >
            {layer.wait.text} ·{" "}
            <time dateTime={layer.wait.since} data-testid="layer-wait-age">
              {layer.wait.age}
            </time>
            {layer.wait.on.length > 0 && (
              <span data-testid="layer-wait-on"> · on {layer.wait.on.join(", ")}</span>
            )}
          </span>
        )}
        {layer.mergeFirst !== null && (
          <span
            data-testid="layer-merge-first"
            data-kind={layer.mergeFirst.kind}
            className="block break-words text-11 text-text-body"
          >
            {layer.mergeFirst.text}
          </span>
        )}
      </button>
    </li>
  );
}
