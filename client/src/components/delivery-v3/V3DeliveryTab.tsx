import { useState } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { V3SentControlsProvider } from "../../hooks/useV3Control";
import NeedsYouStrip from "./NeedsYouStrip";
import PlanConfirmation from "./PlanConfirmation";
import SessionLine from "./SessionLine";
import StackBoard from "./StackBoard";
import UnitView from "./UnitView";
import V3DecisionsView from "./V3DecisionsView";
import V3Digest from "./V3Digest";
import V3Header from "./V3Header";
import V3Rail from "./V3Rail";

// The Delivery tab of a delivery of contract 3 (DCB-FR-007, DCB-WU-002). Its
// regions keep the order of the `delivery` screen: the header, the line "Main
// session" and the strip of what needs the operator across the tab, then the
// stack board with the rail beside it (under it on a narrow tab). Each region
// has its own component, so a later unit changes only its own region. Each
// fact comes from the view, which comes from the record file.
//
// A layer of the board opens the `unit` screen in the same tab: the header and
// the line "Main session" stay, and the timeline of the unit with its facts
// take the place of the strip, the board and the rail. The button "Cases,
// time and digest" of the rail opens the `digest` screen the same way
// (DCB-WU-003): the digest, the cases and the time of each unit take their
// place. The tab fills the height of its panel, so the board, the timeline and
// the digest scroll inside their own panels.
//
// The decision item of the strip and each open decision of the rail open the
// `decisions` screen on the card of that decision (DCB-WU-010): the cards and
// the talk take the place of the strip, the board and the rail. The rail has
// the talk with the agent too. The tab keeps each control that a card or a
// talk sent (V3SentControlsProvider), so a refusal of the kernel still shows
// after the screen changes and the card or the talk mounts again.
//
// `initialView` opens the tab on the `unit`, the `digest` or the `decisions`
// screen, as the fixture of that screen asks (DCB-WU-028). `countOn` false
// keeps the clock of the line "Main session" and the strip at the `now` of
// the view, as a screen fixture needs (see useViewClock).
//
// A record in the phase `awaiting_confirmation` shows the plan confirmation
// (DCB-WU-009) in place of the strip, the board and the rail: the plan fills
// the tab, with the confirmation beside it. The record that the kernel writes
// once it applies the confirmation is in another phase, so the tab shows the
// board again.

/** A screen of the tab that takes the place of the board. */
export type V3TabView =
  | { name: "unit"; unit: string }
  | { name: "digest" }
  | { name: "decisions"; decision: string | null };

export default function V3DeliveryTab({
  view,
  projectId,
  benchId,
  initialView = null,
  countOn = true,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  initialView?: V3TabView | null;
  countOn?: boolean;
}) {
  const [opened, setOpened] = useState<V3TabView | null>(initialView);
  const back = () => setOpened(null);
  const confirming = view.record.phase === "awaiting_confirmation";
  return (
    <V3SentControlsProvider>
      <div data-testid="v3-delivery-tab" className="flex h-full min-h-0 flex-col gap-4">
        <V3Header record={view.record} />
        <SessionLine view={view} countOn={countOn} />
        {opened === null && confirming && (
          <PlanConfirmation view={view} projectId={projectId} benchId={benchId} />
        )}
        {opened === null && !confirming && (
          <>
            <NeedsYouStrip
              view={view}
              countOn={countOn}
              onOpenDecision={(decision) => setOpened({ name: "decisions", decision })}
            />
            <div className="flex min-h-0 flex-1 flex-col items-start gap-4 lg:flex-row">
              <StackBoard
                record={view.record}
                now={view.now}
                onSelect={(unit) => setOpened({ name: "unit", unit })}
              />
              <V3Rail
                record={view.record}
                now={view.now}
                onOpenDigest={() => setOpened({ name: "digest" })}
                onOpenDecision={(decision) => setOpened({ name: "decisions", decision })}
                talk={{ controls: view.controls, projectId, benchId }}
              />
            </div>
          </>
        )}
        {opened?.name === "unit" && (
          <UnitView
            view={view}
            projectId={projectId}
            benchId={benchId}
            unit={opened.unit}
            onBack={back}
          />
        )}
        {opened?.name === "decisions" && (
          <V3DecisionsView
            key={opened.decision ?? ""}
            view={view}
            projectId={projectId}
            benchId={benchId}
            decision={opened.decision}
            onBack={back}
          />
        )}
        {opened?.name === "digest" && (
          <V3Digest
            view={view}
            projectId={projectId}
            benchId={benchId}
            onBack={back}
            onOpenUnit={(unit) => setOpened({ name: "unit", unit })}
          />
        )}
      </div>
    </V3SentControlsProvider>
  );
}
