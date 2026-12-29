import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { V3DigestEntry } from "@roubo/shared/delivery-v3/digest";
import { waitsForJudge } from "@roubo/shared/delivery-v3/selectors/decisions";
import { keyText } from "@roubo/shared/delivery-v3/selectors/owed";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Digest } from "../../hooks/useV3Digest";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { STATUS_DOT_CLASSES, type StatusTone } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";
import TimeSplit from "./TimeSplit";
import V3CasesView from "./V3CasesView";

// The `digest` screen of the v3 Delivery tab (DCB-WU-003): the cases, the time
// and the digest, in the place of the strip, the board and the rail. The
// header and the line "Main session" stay above it. Under the control that
// goes back to the board, the region holds three panels in two columns:
//
//   since you left  the digest of the v3 event log (GET .../v3/digest): one
//                   line for each thing that changed, in the order the
//                   delivery, the units, the decisions, the gates, the
//                   drift. "Mark seen" marks the delivery seen
//                   (POST .../v3/digest/seen). Once the digest is empty, the
//                   button leaves the screen and its focus goes to the title
//                   of the panel.
//   time split      the time of the units by part, or from contract 3.2.0 the
//                   time of the run, with the total (see TimeSplit)
//   cases           each case of the test plan of the workspace with its
//                   result (see V3CasesView)
//
// A long title wraps inside its row, so no text is cut.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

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
      aria-label="Cases, time and digest"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto"
    >
      <div>
        <Button size="sm" onPress={onBack}>
          Back to the board
        </Button>
      </div>
      <div className="grid min-w-0 items-start gap-3 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <SinceYouLeft
            record={view.record}
            projectId={projectId}
            benchId={benchId}
            onOpenUnit={onOpenUnit}
          />
          <TimeSplit record={view.record} now={view.now} />
        </div>
        <V3CasesView projectId={projectId} benchId={benchId} />
      </div>
    </section>
  );
}

function SinceYouLeft({
  record,
  projectId,
  benchId,
  onOpenUnit,
}: {
  record: DeliveryV3Record;
  projectId: string;
  benchId: number;
  onOpenUnit: (unit: string) => void;
}) {
  const { digest, seen, markDigestSeen } = useV3Digest(projectId, benchId);
  const entries = digest.data?.entries ?? [];
  // The events above the last view. The digest holds no time of that view.
  const events =
    digest.data === undefined || digest.data.lastViewedSeq === null
      ? null
      : Math.max(0, digest.data.seq - digest.data.lastViewedSeq);
  const canMark = entries.length > 0 || digest.data?.complete === false;
  const title = useRef<HTMLHeadingElement>(null);
  const pressed = useRef(false);
  // Before the tab gives the focus to the panel (see useFocusKeeper).
  useLayoutEffect(() => {
    if (canMark || !pressed.current) return;
    pressed.current = false;
    // Only a focus that left with the button: the operator can be elsewhere now.
    if (document.activeElement === document.body) title.current?.focus();
  }, [canMark]);

  return (
    <section data-testid="v3-digest" aria-labelledby="v3-digest-title" className={RAIL_PANEL}>
      <header className={`${RAIL_PANEL_HEADER} items-center justify-between`}>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h3
            ref={title}
            id="v3-digest-title"
            tabIndex={-1}
            className={`rounded-sm ${EYEBROW} ${focusRing}`}
          >
            Since you left
          </h3>
          {events !== null && events > 0 && (
            <span data-testid="v3-digest-events" className="text-12 text-text-secondary">
              {events} {events === 1 ? "event" : "events"}
            </span>
          )}
        </span>
        {canMark && (
          <Button
            size="sm"
            onPress={() => {
              pressed.current = true;
              markDigestSeen();
            }}
            isHeld={seen.isPending}
          >
            Mark seen
          </Button>
        )}
      </header>
      <div className={RAIL_PANEL_BODY}>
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
            Some events since you left are no longer in the event log of this bench, so the digest
            cannot list each change. It lists what waits for you in the delivery record.
          </p>
        )}
        {digest.data?.complete === true && entries.length === 0 && (
          <p data-testid="v3-digest-empty" className="text-13 text-text-secondary">
            {digest.data.lastViewedSeq === null
              ? "This is your first visit to this delivery, so nothing is listed."
              : "Nothing changed since you left."}
          </p>
        )}
        {entries.length > 0 && (
          <ul aria-label="Changes since you left" className="flex min-w-0 flex-col gap-1.5">
            {entries.map((entry) => (
              <DigestEntry
                key={`${entry.kind}-${entry.id}`}
                entry={entry}
                unitOf={(decision) => record.decisions.find((d) => d.id === decision)?.unit ?? null}
                judged={record.decisions.some((d) => d.id === entry.id && waitsForJudge(d))}
                onOpenUnit={onOpenUnit}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// The dot of a line: a thing that waits for the operator or failed asks for
// attention, a thing that is through is active, and each other one is idle.
function toneOf(entry: V3DigestEntry, judged: boolean): StatusTone {
  const status = entry.status ?? "";
  if (entry.kind === "decision") return status === "raised" && !judged ? "preparing" : "idle";
  if (status === "failed" || status === "blocked") return "error";
  if (["merged", "done", "passed", "complete"].includes(status)) return "active";
  return "idle";
}

function DigestEntry({
  entry,
  unitOf,
  judged,
  onOpenUnit,
}: {
  entry: V3DigestEntry;
  unitOf: (decision: string) => string | null;
  judged: boolean;
  onOpenUnit: (unit: string) => void;
}) {
  const open = (unit: string) => (
    <Button
      size="sm"
      onPress={() => onOpenUnit(unit)}
      aria-label={`Open unit ${unit}`}
      className="font-mono"
    >
      {unit}
    </Button>
  );
  const state = entry.status === null ? "changed" : `is ${keyText(entry.status)}`;
  let line: ReactNode;
  switch (entry.kind) {
    case "delivery":
      line = <>The delivery {state}</>;
      break;
    case "unit":
      line = (
        <>
          {open(entry.id)} {state}
        </>
      );
      break;
    case "gate":
      line = (
        <>
          The gate {open(entry.id)} {state}
        </>
      );
      break;
    case "decision": {
      // A line names its decision by its id, so two decisions of one unit
      // stay apart, and opens the unit that the decision is about. A decision
      // with no unit shows its question too.
      const unit = unitOf(entry.id);
      const about = (
        <>
          {" "}
          <span className="font-mono text-12">{entry.id}</span>
          {unit !== null && <> on {open(unit)}</>}
        </>
      );
      const question = unit === null ? <>: {entry.label}</> : null;
      line =
        entry.status === "raised" ? (
          <>
            The agent raised decision{about}
            {question}
          </>
        ) : (
          <>
            The decision{about} {state}
            {question}
          </>
        );
      break;
    }
    case "drift":
      line = <>Spec change: {entry.label}</>;
      break;
  }
  return (
    <li
      data-testid={`v3-digest-entry-${entry.kind}-${entry.id}`}
      className="flex min-w-0 items-baseline gap-2 text-13 text-text-body"
    >
      <span
        aria-hidden="true"
        className={`inline-block h-2 w-2 shrink-0 self-center rounded-full ${STATUS_DOT_CLASSES[toneOf(entry, judged)]}`}
      />
      <span className="min-w-0 break-words">{line}</span>
    </li>
  );
}
