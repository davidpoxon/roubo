import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { diskWritesOf } from "../../shared/test/disk-writes.js";
import { atomicWrite } from "./state.js";

it("atomicWrite flushes a state file before its rename", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-state-write-"));
  const file = path.join(folder, "state.json");

  const calls = diskWritesOf(folder, () => atomicWrite(file, '{"benches":[]}', 0o600));

  expect(calls).toEqual(["flush state.json.tmp", "rename to state.json"]);
  expect(fs.readFileSync(file, "utf-8")).toBe('{"benches":[]}');
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
});
