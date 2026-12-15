// The v3 contract against the copied schemas of observation contract 3.0.0
// (DCB-TC-003, DCB-NFR-012): each fixture gets one verdict from the zod type
// and from the copied JSON Schema, and a control of each of the 14 kinds that
// Roubo writes passes the copied control schema.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  DELIVERY_V3_CONTRACT,
  DELIVERY_V3_CONTROL_READ_RESPONSE_SCHEMA_ID,
  DELIVERY_V3_CONTROL_SCHEMA_ID,
  DELIVERY_V3_EVENT_SCHEMA_ID,
  DELIVERY_V3_RECORD_SCHEMA_ID,
  DeliveryV3ControlReadResponseSchema,
  DeliveryV3ControlSchema,
  DeliveryV3EventSchema,
  DeliveryV3RecordSchema,
  V3_CONTROL_KINDS,
  contractMajorOf,
  parseDeliveryV3Event,
  parseDeliveryV3Record,
  validateDeliveryV3Control,
  type DeliveryV3Control,
  type DeliveryV3ControlKind,
} from "./contract";

// The item at `index`, which the test knows is there.
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const SCHEMAS = path.join(here, "schemas");
const FIXTURES = path.join(here, "fixtures");

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

// RFC 3339 date-time, as the copied schemas name it.
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

function makeAjv() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat(
    "date-time",
    (value: string) => DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)),
  );
  ajv.addFormat("uri", (value: string) => URL.canParse(value));
  for (const file of fs.readdirSync(SCHEMAS)) {
    ajv.addSchema(readJson(path.join(SCHEMAS, file)) as object, file);
  }
  return ajv;
}

const ajv = makeAjv();

// The zod type of each copied schema, by the file name the fixture starts with.
const TYPES: Record<string, z.ZodType> = {
  "delivery-record": DeliveryV3RecordSchema,
  "delivery-event": DeliveryV3EventSchema,
  "delivery-control": DeliveryV3ControlSchema,
  "delivery-control-read-response": DeliveryV3ControlReadResponseSchema,
};

function schemaCheck(name: string, value: unknown): boolean {
  const validate = ajv.getSchema(`${name}.schema.json`);
  if (validate === undefined) throw new Error(`no copied schema ${name}`);
  return validate(value) === true;
}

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

describe("DCB-TC-003: each fixture of the schemas of contract 3.0.0 gets one verdict", () => {
  it("dcb_tc_003 holds a copy of each of the four schemas of contract 3.0.0, and fixtures of each", () => {
    expect(fs.readdirSync(SCHEMAS).sort()).toEqual(
      Object.keys(TYPES)
        .map((name) => `${name}.schema.json`)
        .sort(),
    );
    const ids = Object.keys(TYPES).map(
      (name) => (readJson(path.join(SCHEMAS, `${name}.schema.json`)) as { $id: string }).$id,
    );
    expect(ids).toEqual([
      DELIVERY_V3_RECORD_SCHEMA_ID,
      DELIVERY_V3_EVENT_SCHEMA_ID,
      DELIVERY_V3_CONTROL_SCHEMA_ID,
      DELIVERY_V3_CONTROL_READ_RESPONSE_SCHEMA_ID,
    ]);
    for (const name of Object.keys(TYPES)) {
      expect(fixtures.filter((f) => f.schema === name && f.valid).length).toBeGreaterThan(0);
      expect(fixtures.filter((f) => f.schema === name && !f.valid).length).toBeGreaterThan(0);
    }
  });

  it.each(fixtures.filter((f) => f.valid))(
    "dcb_tc_003 the zod type and the copied schema both accept the valid fixture $file",
    ({ file, schema }) => {
      const value = readJson(path.join(FIXTURES, file));
      const type = TYPES[schema];
      expect(type, schema).toBeDefined();
      if (type === undefined) throw new Error(`no type for ${schema}`);
      const parsed = type.safeParse(value);
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
      expect(schemaCheck(schema, value), JSON.stringify(ajv.errors)).toBe(true);
    },
  );

  it.each(fixtures.filter((f) => !f.valid))(
    "dcb_tc_003 the zod type and the copied schema both refuse the invalid fixture $file",
    ({ file, schema }) => {
      const value = readJson(path.join(FIXTURES, file));
      expect(TYPES[schema]?.safeParse(value).success).toBe(false);
      expect(schemaCheck(schema, value)).toBe(false);
    },
  );
});

// One control of each kind, as the routes of the bench write them.
const AT = "2026-12-15T09:40:00Z";
const DATA: Record<DeliveryV3ControlKind, { target: string | null; data: object }> = {
  "plan.confirm": {
    target: null,
    data: {
      plan_hash: "plan-7f3a",
      overrides: [{ unit: "WU-002", model: "model-b", effort: "high" }],
      soft_budget_usd: 20,
      mode: "attended",
    },
  },
  "plan.edit": { target: null, data: { role: "coder", model: "model-a", effort: "low" } },
  "decision.answer": { target: "D-1", data: { option: "On the control", reason: "It is closest" } },
  "decision.overturn": { target: "D-2", data: { text: "Use a notice", reason: "It lasts" } },
  "review.accept": { target: "D-3", data: { summary: "Fine as taken" } },
  "thread.message": { target: null, data: { text: "Why is WU-005 above WU-004?" } },
  "steering.note": { target: null, data: { note: "Keep the board dense", units: ["WU-003"] } },
  "mode.switch": { target: null, data: { mode: "auto" } },
  "ledger.accept": { target: null, data: { digest: "sha256-1" } },
  "settings.set": { target: null, data: { open_cap: 4, round_limit: 2 } },
  pause: { target: null, data: { reason: "Lunch" } },
  resume: { target: null, data: {} },
  wind_down: { target: null, data: {} },
  approval: { target: null, data: { reason: "The gate passed" } },
};

describe("DCB-TC-003: a control of each of the 14 kinds passes the copied control schema", () => {
  it("dcb_tc_003 names the 14 kinds of the copied control schema", () => {
    const copied = readJson(path.join(SCHEMAS, "delivery-control.schema.json")) as {
      properties: { kind: { enum: string[] } };
    };
    expect([...V3_CONTROL_KINDS].sort()).toEqual([...copied.properties.kind.enum].sort());
    expect(V3_CONTROL_KINDS).toHaveLength(14);
  });

  it.each([...V3_CONTROL_KINDS])("dcb_tc_003 a written %s control passes both", (kind) => {
    const control = {
      contract: DELIVERY_V3_CONTRACT,
      control_seq: 1,
      at: AT,
      kind,
      ...DATA[kind],
      author: "operator@example.com",
    } as DeliveryV3Control;
    const checked = validateDeliveryV3Control(control);
    expect(checked.ok ? [] : checked.errors).toEqual([]);
    expect(schemaCheck("delivery-control", control), JSON.stringify(ajv.errors)).toBe(true);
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
    if (read.ok) {
      expect(read.data.contract).toBe("3.2.0");
      expect(read.data).not.toHaveProperty("added_in_3_2");
    }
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
    if (!read.ok) expect(read.errors[0]).toMatch(/^contract: /);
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
