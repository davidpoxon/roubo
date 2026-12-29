import { useQuery } from "@tanstack/react-query";
import type { DeliveryV3Event, DeliveryV3UnitStatus } from "@roubo/shared/delivery-v3/contract";
import { waitLine } from "@roubo/shared/delivery-v3/selectors/board";
import { MERGE_QUEUE_TEXT } from "@roubo/shared/delivery-v3/selectors/can-merge";
import { goesOnAlone } from "@roubo/shared/delivery-v3/selectors/unattended";
import {
  eventLabel,
  eventText,
  selectUnitFacts,
  selectUnitRounds,
  type UnitFacts,
} from "@roubo/shared/delivery-v3/selectors/unit";
import { ageText, type DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { DELIVERY_VIEW_REFETCH_MS } from "../../hooks/useDeliveryView";
import { useHeldAnswer } from "../../hooks/useHeldAnswer";
import StatusIndicator from "../ui/StatusIndicator";
import type { StatusTone } from "../ui/styles";
import { FactRow, ForgeFactRows } from "./ForgeFacts";
import { MergeAction, MergeNote, MergeWait } from "./MergeOnForge";
import { timelineTime } from "../delivery/delivery-timeline-model";
import UnitTitle from "./UnitTitle";

// The unit view of the v3 Delivery tab (DCB-WU-002, the `unit` screen). The
// back control and the title of the unit (its id and its title) stand above
// two columns: the timeline of the unit in the first, newest event first, and
// the panels UNIT, ROUNDS and LAYER in the second, each as high as its
// content.
//
// The panel UNIT gives the facts State, Waits for, Owes, Stack, Agent, Cost,
// Needs and Needed by, in this order. The panel LAYER gives the other facts of
// the unit: its layer, the layers that must merge first, its attempt, and the
// forge facts of its layer (DCB-WU-029, DCB-FR-066). For a layer that can
// merge, it gives the wait for the merge with the merge queue text, the note
// to merge one layer at a time and the button "Merge on GitHub".
//
// The facts come from the record of the view. The timeline comes from GET
// .../delivery/v3/timeline?unit=, and is read again on each delivery frame
// (its key sits under the bench's delivery key) and on the interval of the
// view. A timeline that cannot be read leaves the facts in place.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const PANEL = "flex flex-col rounded-control border border-border bg-bg-surface";
const PANEL_HEADER = "flex flex-wrap items-baseline gap-x-2 border-b border-border px-3 py-2";

const STATUS_TONE: Record<DeliveryV3UnitStatus, StatusTone> = {
  planned: "idle",
  started: "preparing",
  done: "active",
  merged: "idle",
  skipped: "idle",
  retired: "idle",
};

// Under the bench's delivery key, so each delivery frame reads it again.
function timelineQueryKey(projectId: string, benchId: number, unit: string) {
  return ["delivery", projectId, benchId, "timeline", unit] as const;
}

export default function UnitView({
  view,
  projectId,
  benchId,
  unit,
  onBack,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  unit: string;
  onBack: () => void;
}) {
  const timeline = useHeldAnswer(
    useQuery({
      queryKey: timelineQueryKey(projectId, benchId, unit),
      queryFn: () => api.fetchDeliveryV3Timeline(projectId, benchId, unit),
      retry: false,
      refetchInterval: DELIVERY_VIEW_REFETCH_MS,
    }),
  );
  const events = timeline.data?.events ?? [];
  const facts = selectUnitFacts(view.record, unit, view.now, view.forgeOrigin);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <UnitTitle unit={facts.unit} title={facts.title} onBack={onBack} />
      <div className="flex min-h-0 flex-1 flex-col items-stretch gap-4 lg:flex-row lg:items-start">
        <section
          data-region="timeline"
          aria-labelledby="unit-timeline-title"
          className={`${PANEL} min-w-0 flex-1 lg:max-h-full lg:min-h-0`}
        >
          <header className={PANEL_HEADER}>
            <h3 id="unit-timeline-title" className={EYEBROW}>
              Timeline <span className="sr-only">of {unit}</span>
            </h3>
            <span className="text-12 text-text-secondary">newest first, from the events</span>
          </header>
          <Timeline
            events={events}
            now={view.now}
            roundLimit={view.record.settings.round_limit}
            state={timeline.isPending ? "pending" : timeline.isError ? "error" : "ready"}
          />
        </section>
        <div
          data-region="unit-facts"
          className="flex w-full shrink-0 flex-col items-stretch gap-4 lg:w-80"
        >
          <UnitPanel facts={facts} />
          <RoundsPanel view={view} unit={unit} events={events} />
          <LayerPanel facts={facts} />
        </div>
      </div>
    </div>
  );
}

function Timeline({
  events,
  now,
  roundLimit,
  state,
}: {
  events: readonly DeliveryV3Event[];
  now: string;
  roundLimit: number;
  state: "pending" | "error" | "ready";
}) {
  if (state === "pending") {
    return (
      <p role="status" className="p-3 text-13 text-text-secondary">
        Reading the timeline...
      </p>
    );
  }
  if (state === "error") {
    return (
      <p role="alert" className="p-3 text-13 text-danger-text">
        The timeline of this unit cannot be read now. The tab reads it again on its own.
      </p>
    );
  }
  if (events.length === 0) {
    return (
      <p className="p-3 text-13 text-text-secondary">No event of this unit reached the bench</p>
    );
  }
  // The route answers the events oldest first. The newest stands first here.
  const rows = [...events].reverse();
  const newest = rows[0]?.seq;
  return (
    <ol data-testid="unit-timeline" className="min-h-0 overflow-auto">
      {rows.map((event) => (
        <li
          key={event.seq}
          data-seq={event.seq}
          data-kind={event.kind}
          className={`flex min-w-0 items-baseline gap-3 border-b border-l-2 border-b-border px-3 py-2 text-13 last:border-b-0 ${
            event.seq === newest ? "border-l-accent" : "border-l-transparent"
          }`}
        >
          <time
            dateTime={event.at}
            title={ageText(event.at, now)}
            className="min-w-11 shrink-0 whitespace-nowrap font-mono text-11 text-text-secondary"
          >
            {timelineTime(event.at, new Date(now), false)}
          </time>
          <span
            data-testid="unit-timeline-label"
            className="shrink-0 rounded-control border border-border px-1.5 text-11 text-text-body"
            title={event.kind}
          >
            {eventLabel(event)}
          </span>
          <span className="min-w-0 break-words text-text-body">{eventText(event, roundLimit)}</span>
        </li>
      ))}
    </ol>
  );
}

function stackText(facts: UnitFacts): string {
  if (facts.stack === null) return "no stack";
  if (facts.layerState === null) return facts.stack;
  return facts.base === null
    ? `${facts.stack}, on the trunk`
    : `${facts.stack}, above ${facts.base}`;
}

function costText(facts: UnitFacts): string {
  if (facts.costUsd === null) return "no cost in the record";
  const cost = `USD ${facts.costUsd.toFixed(2)}`;
  return facts.estCostText === null ? cost : `${cost} of ${facts.estCostText}`;
}

function UnitPanel({ facts }: { facts: UnitFacts }) {
  // The model and the effort of the unit. The role shows with what the unit
  // owes, so it shows here only when the plan names no model and no effort.
  const params = [facts.model, facts.effort].filter((part) => part !== null).join(", ");
  const agent = params === "" ? (facts.role ?? "") : params;
  return (
    <section aria-labelledby="unit-facts-title" className={PANEL}>
      <header className={PANEL_HEADER}>
        <h3 id="unit-facts-title" className={EYEBROW}>
          Unit
        </h3>
      </header>
      <div className="flex flex-col gap-3 p-3">
        <dl data-testid="unit-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-12">
          <FactRow label="State" testId="unit-state">
            {facts.status === null ? (
              "not in the record"
            ) : (
              <StatusIndicator
                tone={STATUS_TONE[facts.status as DeliveryV3UnitStatus] ?? "idle"}
                label={facts.status}
                pulse={false}
              />
            )}
          </FactRow>
          <FactRow label="Waits for" testId="unit-wait">
            {facts.wait === null ? "nothing" : waitLine(facts.wait)}
          </FactRow>
          <FactRow label="Owes" testId="unit-owes">
            {facts.owes ?? "nothing"}
          </FactRow>
          <FactRow label="Stack" testId="unit-stack">
            {stackText(facts)}
          </FactRow>
          <FactRow label="Agent" testId="unit-agent">
            {agent === "" ? "no agent in the plan" : agent}
          </FactRow>
          <FactRow label="Cost" testId="unit-cost">
            {costText(facts)}
          </FactRow>
          <FactRow label="Needs" testId="unit-needs">
            {facts.needs.length === 0 ? "no unit" : facts.needs.join(", ")}
          </FactRow>
          <FactRow label="Needed by" testId="unit-needed-by">
            {facts.neededBy.length === 0 ? "no unit" : facts.neededBy.join(", ")}
          </FactRow>
        </dl>
      </div>
    </section>
  );
}

function LayerPanel({ facts }: { facts: UnitFacts }) {
  const offer = facts.merge;
  return (
    <section aria-labelledby="unit-layer-title" data-testid="unit-layer-panel" className={PANEL}>
      <header className={PANEL_HEADER}>
        <h3 id="unit-layer-title" className={EYEBROW}>
          Layer
        </h3>
        <span className="text-12 text-text-secondary">the facts of the forge</span>
      </header>
      <div className="flex flex-col gap-3 p-3">
        <dl
          data-testid="unit-layer-facts"
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-12"
        >
          <FactRow label="Layer" testId="unit-layer">
            {facts.layerState === null ? "no layer" : facts.layerState}
            {facts.canMerge && " · can merge"}
          </FactRow>
          {facts.mergeFirst !== null && (
            <FactRow label="First" testId="unit-merge-first">
              {facts.mergeFirst.text}
            </FactRow>
          )}
          {facts.attempt !== null && <FactRow label="Attempt">{facts.attempt}</FactRow>}
          {facts.kind !== null && <FactRow label="Kind">{facts.kind}</FactRow>}
          {facts.checks !== null && <FactRow label="Checks">{facts.checks}</FactRow>}
          {/* A layer with no PR shows the number of the PR from `units[]`,
              when the record gives one there. */}
          {facts.forge !== null && (
            <ForgeFactRows
              facts={facts.forge}
              prText={
                facts.forge.pr === null && facts.pr !== null ? (
                  <span className="font-mono">#{facts.pr.number}</span>
                ) : undefined
              }
            />
          )}
          {/* A unit with no layer, such as a merged one, keeps the number of
              its pull request from the record. */}
          {facts.forge === null && facts.pr !== null && (
            <FactRow label="Pull request" testId="unit-pr">
              <span className="font-mono">#{facts.pr.number}</span>
            </FactRow>
          )}
        </dl>
        {offer !== null && (
          <div data-testid="unit-merge" className="flex flex-col items-start gap-2">
            <p className="text-12 text-text-body">
              <MergeWait offer={offer} testId="unit-merge-wait" />
              <span data-testid="unit-merge-queue"> {MERGE_QUEUE_TEXT}</span>
            </p>
            <MergeNote />
            <MergeAction offer={offer} />
          </div>
        )}
      </div>
    </section>
  );
}

function RoundsPanel({
  view,
  unit,
  events,
}: {
  view: DeliveryV3View;
  unit: string;
  events: readonly DeliveryV3Event[];
}) {
  const rounds = selectUnitRounds(view.record, unit, events);
  const limit = view.record.settings.round_limit;
  return (
    <section aria-labelledby="unit-rounds-title" data-testid="unit-rounds" className={PANEL}>
      <header className={PANEL_HEADER}>
        <h3 id="unit-rounds-title" className={EYEBROW}>
          Rounds{" "}
          <span className="text-text-primary">
            {rounds.length} of {limit}
          </span>
        </h3>
        <span className="text-12 text-text-secondary">against the round limit of {limit}</span>
      </header>
      <div className="flex flex-col gap-2 p-3">
        {rounds.length === 0 ? (
          <p className="text-12 text-text-secondary">No round yet</p>
        ) : (
          <ol className="flex flex-col gap-1 text-12">
            {rounds.map((round) => (
              <li key={round.round} data-round={round.round} className="flex min-w-0 gap-4">
                <span className="w-16 shrink-0 font-mono text-text-secondary">
                  Round {round.round}
                </span>
                <span className="min-w-0 break-words text-text-body">
                  {round.result ?? (round.current ? "in progress" : "no result in the timeline")}
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="text-12 text-text-secondary">
          {goesOnAlone(view.record)
            ? "At the limit, the delivery gives more rounds by itself, and asks you when they do not help."
            : "At the limit, the kernel asks you to give more rounds or to skip the unit."}
        </p>
      </div>
    </section>
  );
}
