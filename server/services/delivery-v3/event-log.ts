// The event log of a delivery of contract 3 on a Spec Bench (DCB-FR-005).
//
// The record holds each fact of the view. The log keeps the events only for
// the timeline and the digest: no view state comes from it, so an event whose
// value differs from the record changes no view.
//
// Since no view state depends on the events, the log refuses no event because
// of a gap. An event whose seq the log holds already is dropped as a repeat
// (the first one stays), an event below the highest seq fills its place, and
// `acceptedSeq` is the highest seq the log has accepted.
//
// The bench keeps one log for each delivery, for the DELIVERY_V3_EVENT_LOG_DELIVERIES
// deliveries that sent a batch last. A late batch of an earlier delivery goes
// to the log of that delivery, so it never takes the place of the log of the
// current one: the caller names the delivery of the bench's record (`keep`),
// and the log of that delivery is never the one that leaves. The timeline
// reads the log of the delivery of the record, so the bench shows nothing of
// the earlier delivery.
//
// The logs are in memory. The log of each delivery keeps its newest
// DELIVERY_V3_EVENT_LOG_MAX events by seq; an older event leaves it. The kernel's outbox holds
// each event, so nothing is lost for the delivery itself.
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";

export const DELIVERY_V3_EVENT_LOG_MAX = 2_000;
export const DELIVERY_V3_EVENT_LOG_DELIVERIES = 2;

interface V3EventLog {
  acceptedSeq: number;
  // By seq. Read in seq order.
  events: Map<number, DeliveryV3Event>;
}

// By bench, then by delivery id. The delivery that sent a batch last is the
// last entry of its map.
const logs = new Map<string, Map<string, V3EventLog>>();

function keyOf(projectId: string, benchId: number): string {
  return `${projectId}\u0000${benchId}`;
}

export type V3IngestResult =
  | { ok: true; acceptedSeq: number; accepted: DeliveryV3Event[] }
  | {
      ok: false;
      status: 400;
      error: { code: "INVALID_EVENT"; error: string; field: string; index: number };
    };

/**
 * Adds a checked batch of v3 events to the bench's log. Each event of the batch
 * names the same delivery; a batch that names two is refused whole. The answer
 * carries the events that were new to the log, in the order of the batch.
 */
export function ingestV3Events(
  projectId: string,
  benchId: number,
  batch: DeliveryV3Event[],
  // The delivery of the bench's record, whose log never leaves. Undefined
  // when the bench has no v3 record.
  keep?: string,
): V3IngestResult {
  const deliveryId = batch[0]?.delivery_id;
  if (deliveryId === undefined) {
    return { ok: true, acceptedSeq: v3AcceptedSeq(projectId, benchId), accepted: [] };
  }
  const other = batch.findIndex((event) => event.delivery_id !== deliveryId);
  if (other !== -1) {
    return {
      ok: false,
      status: 400,
      error: {
        code: "INVALID_EVENT",
        error: `The events of one batch name one delivery, and the event at index ${other} names another`,
        field: "delivery_id",
        index: other,
      },
    };
  }
  const key = keyOf(projectId, benchId);
  let bench = logs.get(key);
  if (bench === undefined) {
    bench = new Map();
    logs.set(key, bench);
  }
  const log = bench.get(deliveryId) ?? { acceptedSeq: 0, events: new Map() };
  bench.delete(deliveryId);
  bench.set(deliveryId, log);
  for (const earliest of [...bench.keys()]) {
    if (bench.size <= DELIVERY_V3_EVENT_LOG_DELIVERIES) break;
    if (earliest === keep) continue;
    bench.delete(earliest);
  }
  const accepted: DeliveryV3Event[] = [];
  for (const event of batch) {
    if (log.events.has(event.seq)) continue;
    log.events.set(event.seq, event);
    accepted.push(event);
    if (event.seq > log.acceptedSeq) log.acceptedSeq = event.seq;
  }
  if (log.events.size > DELIVERY_V3_EVENT_LOG_MAX) {
    const oldest = [...log.events.keys()]
      .sort((a, b) => a - b)
      .slice(0, log.events.size - DELIVERY_V3_EVENT_LOG_MAX);
    for (const seq of oldest) log.events.delete(seq);
  }
  return { ok: true, acceptedSeq: log.acceptedSeq, accepted };
}

/**
 * The highest seq that the bench's v3 log of `deliveryId` accepted, 0 before
 * any. With no `deliveryId`, the log of the delivery that sent a batch last.
 */
export function v3AcceptedSeq(projectId: string, benchId: number, deliveryId?: string): number {
  const bench = logs.get(keyOf(projectId, benchId));
  if (bench === undefined) return 0;
  if (deliveryId !== undefined) return bench.get(deliveryId)?.acceptedSeq ?? 0;
  return [...bench.values()].at(-1)?.acceptedSeq ?? 0;
}

// Whether an event is about a unit: its subject is the unit, or its data names
// the unit (`unit`, or the `unit` of the layer of a layer.state).
function isAboutUnit(event: DeliveryV3Event, unit: string): boolean {
  if (event.subject === unit) return true;
  const data = event.data as { unit?: unknown; layer?: { unit?: unknown } };
  return data.unit === unit || data.layer?.unit === unit;
}

/**
 * The events of the bench's log for the delivery `deliveryId`, oldest first
 * and newest last; with `unit`, only the events about that unit. A log of
 * another delivery gives none.
 */
export function v3Timeline(
  projectId: string,
  benchId: number,
  deliveryId: string,
  unit?: string,
): DeliveryV3Event[] {
  const log = logs.get(keyOf(projectId, benchId))?.get(deliveryId);
  if (log === undefined) return [];
  const events = [...log.events.values()].sort((a, b) => a.seq - b.seq);
  return unit === undefined ? events : events.filter((event) => isAboutUnit(event, unit));
}

/** Drops the bench's v3 logs, as when the bench goes. */
export function forgetV3EventLog(projectId: string, benchId: number): void {
  logs.delete(keyOf(projectId, benchId));
}

export function _resetV3EventLogsForTest(): void {
  logs.clear();
}
