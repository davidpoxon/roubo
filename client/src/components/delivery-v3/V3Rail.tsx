import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import CostTime from "./CostTime";

// The rail beside the stack board of the v3 Delivery tab (DCB-FR-007): the
// questions of the decisions that wait, then the part "Cost and time"
// (DCB-WU-003), and the button that opens the `digest` screen with the cases,
// the time of each unit and the digest.
//
// Beside the board, the rail is no taller than the board's row and scrolls
// inside, so the tab panel grows no scrollbar of its own (DCB-TC-028). It
// takes the focus, as the board's scroller does, so the keyboard scrolls it.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function V3Rail({
  record,
  now,
  onOpenDigest,
}: {
  record: DeliveryV3Record;
  // The time of the server: the base of the run time.
  now: string;
  onOpenDigest?: (() => void) | undefined;
}) {
  const waiting = record.decisions.filter((decision) => decision.status === "raised");
  return (
    <aside
      data-region="rail"
      aria-label="Rail"
      tabIndex={0}
      className={`flex w-full shrink-0 flex-col gap-3 rounded-control border border-border bg-bg-surface p-3 lg:max-h-full lg:w-80 lg:overflow-y-auto ${focusRing}`}
    >
      <section aria-labelledby="v3-rail-decisions-title" className="flex flex-col gap-2">
        <h3 id="v3-rail-decisions-title" className={EYEBROW}>
          Decisions <span className="text-text-primary">{waiting.length}</span>
        </h3>
        {waiting.map((decision) => (
          <p key={decision.id} className="break-words text-13 text-text-body">
            <span className="font-mono text-text-secondary">{decision.unit ?? decision.id}</span>{" "}
            {decision.question}
          </p>
        ))}
      </section>
      <CostTime record={record} now={now} />
      {onOpenDigest !== undefined && (
        <Button onPress={onOpenDigest} data-testid="v3-open-digest">
          Cases, time and digest
        </Button>
      )}
    </aside>
  );
}
