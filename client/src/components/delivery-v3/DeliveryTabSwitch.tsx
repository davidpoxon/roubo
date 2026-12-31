import type { Bench } from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3Plan } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView, DeliveryViewError } from "@roubo/shared/delivery-v3/view";
import { deliveryReaderOf, useDeliveryView } from "../../hooks/useDeliveryView";
import Callout from "../ui/Callout";
import DeliveryStartup from "../delivery/DeliveryStartup";
import V3DeliveryTab, { type V3TabView } from "./V3DeliveryTab";
import VersionMessage from "./VersionMessage";

// The Delivery tab switch (DCB-FR-001, DCB-FR-002). It reads the view of the
// bench's delivery and shows the tab of its reader:
//
//   v3       the v3 Delivery tab
//   none     the set-up of today, under "No delivery on this bench"
//   unknown  the version message, with no delivery data and no control
//   invalid  the read error of the record
//   unread   the error of the read, while no read returned the view
//
// The view is read again on each frame of the record and on an interval, so a
// later delivery of another contract changes the tab with no reload.
//
// While another tab of the bench is selected (`isShown` false), only the v3 tab
// stays mounted, so an answer to a control that comes meanwhile is there on the
// return (#2110). The other ones leave the page.

/** The record file of the bench, relative to its workspace. */
function recordFileOf(bench: Pick<Bench, "focusedSpecPath">): string | undefined {
  const slug = bench.focusedSpecPath?.split("/").filter(Boolean).pop();
  return slug === undefined ? undefined : `.specifications/${slug}/${DELIVERY_RECORD_FILE}`;
}

export default function DeliveryTabSwitch({
  bench,
  isShown = true,
  onOpenTerminal,
}: {
  bench: Bench;
  /** Whether the Delivery tab is the selected tab of the bench. */
  isShown?: boolean;
  onOpenTerminal?: (() => void) | undefined;
}) {
  const view = useDeliveryView(bench.projectId, bench.id);
  const reader = deliveryReaderOf(view);
  if (!isShown && reader !== "v3") return null;
  if (view.data !== undefined) {
    return (
      <DeliveryViewTab
        view={view.data}
        bench={bench}
        isShown={isShown}
        onOpenTerminal={onOpenTerminal}
      />
    );
  }
  if (reader === "pending") {
    return (
      <p role="status" className="text-13 text-text-secondary">
        Reading the delivery record...
      </p>
    );
  }
  return (
    <Callout role="alert" title="The delivery could not be read" data-testid="delivery-view-unread">
      {view.error?.message}
    </Callout>
  );
}

/**
 * The tab of a view that the bench has read: the set-up, the version message,
 * the read error or the v3 tab. The fixture bench draws its screens with it too
 * (see ScreenFixtureBench), and `initialView` opens its v3 tab on the `unit`,
 * the `digest`, the `decisions` or the `steer` screen.
 * `countOn` false keeps the clock of the v3 tab at the `now` of the view, so
 * the ages of a fixture do not change.
 */
export function DeliveryViewTab({
  view,
  bench,
  onOpenTerminal,
  initialView,
  shownPlan,
  shownActivity,
  countOn = true,
  isShown = true,
}: {
  view: DeliveryView;
  bench: Bench;
  onOpenTerminal?: (() => void) | undefined;
  initialView?: V3TabView | null;
  // The plan that a screen fixture showed before the plan of its record.
  shownPlan?: DeliveryV3Plan | undefined;
  // What the agents of a screen fixture do right now.
  shownActivity?: DeliveryV3Activity | null | undefined;
  countOn?: boolean;
  isShown?: boolean;
}) {
  switch (view.contract) {
    case "none":
      return <NoDelivery bench={bench} onOpenTerminal={onOpenTerminal} />;
    case "unknown":
      return (
        <VersionMessage
          found={view.found}
          supported={view.supported}
          recordPath={recordFileOf(bench)}
        />
      );
    case "invalid":
      return <RecordReadError error={view.error} recordPath={recordFileOf(bench)} />;
    case "v3":
      return (
        // A view of another bench or another delivery opens on the board: the
        // screen open on the tab belongs to the bench and the delivery.
        <V3DeliveryTab
          key={`${bench.projectId}/${String(bench.id)}/${view.record.delivery_id}`}
          view={view}
          projectId={bench.projectId}
          benchId={bench.id}
          initialView={initialView}
          shownPlan={shownPlan}
          shownActivity={shownActivity}
          countOn={countOn}
          isShown={isShown}
          agentPluginId={bench.deliveryAgentPluginId}
          agentParams={bench.deliveryAgentParams}
          onOpenTerminal={onOpenTerminal}
        />
      );
  }
}

// A bench with no delivery (the `no-delivery` screen): the set-up of today,
// with the start-up of the delivery session and its controls. It is a wait,
// not a fault, so it shows no error.
function NoDelivery({
  bench,
  onOpenTerminal,
}: {
  bench: Bench;
  onOpenTerminal?: (() => void) | undefined;
}) {
  return (
    <section
      data-region="empty"
      data-testid="delivery-none"
      aria-labelledby="delivery-none-title"
      className="flex max-w-2xl flex-col gap-3 pt-6"
    >
      <h2 id="delivery-none-title" className="text-16 font-semibold text-text-primary">
        No delivery on this bench
      </h2>
      <DeliveryStartup bench={bench} onOpenTerminal={onOpenTerminal} />
    </section>
  );
}

// A record that cannot be read: a record with no readable version, or a v3
// record that stayed unreadable past the grace time. The fix is in the file.
function RecordReadError({
  error,
  recordPath,
}: {
  error: DeliveryViewError;
  recordPath: string | undefined;
}) {
  return (
    <Callout
      role="alert"
      title="The delivery record cannot be read"
      data-testid="delivery-view-read-error"
    >
      <p>{error.error}</p>
      <p>
        Fix the record
        {recordPath !== undefined && (
          <>
            {" "}
            <span className="break-all font-mono">{recordPath}</span>
          </>
        )}{" "}
        in the bench workspace. The tab reads it again on its own.
      </p>
    </Callout>
  );
}
