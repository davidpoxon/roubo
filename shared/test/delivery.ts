// The records and the events of a delivery, for the tests of every part.
import fs from "node:fs";
import path from "node:path";
import {
  parseDeliveryV3Record,
  type DeliveryV3Event,
  type DeliveryV3Record,
} from "../delivery-v3/contract.js";
import { at } from "./items.js";

// The URL global of jsdom is not the one that fileURLToPath takes, so the path
// is joined.
const V3_RECORD = path.join(
  import.meta.dirname,
  "../delivery-v3/fixtures/delivery-record.running.valid.json",
);

/** A new copy of the running fixture record of contract 3: 4 of 5 open, 2 ready, one decision raised. */
export function deliveryV3Record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(V3_RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return { ...read.data, ...patch };
}

/** An event of the delivery `deliveryId` that gives the state of the lowest layer of `deliveryV3Record()`. */
export function deliveryV3LayerEvent(
  seq: number,
  state: "published" | "ready" = "ready",
  deliveryId = "demo-delivery-3",
): DeliveryV3Event {
  const layer = { ...at(at(deliveryV3Record().stacks, 0).layers, 0), state };
  return {
    contract: "3.0.0",
    delivery_id: deliveryId,
    seq,
    at: "2026-12-15T09:41:00Z",
    kind: "layer.state",
    subject: layer.unit,
    data: { stack: "s1", layer },
  };
}

/** A record of major 1, as the kernel before contract 3 left it in a spec folder. */
export function retiredDeliveryRecord(): Record<string, unknown> {
  return {
    $schema: "https://roubo.dev/schema/delivery-record/v1.4.0.json",
    schemaVersion: "1.4.0",
    delivery_id: "demo-delivery-1",
    last_event_seq: 7,
    lifecycle: { state: "running" },
    units: [{ id: "A", title: "Unit A", status: "done" }],
  };
}
