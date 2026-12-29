// The digest of a delivery of contract 3 (DCB-WU-003, DCB-TC-017): what
// changed in the delivery since the operator last viewed it, read from the v3
// event log of the bench (GET .../delivery/v3/digest). The body of the route
// and the model of the digest of the `digest` screen.
//
// The bench keeps the seq that the operator
// last viewed (`deliveryLastViewedSeq`) and the delivery of that view
// (`deliveryLastViewedDeliveryId`). The digest lists each thing that an event
// above that seq names, once, with the kinds of those events in seq order:
//
//   unit      an event whose subject or data names a unit
//   decision  decision.raised, decision.resolved and a thread.reply about one
//   gate      gate.status
//   drift     drift.added
//   delivery  each other event, such as phase.changed or budget.crossed
//
// The label and the status of an entry come from the record, as each fact of
// the view does: the event names the thing, and the record says what it is now.
// A `yield.issued` is the kernel speaking to its host, so the digest leaves it
// out.
//
// Before the first view, and for a last view of another delivery or of a seq
// above both the current seq and the seq of the record, there is no prior
// view: the digest lists nothing and
// reports `lastViewedSeq: null`, so the view marks the delivery seen at its
// current seq.
//
// The log is in memory and keeps a bounded number of events, so it may not
// hold each event above the last view: the server started since, or an older
// event left the log. The digest then reports `complete: false`, and adds from
// the record each thing that waits for the operator: a raised decision that the
// judge does not answer, and a layer that the operator owes. What else changed cannot be told from the
// record, so the view says so and does not mark the delivery seen on its own.
//
// The record can also be ahead of the log while its events are on their way.
// Those events are not missing, and they are not seen yet either: the current
// seq of the digest, the one a mark stores, is the highest seq that the log
// holds. Only a log with no event of the delivery at all (the server started
// since) takes the seq of the record.
//
// Pure: no I/O and no clock.

import type { DeliveryV3Event, DeliveryV3EventKind, DeliveryV3Record } from "./contract";
import { judgeHasIt, waitsForJudge } from "./selectors/decisions";

export type V3DigestKind = "delivery" | "unit" | "decision" | "gate" | "drift";

/** The order of the groups of the digest. */
export const V3_DIGEST_KINDS: readonly V3DigestKind[] = [
  "delivery",
  "unit",
  "decision",
  "gate",
  "drift",
];

export interface V3DigestEntry {
  kind: V3DigestKind;
  // The id of the unit, the decision, the gate (its unit) or the drift entry,
  // or the delivery id.
  id: string;
  // The title of a unit or a gate, the question of a decision, the summary of
  // a drift entry, or `The delivery`.
  label: string;
  // The status now: of a unit, a decision or a gate, the kind of a drift
  // entry, or the phase of the delivery. Null when the record has no such
  // thing.
  status: string | null;
  // The kind of each event above the last view that names the thing, once
  // each, in seq order.
  events: DeliveryV3EventKind[];
  // The seq and the time of the last of those events, or the seq and the
  // time of the record for an entry that the record adds (no event).
  lastSeq: number;
  lastAt: string;
}

/** The body of GET .../delivery/v3/digest. */
export interface V3Digest {
  // The seq that the operator last viewed, or null with no prior view.
  lastViewedSeq: number | null;
  // The current seq of the digest (see v3DigestSeq): the highest seq that the
  // log holds, and the highest seq that POST .../v3/digest/seen stores, but
  // for a saved view above it, which a mark keeps.
  seq: number;
  // Whether the log holds each event above the last view. False when some of
  // them left the log, or never reached it since the server started.
  complete: boolean;
  // Grouped by V3_DIGEST_KINDS, then in the order of their first event.
  entries: V3DigestEntry[];
}

export interface V3DigestInputs {
  record: DeliveryV3Record;
  // The events of the bench's log for the delivery of the record, in seq order.
  events: readonly DeliveryV3Event[];
  lastViewedSeq: number | null;
  lastViewedDeliveryId: string | null;
}

/**
 * The current seq of the digest: the highest seq that the log holds for the
 * delivery of the record, or the seq of the record when the log holds none.
 */
export function v3DigestSeq(record: DeliveryV3Record, events: readonly DeliveryV3Event[]): number {
  const seqs = events
    .filter((event) => event.delivery_id === record.delivery_id)
    .map((event) => event.seq);
  return seqs.length === 0 ? record.seq : Math.max(...seqs);
}

const DECISION_KINDS: ReadonlySet<DeliveryV3EventKind> = new Set([
  "decision.raised",
  "decision.resolved",
]);

const UNIT_KINDS: ReadonlySet<DeliveryV3EventKind> = new Set([
  "unit.status",
  "layer.state",
  "owed.changed",
]);

const SKIPPED_KINDS: ReadonlySet<DeliveryV3EventKind> = new Set(["yield.issued"]);

/** The thing that an event names, or null for an event the digest leaves out. */
export function v3DigestSubjectOf(
  event: DeliveryV3Event,
): { kind: V3DigestKind; id: string } | null {
  if (SKIPPED_KINDS.has(event.kind)) return null;
  if (UNIT_KINDS.has(event.kind) && event.subject !== null) {
    return { kind: "unit", id: event.subject };
  }
  if (DECISION_KINDS.has(event.kind) && event.subject !== null) {
    return { kind: "decision", id: event.subject };
  }
  if (event.kind === "gate.status" && event.subject !== null) {
    return { kind: "gate", id: event.subject };
  }
  if (event.kind === "drift.added" && event.subject !== null) {
    return { kind: "drift", id: event.subject };
  }
  if (event.kind === "thread.reply" && event.data.decision !== null) {
    return { kind: "decision", id: event.data.decision };
  }
  if (event.kind === "fault" && event.subject !== null) {
    return { kind: "unit", id: event.subject };
  }
  const data = event.data as { unit?: unknown };
  if (typeof data.unit === "string" && data.unit.length > 0) {
    return { kind: "unit", id: data.unit };
  }
  return { kind: "delivery", id: event.delivery_id };
}

function labelOf(record: DeliveryV3Record, kind: V3DigestKind, id: string): string {
  const title = (unit: string) => record.plan.units.find((u) => u.id === unit)?.title;
  switch (kind) {
    case "delivery":
      return "The delivery";
    case "unit":
      return title(id) ?? id;
    case "gate":
      return title(id) ?? `Gate ${id}`;
    case "decision":
      return record.decisions.find((d) => d.id === id)?.question ?? id;
    case "drift":
      return record.drift.find((d) => d.id === id)?.summary ?? id;
  }
}

function statusOf(record: DeliveryV3Record, kind: V3DigestKind, id: string): string | null {
  switch (kind) {
    case "delivery":
      return record.phase;
    case "unit":
      return record.units.find((u) => u.id === id)?.status ?? null;
    case "gate":
      return record.gates.find((g) => g.unit === id)?.status ?? null;
    case "decision":
      return record.decisions.find((d) => d.id === id)?.status ?? null;
    case "drift":
      return record.drift.find((d) => d.id === id)?.kind ?? null;
  }
}

/**
 * Whether the log holds each event from above the last view up to `seq`, the
 * current seq of the digest (see v3DigestSeq). A log with no event of the
 * delivery at all (the server started since) covers nothing above the last
 * view.
 */
function logCovers(
  events: readonly DeliveryV3Event[],
  deliveryId: string,
  viewed: number,
  seq: number,
): boolean {
  const seqs = events.filter((event) => event.delivery_id === deliveryId).map((e) => e.seq);
  if (seqs.length === 0) return seq <= viewed;
  const held = new Set(seqs.filter((s) => s > viewed && s <= seq));
  return held.size >= seq - viewed;
}

/** What waits for the operator in the record: a decision, or a layer the operator owes. */
function waitingOnOperator(record: DeliveryV3Record): Array<{ kind: V3DigestKind; id: string }> {
  const decisions = record.decisions
    .filter((decision) => decision.status === "raised" && !waitsForJudge(decision))
    .map((decision) => ({ kind: "decision" as const, id: decision.id }));
  const layers = record.stacks
    .flatMap((stack) => stack.layers)
    .filter((layer) => layer.owed?.by === "operator" && !judgeHasIt(record, layer.wait))
    .map((layer) => ({ kind: "unit" as const, id: layer.unit }));
  return [...layers, ...decisions];
}

export function deriveV3Digest(inputs: V3DigestInputs): V3Digest {
  const { record, events } = inputs;
  const seq = v3DigestSeq(record, events);
  // A last view may be above the log's highest seq, but never above the
  // record's: a view marked while the log was empty (after a restart) holds
  // until a late batch brings the log up to it.
  const viewed =
    inputs.lastViewedSeq !== null &&
    inputs.lastViewedDeliveryId === record.delivery_id &&
    inputs.lastViewedSeq <= Math.max(seq, record.seq)
      ? inputs.lastViewedSeq
      : null;
  if (viewed === null) return { lastViewedSeq: null, seq, complete: true, entries: [] };

  const byKey = new Map<string, V3DigestEntry>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.seq <= viewed || event.delivery_id !== record.delivery_id) continue;
    const subject = v3DigestSubjectOf(event);
    if (subject === null) continue;
    const key = `${subject.kind}\u0000${subject.id}`;
    const entry = byKey.get(key);
    if (entry === undefined) {
      byKey.set(key, {
        kind: subject.kind,
        id: subject.id,
        label: labelOf(record, subject.kind, subject.id),
        status: statusOf(record, subject.kind, subject.id),
        events: [event.kind],
        lastSeq: event.seq,
        lastAt: event.at,
      });
      continue;
    }
    if (!entry.events.includes(event.kind)) entry.events.push(event.kind);
    entry.lastSeq = event.seq;
    entry.lastAt = event.at;
  }
  const complete = logCovers(events, record.delivery_id, viewed, seq);
  if (!complete) {
    for (const waiting of waitingOnOperator(record)) {
      const key = `${waiting.kind}\u0000${waiting.id}`;
      if (byKey.has(key)) continue;
      byKey.set(key, {
        ...waiting,
        label: labelOf(record, waiting.kind, waiting.id),
        status: statusOf(record, waiting.kind, waiting.id),
        events: [],
        lastSeq: record.seq,
        lastAt: record.updated_at,
      });
    }
  }
  const entries = V3_DIGEST_KINDS.flatMap((kind) =>
    [...byKey.values()].filter((entry) => entry.kind === kind),
  );
  return { lastViewedSeq: viewed, seq, complete, entries };
}
