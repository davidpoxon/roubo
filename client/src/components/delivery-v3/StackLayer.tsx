import type { BoardLayer } from "@roubo/shared/delivery-v3/selectors/board";
import { MERGE_NOTE } from "@roubo/shared/delivery-v3/selectors/can-merge";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import { ForgeSummary } from "./ForgeFacts";
import { LAYER_STATE_TONE } from "./layer-state-tone";
import { MergeButton, MergeWait, NoValidPrUrl } from "./MergeOnForge";

// One layer of a column of the stack board (DCB-WU-002): its unit, its state,
// its title, its obligation, its wait with the age of the wait and what it
// waits on, and, for a ready layer off the trunk, the layers that must merge
// first. Pressing the layer opens the unit view, or the merge view for a
// layer that can merge.
//
// A layer that can merge (DCB-WU-029) shows its forge facts, the button
// "Merge on GitHub" with the note to merge one layer at a time as its tooltip,
// and the wait for the merge with its age. The wait for the merge takes the
// place of a wait with the reason `operator_merge`, which says the same; a
// wait with another reason still shows. The button is
// a link beside the button of the layer, not in it. A URL that fails its
// check gives no button, and the text that the record gives no valid URL.
//
// A long title is cut to the width of the column, and keeps its full text in
// the `title` of its line (DCB-TC-032).

export default function StackLayer({
  layer,
  onSelect,
}: {
  layer: BoardLayer;
  onSelect: (unit: string) => void;
}) {
  const offer = layer.merge;
  const showWait =
    layer.wait !== null && !(offer !== null && layer.wait.reason === "operator_merge");
  return (
    <li
      data-unit={layer.unit}
      data-state={layer.state}
      data-can-merge={layer.canMerge}
      data-testid="stack-layer"
      className={`flex min-w-0 flex-col rounded-control border bg-bg-surface ${
        layer.canMerge ? "border-success-border" : "border-border"
      }`}
    >
      <button
        type="button"
        onClick={() => onSelect(layer.unit)}
        className={`flex w-full min-w-0 flex-col gap-1 rounded-control p-2 text-left transition-colors hover:bg-bg-hover ${focusRing}`}
      >
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="shrink-0 font-mono text-12 text-text-primary">{layer.unit}</span>
          <StatusIndicator
            tone={LAYER_STATE_TONE[layer.state]}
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
        {offer !== null && <ForgeSummary facts={layer.forge} />}
        {layer.owed !== null && (
          <span data-testid="layer-owed" className="block text-11 text-text-secondary">
            {layer.owed}
          </span>
        )}
        {layer.wait !== null && showWait && (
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
      {offer !== null && (
        <div
          data-testid="layer-merge"
          className="flex min-w-0 flex-col items-start gap-1 px-2 pb-2"
        >
          {offer.url === null ? (
            <NoValidPrUrl />
          ) : (
            <MergeButton unit={offer.unit} url={offer.url} title={MERGE_NOTE} className="text-12" />
          )}
          <MergeWait offer={offer} testId="layer-merge-wait" />
        </div>
      )}
    </li>
  );
}
