// The v3 contract against the fixtures of observation contract 3.0.0
// (DCB-TC-003, DCB-NFR-012): the zod type gives each fixture the verdict that
// its name says, and the validator passes a control of each of the 14 kinds
// that Roubo writes. `npm run lint:schema-agreement` gives the same fixtures
// and controls to the copied JSON Schemas, which no code of the app reads.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assert, describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  DELIVERY_V3_CONTRACT,
  DeliveryV3ControlReadResponseSchema,
  DeliveryV3ControlSchema,
  DeliveryV3EventSchema,
  DeliveryV3RecordSchema,
  V3_CONTROL_KINDS,
  contractMajorOf,
  parseDeliveryV3Event,
  parseDeliveryV3Record,
  validateDeliveryV3Control,
} from "./contract";
import {
  WRITTEN_AT as AT,
  WRITTEN_CONTROL_DATA as DATA,
  writtenControl,
} from "./test/written-controls";

// The item at `index`, which the test knows is there.
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, "fixtures");

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

// The zod type of each copied schema, by the file name the fixture starts with.
const TYPES: Record<string, z.ZodType> = {
  "delivery-record": DeliveryV3RecordSchema,
  "delivery-event": DeliveryV3EventSchema,
  "delivery-control": DeliveryV3ControlSchema,
  "delivery-control-read-response": DeliveryV3ControlReadResponseSchema,
};

interface Fixture {
  file: string;
  schema: string;
  valid: boolean;
}

const fixtures: Fixture[] = fs
  .readdirSync(FIXTURES)
  .filter((file) => file.endsWith(".json"))
  .map((file) => {
    const match = /^(delivery-[a-z-]+?)\.[a-z0-9-]+\.(valid|invalid)\.json$/.exec(file);
    if (!match) throw new Error(`a fixture name says its schema and its verdict: ${file}`);
    return { file, schema: match[1], valid: match[2] === "valid" };
  });

describe("DCB-TC-003: the zod type gives each fixture of contract 3.0.0 its verdict", () => {
  it.each(fixtures.filter((f) => f.valid))(
    "dcb_tc_003 the zod type accepts the valid fixture $file",
    ({ file, schema }) => {
      const value = readJson(path.join(FIXTURES, file));
      const type = TYPES[schema];
      expect(type, schema).toBeDefined();
      if (type === undefined) throw new Error(`no type for ${schema}`);
      const parsed = type.safeParse(value);
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    },
  );

  it.each(fixtures.filter((f) => !f.valid))(
    "dcb_tc_003 the zod type refuses the invalid fixture $file",
    ({ file, schema }) => {
      const value = readJson(path.join(FIXTURES, file));
      expect(TYPES[schema]?.safeParse(value).success).toBe(false);
    },
  );
});

describe("DCB-TC-003: a control of each of the 14 kinds passes the validator", () => {
  it.each([...V3_CONTROL_KINDS])("dcb_tc_003 a written %s control passes", (kind) => {
    const checked = validateDeliveryV3Control(writtenControl(kind));
    expect(checked.ok ? [] : checked.errors).toEqual([]);
  });

  it("refuses a control with a key the contract does not name", () => {
    const control = { ...DATA.pause, contract: DELIVERY_V3_CONTRACT, control_seq: 1, at: AT };
    expect(
      validateDeliveryV3Control({ ...control, kind: "pause", author: "a", extra: true }).ok,
    ).toBe(false);
  });
});

describe("the v3 reader", () => {
  const record = readJson(path.join(FIXTURES, "delivery-record.running.valid.json")) as Record<
    string,
    unknown
  >;

  it("reads a record of a later minor of major 3 and drops the keys it does not know", () => {
    const later = { ...record, contract: "3.2.0", added_in_3_2: { any: "value" } };
    const read = parseDeliveryV3Record(later);
    expect(read.ok).toBe(true);
    assert(read.ok);
    expect(read.data.contract).toBe("3.2.0");
    expect(read.data).not.toHaveProperty("added_in_3_2");
  });

  it("shows a wait reason of a later minor by its name", () => {
    const stacks = structuredClone(record.stacks) as { layers: { wait: unknown }[] }[];
    at(at(stacks, 0).layers, 0).wait = { reason: "forge_queue", since: AT, on: [] };
    const read = parseDeliveryV3Record({ ...record, stacks });
    expect(read.ok && at(at(read.data.stacks, 0).layers, 0).wait?.reason).toBe("forge_queue");
  });

  it("refuses a record of another major and names the field", () => {
    const read = parseDeliveryV3Record({ ...record, contract: "4.0.0" });
    expect(read.ok).toBe(false);
    assert(!read.ok);
    expect(read.errors[0]).toMatch(/^contract: /);
  });

  it("reads an event of a later minor", () => {
    const event = readJson(path.join(FIXTURES, "delivery-event.completed.valid.json")) as object;
    expect(parseDeliveryV3Event({ ...event, contract: "3.1.4" }).ok).toBe(true);
  });

  it("gives the major of a version, and none for a text that is not one", () => {
    expect(contractMajorOf("3.0.0")).toBe(3);
    expect(contractMajorOf("12.1.0")).toBe(12);
    expect(contractMajorOf("3.0")).toBeUndefined();
    expect(contractMajorOf(3)).toBeUndefined();
  });
});
