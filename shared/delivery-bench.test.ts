import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DELIVERY_RECORD_SECTIONS,
  buildDeliveryLaunchDescriptor,
  checkDeliveryRecord,
  deliveryRoutePaths,
  isDeliveryReadError,
  selectDeliveryEventReader,
  selectDeliveryReader,
  summarizeV3SpecDelivery,
} from "./delivery-bench";
import { parseDeliveryV3Record } from "./delivery-v3/contract";
import {
  DELIVERY_RECORD_SCHEMA_VERSION,
  DeliveryRecordSchema,
} from "./delivery-observation-contract";

const FIXTURE = fileURLToPath(new URL("./__fixtures__/delivery-record.json", import.meta.url));
const V3_FIXTURE = fileURLToPath(
  new URL("./delivery-v3/fixtures/delivery-record.running.valid.json", import.meta.url),
);

function v3Fixture(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(V3_FIXTURE, "utf8")) as Record<string, unknown>;
}

function fixture(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
}

describe("buildDeliveryLaunchDescriptor", () => {
  it("carries eventUrl, controlsUrl and the token as data", () => {
    const descriptor = buildDeliveryLaunchDescriptor({
      origin: "http://localhost:3335/",
      projectId: "demo",
      benchId: 4,
      token: "t0ken",
    });
    expect(descriptor).toEqual({
      eventUrl: "http://localhost:3335/api/hooks/delivery-event?projectId=demo&benchId=4",
      controlsUrl: "http://localhost:3335/api/hooks/delivery-controls?projectId=demo&benchId=4",
      token: "t0ken",
    });
    expect(descriptor).not.toHaveProperty("resume");
  });

  it("carries the resume argument only when one is given", () => {
    const descriptor = buildDeliveryLaunchDescriptor({
      origin: "http://localhost:3335",
      projectId: "demo",
      benchId: 4,
      token: "t0ken",
      resume: "demo-delivery-1",
    });
    expect(descriptor.resume).toBe("demo-delivery-1");
  });

  it("SB-TC-079: carries the decision mode as data only when one is given", () => {
    const input = {
      origin: "http://localhost:3335",
      projectId: "demo",
      benchId: 4,
      token: "t0ken",
    };
    expect(buildDeliveryLaunchDescriptor({ ...input, decisionMode: "auto" }).decisionMode).toBe(
      "auto",
    );
    expect(buildDeliveryLaunchDescriptor(input)).not.toHaveProperty("decisionMode");
  });

  it("encodes the project id into the paths", () => {
    const paths = deliveryRoutePaths("a b&c", 1);
    expect(paths.base).toBe("/api/projects/a%20b%26c/benches/1/delivery");
    expect(new URL(paths.events, "http://x").searchParams.get("projectId")).toBe("a b&c");
    expect(new URL(paths.controls, "http://x").searchParams.get("benchId")).toBe("1");
  });

  it("names the launch route beside resume", () => {
    const paths = deliveryRoutePaths("demo", 4);
    expect(paths.launch).toBe("/api/projects/demo/benches/4/delivery/launch");
    expect(paths.resume).toBe("/api/projects/demo/benches/4/delivery/resume");
  });
});

describe("checkDeliveryRecord", () => {
  it("names every required section the record schema has", () => {
    const shapeKeys = Object.keys(DeliveryRecordSchema.shape);
    for (const section of DELIVERY_RECORD_SECTIONS) expect(shapeKeys).toContain(section);
  });

  it("accepts the conformant fixture", () => {
    const check = checkDeliveryRecord(fixture());
    expect(check.ok).toBe(true);
  });

  it("names the missing budget section as DELIVERY_NONCONFORMANT", () => {
    const record = fixture();
    delete record.budget;
    const check = checkDeliveryRecord(record);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.error).toMatchObject({
      code: "DELIVERY_NONCONFORMANT",
      section: "budget",
      sections: ["budget"],
    });
    expect(isDeliveryReadError(check.error)).toBe(true);
  });

  it("reports units as an object as a validation error naming units", () => {
    const record = fixture();
    record.units = { A: {} };
    const check = checkDeliveryRecord(record);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.error.code).toBe("DELIVERY_INVALID");
    expect(check.error.field).toBe("units");
    expect(check.error.error).toMatch(/units/);
    expect(check.error.errors?.some((e) => e.startsWith("units"))).toBe(true);
  });

  it("reports an unknown contract major version as a version mismatch", () => {
    const check = checkDeliveryRecord({
      ...fixture(),
      $schema: "https://roubo.dev/schema/delivery-record/v2.0.0.json",
      schemaVersion: "2.0.0",
    });
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.error).toMatchObject({
      code: "DELIVERY_VERSION_MISMATCH",
      found: "2.0.0",
      supported: DELIVERY_RECORD_SCHEMA_VERSION,
    });
  });

  it("reports a mismatch when only the schema id carries the other major", () => {
    const check = checkDeliveryRecord({
      ...fixture(),
      $schema: "https://roubo.dev/schema/delivery-record/v3.1.0.json",
    });
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.error.code).toBe("DELIVERY_VERSION_MISMATCH");
  });

  it("reads a later minor of the same major as the version it knows", () => {
    const check = checkDeliveryRecord({
      ...fixture(),
      $schema: "https://roubo.dev/schema/delivery-record/v1.9.0.json",
      schemaVersion: "1.9.0",
      added_in_a_minor: { kept: true },
    });
    expect(check.ok).toBe(true);
  });

  it("reads a 1.0.0 record, from before the drift and per-role cost fields, as the version it knows", () => {
    const check = checkDeliveryRecord({
      ...fixture(),
      $schema: "https://roubo.dev/schema/delivery-record/v1.0.0.json",
      schemaVersion: "1.0.0",
    });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.record.schemaVersion).toBe(DELIVERY_RECORD_SCHEMA_VERSION);
    expect(check.record.budget.by_role).toBeUndefined();
  });

  it("reads a 1.1.0 record, whose roles carry a tier and no effort, as the version it knows (#1615)", () => {
    const record = fixture();
    record.roles = { main: { tier: "balanced" }, "unit-coder": { tier: "fast" } };
    const check = checkDeliveryRecord({
      ...record,
      $schema: "https://roubo.dev/schema/delivery-record/v1.1.0.json",
      schemaVersion: "1.1.0",
    });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.record.schemaVersion).toBe(DELIVERY_RECORD_SCHEMA_VERSION);
    expect(check.record.roles["unit-coder"]).toEqual({ tier: "fast" });
  });

  it("reads a 1.2.0 record, which carries no sessions, as the version it knows (#1684)", () => {
    const record = fixture();
    delete record.sessions;
    const check = checkDeliveryRecord({
      ...record,
      $schema: "https://roubo.dev/schema/delivery-record/v1.2.0.json",
      schemaVersion: "1.2.0",
    });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.record.schemaVersion).toBe(DELIVERY_RECORD_SCHEMA_VERSION);
    expect(check.record.sessions).toBeUndefined();
  });

  it("checks the version before the sections, and the sections before the fields", () => {
    const record = fixture();
    delete record.units;
    record.schemaVersion = "2.0.0";
    const mismatch = checkDeliveryRecord(record);
    expect(!mismatch.ok && mismatch.error.code).toBe("DELIVERY_VERSION_MISMATCH");

    const missing = fixture();
    delete missing.lifecycle;
    missing.units = "not a list";
    const nonconformant = checkDeliveryRecord(missing);
    expect(!nonconformant.ok && nonconformant.error.section).toBe("lifecycle");
  });

  it("refuses a document that is not an object", () => {
    for (const raw of [null, [], "record", 3]) {
      const check = checkDeliveryRecord(raw);
      expect(!check.ok && check.error.code).toBe("DELIVERY_INVALID");
    }
  });
});

describe("selectDeliveryReader (DCB-FR-001)", () => {
  it("gives old for a record of the old major version, such as 1.4.0", () => {
    expect(selectDeliveryReader(fixture())).toEqual({
      reader: "old",
      version: DELIVERY_RECORD_SCHEMA_VERSION,
    });
    expect(selectDeliveryReader({ ...fixture(), schemaVersion: "1.0.0" }).reader).toBe("old");
  });

  it("gives v3 for a record of major 3, of any minor", () => {
    expect(selectDeliveryReader(v3Fixture())).toEqual({ reader: "v3", version: "3.0.0" });
    expect(selectDeliveryReader({ ...v3Fixture(), contract: "3.4.1" })).toEqual({
      reader: "v3",
      version: "3.4.1",
    });
  });

  it("gives unknown for each other major, with the version it found", () => {
    expect(selectDeliveryReader({ ...v3Fixture(), contract: "4.0.0" })).toEqual({
      reader: "unknown",
      found: "4.0.0",
    });
    expect(selectDeliveryReader({ ...fixture(), schemaVersion: "2.0.0" })).toEqual({
      reader: "unknown",
      found: "2.0.0",
    });
    expect(selectDeliveryReader({ contract: "0.9.0" }).reader).toBe("unknown");
  });

  it("reads the major from the version path of $schema when no version field names one", () => {
    const rest = fixture();
    delete rest.schemaVersion;
    expect(selectDeliveryReader(rest).reader).toBe("old");
    expect(
      selectDeliveryReader({ $schema: "https://roubo.dev/schema/delivery-record/v5.0.0.json" }),
    ).toEqual({ reader: "unknown", found: "5.0.0" });
  });

  it("gives invalid with no readable version", () => {
    expect(selectDeliveryReader({}).reader).toBe("invalid");
    expect(selectDeliveryReader({ contract: "three" }).reader).toBe("invalid");
    expect(selectDeliveryReader({ contract: 3 }).reader).toBe("invalid");
    expect(selectDeliveryReader([]).reader).toBe("invalid");
    expect(selectDeliveryReader(null).reader).toBe("invalid");
    expect(selectDeliveryReader("3.0.0").reader).toBe("invalid");
  });

  it("selects the reader of an event by its version: old at major 2, v3 at major 3", () => {
    expect(selectDeliveryEventReader({ schemaVersion: "2.2.0" }).reader).toBe("old");
    expect(selectDeliveryEventReader({ contract: "3.0.0" }).reader).toBe("v3");
    expect(selectDeliveryEventReader({ schemaVersion: "1.4.0" }).reader).toBe("unknown");
    expect(selectDeliveryEventReader({ type: "unit.changed" }).reader).toBe("invalid");
  });
});

describe("checkDeliveryRecord of a record of another contract", () => {
  it("refuses a record of contract 3 with DELIVERY_VERSION_MISMATCH, so the old loader reads no v3 record", () => {
    const result = checkDeliveryRecord(v3Fixture());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("DELIVERY_VERSION_MISMATCH");
      expect(result.error.found).toBe("3.0.0");
    }
  });

  it("refuses a record of major 4 the same way", () => {
    const result = checkDeliveryRecord({ ...v3Fixture(), contract: "4.0.0" });
    expect(!result.ok && result.error.code).toBe("DELIVERY_VERSION_MISMATCH");
  });
});

describe("summarizeV3SpecDelivery", () => {
  it("names the delivery, its phase and its units done of all its units", () => {
    const read = parseDeliveryV3Record(v3Fixture());
    if (!read.ok) throw new Error(read.errors.join("; "));
    expect(summarizeV3SpecDelivery(read.data)).toEqual({
      deliveryId: "demo-delivery-3",
      lifecycleState: "running",
      unitsDone: 4,
      units: 6,
    });
  });
});
