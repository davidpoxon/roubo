// The record loader's path handling for a Spec Bench: the record is read from
// `.specifications/<slug>/` inside the bench workspace (SB-FR-002, SB-FR-009).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deliveryV3Record, retiredDeliveryRecord } from "../../shared/test/delivery.js";
import { writeDeliveryRecord } from "../test/delivery-workspace.js";
import {
  DELIVERY_RECORD_MAX_BYTES,
  deliverySpecFolder,
  readBenchDeliveryRecordContract,
} from "./delivery-record-loader.js";

const SLUG_FOLDER = path.join(".specifications", "fixture-spec");
const focusedSpecPath = "/repo/.specifications/fixture-spec";

let tmp: string;
let workspace: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-record-loader-"));
  workspace = path.join(tmp, "workspace");
  fs.mkdirSync(workspace);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const read = (over: { workspacePath?: string; focusedSpecPath?: string } = {}) =>
  readBenchDeliveryRecordContract({ workspacePath: workspace, focusedSpecPath, ...over });

describe("readBenchDeliveryRecordContract", () => {
  it("resolves the spec folder of the slug inside the bench workspace", () => {
    expect(deliverySpecFolder({ workspacePath: workspace, focusedSpecPath })).toBe(
      path.join(workspace, SLUG_FOLDER),
    );
  });

  it("answers none while the workspace, or its spec folder, is not there yet", () => {
    expect(read()).toEqual({ reader: "none" });
    expect(read({ workspacePath: path.join(tmp, "not-provisioned") })).toEqual({ reader: "none" });
  });

  it("answers v3 with the record of contract 3", () => {
    const record = deliveryV3Record();
    writeDeliveryRecord(path.join(workspace, SLUG_FOLDER), record);
    expect(read()).toEqual({ reader: "v3", version: record.contract, record });
  });

  it("answers none for a record of the retired major, which no kernel can continue", () => {
    writeDeliveryRecord(path.join(workspace, SLUG_FOLDER), retiredDeliveryRecord());
    expect(read()).toEqual({ reader: "none" });
  });

  it("answers invalid for a record over the size limit, and for one that is not JSON", () => {
    const file = path.join(workspace, SLUG_FOLDER, "delivery-observation.json");
    writeDeliveryRecord(path.join(workspace, SLUG_FOLDER), deliveryV3Record());
    fs.appendFileSync(file, " ".repeat(DELIVERY_RECORD_MAX_BYTES));
    expect(read()).toMatchObject({ reader: "invalid", error: expect.stringMatching(/byte limit/) });
    fs.writeFileSync(file, "{");
    expect(read()).toMatchObject({
      reader: "invalid",
      error: expect.stringMatching(/not valid JSON/),
    });
  });

  it("refuses a focused spec path whose slug fails the allowlist", () => {
    expect(read({ focusedSpecPath: "/repo/.specifications/Bad Slug" })).toMatchObject({
      reader: "invalid",
    });
  });

  it("refuses a workspace spec folder that is a symlink out of the workspace", () => {
    const outside = path.join(tmp, "outside");
    writeDeliveryRecord(path.join(outside, "fixture-spec"), deliveryV3Record());
    fs.symlinkSync(outside, path.join(workspace, ".specifications"));
    expect(read()).toMatchObject({ reader: "invalid" });
  });
});
