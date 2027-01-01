import { describe, it, expect } from "vitest";
import {
  buildDeliveryLaunchDescriptor,
  deliveryRoutePaths,
  selectDeliveryReader,
  summarizeV3SpecDelivery,
} from "./delivery-bench";
import { deliveryV3Record, retiredDeliveryRecord } from "./test/delivery";

describe("buildDeliveryLaunchDescriptor", () => {
  it("carries eventUrl, controlsUrl and the token as data", () => {
    const descriptor = buildDeliveryLaunchDescriptor({
      origin: "http://127.0.0.1:3335/",
      projectId: "demo",
      benchId: 4,
      token: "t0ken",
    });
    expect(descriptor).toEqual({
      eventUrl: "http://127.0.0.1:3335/api/hooks/delivery-event?projectId=demo&benchId=4",
      controlsUrl: "http://127.0.0.1:3335/api/hooks/delivery-controls?projectId=demo&benchId=4",
      token: "t0ken",
    });
    expect(descriptor).not.toHaveProperty("resume");
  });

  it("carries the resume argument only when one is given", () => {
    const descriptor = buildDeliveryLaunchDescriptor({
      origin: "http://127.0.0.1:3335",
      projectId: "demo",
      benchId: 4,
      token: "t0ken",
      resume: "demo-delivery-1",
    });
    expect(descriptor.resume).toBe("demo-delivery-1");
  });

  it("SB-TC-079: carries the decision mode as data only when one is given", () => {
    const input = {
      origin: "http://127.0.0.1:3335",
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

describe("selectDeliveryReader (DCB-FR-001)", () => {
  it("gives none for a record of the retired major 1, such as 1.4.0", () => {
    expect(selectDeliveryReader(retiredDeliveryRecord())).toEqual({ reader: "none" });
    expect(selectDeliveryReader({ ...retiredDeliveryRecord(), schemaVersion: "1.0.0" })).toEqual({
      reader: "none",
    });
  });

  it("gives v3 for a record of major 3, of any minor", () => {
    expect(selectDeliveryReader(deliveryV3Record())).toEqual({ reader: "v3", version: "3.0.0" });
    expect(selectDeliveryReader({ ...deliveryV3Record(), contract: "3.4.1" })).toEqual({
      reader: "v3",
      version: "3.4.1",
    });
  });

  it("gives unknown for each other major, with the version it found", () => {
    expect(selectDeliveryReader({ ...deliveryV3Record(), contract: "4.0.0" })).toEqual({
      reader: "unknown",
      found: "4.0.0",
    });
    expect(selectDeliveryReader({ ...retiredDeliveryRecord(), schemaVersion: "2.0.0" })).toEqual({
      reader: "unknown",
      found: "2.0.0",
    });
    expect(selectDeliveryReader({ contract: "0.9.0" }).reader).toBe("unknown");
  });

  it("reads the major from the version path of $schema when no version field names one", () => {
    const rest = retiredDeliveryRecord();
    delete rest.schemaVersion;
    expect(selectDeliveryReader(rest).reader).toBe("none");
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
});

describe("summarizeV3SpecDelivery", () => {
  it("names the delivery, its phase and its units done of all its units", () => {
    expect(summarizeV3SpecDelivery(deliveryV3Record())).toEqual({
      deliveryId: "demo-delivery-3",
      lifecycleState: "running",
      unitsDone: 4,
      units: 6,
    });
  });
});
