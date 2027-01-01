// The v3 contract against the fixtures of observation contracts 3.0.0 to 3.4.0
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
  type DeliveryV3Contract,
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
        ...read("delivery-record.estimates.valid"),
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
    "dcb_tc_165 a written %s control passes with the contract 3.1.0 or later only",
    (kind) => {
      for (const contract of ["3.1.0", "3.3.0", "3.4.0"] as const) {
        const checked = validateDeliveryV3Control(writtenControl(kind, contract));
        expect(checked.ok ? [] : checked.errors).toEqual([]);
      }
      expect(validateDeliveryV3Control(writtenControl(kind, "3.0.0")).ok).toBe(false);
    },
  );

  it("takes finding.leave with the contract 3.4.0 only, with a reason or without one", () => {
    const leave = (contract: DeliveryV3Contract, data: object) =>
      validateDeliveryV3Control({ ...writtenControl("finding.leave", contract), data }).ok;
    expect(leave("3.4.0", { adjustment: "adj-1", reason: "It is known" })).toBe(true);
    expect(leave("3.4.0", { adjustment: "adj-1" })).toBe(true);
    expect(leave("3.3.0", { adjustment: "adj-1" })).toBe(false);
  });

  it("takes a permission mode with the plan in the contract 3.3.0 or later only", () => {
    const confirm = (contract: DeliveryV3Contract) =>
      validateDeliveryV3Control({
        ...writtenControl("plan.confirm", contract),
        data: { ...DATA["plan.confirm"].data, permission_mode: "auto" },
      });
    expect(confirm("3.3.0").ok).toBe(true);
    expect(confirm("3.4.0").ok).toBe(true);
    expect(confirm("3.1.0")).toEqual({
      ok: false,
      errors: ["data.permission_mode: is a key of contract 3.3.0 or later"],
    });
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
  const estimates = () =>
    readJson(path.join(FIXTURES, "delivery-record.estimates.valid.json")) as DeliveryV3Record;
  const errorsOf = (raw: unknown) => {
    const read = parseDeliveryV3Record(raw);
    return read.ok ? [] : read.errors;
  };

  it("reads a record of a later minor of major 3 and drops the keys it does not know", () => {
    const later = { ...estimates(), contract: "3.5.0", added_in_3_5: { any: "value" } };
    const read = parseDeliveryV3Record(later);
    expect(read.ok).toBe(true);
    assert(read.ok);
    expect(read.data.contract).toBe("3.5.0");
    expect(read.data).not.toHaveProperty("added_in_3_5");
  });

  it("keeps each key that contract 3.2.0 adds, and reads a record of 3.1.0 with none of them", () => {
    const read = parseDeliveryV3Record(estimates());
    assert(read.ok);
    expect(read.data).toEqual(estimates());
    const older = parseDeliveryV3Record({ ...record, contract: "3.1.0", adjustments: [] });
    assert(older.ok);
    expect(older.data.plan).not.toHaveProperty("ledgers_used");
    expect(at(older.data.plan.units, 0)).not.toHaveProperty("size");
  });

  it("keeps the advice of a decision of contract 3.3.0, and reads a record without it", () => {
    const raw = readJson(path.join(FIXTURES, "delivery-record.advice.valid.json"));
    const read = parseDeliveryV3Record(raw);
    assert(read.ok);
    expect(read.data).toEqual(raw);
    expect(errorsOf({ ...estimates(), contract: "3.3.0" })).toEqual([]);
  });

  it("keeps the mark of a finding of contract 3.4.0", () => {
    const raw = readJson(path.join(FIXTURES, "delivery-record.needs-person.valid.json"));
    const read = parseDeliveryV3Record(raw);
    assert(read.ok);
    expect(read.data).toEqual(raw);
  });

  it("keeps who a decision waits for and the pause of an agent", () => {
    const raw = readJson(path.join(FIXTURES, "delivery-record.auto-mode.valid.json"));
    const read = parseDeliveryV3Record(raw);
    assert(read.ok);
    expect(read.data).toEqual(raw);
  });

  it.each(["3.2.0", "3.3.0"])(
    "refuses a record of %s without a key that 3.2.0 requires",
    (contract) => {
      const { plan, ...rest } = estimates();
      const units = [at(plan.units, 0), { ...at(plan.units, 1), size: undefined }];
      const errors = errorsOf({ ...rest, contract, plan: { ...plan, fix_cost: undefined, units } });
      expect(errors).toEqual([
        "plan.fix_cost: is required from contract 3.2.0",
        "plan.units.1.size: is required from contract 3.2.0",
      ]);
    },
  );

  it("reads a record of 3.2.0 without the keys that the contract leaves optional", () => {
    const { plan, timings, units, decisions, ...rest } = estimates();
    const without = {
      ...rest,
      plan: { ...plan, forecast_two_thirds: undefined },
      timings: { ...timings, operator_wait_minutes: undefined },
      units: units.map((unit) => ({ ...unit, changed_paths: undefined })),
      decisions: decisions.map((one) => ({ ...one, class: undefined, images: undefined })),
    };
    expect(errorsOf(without)).toEqual([]);
  });

  it("refuses an estimate of null, whose low and high value say that it is not known", () => {
    const { plan, ...rest } = estimates();
    const units = [{ ...at(plan.units, 0), est_minutes: null }];
    const paths = errorsOf({ ...rest, plan: { ...plan, est_cost_usd: null, units } });
    expect(paths.map((error) => error.split(": ")[0])).toEqual([
      "plan.est_cost_usd",
      "plan.units.0.est_minutes",
    ]);
  });

  it("refuses a source of the model that is neither the table nor the operator", () => {
    const { plan, ...rest } = estimates();
    const units = [{ ...at(plan.units, 0), staffed_by: "agent" }];
    expect(errorsOf({ ...rest, plan: { ...plan, units } })).toHaveLength(1);
  });

  it.each(["cost", "active_minutes", "units_ended", "at"])(
    "refuses a forecast at two thirds with no %s",
    (key) => {
      const { plan, ...rest } = estimates();
      const kept = { ...plan.forecast_two_thirds, [key]: undefined };
      const errors = errorsOf({ ...rest, plan: { ...plan, forecast_two_thirds: kept } });
      expect(errors.map((error) => error.split(": ")[0])).toEqual([
        `plan.forecast_two_thirds.${key}`,
      ]);
    },
  );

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
    expect(["3.0.0", "3.0.4", "3.1.0", "3.2.0", "3.3.0", "3.5.1"].map(controlContractOf)).toEqual([
      "3.0.0",
      "3.0.0",
      "3.1.0",
      "3.1.0",
      "3.3.0",
      "3.4.0",
    ]);
  });

  it("gives the major of a version, and none for a text that is not one", () => {
    expect(contractMajorOf("3.0.0")).toBe(3);
    expect(contractMajorOf("12.1.0")).toBe(12);
    expect(contractMajorOf("3.0")).toBeUndefined();
    expect(contractMajorOf(3)).toBeUndefined();
  });
});
