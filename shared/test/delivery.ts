// The records and the events of a delivery, for the tests of every part.
import fs from "node:fs";
import path from "node:path";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
  type DeliveryDecision,
  type DeliveryEvent,
  type DeliveryRecord,
} from "../delivery-observation-contract.js";
import { parseDeliveryV3Record, type DeliveryV3Record } from "../delivery-v3/contract.js";

// The URL global of jsdom is not the one that fileURLToPath takes, so each path
// is joined.
const RECORD = path.join(import.meta.dirname, "../__fixtures__/delivery-record.json");
const V3_RECORD = path.join(
  import.meta.dirname,
  "../delivery-v3/fixtures/delivery-record.running.valid.json",
);

/** A new copy of the fixture record of contract 2: `demo-delivery-1`, with `last_event_seq` 7. */
export function deliveryRecord(): DeliveryRecord {
  return JSON.parse(fs.readFileSync(RECORD, "utf8")) as DeliveryRecord;
}

/** A new copy of the running fixture record of contract 3: 4 of 5 open, 2 ready, one decision raised. */
export function deliveryV3Record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(V3_RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return { ...read.data, ...patch };
}

/**
 * One event of `demo-delivery-1`, the delivery of `deliveryRecord()`. `over`
 * replaces fields of the envelope, such as `delivery_id` or `ts`.
 */
export function deliveryEvent(
  seq: number,
  type: string,
  payload: Record<string, unknown> = {},
  unitId?: string,
  over: Partial<DeliveryEvent> = {},
): DeliveryEvent {
  return {
    $schema: DELIVERY_EVENT_SCHEMA_ID,
    schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
    delivery_id: "demo-delivery-1",
    type,
    seq,
    ts: "2026-10-16T10:00:00Z",
    ...(unitId !== undefined && { unit_id: unitId }),
    payload,
    ...over,
  };
}

/** `deliveryEvent` at the current time, for a test that posts to a running server. */
export function deliveryEventNow(
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  unitId?: string,
): DeliveryEvent {
  return deliveryEvent(seq, type, payload, unitId, { ts: new Date().toISOString() });
}

/** The event that raises the decision `decisionId`, with the options `one` and `two`. */
export function decisionRaised(
  seq: number,
  decisionId: string,
  unitId?: string,
  over: Partial<DeliveryEvent> = {},
): DeliveryEvent {
  const payload = {
    decision_id: decisionId,
    question: `Question of ${decisionId}?`,
    options: ["one", "two"],
    default: "one",
  };
  return deliveryEvent(seq, "decision.raised", payload, unitId, over);
}

/**
 * A decision of the unit B that its agent took: the second of two options, where
 * the first one is the default.
 */
export function agentDecision(
  id: string,
  overrides: Partial<DeliveryDecision> = {},
): DeliveryDecision {
  return {
    id,
    question: `Which layout for ${id}?`,
    options: ["one file per unit", "one file per stack"],
    default: "one file per unit",
    status: "decided",
    unit_id: "B",
    raised_at: "2026-10-16T10:00:00Z",
    author: "agent",
    chosen: "one file per stack",
    rationale: `Rationale of ${id}.`,
    affected_units: ["B", "C"],
    review: { status: "unreviewed" },
    decided_at: "2026-10-16T10:00:01Z",
    ...overrides,
  };
}
