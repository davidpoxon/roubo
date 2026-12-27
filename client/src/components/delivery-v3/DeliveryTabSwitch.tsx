import { useState, type ComponentProps } from "react";
import type { Bench } from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { classifyLifecycleState } from "@roubo/shared/delivery-selectors";
import type { DeliveryV3Plan } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView, DeliveryViewError } from "@roubo/shared/delivery-v3/view";
import { deliveryReaderOf, useDeliveryView, useHasQueryClient } from "../../hooks/useDeliveryView";
import { useDelivery } from "../../hooks/useDelivery";
import { deliveryReadErrorOf } from "../../lib/api";
import Callout from "../ui/Callout";
import DeliveryStartup from "../delivery/DeliveryStartup";
import { useDeliveryStartup } from "../delivery/delivery-startup";
import DeliveryTabPanel from "../delivery/DeliveryTabPanel";
import { DeliveryReadOnlyContext } from "../delivery/delivery-read-only";
import OldRecordNote from "./OldRecordNote";
import V3DeliveryTab, { type V3TabView } from "./V3DeliveryTab";
import VersionMessage from "./VersionMessage";

// The Delivery tab switch (DCB-FR-001, DCB-FR-002). It reads the view of the
// bench's delivery and shows the tab of its reader:
//
//   old      the record of the old kernel, read-only (see OldRecordDelivery):
//            its badges, the note while it is not complete, and the views of
//            the old Delivery tab with no control. A view that cannot be read
//            shows those views only, with no badge and no note: the old tab
//            reads its own data and names its own errors.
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
      // A view that no read returned does not say which contract the record
      // has, so it claims no old kernel: the read-only tab shows its own errors.
      return data === undefined ? (
        <ReadOnlyDeliveryTab {...props} />
      ) : (
        <OldRecordDelivery {...props} />
      );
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

const BADGE_CLASS =
  "rounded-chip bg-bg-hover px-1.5 py-0.5 font-mono text-11 font-medium text-text-secondary";

function ReadOnlyDeliveryTab(props: ComponentProps<typeof DeliveryTabPanel>) {
  return (
    <DeliveryReadOnlyContext.Provider value={true}>
      <DeliveryTabPanel {...props} />
    </DeliveryReadOnlyContext.Provider>
  );
}

/**
 * How long after its create a bench counts as new. The delivery session's id is
 * not kept over a restart, so an older bench with no session is one of the old
 * kernel and not one whose session is still to start.
 */
export const NEW_BENCH_MS = 10 * 60_000;

const START_UP_PHASES: ReadonlySet<string> = new Set([
  "starting",
  "planning",
  "awaiting-operator",
  "launch-failed",
]);

// Whether the bench's own delivery session is starting or running.
function useNewSessionStartUp(bench: Bench): boolean {
  const startup = useDeliveryStartup(bench);
  const [openedAt] = useState(() => Date.now());
  if (bench.deliveryBindMode !== "launch") return false;
  if (bench.status === "preparing" || startup?.session?.status === "live") return true;
  const isNew = openedAt - Date.parse(bench.createdAt) < NEW_BENCH_MS;
  return isNew && startup !== undefined && START_UP_PHASES.has(startup.phase);
}

// A record of the old kernel (DCP-TC-091, the `old-record` screen): a header
// with its badges, the note while the record is not complete, and the record
// in the views of the old Delivery tab, which show no control. A record that
// cannot be read is not known to be complete, so it shows the note too.
//
// A new bench of a spec whose committed record is of the old contract shows
// that record until its own session writes one. While that start-up goes on,
// or after its launch failed, the start-up shows in place of the note, so the
// note does not send the operator to set up a second delivery.
function OldRecordDelivery(props: ComponentProps<typeof DeliveryTabPanel>) {
  const { bench } = props;
  const delivery = useDelivery(bench.projectId, bench.id);
  const readError = delivery.isError ? deliveryReadErrorOf(delivery.error) : undefined;
  const incomplete = delivery.isSuccess
    ? classifyLifecycleState(delivery.data.lifecycle.state) !== "complete"
    : readError !== undefined && readError.code !== "DELIVERY_RECORD_MISSING";
  const slug = bench.focusedSpecPath?.split("/").filter(Boolean).pop();
  const starting = useNewSessionStartUp(bench);

  return (
    <div data-testid="old-record" className="flex h-full min-h-0 flex-col gap-4">
      <header
        data-region="header"
        data-testid="old-record-header"
        className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1"
      >
        <h2 className="min-w-0 break-all font-mono text-16 font-medium text-text-primary">
          {slug ?? "no spec"}
        </h2>
        {incomplete && <span className={BADGE_CLASS}>old kernel</span>}
        <span className={BADGE_CLASS}>read-only</span>
      </header>
      {starting ? (
        <div data-region="notice" className="shrink-0">
          {/* The launch route refuses a bench that holds a record. */}
          <DeliveryStartup bench={bench} onOpenTerminal={props.onOpenTerminal} canLaunch={false} />
        </div>
      ) : (
        incomplete && <OldRecordNote bench={bench} />
      )}
      <div data-region="record" className="flex min-h-0 flex-1 flex-col">
        <ReadOnlyDeliveryTab {...props} />
      </div>
    </div>
  );
}

/**
 * The tab of a view that the bench has read: the record of the old kernel, the
 * set-up, the version message, the read error or the v3 tab. The fixture bench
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
      return <OldRecordDelivery bench={bench} onOpenTerminal={onOpenTerminal} />;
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
