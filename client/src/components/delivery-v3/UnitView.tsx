import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";
import { waitLine } from "@roubo/shared/delivery-v3/selectors/board";
import {
  eventText,
  selectUnitFacts,
  selectUnitRounds,
} from "@roubo/shared/delivery-v3/selectors/unit";
import { ageText, type DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { DELIVERY_VIEW_REFETCH_MS } from "../../hooks/useDeliveryView";
import { isWebUrl } from "../delivery/web-url";
import Button from "../ui/Button";

// The unit view of the v3 Delivery tab (DCB-WU-002, the `unit` screen): the
// timeline of one unit in the first column, and its facts in the second, with
// the row "Owes" and the panel "Rounds".
//
// The facts come from the record of the view. The timeline comes from GET
// .../delivery/v3/timeline?unit=, and is read again on each delivery frame
// (its key sits under the bench's delivery key) and on the interval of the
// view. A timeline that cannot be read leaves the facts in place.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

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
  const timeline = useQuery({
    queryKey: timelineQueryKey(projectId, benchId, unit),
    queryFn: () => api.fetchDeliveryV3Timeline(projectId, benchId, unit),
    retry: false,
    refetchInterval: DELIVERY_VIEW_REFETCH_MS,
  });
  const events = timeline.data?.events ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col items-stretch gap-4 lg:flex-row">
      <section
        data-region="timeline"
        aria-labelledby="unit-timeline-title"
        className="flex min-h-64 min-w-0 flex-1 flex-col gap-3 rounded-control border border-border bg-bg-surface p-3 lg:min-h-0"
      >
        <div className="flex flex-wrap items-center gap-3">
          <Button onPress={onBack}>Back to the stacks</Button>
          <h3 id="unit-timeline-title" className={EYEBROW}>
            Timeline of <span className="text-text-primary">{unit}</span>
          </h3>
        </div>
        <Timeline
          events={events}
          now={view.now}
          roundLimit={view.record.settings.round_limit}
          state={timeline.isPending ? "pending" : timeline.isError ? "error" : "ready"}
        />
      </section>
      <UnitFactsPanel view={view} unit={unit} events={events} />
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
      <p role="status" className="text-13 text-text-secondary">
        Reading the timeline...
      </p>
    );
  }
  if (state === "error") {
    return (
      <p role="alert" className="text-13 text-danger-text">
        The timeline of this unit cannot be read now. The tab reads it again on its own.
      </p>
    );
  }
  if (events.length === 0) {
    return <p className="text-13 text-text-secondary">No event of this unit reached the bench</p>;
  }
  return (
    <ol data-testid="unit-timeline" className="min-h-0 flex-1 overflow-auto">
      {events.map((event) => (
        <li
          key={event.seq}
          data-seq={event.seq}
          data-kind={event.kind}
          className="flex min-w-0 gap-3 border-b border-border py-1.5 text-12 last:border-b-0"
        >
          <time dateTime={event.at} className="w-20 shrink-0 text-text-secondary">
            {ageText(event.at, now)}
          </time>
          <span className="w-28 shrink-0 truncate font-mono text-text-secondary" title={event.kind}>
            {event.kind}
          </span>
          <span className="min-w-0 break-words text-text-body">{eventText(event, roundLimit)}</span>
        </li>
      ))}
    </ol>
  );
}

function UnitFactsPanel({
  view,
  unit,
  events,
}: {
  view: DeliveryV3View;
  unit: string;
  events: readonly DeliveryV3Event[];
}) {
  const facts = selectUnitFacts(view.record, unit, view.now);
  const rounds = selectUnitRounds(view.record, unit, events);
  const agent = [facts.role, facts.model, facts.effort].filter((part) => part !== null).join(" · ");

  return (
    <aside
      data-region="unit-facts"
      aria-labelledby="unit-facts-title"
      className="flex w-full shrink-0 flex-col gap-3 overflow-auto rounded-control border border-border bg-bg-surface p-3 lg:w-80"
    >
      <div className="min-w-0">
        <h3 id="unit-facts-title" className="font-mono text-14 font-medium text-text-primary">
          {facts.unit}
        </h3>
        {facts.title !== null && (
          <p className="break-words text-13 text-text-body">{facts.title}</p>
        )}
      </div>
      <dl data-testid="unit-facts" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-12">
        <Fact label="Owes" testId="unit-owes">
          {facts.owes ?? "nothing"}
        </Fact>
        <Fact label="Layer" testId="unit-layer">
          {facts.layerState === null
            ? "no layer"
            : facts.stack === null
              ? facts.layerState
              : `${facts.layerState} in ${facts.stack}`}
          {facts.canMerge && " · can merge"}
        </Fact>
        {facts.wait !== null && (
          <Fact label="Wait" testId="unit-wait">
            {waitLine(facts.wait)}
          </Fact>
        )}
        {facts.mergeFirst !== null && (
          <Fact label="First" testId="unit-merge-first">
            {facts.mergeFirst.text}
          </Fact>
        )}
        <Fact label="Status">{facts.status ?? "not in the record"}</Fact>
        {facts.pr !== null && (
          <Fact label="PR" testId="unit-pr">
            {/* The URL comes from the record file, so only an http(s) URL
                becomes a link. */}
            {isWebUrl(facts.pr.url) ? (
              <a
                href={facts.pr.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent-text underline"
              >
                #{facts.pr.number}
              </a>
            ) : (
              <>#{facts.pr.number}</>
            )}
          </Fact>
        )}
        {facts.checks !== null && <Fact label="Checks">{facts.checks}</Fact>}
        {facts.attempt !== null && <Fact label="Attempt">{facts.attempt}</Fact>}
        {facts.kind !== null && <Fact label="Kind">{facts.kind}</Fact>}
        {agent !== "" && <Fact label="Agent">{agent}</Fact>}
        {facts.costUsd !== null && <Fact label="Cost">${facts.costUsd.toFixed(2)}</Fact>}
      </dl>
      <section aria-labelledby="unit-rounds-title" data-testid="unit-rounds">
        <h4 id="unit-rounds-title" className={EYEBROW}>
          Rounds{" "}
          <span className="text-text-primary">
            {rounds.length} of {view.record.settings.round_limit}
          </span>
        </h4>
        {rounds.length === 0 ? (
          <p className="mt-1 text-12 text-text-secondary">No round yet</p>
        ) : (
          <ol className="mt-1 flex flex-col gap-1 text-12">
            {rounds.map((round) => (
              <li key={round.round} data-round={round.round} className="flex gap-2">
                <span className="w-16 shrink-0 text-text-secondary">Round {round.round}</span>
                <span className="min-w-0 break-words text-text-body">
                  {round.result ?? (round.current ? "in progress" : "no result in the timeline")}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </aside>
  );
}

function Fact({
  label,
  testId,
  children,
}: {
  label: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-text-secondary">{label}</dt>
      <dd data-testid={testId} className="min-w-0 break-words text-text-body">
        {children}
      </dd>
    </>
  );
}
