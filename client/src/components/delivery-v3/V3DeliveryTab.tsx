import { useState } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import NeedsYouStrip from "./NeedsYouStrip";
import SessionLine from "./SessionLine";
import StackBoard from "./StackBoard";
import UnitView from "./UnitView";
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
// take the place of the strip, the board and the rail. The tab fills the
// height of its panel, so the board and the timeline scroll inside their own
// panels.
//
// `initialUnit` opens the tab on the `unit` screen of that unit, as the
// fixture of the `unit` screen asks (DCB-WU-028). `countOn` false keeps the
// clock of the line "Main session" and the strip at the `now` of the view,
// as a screen fixture needs (see useViewClock).

export default function V3DeliveryTab({
  view,
  projectId,
  benchId,
  initialUnit = null,
  countOn = true,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  initialUnit?: string | null;
  countOn?: boolean;
}) {
  const [unit, setUnit] = useState<string | null>(initialUnit);
  return (
    <div data-testid="v3-delivery-tab" className="flex h-full min-h-0 flex-col gap-4">
      <V3Header record={view.record} />
      <SessionLine view={view} countOn={countOn} />
      {unit === null ? (
        <>
          <NeedsYouStrip view={view} countOn={countOn} />
          <div className="flex min-h-0 flex-1 flex-col items-start gap-4 lg:flex-row">
            <StackBoard record={view.record} now={view.now} onSelect={setUnit} />
            <V3Rail record={view.record} />
          </div>
        </>
      ) : (
        <UnitView
          view={view}
          projectId={projectId}
          benchId={benchId}
          unit={unit}
          onBack={() => setUnit(null)}
        />
      )}
    </div>
  );
}
