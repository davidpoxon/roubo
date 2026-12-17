import type { DeliveryV3EventKind } from "@roubo/shared/delivery-v3/contract";
import {
  V3_DIGEST_KINDS,
  type V3DigestEntry,
  type V3DigestKind,
} from "@roubo/shared/delivery-v3/digest";
import {
  durationText,
  selectUnitTimes,
  usdText,
} from "@roubo/shared/delivery-v3/selectors/cost-time";
import { keyText } from "@roubo/shared/delivery-v3/selectors/owed";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Digest } from "../../hooks/useV3Digest";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import TimeSplit from "./TimeSplit";
import V3CasesView from "./V3CasesView";

// The `digest` screen of the v3 Delivery tab (DCB-WU-003): the cases, the time
// and the digest, in the place of the strip, the board and the rail. The
// header and the line "Main session" stay above it. One region holds:
//
//   since your last visit  the digest of the v3 event log
//                          (GET .../v3/digest), grouped by the delivery, the
//                          units, the decisions, the gates and the drift.
//                          "Mark seen" marks the delivery seen
//                          (POST .../v3/digest/seen).
//   time split             the time of the units by part, with the total
//                          (see TimeSplit)
//   cases                  each case of the test plan of the workspace with
//                          its result (see V3CasesView)
//   time of each unit      the time and the cost of each unit of the plan,
//                          from `phase_times` and `cost_usd`. Each row opens
//                          the `unit` screen of its unit.
//
// A long title wraps inside its row, so no text is cut, and the controls of
// each row stay inside the row beside it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const PANEL = "flex min-w-0 flex-col gap-2 rounded-control border border-border bg-bg-base p-3";

const GROUP_LABELS: Record<V3DigestKind, string> = {
  delivery: "Delivery",
  unit: "Units",
  decision: "Decisions",
  gate: "Gates",
  drift: "Drift",
};

export default function V3Digest({
  view,
  projectId,
  benchId,
  onBack,
  onOpenUnit,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  onBack: () => void;
  onOpenUnit: (unit: string) => void;
}) {
  return (
    <section
      data-region="digest"
      aria-labelledby="v3-digest-screen-title"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto rounded-control border border-border bg-bg-surface p-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button onPress={onBack}>Back to the stacks</Button>
        <h3 id="v3-digest-screen-title" className={EYEBROW}>
          Cases, time and digest
        </h3>
      </div>
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <SinceLastVisit
            view={view}
            projectId={projectId}
            benchId={benchId}
            onOpenUnit={onOpenUnit}
          />
          <TimeSplit record={view.record} className={PANEL} />
          <div className={PANEL}>
            <V3CasesView projectId={projectId} benchId={benchId} />
          </div>
        </div>
        <UnitTimes view={view} onOpenUnit={onOpenUnit} />
      </div>
    </section>
  );
}

function SinceLastVisit({
  view,
  projectId,
  benchId,
  onOpenUnit,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  onOpenUnit: (unit: string) => void;
}) {
  const { digest, seen, markDigestSeen } = useV3Digest(projectId, benchId);
  const entries = digest.data?.entries ?? [];
  const groups = V3_DIGEST_KINDS.map((kind) => ({
    kind,
    entries: entries.filter((entry) => entry.kind === kind),
  })).filter((group) => group.entries.length > 0);

  return (
    <section data-testid="v3-digest" aria-labelledby="v3-digest-title" className={PANEL}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h3 id="v3-digest-title" className={EYEBROW}>
          Since your last visit
        </h3>
        {(entries.length > 0 || digest.data?.complete === false) && (
          <Button onPress={markDigestSeen} isDisabled={seen.isPending}>
            Mark seen
          </Button>
        )}
      </div>
      {digest.isPending && (
        <p role="status" className="text-13 text-text-secondary">
          Reading the digest...
        </p>
      )}
      {digest.isError && (
        <p data-testid="v3-digest-unread" className="text-13 text-text-secondary">
          The digest cannot be read now. It is read again when this screen opens.
        </p>
      )}
      {digest.data?.complete === false && (
        <p data-testid="v3-digest-incomplete" className="text-12 text-text-secondary">
          Some events since your last visit are no longer in the event log of this bench, so the
          digest cannot list each change. It lists what waits for you in the delivery record.
        </p>
      )}
      {digest.data?.complete === true && entries.length === 0 && (
        <p data-testid="v3-digest-empty" className="text-13 text-text-secondary">
          {digest.data.lastViewedSeq === null
            ? "This is your first visit to this delivery, so nothing is listed."
            : "Nothing changed since your last visit."}
        </p>
      )}
      {groups.map((group) => (
        <div
          key={group.kind}
          data-testid={`v3-digest-${group.kind}`}
          className="flex flex-col gap-1"
        >
          <h4 className="font-mono text-11 font-medium text-text-secondary">
            {GROUP_LABELS[group.kind]}
          </h4>
          <ul className="flex flex-col gap-1">
            {group.entries.map((entry) => (
              <DigestEntry
                key={`${entry.kind}-${entry.id}`}
                entry={entry}
                unitOf={(decision) =>
                  view.record.decisions.find((d) => d.id === decision)?.unit ?? null
                }
                onOpenUnit={onOpenUnit}
              />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function eventsText(events: readonly DeliveryV3EventKind[]): string {
  return events.map((kind) => keyText(kind.replace(".", " "))).join(", ");
}

function DigestEntry({
  entry,
  unitOf,
  onOpenUnit,
}: {
  entry: V3DigestEntry;
  unitOf: (decision: string) => string | null;
  onOpenUnit: (unit: string) => void;
}) {
  // A unit and a gate open their unit; a decision opens the unit it is about.
  const unit =
    entry.kind === "unit" || entry.kind === "gate"
      ? entry.id
      : entry.kind === "decision"
        ? unitOf(entry.id)
        : null;
  return (
    <li
      data-testid={`v3-digest-entry-${entry.kind}-${entry.id}`}
      className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-13"
    >
      {unit === null ? (
        <span className="font-mono text-12 text-text-body">
          {entry.kind === "delivery" ? "delivery" : entry.id}
        </span>
      ) : (
        <button
          type="button"
          onClick={() => onOpenUnit(unit)}
          aria-label={`Open unit ${unit}`}
          className={`font-mono text-12 text-accent-text underline ${focusRing}`}
        >
          {entry.id}
        </button>
      )}
      <span className="min-w-0 break-words text-text-body">{entry.label}</span>
      <span className="font-mono text-11 text-text-secondary">
        {entry.status === null ? "" : `${keyText(entry.status)} · `}
        {eventsText(entry.events)}
      </span>
    </li>
  );
}

function UnitTimes({
  view,
  onOpenUnit,
}: {
  view: DeliveryV3View;
  onOpenUnit: (unit: string) => void;
}) {
  const rows = selectUnitTimes(view.record);
  return (
    <section data-testid="v3-unit-times" aria-labelledby="v3-unit-times-title" className={PANEL}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
        <h3 id="v3-unit-times-title" className={EYEBROW}>
          Time of each unit
        </h3>
        <span className="text-12 text-text-secondary">
          {rows.length} {rows.length === 1 ? "unit" : "units"}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="text-13 text-text-secondary">The plan has no unit.</p>
      ) : (
        <ul aria-label="Units" className="flex flex-col divide-y divide-border">
          {rows.map((row) => (
            <li
              key={row.unit}
              data-testid={`v3-unit-time-${row.unit}`}
              className="flex min-w-0 items-center gap-3 py-1.5 text-12"
            >
              <span className="w-16 shrink-0 font-mono text-11 font-medium text-text-body">
                {row.unit}
              </span>
              <span
                data-testid="v3-unit-time-title"
                className="min-w-0 flex-1 break-words text-text-primary"
              >
                {row.title ?? row.unit}
              </span>
              <span className="shrink-0 text-text-secondary">
                {row.status === null ? "not started" : row.status}
              </span>
              <span className="w-20 shrink-0 text-right font-mono text-text-body">
                {durationText(row.totalMinutes)}
              </span>
              <span className="w-20 shrink-0 text-right font-mono text-text-body">
                {usdText(row.costUsd, { cents: true })}
              </span>
              <Button
                className="shrink-0"
                onPress={() => onOpenUnit(row.unit)}
                aria-label={`Open unit ${row.unit}`}
              >
                Open
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
