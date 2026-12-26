import type { ComponentProps } from "react";
import type { Bench } from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import type { DeliveryV3Plan } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView, DeliveryViewError } from "@roubo/shared/delivery-v3/view";
import { deliveryReaderOf, useDeliveryView, useHasQueryClient } from "../../hooks/useDeliveryView";
import Callout from "../ui/Callout";
import DeliveryStartup from "../delivery/DeliveryStartup";
import DeliveryTabPanel from "../delivery/DeliveryTabPanel";
import V3DeliveryTab, { type V3TabView } from "./V3DeliveryTab";
import VersionMessage from "./VersionMessage";

// The Delivery tab switch (DCB-FR-001, DCB-FR-002). It reads the view of the
// bench's delivery and shows the tab of its reader:
//
//   old      the old Delivery tab, with each view and control of today. A view
//            that cannot be read shows it too: the old tab reads its own data
//            and names its own errors.
//   v3       the v3 Delivery tab
//   none     the set-up of today, under "No delivery on this bench"
//   unknown  the version message, with no delivery data and no control
//   invalid  the read error of the record
//
// The view is read again on each frame of the record and on an interval, so a
// later delivery of another contract changes the tab with no reload. Without
// a query client the view cannot be read, and the old tab shows.
//
// While another tab of the bench is selected (`isShown` false), only the v3 tab
// stays mounted, so an answer to a control that comes meanwhile is there on the
// return (#2110). The other ones leave the page: the old tab reads its digest
// and takes the focus of a link each time that it opens.

type DeliveryTabSwitchProps = ComponentProps<typeof DeliveryTabPanel> & {
  /** Whether the Delivery tab is the selected tab of the bench. */
  isShown?: boolean;
};

export default function DeliveryTabSwitch({ isShown = true, ...props }: DeliveryTabSwitchProps) {
  if (!useHasQueryClient()) return isShown ? <DeliveryTabPanel {...props} /> : null;
  return <DeliveryTabByView {...props} isShown={isShown} />;
}

/** The record file of the bench, relative to its workspace. */
function recordFileOf(bench: Pick<Bench, "focusedSpecPath">): string | undefined {
  const slug = bench.focusedSpecPath?.split("/").filter(Boolean).pop();
  return slug === undefined ? undefined : `.specifications/${slug}/${DELIVERY_RECORD_FILE}`;
}

function DeliveryTabByView({ isShown, ...props }: DeliveryTabSwitchProps & { isShown: boolean }) {
  const { bench } = props;
  const view = useDeliveryView(bench.projectId, bench.id);
  const reader = deliveryReaderOf(view);
  const data = view.data;
  if (!isShown && reader !== "v3") return null;
  switch (reader) {
    case "pending":
      return (
        <p role="status" className="text-13 text-text-secondary">
          Reading the delivery record...
        </p>
      );
    case "old":
      return <DeliveryTabPanel {...props} />;
    case "none":
    case "unknown":
    case "invalid":
    case "v3":
      return data === undefined ? null : (
        <DeliveryViewTab
          view={data}
          bench={bench}
          isShown={isShown}
          onOpenTerminal={props.onOpenTerminal}
        />
      );
  }
}

/**
 * The tab of a view that the bench has read: the set-up, the version message,
 * the read error or the v3 tab. A view of the old contract shows nothing here:
 * the old tab reads its own data (see DeliveryTabByView). The fixture bench
 * draws its screens with it too (see ScreenFixtureBench), and `initialView`
 * opens its v3 tab on the `unit`, the `digest`, the `decisions` or the `steer`
 * screen.
 * `countOn` false keeps the clock of the v3 tab at the `now` of the view, so
 * the ages of a fixture do not change.
 */
export function DeliveryViewTab({
  view,
  bench,
  onOpenTerminal,
  initialView,
  shownPlan,
  countOn = true,
  isShown = true,
}: {
  view: DeliveryView;
  bench: Bench;
  onOpenTerminal?: (() => void) | undefined;
  initialView?: V3TabView | null;
  // The plan that a screen fixture showed before the plan of its record.
  shownPlan?: DeliveryV3Plan | undefined;
  countOn?: boolean;
  isShown?: boolean;
}) {
  switch (view.contract) {
    case "old":
      return null;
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
          countOn={countOn}
          isShown={isShown}
          agentPluginId={bench.deliveryAgentPluginId}
          agentParams={bench.deliveryAgentParams}
          onOpenTerminal={onOpenTerminal}
        />
      );
  }
}

// A bench with no record file (the `no-delivery` screen): the set-up of today,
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
