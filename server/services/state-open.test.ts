import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expectConsole } from "../../shared/test/console.js";
import { openServerState, readServerBuild } from "./state-open.js";

let folder = "";

vi.mock("./state.js", () => ({ getRouboDir: () => path.join(folder, "state") }));

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-state-open-"));
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

function put(file: string, content: unknown): void {
  const target = path.join(folder, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(content));
}

describe("readServerBuild", () => {
  const packaged = () => path.join(folder, "resources", "server", "dist");
  // What the release job knows before it packages the app: no size and no digest.
  const record = {
    recordFormat: 1,
    version: "0.6.1",
    kind: "stable",
    buildDate: "2026-01-02T03:04:05Z",
    stateFormat: 1,
  };

  it("reads the build record of a release", () => {
    put("resources/roubo-build.json", record);

    expect(readServerBuild(packaged())).toEqual({
      version: "0.6.1",
      buildDate: "2026-01-02T03:04:05Z",
    });
  });

  it("gives only the version of an app that was packaged with no build record", () => {
    put("package.json", { version: "0.6.1" });

    expect(readServerBuild(packaged())).toEqual({ version: "0.6.1" });
  });

  it("gives only the version for a build record that is not valid, and says so", () => {
    put("package.json", { version: "0.6.1" });
    put("resources/roubo-build.json", { ...record, buildDate: "yesterday" });
    expectConsole("warn", "roubo-build.json is not valid");

    expect(readServerBuild(packaged())).toEqual({ version: "0.6.1" });
  });

  it.each(["server", "server/dist"])("gives the version of the checkout for %s", (moduleDir) => {
    put("package.json", { version: "0.0.0" });

    expect(readServerBuild(path.join(folder, moduleDir))).toEqual({ version: "0.0.0" });
  });
});

describe("openServerState", () => {
  it("names a state file that a loss of power left empty", () => {
    openServerState(folder);
    fs.writeFileSync(path.join(folder, "state", "state.json"), "");
    const warned = expectConsole("warn", "the state file state.json is empty");

    openServerState(folder);

    expect(warned).toHaveLength(1);
  });

  it("starts also with a state file that it cannot read", () => {
    const agents = path.join(folder, "state", "agents");
    fs.mkdirSync(agents, { recursive: true });
    openServerState(folder);
    fs.symlinkSync("loop.yaml", path.join(agents, "loop.yaml"));
    expectConsole("warn", "not each state file could be checked for its content");

    expect(() => openServerState(folder)).not.toThrow();
  });
});
