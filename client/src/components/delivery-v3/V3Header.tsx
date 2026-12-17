import type { ReactNode, Ref } from "react";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { repairsText } from "@roubo/shared/delivery-v3/selectors/ledger";
import { selectV3Header } from "@roubo/shared/delivery-v3/view";
import Button from "../ui/Button";
import StatusIndicator from "../ui/StatusIndicator";

// The header of the v3 Delivery tab (DCB-FR-007): the spec slug, the phase of
// the delivery with its status indicator, the open layers with a meter of the
// open cap and the count of the ready ones (`4 of 5 open · 2 ready`), and the
// mode. Each fact comes from the record.
//
// With one repair of the ledger or more, the header counts them: `2 repairs
// accepted` (DCB-WU-030, see selectors/ledger.ts). A delivery with none shows
// no count.
//
// `children` is the bar of the controls of the delivery (DCB-WU-012, see
// LifecycleBar), on its own row under the facts, inside the header.
//
// The link "Dependencies" opens the dependency map (DCB-WU-020, see
// DependencyMap). The tab passes `mapLinkRef`, so the focus goes back to the
// link once the map closes.

export default function V3Header({
  record,
  onOpenMap,
  mapLinkRef,
  children,
}: {
  record: DeliveryV3Record;
  // Opens the dependency map, or undefined for a header with no link to it.
  onOpenMap?: (() => void) | undefined;
  mapLinkRef?: Ref<HTMLButtonElement> | undefined;
  children?: ReactNode;
}) {
  const header = selectV3Header(record);
  const repairs = repairsText(record);
  return (
    <header
      data-region="header"
      data-testid="v3-header"
      data-phase={header.phase}
      data-mode={header.mode}
      className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2"
    >
      <h2 className="min-w-0 break-all font-mono text-16 font-medium text-text-primary">
        {header.slug}
      </h2>
      <StatusIndicator tone={header.tone} label={header.phaseLabel} data-testid="v3-header-phase" />
      <span className="flex items-center gap-2 text-12 text-text-body">
        {header.openCap > 0 && <OpenMeter count={header.openCount} cap={header.openCap} />}
        <span data-testid="v3-header-open">{header.openText}</span>
      </span>
      <span data-testid="v3-header-mode" className="text-12 text-text-secondary">
        {header.mode} mode
      </span>
      {repairs !== null && (
        <span data-testid="v3-header-repairs" className="text-12 text-text-secondary">
          {repairs}
        </span>
      )}
      {onOpenMap !== undefined && (
        <Button ref={mapLinkRef} onPress={onOpenMap} data-testid="v3-open-map" className="ml-auto">
          Dependencies
        </Button>
      )}
      {children}
    </header>
  );
}

// One segment per place of the open cap, filled for each open layer.
function OpenMeter({ count, cap }: { count: number; cap: number }) {
  return (
    <span aria-hidden="true" data-testid="v3-header-meter" className="flex gap-0.5">
      {Array.from({ length: cap }, (_, index) => (
        <span
          key={index}
          data-filled={index < count}
          className={`block h-2 w-3 rounded-sm ${index < count ? "bg-accent" : "bg-bg-hover"}`}
        />
      ))}
    </span>
  );
}
