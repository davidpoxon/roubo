import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILD_RECORD_FILENAME, readBuildRecord } from "./build-record.js";

const record = {
  recordFormat: 1,
  version: "1.2.0",
  kind: "draft",
  buildDate: "2026-01-02T03:04:05Z",
  stateFormat: 1,
  url: "https://example.com/roubo-1.2.0.zip",
  name: "1.2.0",
  notes: "",
  pub_date: "2026-01-02T03:04:05Z",
  size: 1024,
  sha256: "a".repeat(64),
};

let folder: string;
const write = (text: string) => fs.writeFileSync(path.join(folder, BUILD_RECORD_FILENAME), text);

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-build-record-"));
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("readBuildRecord", () => {
  it("reads the record of the build", () => {
    write(JSON.stringify(record));
    expect(readBuildRecord(folder)).toEqual(record);
  });

  it("gives null for a build that has no record", () => {
    expect(readBuildRecord(folder)).toBeNull();
  });

  it.each([
    ["is not JSON", "{"],
    ["has no version", JSON.stringify({ ...record, version: undefined })],
  ])("throws for a record that %s", (_reason, text) => {
    write(text);
    expect(() => readBuildRecord(folder)).toThrow(/roubo-build\.json is not valid/);
  });
});
