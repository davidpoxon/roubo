// The v3 contract against the fixtures of observation contracts 3.0.0 and 3.1.0
// (DCB-TC-003, DCB-TC-165, DCB-NFR-012): the zod type gives each fixture the
// verdict that its name says, and the validator passes a control of each kind
// that Roubo writes in each contract. `npm run lint:schema-agreement` gives the same fixtures
// and controls to the copied JSON Schemas, which no code of the app reads.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assert, describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  DELIVERY_V3_CONTRACT,
  DELIVERY_V3_CONTRACTS,
  DeliveryV3ControlReadResponseSchema,
  DeliveryV3ControlSchema,
  DeliveryV3EventSchema,
  DeliveryV3RecordSchema,
  V3_CONTROL_KINDS_3_0,
  V3_CONTROL_KINDS_3_1,
  controlContractOf,
  contractMajorOf,
  parseDeliveryV3Event,
  parseDeliveryV3Record,
  validateDeliveryV3Control,
  type DeliveryV3Record,
} from "./contract";
import {
  WRITTEN_AT as AT,
  WRITTEN_CONTROL_DATA as DATA,
  writtenControl,
} from "./test/written-controls";
import { at } from "../test/items.js";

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

describe("DCB-TC-003: the zod type gives each fixture of the contract its verdict", () => {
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

describe("DCB-TC-165: one verdict for contract 3.1.0 and one for contract 3.0.0", () => {
  // The fixtures of 3.1.0, valid and invalid, are in the two tests above.
  const read = (name: string) =>
    readJson(path.join(FIXTURES, `${name}.json`)) as Record<string, unknown>;

  it("test_dcb_tc_165_a_record_of_3_1_0_needs_adjustments_and_withdrawn_at", () => {
    const missing = (name: string) => {
      const checked = parseDeliveryV3Record(read(name));
      return checked.ok ? [] : checked.errors.map((error) => error.split(": ")[0]);
    };
    expect(missing("delivery-record.no-adjustments.invalid")).toEqual(["adjustments"]);
    expect(missing("delivery-record.no-withdrawn-at.invalid")).toEqual([
      "directives.0.withdrawn_at",
    ]);
  });

  it("test_dcb_tc_165_a_record_and_an_event_of_3_0_0_read_with_no_adjustment_and_no_withdrawal", () => {
    const record = parseDeliveryV3Record(read("delivery-record.directives.valid"));
    assert(record.ok);
    expect(record.data.contract).toBe("3.0.0");
    expect(record.data.adjustments).toEqual([]);
    expect(record.data.directives.map((directive) => directive.withdrawn_at)).toEqual([null]);
    const event = parseDeliveryV3Event(read("delivery-event.directive-added.valid"));
    assert(event.ok);
    expect(event.data.data).toMatchObject({ id: "dir-1", withdrawn_at: null });
  });

  it("test_dcb_tc_165_a_record_of_3_1_0_keeps_its_adjustments_and_the_time_of_a_withdrawal", () => {
    const raw = read("delivery-record.adjustments.valid");
    const record = parseDeliveryV3Record(raw);
    assert(record.ok);
    expect(record.data.adjustments).toEqual(raw.adjustments);
    expect(record.data.directives).toEqual(raw.directives);
  });

  it.each(["kind", "source", "effect"])(
    "test_dcb_tc_165_an_adjustment_with_a_%s_of_a_later_minor_reads",
    (key) => {
      const raw = read("delivery-record.adjustments.valid");
      const first = at(raw.adjustments as object[], 0);
      const record = parseDeliveryV3Record({
        ...raw,
        contract: "3.3.0",
        adjustments: [{ ...first, [key]: "added_later" }],
      });
      assert(record.ok);
      expect(at(record.data.adjustments, 0)).toHaveProperty(key, "added_later");
    },
  );
});

describe("DCB-TC-003 and DCB-TC-165: a control of each kind passes the validator", () => {
  it.each(
    DELIVERY_V3_CONTRACTS.flatMap((contract) =>
      V3_CONTROL_KINDS_3_0.map((kind) => ({ kind, contract })),
    ),
  )("dcb_tc_003 dcb_tc_165 a written $kind control of $contract passes", ({ kind, contract }) => {
    const checked = validateDeliveryV3Control(writtenControl(kind, contract));
    expect(checked.ok ? [] : checked.errors).toEqual([]);
  });

  it.each([...V3_CONTROL_KINDS_3_1])(
    "dcb_tc_165 a written %s control passes with the contract 3.1.0 only",
    (kind) => {
      const checked = validateDeliveryV3Control(writtenControl(kind, "3.1.0"));
      expect(checked.ok ? [] : checked.errors).toEqual([]);
      expect(validateDeliveryV3Control(writtenControl(kind, "3.0.0")).ok).toBe(false);
    },
  );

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
    const later = { ...record, contract: "3.3.0", adjustments: [], added_in_3_3: { any: "value" } };
    const read = parseDeliveryV3Record(later);
    expect(read.ok).toBe(true);
    assert(read.ok);
    expect(read.data.contract).toBe("3.3.0");
    expect(read.data).not.toHaveProperty("added_in_3_3");
  });

  it("keeps each key that contract 3.2.0 adds, and reads a record of 3.1.0 with none of them", () => {
    const { record: raw } = readJson(path.join(FIXTURES, "screens", "plan.json")) as {
      record: DeliveryV3Record;
    };
    const range = { low: 1, mid: 2, high: 3 };
    const forecast = { cost_left: range, active_minutes_left: null, units_ended: 2, at: AT };
    const decision = {
      ...at((record as unknown as DeliveryV3Record).decisions, 0),
      class: "visual",
      images: { built: "images/a.png", prototype: null, reason: "No prototype" },
    };
    const kept = { cost: range, active_minutes: null, units_ended: 4, at: AT };
    const plan = { ...raw.plan, forecast, forecast_two_thirds: kept };
    const timings = { ...raw.timings, operator_wait_minutes: 72 };
    const later = { ...raw, plan, timings, decisions: [decision] };
    const read = parseDeliveryV3Record(later);
    assert(read.ok);
    expect(read.data).toEqual(later);
    const older = parseDeliveryV3Record({ ...record, contract: "3.1.0", adjustments: [] });
    assert(older.ok);
    expect(older.data.plan).not.toHaveProperty("ledgers_used");
    expect(at(older.data.plan.units, 0)).not.toHaveProperty("size");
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

  it("gives a control the contract of the record, and the newest one for a later minor", () => {
    expect(["3.0.0", "3.0.4", "3.1.0", "3.2.0"].map(controlContractOf)).toEqual([
      "3.0.0",
      "3.0.0",
      "3.1.0",
      "3.1.0",
    ]);
  });

  it("gives the major of a version, and none for a text that is not one", () => {
    expect(contractMajorOf("3.0.0")).toBe(3);
    expect(contractMajorOf("12.1.0")).toBe(12);
    expect(contractMajorOf("3.0")).toBeUndefined();
    expect(contractMajorOf(3)).toBeUndefined();
  });
});
