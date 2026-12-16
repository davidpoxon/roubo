// The record fixture of contract 3.0.0, for the tests of the v3 Delivery tab.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseDeliveryV3Record,
  type DeliveryV3Layer,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";

// The jsdom URL global is not the one fileURLToPath takes, so the path is
// joined from this file's own path.
const RECORD = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);

/** The running record of contract 3.0.0: 4 of 5 open, 2 ready, one decision raised. */
export function v3FixtureRecord(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

/** A layer of contract 3.0.0 with no PR, no wait and no obligation. */
export function v3Layer(
  unit: string,
  state: DeliveryV3Layer["state"],
  extra: Partial<DeliveryV3Layer> = {},
): DeliveryV3Layer {
  return {
    unit,
    base: null,
    state,
    pr: null,
    head: null,
    checks: "none",
    wait: null,
    forge: null,
    owed: null,
    ...extra,
  };
}

/** The running record with these stacks in place of its own. */
export function v3RecordWithStacks(
  stacks: Array<{ id: string; layers: DeliveryV3Layer[] }>,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  return {
    ...v3FixtureRecord(),
    stacks: stacks.map((stack) => ({ repo: "roubo", status: "open" as const, ...stack })),
    ...patch,
  };
}
