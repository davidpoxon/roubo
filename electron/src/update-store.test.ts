import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { UpdateRecordSchema } from "../../shared/update-contracts.js";
import { UPDATE_RECORD_FILENAME, UpdateStore } from "./update-store.js";

const CHECKED = "2026-12-31T14:02:00.000Z";

let folder: string;
let file: string;
const makeStore = () => new UpdateStore(() => folder);

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-update-store-"));
  file = path.join(folder, UPDATE_RECORD_FILENAME);
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("UpdateStore", () => {
  it("starts on the stable release channel, with no check", () => {
    expect(makeStore().get()).toEqual({ recordFormat: 1, channel: "stable", lastCheck: null });
  });

  it("keeps the release channel and the last check for the next start", () => {
    makeStore().update({ channel: "edge", lastCheck: CHECKED });
    const kept = { recordFormat: 1, channel: "edge", lastCheck: CHECKED };
    expect(makeStore().get()).toEqual(kept);
    expect(UpdateRecordSchema.parse(JSON.parse(fs.readFileSync(file, "utf-8")))).toEqual(kept);
  });

  it("leaves a field in the file that another build wrote", () => {
    const written = { recordFormat: 1, channel: "edge", lastCheck: null, notesShownFor: "0.7.0" };
    fs.writeFileSync(file, JSON.stringify(written));
    makeStore().update({ lastCheck: CHECKED });
    expect(JSON.parse(fs.readFileSync(file, "utf-8"))).toEqual({ ...written, lastCheck: CHECKED });
  });

  it("does not take a release channel or a time that it cannot read", () => {
    fs.writeFileSync(file, JSON.stringify({ channel: "beta", lastCheck: "yesterday" }));
    expect(makeStore().get()).toMatchObject({ channel: "stable", lastCheck: null });
  });

  it("starts with a new record when the file is not JSON", () => {
    const lines = expectConsole("warn", "update record not read");
    fs.writeFileSync(file, "{");
    expect(makeStore().get()).toMatchObject({ channel: "stable", lastCheck: null });
    expect(lines).toHaveLength(1);
  });

  it("keeps a change for this run when it cannot write the file, and logs no path", () => {
    const lines = expectConsole("error", "update record not written");
    fs.writeFileSync(path.join(folder, "blocked"), "");
    const store = new UpdateStore(() => path.join(folder, "blocked"));
    expectConsole("warn", "update record not read");
    store.update({ lastCheck: CHECKED });
    expect(store.get().lastCheck).toBe(CHECKED);
    expect(lines.join()).not.toContain(folder);
  });
});
