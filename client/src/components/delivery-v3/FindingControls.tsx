import { useLayoutEffect, useRef, type RefObject } from "react";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  contractAvailability,
  controlAvailability,
} from "@roubo/shared/delivery-v3/selectors/controls";
import type { V3ControlEntry } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { useV3Control } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The controls of one finding, with the state of the last one: "Promote" asks the
// kernel for a decision about the finding (DCB-WU-037), and "Leave it" records that
// the operator read it and that it needs no action (#2326). The list of the board
// and an opened entry of the screen "Adjustments" have them.
//
// "Leave it" came with contract 3.4.0, so a delivery of an older contract has no
// such button. A phase that takes neither control shows no button.
//
// While a control of the finding is sent, both buttons are off: they send nothing
// and keep the focus. So one press writes one control. The caller holds the send
// (`control`), so a failure stays while an entry closes and opens.

const KINDS = ["finding.promote", "finding.leave"] as const;
type FindingControl = (typeof KINDS)[number];
const LABELS: Record<FindingControl, string> = {
  "finding.promote": "Promote",
  "finding.leave": "Leave it",
};

export default function FindingControls({
  finding,
  title,
  record,
  control,
  controls,
  offers = KINDS,
  fallbackRef,
  className = "",
}: {
  // The id of the adjustment.
  finding: string;
  // What the buttons are about, for their accessible names in a list.
  title?: string;
  record: Pick<DeliveryV3Record, "contract" | "phase">;
  control: Pick<ReturnType<typeof useV3Control>, "send" | "sending" | "error">;
  // Each control that the bench sent (see useV3ControlEntries).
  controls: readonly V3ControlEntry[];
  // The controls that the state of the finding permits.
  offers?: readonly FindingControl[];
  // What takes the focus when a new record takes a button away.
  fallbackRef: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const { send, sending, error } = control;
  const last =
    controls
      .filter(
        (entry) =>
          (KINDS as readonly string[]).includes(entry.kind) && entry.data.adjustment === finding,
      )
      .at(-1) ?? null;
  const offered = offers.filter(
    (kind) =>
      contractAvailability(record, kind).available &&
      controlAvailability(record.phase, kind).available,
  );
  if (offered.length === 0 && last === null && error === null) return null;
  return (
    <div className={`flex min-w-0 flex-col items-start gap-1.5 ${className}`}>
      {offered.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {offered.map((kind) => (
            <FindingButton
              key={kind}
              label={LABELS[kind]}
              about={title}
              pending={sending || last?.status === "sent"}
              onPress={() => void send({ kind, target: null, data: { adjustment: finding } })}
              fallbackRef={fallbackRef}
            />
          ))}
        </div>
      )}
      {last !== null && <ControlState entry={last} />}
      {error !== null && (
        <p role="alert" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
    </div>
  );
}

// One button. When a new record takes it away while it has the focus, the focus goes
// to the fallback.
function FindingButton({
  label,
  about,
  pending,
  onPress,
  fallbackRef,
}: {
  label: string;
  about: string | undefined;
  pending: boolean;
  onPress: () => void;
  fallbackRef: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    const fallback = fallbackRef.current;
    return () => {
      if (button !== null && document.activeElement === button) fallback?.focus();
    };
  }, [fallbackRef]);
  return (
    <Button
      ref={ref}
      size="sm"
      isHeld={pending}
      onPress={onPress}
      // The name starts with the text of the button (WCAG 2.1 SC 2.5.3).
      aria-label={about === undefined ? undefined : `${label}: ${about}`}
    >
      {label}
    </Button>
  );
}
