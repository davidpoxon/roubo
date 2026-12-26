import { useId, useState } from "react";
import { CheckboxButton, CheckboxField, CheckboxGroup, Label } from "react-aria-components";
import { Check } from "lucide-react";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import {
  selectSteer,
  steeringNoteRequest,
  withdrawRequest,
  type SteerDirective,
  type SteerNote,
  type SteerWithdrawnDirective,
} from "@roubo/shared/delivery-v3/selectors/steer";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";
import ControlState, { ControlList } from "./ControlState";
import LifecycleBar from "./LifecycleBar";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";
import SteerSettings from "./SteerSettings";

// The `steer` screen of the v3 Delivery tab (DCB-WU-012, DCB-TC-086), in the
// place of the strip, the board and the rail. The header and the line "Main
// session" stay above it. The control that goes back to the board stands
// above two columns of panels (see ./panel-classes):
//
//   Steering note      the units that a note can reach, as one row of
//                      checkboxes with "Each unit" first, then the note. It
//                      goes to the kernel as a `steering.note` with the
//                      chosen units, or with an empty `units` for each unit.
//                      Under the form: each note that the bench sent, the
//                      newest first, with the directive that the kernel wrote
//                      from it (the directive of the source `bench` whose
//                      `seq` is the number of the note), then each directive
//                      that came from no note of the bench. From contract
//                      3.1.0, each live directive has the button "Withdraw",
//                      which sends one `steering.withdraw`, and the state of
//                      that control. The list "Withdrawn" under them holds
//                      each withdrawn directive with the time of its
//                      withdrawal, and no button (DCB-WU-038)
//   Delivery control   the mode, the pause, the resume and the wind-down of
//                      the delivery (see LifecycleBar.tsx)
//   Settings           the open cap and the round limit of the record, which
//                      the operator changes with one `settings.set`
//                      (DCB-WU-031, see SteerSettings.tsx)
//   Controls that you sent
//                      the second column: each control that the bench sent,
//                      with its state (DCB-TC-093, see ControlState.tsx)
//
// An empty note sends no control.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";
const BADGE = "rounded-sm px-1.5 py-px text-11";

// The value of the checkbox "Each unit" in the group of the units. No unit
// has this id.
const EACH_UNIT = "*";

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
  const steer = selectSteer(view.record, entries, view.now);
  const availability = controlAvailability(view.record.phase, "steering.note");
  const withdrawal = controlAvailability(view.record.phase, "steering.withdraw");
  const withdraw: Withdraw | null = steer.withdraws
    ? {
        projectId,
        benchId,
        blocked: withdrawal.available ? null : withdrawal.reason,
      }
    : null;
  const [note, setNote] = useState("");
  const [chosen, setUnits] = useState<string[]>([]);
  // A unit that merged, or left the delivery, after the operator chose it has
  // no box any more, and a note cannot reach it: it is not chosen any more.
  const units = chosen.filter((id) => steer.units.some((unit) => unit.id === id));
  const noteId = useId();
  const errorId = useId();
  const withdrawnId = useId();

  async function submit() {
    if (sending) return;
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

  // With no unit chosen the note goes to each unit, so "Each unit" is on.
  // A press on it drops the chosen units, and a chosen unit turns it off.
  function choose(next: string[]) {
    const each = next.includes(EACH_UNIT) && units.length > 0;
    setUnits(each ? [] : next.filter((value) => value !== EACH_UNIT));
  }

  return (
    <section
      data-region="steer"
      aria-label="Steer and control"
      tabIndex={0}
      className={`flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto rounded-control ${focusRing}`}
    >
      <div>
        <Button size="sm" onPress={onBack} data-testid="v3-steer-back">
          Back to the board
        </Button>
      </div>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-labelledby="v3-steer-note-title" className={RAIL_PANEL}>
            <header className={RAIL_PANEL_HEADER}>
              <h3 id="v3-steer-note-title" className={EYEBROW}>
                Steering note
              </h3>
            </header>
            <div className={`${RAIL_PANEL_BODY} gap-3`}>
              <form
                className="flex min-w-0 flex-col gap-3"
                data-testid="v3-steer-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <CheckboxGroup
                  value={units.length === 0 ? [EACH_UNIT] : units}
                  onChange={choose}
                  isDisabled={!availability.available}
                  data-testid="steer-units"
                  className="flex min-w-0 flex-col gap-1"
                >
                  <Label className={FIELD_LABEL_CLASS}>Units</Label>
                  <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
                    <UnitChoice id={EACH_UNIT} text="Each unit" testId="steer-each-unit" />
                    {steer.units.map((unit) => (
                      <UnitChoice key={unit.id} id={unit.id} text={unit.id} title={unit.title} />
                    ))}
                  </div>
                </CheckboxGroup>
                <div className="flex min-w-0 flex-col">
                  <label htmlFor={noteId} className={FIELD_LABEL_CLASS}>
                    Note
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
                </div>
                <div>
                  <Button
                    type="submit"
                    size="sm"
                    data-testid="steer-send"
                    isDisabled={!availability.available}
                    isHeld={sending}
                  >
                    Send the note
                  </Button>
                </div>
                {!availability.available && (
                  <p className="text-12 text-text-secondary">{availability.reason}</p>
                )}
                {error !== null && (
                  <p
                    id={errorId}
                    role="alert"
                    data-testid="steer-error"
                    className={FIELD_ERROR_CLASS}
                  >
                    {error}
                  </p>
                )}
              </form>
              {(steer.notes.length > 0 || steer.directives.length > 0) && (
                <ol
                  aria-label="Steering notes and their directives"
                  data-testid="steer-notes"
                  className="flex min-w-0 flex-col gap-3 border-t border-border pt-3"
                >
                  {steer.notes.map((entry) => (
                    <NoteItem key={entry.seq} note={entry} withdraw={withdraw} />
                  ))}
                  {steer.directives.map((directive) => (
                    <li
                      key={directive.id}
                      data-testid="steer-directive-only"
                      className="flex min-w-0 flex-col gap-1"
                    >
                      <Directive directive={directive} withdraw={withdraw} />
                    </li>
                  ))}
                </ol>
              )}
              {withdraw !== null && steer.withdrawn.length > 0 && (
                <div className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
                  <h4 id={withdrawnId} className={EYEBROW}>
                    Withdrawn
                  </h4>
                  <ol aria-labelledby={withdrawnId} className="flex min-w-0 flex-col gap-3">
                    {steer.withdrawn.map((directive) => (
                      <WithdrawnItem key={directive.id} directive={directive} />
                    ))}
                  </ol>
                </div>
              )}
            </div>
          </section>
          <LifecycleBar
            view={view}
            projectId={projectId}
            benchId={benchId}
            onModelRefused={onModelRefused}
          />
          <SteerSettings view={view} projectId={projectId} benchId={benchId} />
        </div>
        <ControlList entries={entries} handled={view.record.controls.handled_seq} />
      </div>
    </section>
  );
}

function UnitChoice({
  id,
  text,
  title,
  testId = "steer-unit",
}: {
  id: string;
  text: string;
  // The title of the unit, for a reader that does not see the board.
  title?: string;
  testId?: string;
}) {
  return (
    <CheckboxField value={id} data-testid={testId} data-unit={id} className="min-w-0">
      <CheckboxButton
        className={`group flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-12 text-text-body ${focusRing} disabled:cursor-not-allowed disabled:opacity-50`}
      >
        {({ isSelected }) => (
          <>
            <span
              aria-hidden="true"
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                isSelected ? "border-accent bg-accent" : "border-border-control bg-bg-field"
              }`}
            >
              {isSelected && <Check size={12} className="text-on-accent" />}
            </span>
            <span className={title === undefined ? undefined : "font-mono"}>{text}</span>
            {title !== undefined && <span className="sr-only">, {title}</span>}
          </>
        )}
      </CheckboxButton>
    </CheckboxField>
  );
}

const NOTE_TONE = {
  sent: "bg-bg-hover text-text-secondary",
  applied: "bg-bg-hover text-text-secondary",
  refused: "bg-danger-surface text-danger-text",
} as const;

// A note that the bench sent. With a directive, the item shows the directive
// first, as the prototype screen does, then the note that it came from. With
// none, it shows the state of the note, and the reason of a refusal.
function NoteItem({ note, withdraw }: { note: SteerNote; withdraw: Withdraw | null }) {
  return (
    <li
      data-testid="steer-entry"
      data-seq={note.seq}
      data-status={note.status}
      className="flex min-w-0 flex-col gap-1"
    >
      {note.directive !== null ? (
        <Directive directive={note.directive} withdraw={withdraw} />
      ) : (
        <p className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span data-testid="steer-entry-state" className={`${BADGE} ${NOTE_TONE[note.status]}`}>
            {note.status}
          </span>
          <span className="font-mono text-11 text-text-secondary">
            your note to {note.unitsText}
          </span>
        </p>
      )}
      <p
        data-testid="steer-entry-note"
        className="whitespace-pre-wrap break-words text-12 text-text-secondary"
      >
        Note: {note.note}
      </p>
      {note.status === "refused" && (
        <p data-testid="steer-entry-reason" className="break-words text-12 text-danger-text">
          {note.reason ?? "The kernel gave no reason."}
        </p>
      )}
    </li>
  );
}

// What a live directive needs to be withdrawn: the bench that takes the
// control, and why the phase does not permit it, or null when it does.
interface Withdraw {
  projectId: string;
  benchId: number;
  blocked: string | null;
}

function Directive({
  directive,
  withdraw,
}: {
  directive: SteerDirective;
  // Null for a delivery of a contract with no `steering.withdraw`.
  withdraw: Withdraw | null;
}) {
  return (
    <div
      data-testid="steer-directive"
      data-directive={directive.id}
      className="flex min-w-0 flex-col gap-1"
    >
      <DirectiveBody directive={directive} />
      {withdraw !== null && <WithdrawControl directive={directive} {...withdraw} />}
    </div>
  );
}

function DirectiveBody({ directive }: { directive: SteerDirective }) {
  return (
    <>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2">
        <span className={`${BADGE} bg-success-surface text-success-text`}>directive</span>
        <span data-testid="steer-directive-from" className="font-mono text-11 text-text-secondary">
          {directive.fromText}
        </span>
      </p>
      <p className="whitespace-pre-wrap break-words text-13 text-text-primary">{directive.text}</p>
    </>
  );
}

// The button "Withdraw" of one directive, and the state of the control that it
// sent. The button is held while that control waits for the kernel.
function WithdrawControl({
  directive,
  projectId,
  benchId,
  blocked,
}: Withdraw & { directive: SteerDirective }) {
  const { send, sending, error } = useV3Control(projectId, benchId);
  const blockedId = useId();
  return (
    <>
      <div>
        <Button
          size="sm"
          data-testid="steer-withdraw"
          // The name starts with the text of the button (WCAG 2.1 SC 2.5.3).
          aria-label={`Withdraw: ${directive.text}`}
          aria-describedby={blocked === null ? undefined : blockedId}
          isDisabled={blocked !== null}
          isHeld={sending || directive.withdrawal?.status === "sent"}
          onPress={() => void send(withdrawRequest(directive.id))}
        >
          Withdraw
        </Button>
      </div>
      {blocked !== null && (
        <p id={blockedId} className="text-12 text-text-secondary">
          {blocked}
        </p>
      )}
      {error !== null && (
        <p role="alert" data-testid="steer-withdraw-error" className={FIELD_ERROR_CLASS}>
          {error}
        </p>
      )}
      {directive.withdrawal !== null && (
        <ControlState entry={directive.withdrawal} testId="steer-withdraw-control" />
      )}
    </>
  );
}

// A withdrawn directive: no button. A control that the kernel refused because
// the directive was withdrawn already shows here, with its reason.
function WithdrawnItem({ directive }: { directive: SteerWithdrawnDirective }) {
  return (
    <li
      data-testid="steer-withdrawn"
      data-directive={directive.id}
      className="flex min-w-0 flex-col gap-1"
    >
      <DirectiveBody directive={directive} />
      {directive.note !== null && (
        <p className="whitespace-pre-wrap break-words text-12 text-text-secondary">
          Note: {directive.note}
        </p>
      )}
      <p className="text-12 text-text-secondary">
        Withdrawn at <time dateTime={directive.withdrawnAt}>{directive.withdrawnText}</time>
      </p>
      {directive.withdrawal?.status === "refused" && (
        <ControlState entry={directive.withdrawal} testId="steer-withdraw-control" />
      )}
    </li>
  );
}
