import { useMemo } from "react";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import {
  selectAgentPlaces,
  type AgentPlace,
} from "@roubo/shared/delivery-v3/selectors/agent-places";
import { useViewClock } from "../../hooks/useViewClock";
import { focusRing } from "../ui/focus-ring";
import { agentOpener } from "./agent-opener";
import AgentWorkLines from "./AgentWorkLines";
import { RAIL_PANEL, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel "Agents" of the v3 Delivery tab (#2197): how many agents work now
// against the most that can work at once, with one card for each place. The card
// of a used place has the unit with its title, and the lines that say what the
// agent does (see AgentWorkLines). Its title opens the view of the unit, as the
// title of a layer on the board does. A free place is a dashed card, and the head
// says why nothing starts when no work can (see selectors/agent-places.ts). The
// head also has the progress of the delivery.
//
// The times count on from the `now` of the view (see useViewClock).

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const CARD = "flex min-w-0 flex-col gap-0.5 rounded-control border px-3 py-2 text-12";

export default function AgentPlaces({
  view,
  activity = null,
  countOn = true,
  onSelectUnit,
}: {
  view: Pick<DeliveryV3View, "record" | "now">;
  // What the agents do right now, or null when it is not known.
  activity?: DeliveryV3Activity | null;
  countOn?: boolean;
  // Opens the view of a unit.
  onSelectUnit: (unit: string) => void;
}) {
  const now = useViewClock(view.now, countOn);
  const places = useMemo(() => selectAgentPlaces(view.record, now), [view.record, now]);
  return (
    <section
      data-region="agents"
      aria-labelledby="v3-agents-title"
      className={`${RAIL_PANEL} shrink-0`}
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id="v3-agents-title" className={EYEBROW}>
          Agents
        </h3>
        <span className="text-12 font-medium text-text-primary">{places.text}</span>
        {places.freeNote !== null && (
          <span className="min-w-0 break-words text-12 text-text-secondary">{places.freeNote}</span>
        )}
        <span className="ml-auto text-12 text-text-secondary">{places.progress}</span>
      </header>
      <ul
        aria-labelledby="v3-agents-title"
        className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2 p-3"
      >
        {places.used.map((place) => (
          <UsedPlace
            key={place.work.dispatch}
            place={place}
            activity={activity}
            now={now}
            onSelectUnit={onSelectUnit}
          />
        ))}
        {Array.from({ length: places.free }, (_, index) => (
          <li
            key={`free-${index}`}
            data-testid="agent-place-free"
            className={`${CARD} justify-center border-dashed border-border-strong text-text-secondary`}
          >
            Free
          </li>
        ))}
      </ul>
    </section>
  );
}

function UsedPlace({
  place,
  activity,
  now,
  onSelectUnit,
}: {
  place: AgentPlace;
  activity: DeliveryV3Activity | null;
  now: string;
  onSelectUnit: (unit: string) => void;
}) {
  const { work, title } = place;
  const { unit } = work;
  return (
    <li
      data-testid="agent-place"
      data-work-unit={unit ?? ""}
      className={`${CARD} border-border bg-bg-base`}
    >
      <span className="min-w-0 truncate font-mono text-11 text-text-secondary">
        {place.gate && <span className="font-sans">gate </span>}
        {unit ?? "no unit"}
      </span>
      {unit !== null && (
        <button
          type="button"
          title={title ?? undefined}
          aria-label={`Agent on ${unit}: ${title ?? "Open the unit"}`}
          data-opens={agentOpener(unit)}
          onClick={() => onSelectUnit(unit)}
          className={`line-clamp-2 self-start break-words rounded-sm text-left text-13 font-medium text-text-primary hover:underline ${focusRing}`}
        >
          {title ?? "Open the unit"}
        </button>
      )}
      <AgentWorkLines work={work} activity={activity} now={now} />
    </li>
  );
}
