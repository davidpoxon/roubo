import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { AgentWork } from "@roubo/shared/delivery-v3/selectors/agent-work";
import type { BoardLayer } from "@roubo/shared/delivery-v3/selectors/board";
import { MERGE_NOTE, mergeNowText } from "@roubo/shared/delivery-v3/selectors/can-merge";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";
import AgentWorkLines from "./AgentWorkLines";
import { ForgeSummary } from "./ForgeFacts";
import { LAYER_STATE_TONE } from "./layer-state-tone";
import { MergeButton, MergeWait, NoValidPrUrl } from "./MergeOnForge";

// One layer of a column of the stack board (DCB-WU-002, DESIGN.md Stack
// layer). The card is not a control. It holds, from the top: the unit id with
// the state of the layer, the title as the button that opens the unit view
// (the merge view for a layer that can merge), the pull request with its
// checks, the obligation, and last either the button of the merge or why the
// layer waits: its wait with the age and what it waits on, and, for a ready
// layer off the trunk, the layers that must merge first.
//
// A layer with no pull request shows the model and the effort of its unit in
// the plan in place of the checks.
//
// While an agent runs for the unit, the layer shows what that agent does, in the
// same lines as the card of the agent in the panel "Agents" (see
// AgentWorkLines). They take the place of the setting of the plan, of the
// obligation and of the wait for the agent, which say less. An obligation of the
// operator still shows, and so does a wait with another reason, but not the one
// for a judge that already works.
//
// A layer that can merge (DCB-WU-029) shows its forge facts (the merge state,
// the draft flag, the head and each required check by its name, DCB-FR-066),
// the button "Merge on GitHub" with the note to merge one layer at a time as
// its tooltip, and the wait for the merge with its age. The wait for the
// merge takes the place of a wait with the reason `operator_merge`, which
// says the same; a wait with another reason still shows. A URL that fails its
// check gives no button, and the text that the record gives no valid URL.
// `mergeHeld` adds that the operator can merge now, while no host or a
// changed ledger holds the layers above (see selectMergeHeld).
//
// The frame names the layer too: the live layer carries the accent rule, a
// layer that can merge the border of a control, a conflict the error border,
// and a planned layer a dashed border with no ground.
//
// A long title stops at two lines, and keeps its full text in its `title`
// (DCB-TC-032).

function frameClass(layer: BoardLayer): string {
  if (layer.state === "planned") return "border-dashed border-border-strong bg-transparent";
  const ground = "bg-bg-base";
  if (layer.state === "conflict") return `${ground} border-status-error`;
  if (layer.canMerge) return `${ground} border-border-control`;
  return `${ground} border-border`;
}

function checksText(layer: BoardLayer): string {
  return layer.checks === "none" ? "no checks" : `checks ${layer.checks}`;
}

export default function StackLayer({
  layer,
  mergeHeld = null,
  work = [],
  activity = null,
  clock = "",
  onSelect,
}: {
  layer: BoardLayer;
  // What holds the layers above a merge, or null (see selectMergeHeld).
  mergeHeld?: "host" | "ledger" | null;
  // Each agent that runs for the unit.
  work?: readonly AgentWork[];
  activity?: DeliveryV3Activity | null;
  // The time that counts on, for the agents.
  clock?: string;
  onSelect: (unit: string) => void;
}) {
  const offer = layer.merge;
  const isWorked = work.length > 0;
  const saysLess =
    (offer !== null && layer.wait?.reason === "operator_merge") ||
    (isWorked && layer.wait?.reason === "agent") ||
    (layer.wait?.reason === "operator_decision" && work.some((one) => one.role === "judge"));
  const showWait = layer.wait !== null && !saysLess;
  return (
    <li
      data-unit={layer.unit}
      data-state={layer.state}
      data-can-merge={layer.canMerge}
      data-live={layer.live}
      data-testid="stack-layer"
      className={`flex min-w-0 flex-col gap-1 rounded-control border p-2 transition-colors hover:bg-bg-hover ${frameClass(layer)} ${
        layer.live ? "border-l-2 border-l-accent" : ""
      }`}
    >
      <span className="flex min-w-0 items-center justify-between gap-2">
        <span className="shrink-0 font-mono text-12 text-text-secondary">{layer.unit}</span>
        <StatusIndicator
          tone={LAYER_STATE_TONE[layer.state]}
          label={layer.state}
          pulse={false}
          data-testid="layer-state"
        />
      </span>
      <button
        type="button"
        onClick={() => onSelect(layer.unit)}
        aria-label={`Open ${layer.unit}${layer.title === null ? "" : `: ${layer.title}`}`}
        data-testid="layer-open"
        data-opens={`layer:${layer.unit}`}
        className={`min-w-0 rounded-sm text-left text-13 font-medium text-text-primary hover:underline ${focusRing}`}
      >
        <span
          data-testid="layer-title"
          title={layer.title ?? undefined}
          className="line-clamp-2 break-words"
        >
          {layer.title ?? layer.unit}
        </span>
      </button>
      {layer.canMerge && (
        <span className="sr-only" data-testid="layer-can-merge">
          can merge
        </span>
      )}
      {offer !== null ? (
        <ForgeSummary facts={layer.forge} />
      ) : layer.pr !== null ? (
        <span
          data-testid="layer-checks"
          className="flex min-w-0 flex-wrap gap-x-2 text-12 text-text-secondary"
        >
          <span className="font-mono">#{layer.pr.number}</span>
          <span>{checksText(layer)}</span>
        </span>
      ) : (
        !isWorked &&
        layer.agent !== null && (
          <span data-testid="layer-agent" className="text-12 text-text-secondary">
            {layer.agent}
          </span>
        )
      )}
      {work.map((one) => (
        <AgentWorkLines key={one.dispatch} work={one} activity={activity} now={clock} />
      ))}
      {layer.owed !== null && (!isWorked || layer.owedByOperator) && (
        <span data-testid="layer-owed" className="block text-12 text-text-secondary">
          {layer.owed}
        </span>
      )}
      {offer !== null && (
        <span data-testid="layer-merge" className="flex min-w-0 flex-col items-start gap-1">
          {offer.url === null ? (
            <NoValidPrUrl />
          ) : (
            <MergeButton unit={offer.unit} url={offer.url} title={MERGE_NOTE} size="sm" />
          )}
          <MergeWait offer={offer} testId="layer-merge-wait" />
          {mergeHeld !== null && (
            <span data-testid="layer-merge-held" className="text-12 text-text-secondary">
              {mergeNowText(mergeHeld)}
            </span>
          )}
        </span>
      )}
      {layer.wait !== null && showWait && (
        <span
          data-testid="layer-wait"
          data-reason={layer.wait.reason}
          className="block break-words text-12 text-text-secondary"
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
          className="block break-words text-12 text-text-primary"
        >
          {layer.mergeFirst.text}
        </span>
      )}
    </li>
  );
}
