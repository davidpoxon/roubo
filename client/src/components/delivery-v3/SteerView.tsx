import { useId, useState } from "react";
import { CheckboxButton, CheckboxField, CheckboxGroup, Label } from "react-aria-components";
import { Check } from "lucide-react";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  selectSteer,
  steeringNoteRequest,
  type SteerDirective,
  type SteerNote,
} from "@roubo/shared/delivery-v3/selectors/steer";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import ControlState, { ControlList } from "./ControlState";
import LifecycleBar from "./LifecycleBar";
import SteerSettings from "./SteerSettings";

// The `steer` screen of the v3 Delivery tab (DCB-WU-012, DCB-TC-086), in the
// place of the strip, the board and the rail. The header and the line "Main
// session" stay above it. One region holds:
//
//   the note     a steering note for the units that the operator chooses, or
//                for each unit when none is chosen. It goes to the kernel as a
//                `steering.note` with those units, or with an empty `units`.
//   the notes    each note that the bench sent, the newest first, with its
//                state and the directive that the kernel wrote from it (the
//                directive of the source `bench` whose `seq` is the number of
//                the note)
//   directives   each directive that came from no note of the bench
//   control      the mode, the pause, the resume and the wind-down of the
//                delivery (see LifecycleBar.tsx)
//   settings     the open cap and the round limit of the record, which the
//                operator changes with one `settings.set` (DCB-WU-031, see
//                SteerSettings.tsx)
//   controls     each control that the bench sent, with its state
//                (DCB-TC-093)
//
// An empty note sends no control.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const PANEL = "flex min-w-0 flex-col gap-2 rounded-control border border-border bg-bg-base p-3";

export default function SteerView({
  view,
  projectId,
  benchId,
  onBack,
  onModelRefused,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  onBack: () => void;
  // Opens the model dialog after a resume that the start of the host refused
  // (see LifecycleBar).
  onModelRefused?: ((pluginError: string) => void) | undefined;
}) {
  const { send, sending, error, setError, sent } = useV3Control(projectId, benchId);
  const entries = useV3ControlEntries(view, sent);
  const steer = selectSteer(view.record, entries);
  const availability = controlAvailability(view.record.phase, "steering.note");
  const [note, setNote] = useState("");
  const [units, setUnits] = useState<string[]>([]);
  const noteId = useId();
  const errorId = useId();

  async function submit() {
    const built = steeringNoteRequest(note, units);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    const seq = await send(built.request);
    if (seq === null) return;
    setNote("");
    setUnits([]);
  }

  return (
    <section
      data-region="steer"
      aria-labelledby="v3-steer-title"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto rounded-control border border-border bg-bg-surface p-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button onPress={onBack} data-testid="v3-steer-back">
          Back to the stacks
        </Button>
        <h3 id="v3-steer-title" className={EYEBROW}>
          Steer the delivery
        </h3>
      </div>
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <form
            className={PANEL}
            data-testid="v3-steer-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label htmlFor={noteId} className={FIELD_LABEL_CLASS}>
              Steering note
            </label>
            <textarea
              id={noteId}
              data-testid="steer-note"
              rows={3}
              value={note}
              disabled={!availability.available}
              aria-describedby={error !== null ? errorId : undefined}
              onChange={(event) => setNote(event.target.value)}
              className={INPUT_CLASS}
            />
            <CheckboxGroup
              value={units}
              onChange={setUnits}
              isDisabled={!availability.available}
              data-testid="steer-units"
              className="flex min-w-0 flex-col gap-1"
            >
              <Label className={FIELD_LABEL_CLASS}>
                Units. With none chosen, the note goes to each unit.
              </Label>
              {steer.units.map((unit) => (
                <UnitChoice key={unit.id} id={unit.id} title={unit.title} />
              ))}
            </CheckboxGroup>
            <p data-testid="steer-to" className="text-12 text-text-secondary">
              To {units.length === 0 ? "each unit" : units.join(", ")}
            </p>
            <div>
              <Button
                type="submit"
                data-testid="steer-send"
                isDisabled={sending || !availability.available}
              >
                Send the note
              </Button>
            </div>
            {!availability.available && (
              <p className="text-12 text-text-secondary">{availability.reason}</p>
            )}
            {error !== null && (
              <p id={errorId} role="alert" data-testid="steer-error" className={FIELD_ERROR_CLASS}>
                {error}
              </p>
            )}
          </form>
          <LifecycleBar
            view={view}
            projectId={projectId}
            benchId={benchId}
            onModelRefused={onModelRefused}
          />
          <SteerSettings view={view} projectId={projectId} benchId={benchId} />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <section aria-labelledby="v3-steer-notes-title" className={PANEL}>
            <h3 id="v3-steer-notes-title" className={EYEBROW}>
              Notes and their directives
            </h3>
            {steer.notes.length === 0 && steer.directives.length === 0 ? (
              <p className="text-13 text-text-secondary">No steering note yet.</p>
            ) : (
              <ol aria-label="Steering notes" className="flex min-w-0 flex-col gap-2">
                {steer.notes.map((entry) => (
                  <NoteItem key={entry.seq} note={entry} />
                ))}
                {steer.directives.map((directive) => (
                  <li
                    key={directive.id}
                    data-testid="steer-directive-only"
                    className="flex min-w-0 flex-col gap-1 rounded-control border border-border bg-bg-surface px-2 py-1.5"
                  >
                    <Directive directive={directive} />
                  </li>
                ))}
              </ol>
            )}
          </section>
          <div className={PANEL}>
            <ControlList entries={entries} />
          </div>
        </div>
      </div>
    </section>
  );
}

function UnitChoice({ id, title }: { id: string; title: string }) {
  return (
    <CheckboxField value={id} data-testid="steer-unit" data-unit={id} className="min-w-0">
      <CheckboxButton className="group flex min-w-0 cursor-pointer items-start gap-2 text-13 text-text-body outline-none focus-visible:ring-2 focus-visible:ring-focus-ring data-[disabled]:cursor-default">
        {({ isSelected }) => (
          <>
            <span
              aria-hidden="true"
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                isSelected ? "border-accent bg-accent" : "border-border-control bg-bg-field"
              }`}
            >
              {isSelected && <Check size={12} className="text-on-accent" />}
            </span>
            <span className="min-w-0 break-words">
              <span className="font-mono text-12">{id}</span> {title}
            </span>
          </>
        )}
      </CheckboxButton>
    </CheckboxField>
  );
}

function NoteItem({ note }: { note: SteerNote }) {
  return (
    <li
      data-testid="steer-entry"
      data-seq={note.seq}
      data-status={note.status}
      className="flex min-w-0 flex-col gap-1 rounded-control border border-border bg-bg-surface px-2 py-1.5"
    >
      <p className="font-mono text-11 text-text-secondary">
        Note #{note.seq} to {note.unitsText}
      </p>
      <p
        data-testid="steer-entry-note"
        className="whitespace-pre-wrap break-words text-13 text-text-body"
      >
        {note.note}
      </p>
      <ControlState
        entry={{
          seq: note.seq,
          kind: "steering.note",
          target: null,
          data: {},
          summary: `steering.note to ${note.unitsText}`,
          status: note.status,
          reason: note.reason,
        }}
        testId="steer-entry-state"
      />
      {note.directive !== null && <Directive directive={note.directive} />}
    </li>
  );
}

function Directive({ directive }: { directive: SteerDirective }) {
  return (
    <div
      data-testid="steer-directive"
      data-directive={directive.id}
      className="flex min-w-0 flex-col gap-0.5 border-l-2 border-l-accent pl-2"
    >
      <p className="font-mono text-11 text-text-secondary">
        Directive {directive.id} to {directive.unitsText}
      </p>
      <p className="whitespace-pre-wrap break-words text-13 text-text-primary">{directive.text}</p>
    </div>
  );
}
