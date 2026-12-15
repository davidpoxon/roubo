import type { ComponentProps } from "react";
import type { Bench } from "@roubo/shared";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import type { DeliveryViewError } from "@roubo/shared/delivery-v3/view";
import { deliveryReaderOf, useDeliveryView, useHasQueryClient } from "../../hooks/useDeliveryView";
import Callout from "../ui/Callout";
import DeliveryStartup from "../delivery/DeliveryStartup";
import DeliveryTabPanel from "../delivery/DeliveryTabPanel";
import V3DeliveryTab from "./V3DeliveryTab";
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

type DeliveryTabSwitchProps = ComponentProps<typeof DeliveryTabPanel>;

export default function DeliveryTabSwitch(props: DeliveryTabSwitchProps) {
  if (!useHasQueryClient()) return <DeliveryTabPanel {...props} />;
  return <DeliveryTabByView {...props} />;
}

/** The record file of the bench, relative to its workspace. */
function recordFileOf(bench: Pick<Bench, "focusedSpecPath">): string | undefined {
  const slug = bench.focusedSpecPath?.split("/").filter(Boolean).pop();
  return slug === undefined ? undefined : `.specifications/${slug}/${DELIVERY_RECORD_FILE}`;
}

function DeliveryTabByView(props: DeliveryTabSwitchProps) {
  const { bench } = props;
  const view = useDeliveryView(bench.projectId, bench.id);
  const reader = deliveryReaderOf(view);
  const data = view.data;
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
      return <NoDelivery bench={bench} onOpenTerminal={props.onOpenTerminal} />;
    case "unknown":
      return data?.contract === "unknown" ? (
        <VersionMessage
          found={data.found}
          supported={data.supported}
          recordPath={recordFileOf(bench)}
        />
      ) : null;
    case "invalid":
      return data?.contract === "invalid" ? (
        <RecordReadError error={data.error} recordPath={recordFileOf(bench)} />
      ) : null;
    case "v3":
      return data?.contract === "v3" ? (
        <V3DeliveryTab view={data} projectId={bench.projectId} benchId={bench.id} />
      ) : null;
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
