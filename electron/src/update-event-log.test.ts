import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UPDATE_LOG_FILENAME, UpdateEventLog } from "./update-event-log.js";

let folder: string;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-update-log-"));
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("UpdateEventLog", () => {
  it("makes its folder and adds one line for each event, also after a restart", () => {
    const logs = path.join(folder, "logs");
    new UpdateEventLog(logs).write("check", { channel: "stable" });
    // A text with a line break stays on the line of its event.
    new UpdateEventLog(logs).write("check-result", { head: "0.6.2\n0.6.3" });
    const lines = fs.readFileSync(path.join(logs, UPDATE_LOG_FILENAME), "utf-8").split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0])).toEqual({
      at: expect.stringMatching(/^\d{4}-.*Z$/) as string,
      event: "check",
      channel: "stable",
    });
    expect(JSON.parse(lines[1])).toMatchObject({ event: "check-result", head: "0.6.2\n0.6.3" });
  });

  it("does not stop the updater when it cannot write", () => {
    fs.writeFileSync(path.join(folder, "logs"), "");
    const log = new UpdateEventLog(path.join(folder, "logs"));
    expect(() => log.write("check")).not.toThrow();
  });
});
