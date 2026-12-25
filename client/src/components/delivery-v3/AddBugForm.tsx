import { useId, useState } from "react";
import { DELIVERY_V3_TEXT_MAX, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { lastControlOf } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Select from "../Select";
import Button from "../ui/Button";
import Dialog, { DIALOG_ACTIONS_CLASS } from "../ui/Dialog";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import ControlState from "./ControlState";

// The form "Add a bug" of the screen "Adjustments" (DCB-WU-037, DCB-TC-177,
// DCB-TC-178): a dialog with the verify gate, the issue, the title and the
// text. A send goes to the kernel as one `fix.add` with a target of null.
//
// A field with a fault names it, and the form then sends no control. The form
// stays open after a send, with its four values, and shows the state of the
// last `fix.add` of the bench: sent, then applied or refused with the reason of
// the kernel. While that control is sent, the send is pending, so one press
// writes one control. A pending button keeps the focus.

const FIELDS = [
  { key: "ref", label: "Issue", missing: "Name the issue of the bug." },
  { key: "title", label: "Title", missing: "Write a title." },
  { key: "text", label: "Text", missing: "Write a text." },
] as const;

type Field = (typeof FIELDS)[number]["key"];
type Draft = Record<Field, string>;

// The contract limits the title and the text, and not the reference.
function faultOf(key: Field, value: string, missing: string): string | undefined {
  if (value.trim() === "") return missing;
  if (key !== "ref" && value.length > DELIVERY_V3_TEXT_MAX) {
    return `A ${key} has at most ${DELIVERY_V3_TEXT_MAX.toLocaleString("en-US")} characters.`;
  }
  return undefined;
}

export default function AddBugForm({
  view,
  projectId,
  benchId,
  onClose,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  onClose: () => void;
}) {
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
      <BugFields view={view} projectId={projectId} benchId={benchId} onClose={onClose} />
    </Dialog>
  );
}

function BugFields({
  view,
  projectId,
  benchId,
  onClose,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  onClose: () => void;
}) {
  const { send, sending, error, sent } = useV3Control(projectId, benchId);
  const entries = useV3ControlEntries(view, sent);
  const last = lastControlOf(entries, "fix.add");
  const gates = gateItems(view.record);
  const [chosen, setGate] = useState("");
  // A gate that left the record is not chosen any more.
  const gate = gates.some((item) => item.value === chosen) ? chosen : (gates[0]?.value ?? "");
  const [draft, setDraft] = useState<Draft>({ ref: "", title: "", text: "" });
  // The faults show from the first send on, and follow the fields after it.
  const [checked, setChecked] = useState(false);
  const id = useId();
  const pending = sending || last?.status === "sent";

  const faults = FIELDS.map(({ key, missing }) => faultOf(key, draft[key], missing));

  async function submit() {
    if (pending) return;
    setChecked(true);
    if (faults.some((fault) => fault !== undefined)) return;
    await send({
      kind: "fix.add",
      target: null,
      data: { gate, ref: draft.ref.trim(), title: draft.title.trim(), text: draft.text },
    });
  }

  return (
    <form
      noValidate
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex min-w-0 flex-col">
        <p aria-hidden="true" className={FIELD_LABEL_CLASS}>
          Verify gate
        </p>
        <Select ariaLabel="Verify gate" value={gate} onChange={setGate} items={gates} />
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
          onChange: (event: { target: { value: string } }) => {
            const value = event.target.value;
            setDraft((current) => ({ ...current, [key]: value }));
          },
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
      {error !== null && (
        <p role="alert" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
      <div className={DIALOG_ACTIONS_CLASS}>
        <Button onPress={onClose}>Close</Button>
        <Button type="submit" variant="primary" isPending={pending}>
          Send the bug
        </Button>
      </div>
    </form>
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
