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
// read apart, and a control character such as the escape of a terminal shows
// as its escape (`\u001b`), never as a raw character (DCB-TC-096).

import type { DeliveryV3Record } from "../contract";
import { ageText } from "../view";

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
  // True when the change has no error, so the operator can accept it.
  canAccept: boolean;
  // What the view says under the rows: LEDGER_ACCEPT_TEXT or LEDGER_HELD_TEXT.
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
    return text === undefined ? String(value) : escapeControls(text);
  } catch {
    return String(value);
  }
}

// JSON escapes the control characters below U+0020, but not DEL or the C1
// controls (U+007F to U+009F), which a terminal also reads.
function escapeControls(text: string): string {
  return text.replace(
    /[\u007f-\u009f]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** The change view of the record, or null when `ledger.pending` is null. */
export function selectLedgerChange(
  record: Pick<DeliveryV3Record, "ledger">,
  now: string,
): LedgerChangeModel | null {
  const pending = record.ledger.pending;
  if (pending === null) return null;
  const canAccept = pending.error === null;
  return {
    digest: pending.digest,
    since: pending.since,
    age: ageText(pending.since, now),
    error: pending.error,
    rows: pending.changes.map((change) => ({
      path: change.path,
      before: ledgerValueText(change.before),
      after: ledgerValueText(change.after),
    })),
    canAccept,
    note: canAccept ? LEDGER_ACCEPT_TEXT : LEDGER_HELD_TEXT,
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
