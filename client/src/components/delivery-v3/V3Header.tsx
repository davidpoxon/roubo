import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { adjustmentCounts } from "@roubo/shared/delivery-v3/selectors/adjustments";
import { repairsText } from "@roubo/shared/delivery-v3/selectors/ledger";
import { hostStopped } from "@roubo/shared/delivery-v3/selectors/session-line";
import { selectV3Header } from "@roubo/shared/delivery-v3/view";
import { useViewClock } from "../../hooks/useViewClock";
import Button from "../ui/Button";
import StatusIndicator from "../ui/StatusIndicator";

// The header of the v3 Delivery tab (DCB-FR-007), one line: the spec slug, the
// phase of the delivery with its status indicator, the open layers with a
// meter of the open cap and the count of the ready ones (`4 of 5 open · 2
// ready`), the mode, and at the right the links to the other views of the
// tab. Each fact comes from the record.
//
// A host that stopped (see hostStopped) shows as `host stopped` in place of
// the phase, with the error dot: the record keeps the phase of the last
// write, and no host moves it (DCB-FR-056). `now` is the time of the view,
// which the header counts on each second as the line "Main session" does, so
// the two name the stop at the same time.
//
// A delivery that waits for the confirmation of its plan has no open layer
// yet, and a complete one has none left, so neither shows the count.
//
// With one repair of the ledger or more, the header counts them: `2 repairs
// accepted` (DCB-WU-030, see selectors/ledger.ts). A delivery with none shows
// no count.
//
// The links. "Dependencies" opens the dependency map (DCB-WU-020, see
// DependencyMap), "Cases, time and digest" the digest (DCB-WU-003, see
// V3Digest), "Adjustments", with the count of the open ones and of the findings
// that wait for a review, the adjustments (DCB-WU-036, see AdjustmentsView), and "Steer and control" the steering with
// the controls of the delivery (DCB-WU-012, see SteerView). The tab gives a
// handler only for a view that the phase and the contract of the record have.
// `current` marks the link of the view that is open. The tab finds the marked
// link by its `aria-current`, and gives the focus back to it once the view
// closes.

export type V3HeaderLink = "map" | "digest" | "adjustments" | "steer";

export default function V3Header({
  record,
  now,
  current = null,
  countOn = true,
  onOpenMap,
  onOpenDigest,
  onOpenAdjustments,
  onOpenSteer,
}: {
  record: DeliveryV3Record;
  // The time of the view, for the stop of the host; with none, the header
  // shows the phase.
  now?: string | undefined;
  // False keeps the time of the view (a screen fixture).
  countOn?: boolean;
  // The view that is open, or null for the board.
  current?: V3HeaderLink | null;
  // Opens the dependency map, or undefined for a header with no link to it.
  onOpenMap?: (() => void) | undefined;
  onOpenDigest?: (() => void) | undefined;
  onOpenAdjustments?: (() => void) | undefined;
  onOpenSteer?: (() => void) | undefined;
}) {
  const header = selectV3Header(record);
  const repairs = repairsText(record);
  const adjustments = adjustmentCounts(record);
  const counted = useViewClock(now ?? "", countOn);
  const stopped = now !== undefined && hostStopped(record, counted);
  const counts = record.phase !== "awaiting_confirmation" && record.phase !== "complete";
  const links = [onOpenMap, onOpenDigest, onOpenAdjustments, onOpenSteer].some(
    (open) => open !== undefined,
  );
  return (
    <header
      data-region="header"
      data-testid="v3-header"
      data-phase={header.phase}
      data-mode={header.mode}
      data-host-stopped={stopped}
      className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1"
    >
      <h2 className="min-w-0 break-all font-mono text-16 font-medium text-text-primary">
        {header.slug}
      </h2>
      <StatusIndicator
        tone={stopped ? "error" : header.phase === "complete" ? "active" : header.tone}
        label={stopped ? "host stopped" : header.phaseLabel}
        pulse={false}
        data-testid="v3-header-phase"
      />
      {counts && (
        <span className="flex items-center gap-2 text-12 text-text-body">
          {header.openCap > 0 && <OpenMeter count={header.openCount} cap={header.openCap} />}
          <span data-testid="v3-header-open">{header.openText}</span>
        </span>
      )}
      <span data-testid="v3-header-mode" className="text-12 text-text-secondary">
        {header.mode} mode
      </span>
      {repairs !== null && (
        <span
          data-testid="v3-header-repairs"
          className="rounded-sm bg-bg-hover px-1.5 py-px text-11 text-text-body"
        >
          {repairs}
        </span>
      )}
      {links && (
        <nav
          aria-label="Views of the delivery"
          className="ml-auto flex flex-wrap items-center gap-2"
        >
          {onOpenMap !== undefined && (
            <Button
              size="sm"
              onPress={onOpenMap}
              aria-current={current === "map" ? "page" : undefined}
              data-testid="v3-open-map"
              className={current === "map" ? CURRENT : undefined}
            >
              Dependencies
            </Button>
          )}
          {onOpenDigest !== undefined && (
            <Button
              size="sm"
              onPress={onOpenDigest}
              aria-current={current === "digest" ? "page" : undefined}
              data-testid="v3-open-digest"
              className={current === "digest" ? CURRENT : undefined}
            >
              Cases, time and digest
            </Button>
          )}
          {onOpenAdjustments !== undefined && (
            <Button
              size="sm"
              onPress={onOpenAdjustments}
              aria-current={current === "adjustments" ? "page" : undefined}
              // The name starts with the text of the link (WCAG 2.1 SC 2.5.3).
              aria-label={`Adjustments ${adjustments.total}: ${adjustments.text}`}
              data-testid="v3-open-adjustments"
              className={current === "adjustments" ? CURRENT : undefined}
            >
              Adjustments{" "}
              <span className="rounded-sm bg-accent-muted px-1.5 font-mono text-11 font-medium text-accent-text">
                {adjustments.total}
              </span>
            </Button>
          )}
          {onOpenSteer !== undefined && (
            <Button
              size="sm"
              onPress={onOpenSteer}
              aria-current={current === "steer" ? "page" : undefined}
              data-testid="v3-open-steer"
              className={current === "steer" ? CURRENT : undefined}
            >
              Steer and control
            </Button>
          )}
        </nav>
      )}
    </header>
  );
}

// The link of the open view: the border of a selected control.
const CURRENT = "border-border-control";

// One segment per place of the open cap, filled for each open layer.
function OpenMeter({ count, cap }: { count: number; cap: number }) {
  return (
    <span aria-hidden="true" data-testid="v3-header-meter" className="flex gap-0.5">
      {Array.from({ length: cap }, (_, index) => (
        <span
          key={index}
          data-filled={index < count}
          className={`block h-2 w-3.5 rounded-sm border ${
            index < count ? "border-accent bg-accent" : "border-border-strong bg-bg-hover"
          }`}
        />
      ))}
    </span>
  );
}
