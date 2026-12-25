import { useId, useState } from "react";
import { DELIVERY_V3_TEXT_MAX, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { V3ControlEntry } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { V3ControlRequest } from "@roubo/shared/delivery-v3/selectors/plan";
import Select from "../Select";
import Button from "../ui/Button";
import Dialog, { DIALOG_ACTIONS_CLASS } from "../ui/Dialog";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import ControlState from "./ControlState";
import { SENT_BUTTON_CLASS } from "./panel-classes";

// The form "Add a bug" of the screen "Adjustments" (DCB-WU-037, DCB-TC-177,
// DCB-TC-178): a dialog with the verify gate, the issue, the title and the
// text. A send goes to the kernel as one `fix.add` with a target of null.
//
// The screen holds the values, so they stay while the dialog is closed. A
// field with a fault names it, and the form then sends no control. So does a
// chosen gate that left the record: the form picks no other gate by itself.
//
// The form stays open after a send, with its four values, and shows the state
// of the last `fix.add` of the bench: sent, then applied or refused with the
// reason of the kernel. While that control is sent, the send is off, so one
// press writes one control. It keeps the focus (see SENT_BUTTON_CLASS). When
// the record stops permitting a bug while the form is open, the form stays,
// says why, and sends no control.

const FIELDS = [
  { key: "ref", label: "Issue", missing: "Name the issue of the bug." },
  { key: "title", label: "Title", missing: "Write a title." },
  { key: "text", label: "Text", missing: "Write a text." },
] as const;

type Field = (typeof FIELDS)[number]["key"];

/** What the operator chose and wrote in the form. */
export type BugDraft = Record<Field, string> & { gate: string };

// The contract limits the title and the text, and not the reference.
function faultOf(key: Field, value: string, missing: string): string | undefined {
  if (value.trim() === "") return missing;
  if (key !== "ref" && value.length > DELIVERY_V3_TEXT_MAX) {
    return `A ${key} has at most ${DELIVERY_V3_TEXT_MAX.toLocaleString("en-US")} characters.`;
  }
  return undefined;
}

export default function AddBugForm({
  record,
  draft,
  onChange,
  onSend,
  onClose,
  blocked,
  sending,
  error,
  last,
}: {
  record: Pick<DeliveryV3Record, "gates" | "plan">;
  draft: BugDraft;
  onChange: (patch: Partial<BugDraft>) => void;
  onSend: (request: V3ControlRequest) => void;
  onClose: () => void;
  // Why the record permits no bug now, or null when it does.
  blocked: string | null;
  sending: boolean;
  // Why the bench refused the last send, or null.
  error: string | null;
  // The last `fix.add` that the bench sent, or null.
  last: V3ControlEntry | null;
}) {
  // The faults show from the first send on, and follow the fields after it.
  const [checked, setChecked] = useState(false);
  const id = useId();
  const gates = gateItems(record);
  const pending = sending || last?.status === "sent";

  const faults = FIELDS.map(({ key, missing }) => faultOf(key, draft[key], missing));
  const gateGone = gates.length > 0 && !gates.some((item) => item.value === draft.gate);
  const gateFault = gateGone ? "Choose a verify gate." : undefined;

  function submit() {
    if (pending || blocked !== null) return;
    setChecked(true);
    if (gateGone || faults.some((fault) => fault !== undefined)) return;
    onSend({
      kind: "fix.add",
      target: null,
      data: {
        gate: draft.gate,
        ref: draft.ref.trim(),
        title: draft.title.trim(),
        text: draft.text,
      },
    });
  }

  return (
    <Dialog
      title="Add a bug"
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      widthClassName="max-w-lg"
      className="max-h-[90vh] overflow-y-auto"
    >
      <form
        noValidate
        className="flex min-w-0 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="flex min-w-0 flex-col">
          <p aria-hidden="true" className={FIELD_LABEL_CLASS}>
            Verify gate
          </p>
          <Select
            ariaLabel="Verify gate"
            value={draft.gate}
            onChange={(gate) => onChange({ gate })}
            items={gates}
          />
          {gateFault !== undefined && (
            <p role="alert" className={FIELD_ERROR_CLASS}>
              {gateFault}
            </p>
          )}
        </div>
        {FIELDS.map(({ key, label }, index) => {
          const fault = checked ? faults[index] : undefined;
          const fieldId = `${id}-${key}`;
          const faultId = `${fieldId}-fault`;
          const props = {
            id: fieldId,
            value: draft[key],
            "aria-invalid": fault !== undefined,
            "aria-describedby": fault !== undefined ? faultId : undefined,
            onChange: (event: { target: { value: string } }) =>
              onChange({ [key]: event.target.value }),
            className: INPUT_CLASS,
          };
          return (
            <div key={key} className="flex min-w-0 flex-col">
              <label htmlFor={fieldId} className={FIELD_LABEL_CLASS}>
                {label}
              </label>
              {key === "text" ? (
                <textarea rows={4} {...props} />
              ) : (
                <input type="text" autoComplete="off" {...props} />
              )}
              {fault !== undefined && (
                <p id={faultId} role="alert" className={FIELD_ERROR_CLASS}>
                  {fault}
                </p>
              )}
            </div>
          );
        })}
        {last !== null && <ControlState entry={last} testId="add-bug-state" />}
        {blocked !== null && <p className="text-12 text-text-secondary">{blocked}</p>}
        {error !== null && (
          <p role="alert" className={FIELD_ERROR_CLASS}>
            {error}
          </p>
        )}
        <div className={DIALOG_ACTIONS_CLASS}>
          <Button onPress={onClose}>Close</Button>
          <Button
            type="submit"
            variant="primary"
            aria-disabled={pending || blocked !== null || undefined}
            className={SENT_BUTTON_CLASS}
          >
            Send the bug
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// Each verify gate of the record, with its title of the plan when it has one.
function gateItems(record: Pick<DeliveryV3Record, "gates" | "plan">) {
  const titles = new Map(record.plan.units.map((unit) => [unit.id, unit.title]));
  return record.gates.map(({ unit }) => {
    const title = titles.get(unit);
    return { value: unit, label: title === undefined ? unit : `${unit}: ${title}` };
  });
}
