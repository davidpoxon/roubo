// The steering of a delivery of contract 3 (DCB-WU-012, DCB-TC-086): the notes
// that the operator sends to the kernel from the `steer` screen, and the
// directives that the kernel writes from them.
//
// A note goes to the units that the operator chose, or to each unit with an
// empty `units`, as a `steering.note` with a target of null. The kernel writes
// a directive for a note it applies, with the source `bench` and the number of
// the control as its `seq`. So each note shows the directive that came from
// it, and a directive of the bench shows the note that it came from.
//
// A directive with no note of the bench (one from the session, or one of a
// note older than the history of the view) shows on its own.
//
// Withdrawn directives (DCB-WU-038). From contract 3.1.0 the operator can
// withdraw a live directive with a `steering.withdraw`. A directive with a
// `withdrawn_at` is not live any more, whatever it came from: it shows in the
// list of the withdrawn ones, with the text of its note when it came from one.
// Each directive, live or withdrawn, carries the last `steering.withdraw` that
// the bench sent about it.
//
// A note can reach a unit that still has work: one that is not merged, not
// skipped and not retired. The screen offers only those units.

import { DELIVERY_V3_TEXT_MAX, type DeliveryV3Record } from "../contract";
import { takesAdjustments } from "./controls";
import type { V3ControlEntry } from "./lifecycle";
import type { V3ControlRequest } from "./plan";
import { localClockText, localDayClockText } from "./run-time";

export const EMPTY_NOTE_ERROR = "Write a note first.";
export const NOTE_TOO_LONG_ERROR = `A note has at most ${DELIVERY_V3_TEXT_MAX} characters.`;

export type SteeringNoteBuild =
  { ok: true; request: V3ControlRequest } | { ok: false; error: string };

/**
 * The `steering.note` of `note` for the units `units`, or for each unit with
 * none. An empty note gives no control.
 */
export function steeringNoteRequest(note: string, units: readonly string[]): SteeringNoteBuild {
  const trimmed = note.trim();
  if (trimmed === "") return { ok: false, error: EMPTY_NOTE_ERROR };
  if (trimmed.length > DELIVERY_V3_TEXT_MAX) return { ok: false, error: NOTE_TOO_LONG_ERROR };
  return {
    ok: true,
    request: { kind: "steering.note", target: null, data: { note: trimmed, units: [...units] } },
  };
}

/** The `steering.withdraw` of the directive `id`. */
export function withdrawRequest(id: string): V3ControlRequest {
  return { kind: "steering.withdraw", target: null, data: { directive: id } };
}

/** The units in words: `WU-003, WU-004`, or `each unit` for none. */
export function steerUnitsText(units: readonly string[]): string {
  return units.length === 0 ? "each unit" : units.join(", ");
}

export interface SteerDirective {
  id: string;
  text: string;
  units: string[];
  unitsText: string;
  at: string;
  // Where the directive came from, with its units: `from your note of 09:20
  // WU-003`, or `from the session, each unit`. The time is local.
  fromText: string;
  // The last `steering.withdraw` about the directive, or null with none.
  withdrawal: V3ControlEntry | null;
}

export interface SteerWithdrawnDirective extends SteerDirective {
  withdrawnAt: string;
  // When it was withdrawn, in the local time: `09:45`, or `16 Dec, 09:45` on
  // another day than the view.
  withdrawnText: string;
  // The note of the bench that the directive came from, or null.
  note: string | null;
}

export interface SteerNote {
  seq: number;
  note: string;
  units: string[];
  unitsText: string;
  status: V3ControlEntry["status"];
  reason: string | null;
  // The directive that the kernel wrote from the note, or null.
  directive: SteerDirective | null;
}

export interface SteerModel {
  // The units that a note can reach, in plan order.
  units: Array<{ id: string; title: string }>;
  // The notes that the bench sent, the newest first. A note whose directive is
  // withdrawn is in `withdrawn` instead.
  notes: SteerNote[];
  // The live directives that came from no note in `notes`, the newest first.
  directives: SteerDirective[];
  // The withdrawn directives, the last withdrawal first.
  withdrawn: SteerWithdrawnDirective[];
  // Whether the contract of the delivery has `steering.withdraw`.
  withdraws: boolean;
}

/** The states of a unit that a note cannot reach. */
const CLOSED_UNIT_STATUSES: ReadonlySet<string> = new Set(["merged", "skipped", "retired"]);

function directiveOf(
  directive: DeliveryV3Record["directives"][number],
  entries: readonly V3ControlEntry[],
  // When the bench wrote the note of the directive, or null with no note.
  noteAt: string | null = null,
  // The time of the view, or null. With it, a note of another day shows its
  // day too.
  now: string | null = null,
): SteerDirective {
  const unitsText = steerUnitsText(directive.units);
  const from =
    directive.source === "session"
      ? "from the session"
      : noteAt === null || Number.isNaN(Date.parse(noteAt))
        ? "from your note"
        : `from your note of ${clockText(noteAt, now)}`;
  return {
    id: directive.id,
    text: directive.text,
    units: directive.units,
    unitsText,
    at: directive.at,
    fromText: `${from}, ${unitsText}`,
    withdrawal:
      entries
        .filter(
          (entry) => entry.kind === "steering.withdraw" && entry.data.directive === directive.id,
        )
        .at(-1) ?? null,
  };
}

function clockText(at: string, now: string | null): string {
  return now === null ? localClockText(at) : localDayClockText(at, now);
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function noteTextOf(entry: V3ControlEntry): string {
  return typeof entry.data.note === "string" ? entry.data.note : "";
}

/** The model of the `steer` screen, from the record and the controls the bench sent. */
export function selectSteer(
  record: Pick<DeliveryV3Record, "contract" | "plan" | "directives" | "units">,
  entries: readonly V3ControlEntry[],
  // The time of the view, or null: see `directiveOf`.
  now: string | null = null,
): SteerModel {
  const noteEntries = entries.filter((entry) => entry.kind === "steering.note");
  // The note of the bench that `directive` came from, or undefined.
  const noteOf = (directive: DeliveryV3Record["directives"][number]) =>
    directive.source === "bench"
      ? noteEntries.find((entry) => entry.seq === directive.seq)
      : undefined;
  const live = record.directives.filter((directive) => directive.withdrawn_at === null);
  const notes: SteerNote[] = noteEntries
    .filter(
      (entry) =>
        !record.directives.some(
          (directive) => directive.withdrawn_at !== null && noteOf(directive) === entry,
        ),
    )
    .map((entry) => {
      const units = stringsOf(entry.data.units);
      const directive = live.find((candidate) => noteOf(candidate) === entry);
      return {
        seq: entry.seq,
        note: noteTextOf(entry),
        units,
        unitsText: steerUnitsText(units),
        status: entry.status,
        reason: entry.reason,
        directive: directive === undefined ? null : directiveOf(directive, entries, entry.at, now),
      };
    })
    .reverse();
  const shown = new Set(
    notes.flatMap((note) => (note.directive === null ? [] : [note.directive.id])),
  );
  const directives = live
    .filter((directive) => !shown.has(directive.id))
    .map((directive) => directiveOf(directive, entries))
    .reverse();
  const withdrawn: SteerWithdrawnDirective[] = record.directives
    .flatMap((directive) => {
      const withdrawnAt = directive.withdrawn_at;
      if (withdrawnAt === null) return [];
      const note = noteOf(directive);
      return [
        {
          ...directiveOf(directive, entries, note?.at ?? null, now),
          withdrawnAt,
          withdrawnText: clockText(withdrawnAt, now),
          note: note === undefined ? null : noteTextOf(note),
        },
      ];
    })
    .sort((a, b) => Date.parse(b.withdrawnAt) - Date.parse(a.withdrawnAt));
  const closed = new Set(
    record.units.filter((unit) => CLOSED_UNIT_STATUSES.has(unit.status)).map((unit) => unit.id),
  );
  return {
    units: record.plan.units
      .filter((unit) => !closed.has(unit.id))
      .map((unit) => ({ id: unit.id, title: unit.title })),
    notes,
    directives,
    withdrawn,
    withdraws: takesAdjustments(record),
  };
}
