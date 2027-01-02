import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { diskWritesOf } from "../../shared/test/disk-writes.js";
import { UpdateRecordSchema } from "../../shared/update-contracts.js";
import {
  BUILD_FILENAME,
  readRunningBuild,
  UPDATE_RECORD_FILENAME,
  UpdateStore,
} from "./update-store.js";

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

  it("flushes the file before its rename", () => {
    const name = UPDATE_RECORD_FILENAME;
    expect(diskWritesOf(folder, () => makeStore().update({ channel: "edge" }))).toEqual([
      `flush ${name}.tmp`,
      `rename to ${name}`,
    ]);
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

describe("readRunningBuild", () => {
  const stamp = {
    recordFormat: 1,
    version: "0.6.1",
    kind: "stable",
    buildDate: "2026-12-21T09:00:00Z",
    stateFormat: 1,
  };
  const write = (text: string) => fs.writeFileSync(path.join(folder, BUILD_FILENAME), text);

  it("reads the kind and the build date from the file", () => {
    write(JSON.stringify(stamp));
    const { version, kind, buildDate } = stamp;
    expect(readRunningBuild(folder, "0.6.1")).toEqual({ version, kind, buildDate });
  });

  it("knows only the version of a build with no file", () => {
    expect(readRunningBuild(folder, "0.0.0")).toEqual({ version: "0.0.0" });
  });

  it.each([
    ["is not JSON", "{"],
    ["is null", "null"],
    ["has another format", JSON.stringify({ ...stamp, recordFormat: 2 })],
    ["has no version", JSON.stringify({ ...stamp, version: "" })],
    ["has another kind", JSON.stringify({ ...stamp, kind: "beta" })],
    ["has no build date", JSON.stringify({ ...stamp, buildDate: undefined })],
  ])("knows only the version, and says so with no path, when the file %s", (_how, text) => {
    const lines = expectConsole("error", "so Roubo offers no update");
    write(text);
    expect(readRunningBuild(folder, "0.6.1")).toEqual({ version: "0.6.1" });
    expect(lines).toHaveLength(1);
    expect(lines.join()).not.toContain(folder);
  });
});
