// The changed ledger of a delivery of contract 3 (DCB-WU-030): what the bench
// shows of `ledger.pending`, the accept that the operator sends for it, and
// the count of the accepted repairs in the header.
//
// The kernel sets `ledger.pending` when the ledger changed outside the kernel.
// Until the operator accepts the change, nothing starts or moves. The change
// view shows each changed path with its value before and after, and offers
// the accept with the digest of the change that it showed. A change with an
// `error` cannot be accepted: the kernel could not read it, so the view shows
// the error and offers no accept until the file is corrected or restored
// (DCB-TC-131).
//
// Each value shows as its JSON text: a string keeps its quotes, so "2" and 2
// read apart. In a value, a path and an error, a character that a reader
// cannot see shows as its escape (`\u001b`), never as a raw character: the
// control characters, such as the escape of a terminal, and the format
// characters that hide text or turn its direction, such as U+202E
// (DCB-TC-096).
//
// The phase decides the accept too: a phase that does not permit
// ledger.accept (see ./controls) offers no accept, and the view says why.

import type { DeliveryV3Record } from "../contract";
import { ageText } from "../view";
import { controlAvailability } from "./controls";

/** The body of POST .../delivery/v3/ledger-accept: the digest the view showed. */
export interface LedgerAcceptRequest {
  digest: string;
}

/** The answer codes of POST .../delivery/v3/ledger-accept that refuse the accept. */
export const LEDGER_REFUSAL_CODES = ["NO_PENDING", "LEDGER_CHANGED", "LEDGER_INVALID"] as const;
export type LedgerRefusalCode = (typeof LEDGER_REFUSAL_CODES)[number];

/** The line of the change view of a ledger with an error. */
export const LEDGER_HELD_TEXT = "Nothing starts or moves until the file is corrected or restored.";

/** The line of the change view of a ledger that the operator can accept. */
export const LEDGER_ACCEPT_TEXT =
  "Nothing starts or moves until you accept the change. The kernel then records it as a repair.";

export interface LedgerChangeRow {
  path: string;
  before: string;
  after: string;
}

export interface LedgerChangeModel {
  digest: string;
  since: string;
  age: string;
  // The error of the kernel about the change, or null.
  error: string | null;
  rows: LedgerChangeRow[];
  // True when the change has no error and the phase permits ledger.accept,
  // so the operator can accept it.
  canAccept: boolean;
  // What the view says under the rows: LEDGER_HELD_TEXT for a change with an
  // error, the reason of the phase when it does not permit the accept, else
  // LEDGER_ACCEPT_TEXT.
  note: string;
}

/**
 * A value of the ledger as text: its JSON, with a string in quotes and each
 * control character as its escape. A value with no JSON, such as a path that
 * is absent on one side, reads `absent`.
 */
export function ledgerValueText(value: unknown): string {
  if (value === undefined) return "absent";
  try {
    const text = JSON.stringify(value);
    // JSON.stringify gives undefined for a function or a symbol: no value of
    // a parsed record, but the text stays defined.
    return visibleText(text === undefined ? String(value) : text);
  } catch {
    return visibleText(String(value));
  }
}

// Whether a reader cannot see the character: a control character (C0, DEL,
// C1), a zero-width or direction mark, a line or paragraph separator, a
// direction embedding, override or isolate, or the byte order mark.
function isHidden(code: number, keepLines: boolean): boolean {
  if (keepLines && (code === 0x0a || code === 0x09)) return false;
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * The text with each character that a reader cannot see as its escape, such
 * as `\u001b` or `\u202e`. With `keepLines`, a line break and a tab stay, for
 * a text of several lines such as an error.
 */
export function visibleText(text: string, keepLines = false): string {
  let out = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    out += isHidden(code, keepLines) ? `\\u${code.toString(16).padStart(4, "0")}` : char;
  }
  return out;
}

/** The change view of the record, or null when `ledger.pending` is null. */
export function selectLedgerChange(
  record: Pick<DeliveryV3Record, "ledger" | "phase">,
  now: string,
): LedgerChangeModel | null {
  const pending = record.ledger.pending;
  if (pending === null) return null;
  const phase = controlAvailability(record.phase, "ledger.accept");
  const note =
    pending.error !== null ? LEDGER_HELD_TEXT : phase.available ? LEDGER_ACCEPT_TEXT : phase.reason;
  return {
    digest: pending.digest,
    since: pending.since,
    age: ageText(pending.since, now),
    error: pending.error === null ? null : visibleText(pending.error, true),
    rows: pending.changes.map((change) => ({
      path: visibleText(change.path),
      before: ledgerValueText(change.before),
      after: ledgerValueText(change.after),
    })),
    canAccept: pending.error === null && phase.available,
    note,
  };
}

/**
 * The count of the repairs that the operator accepted, for the header:
 * `1 repair accepted`, `2 repairs accepted`. Null with no repair, so the
 * header of a delivery with none shows nothing.
 */
export function repairsText(record: Pick<DeliveryV3Record, "ledger">): string | null {
  const count = record.ledger.repairs;
  if (count <= 0) return null;
  return count === 1 ? "1 repair accepted" : `${count} repairs accepted`;
}
