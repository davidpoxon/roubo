import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emptyStateFiles,
  markGoodStart,
  openState,
  runDowns,
  type OpenStateResult,
  type StateFormatRecord,
} from "./state-runner.js";
import { diskWritesOf } from "./test/disk-writes.js";
import { HEAD_FORMAT, STEPS, type StateFiles, type Step } from "./state-steps/registry.js";
import { returnStatement } from "./state-steps/return-statement.js";

const BUILD = { version: "0.6.0", buildDate: "2026-01-02T03:04:05Z" };
const OLDER_BUILD = { version: "0.5.0", buildDate: "2025-01-02T03:04:05Z" };

const PROJECTS = { projects: [{ id: "demo", repoPath: "/repos/demo" }] };

let home: string;
let folder: string;
let userData: string;

const { fsyncSync } = fs;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-state-"));
  folder = path.join(home, "state");
  userData = path.join(home, "data");
  fs.mkdirSync(folder);
  fs.mkdirSync(userData);
  // A real flush takes milliseconds, and the tests of a fault at each write make thousands.
  // No spy, because the tests put their own spy on it.
  fs.fsyncSync = () => undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.fsyncSync = fsyncSync;
  fs.rmSync(home, { recursive: true, force: true });
});

function put(file: string, text: string, mode = 0o644, root = folder): void {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  fs.chmodSync(target, mode);
}

const json = (file: string, root = folder): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(path.join(root, file), "utf-8")) as Record<string, unknown>;

const record = (root = folder) => json("state-format.json", root) as unknown as StateFormatRecord;

const exists = (file: string, root = folder) => fs.existsSync(path.join(root, file));

/** The digest and the mode of each file below a folder, without the files of the runner. */
function digests(root = folder): Record<string, string> {
  const files = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => {
      const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      return [
        path.relative(root, file),
        `${digest} ${(fs.statSync(file).mode & 0o777).toString(8)}`,
      ];
    })
    .filter(([file]) => !/^state-(copy|format)/.test(file));
  return Object.fromEntries(files.sort(([a], [b]) => (a < b ? -1 : 1))) as Record<string, string>;
}

/** State of an older format, in bytes that the runner itself would not write. */
function putState(format: number): void {
  put("settings.json", `{"theme":"dark",  "trail": ""}`);
  put("projects.json", JSON.stringify(PROJECTS));
  put("auth.json", `{"githubToken":"secret-token"}`, 0o600);
  put("permissions/demo.json", `{ "allow": [] }`);
  put("integrations/_global/github-com.yaml", "# a comment\nschemaVersion: 1\n");
  if (format > 0) putFormat(format);
}

const putFormat = (format: number) =>
  put("state-format.json", JSON.stringify({ recordFormat: 1, format, writtenBy: OLDER_BUILD }));

/** Adds the number of the step to `trail` of settings.json, and its down takes it away. */
function trailStep(to: number): Step {
  const change = (files: StateFiles, edit: (trail: string) => string): StateFiles =>
    new Map(
      [...files].map(([file, content]) => {
        const settings = content as { trail: string };
        return [file, { ...settings, trail: edit(settings.trail) }];
      }),
    );
  return {
    to,
    title: `trail ${to}`,
    root: "roubo",
    touches: ["settings.json"],
    up: vi.fn((files: StateFiles) => change(files, (trail) => `${trail}${to}`)),
    down: vi.fn((files: StateFiles) => change(files, (trail) => trail.slice(0, -1))),
    drops: [],
  };
}

/** Moves the permissions of each project into settings.json, and its down moves them back. */
const moveStep: Step = {
  to: 5,
  title: "permissions of each project",
  root: "roubo",
  touches: ["settings.json", "permissions"],
  up: (files) => {
    const { "settings.json": settings, ...permissions } = Object.fromEntries(files);
    return new Map([["settings.json", { ...(settings as object), permissions }]]);
  },
  down: (files) => {
    const { permissions, ...settings } = files.get("settings.json") as {
      permissions: Record<string, unknown>;
    };
    return new Map([["settings.json", settings], ...Object.entries(permissions)]);
  },
  drops: [],
};

const failingStep = (to: number, side: "up" | "down"): Step => {
  const fail = () => {
    throw new Error("The layout has no windows");
  };
  const step = trailStep(to);
  return side === "up" ? ({ ...step, up: fail } as Step) : ({ ...step, down: fail } as Step);
};

const oneWayStep: Step = {
  to: 1,
  title: "number",
  root: "roubo",
  touches: [],
  up: (files) => files,
  oneWay: "No way back.",
};

const trailSteps = () => [oneWayStep, trailStep(2), trailStep(3), trailStep(4), trailStep(5)];

function upRuns(steps: readonly Step[]): number[] {
  return steps
    .filter((step) => vi.isMockFunction(step.up) && step.up.mock.calls.length > 0)
    .map((step) => step.to);
}

const log = vi.fn();

function open(steps?: readonly Step[], build: { version: string; buildDate?: string } = BUILD) {
  return openState({ roots: { roubo: folder }, build, log, steps });
}

const WRITES = [
  "mkdirSync",
  "writeFileSync",
  "chmodSync",
  "fsyncSync",
  "renameSync",
  "rmSync",
] as const;

/** Makes the write with this number fail, and with `forEver` each later one too. Gives the number of writes. */
function failAtWrite(number: number, forEver = false): { count: number; stop: () => void } {
  const seen = { count: 0, stop: () => spies.forEach((spy) => spy.mockRestore()) };
  const spies = WRITES.map((name) => {
    const real = fs[name] as (...args: unknown[]) => unknown;
    return vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
      seen.count += 1;
      if (seen.count === number || (forEver && seen.count > number)) {
        throw Object.assign(new Error(`ENOSPC: no space left on device, open '${args[0]}'`), {
          code: "ENOSPC",
        });
      }
      return real.apply(fs, args);
    }) as never);
  });
  return seen;
}

/** Runs the call with a fault at its first write, then at its second one, up to its last one. */
function forEachWrite(
  prepare: () => void,
  call: () => { status: string },
  check: (result: { status: string }, number: number) => void,
  forEver = false,
): number {
  for (let number = 1; ; number += 1) {
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder);
    prepare();
    const fault = failAtWrite(number, forEver);
    const result = call();
    fault.stop();
    if (fault.count < number) return number - 1;
    check(result, number);
  }
}

beforeEach(() => log.mockReset());

describe("openState", () => {
  it("runs each step above the format of the state one time and in order", () => {
    putState(3);
    const steps = trailSteps();

    expect(open(steps)).toEqual({ status: "ready" });

    expect(json("settings.json")).toEqual({ theme: "dark", trail: "45" });
    expect(upRuns(steps)).toEqual([4, 5]);
    expect(record()).toMatchObject({ recordFormat: 1, format: 5, writtenBy: BUILD });
    expect(log.mock.calls).toEqual([
      ["step", { kind: "up", step: "4", result: "done" }],
      ["step", { kind: "up", step: "5", result: "done" }],
    ]);

    expect(open(steps)).toEqual({ status: "ready" });
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("writes only the files that a step changes, and keeps their mode", () => {
    putState(4);
    fs.chmodSync(path.join(folder, "settings.json"), 0o600);
    const before = digests();

    expect(open([...trailSteps().slice(0, 4), moveStep])).toEqual({ status: "ready" });

    const after = digests();
    expect(Object.keys(before).filter((file) => after[file] !== before[file])).toEqual([
      "permissions/demo.json",
      "settings.json",
    ]);
    expect(after["permissions/demo.json"]).toBeUndefined();
    expect(after["settings.json"]).toMatch(/ 600$/);
    expect(json("settings.json")).toMatchObject({
      permissions: { "permissions/demo.json": { allow: [] } },
    });
  });

  it("flushes the copy, then each new file, then the record, each before its rename", () => {
    putState(4);
    const calls = diskWritesOf(folder, () => open(trailSteps()));

    const record = ["flush state-format.json.tmp", "rename to state-format.json"];
    const copies = Object.keys(digests(path.join(folder, "state-copy")));
    expect(calls.slice(0, copies.length).sort()).toEqual(
      copies.map((file) => `flush state-copy/${file}`).sort(),
    );
    expect(calls.slice(copies.length)).toEqual([
      ...record,
      "flush settings.json.tmp",
      "rename to settings.json",
      ...record,
    ]);
  });

  it("opens state of its own format that has an empty file, which emptyStateFiles names", () => {
    putState(HEAD_FORMAT);
    put("settings.json", "");
    put("integrations/demo.yaml", "");

    expect(open()).toEqual({ status: "ready" });
    expect(emptyStateFiles({ roots: { roubo: folder } }).sort()).toEqual([
      "integrations/demo.yaml",
      "settings.json",
    ]);
  });

  it("PU-TC-052: adopts state with no format number by a step that no return can pass", () => {
    putState(0);
    const before = digests();

    expect(open()).toEqual({ status: "ready" });

    expect(record()).toMatchObject({ format: HEAD_FORMAT, writtenBy: BUILD });
    expect(digests()).toEqual(before);
    expect(STEPS[0].oneWay).toMatch(/\w/);
    expect(STEPS[0].down).toBeUndefined();
    expect(returnStatement(HEAD_FORMAT, 0).blocked).toBe(true);
  });

  it("PU-TC-053: keeps one safety copy until the first good start", () => {
    putState(3);
    const before = digests();
    const steps = trailSteps();
    const copy = path.join(folder, "state-copy");

    open(steps);
    expect(fs.statSync(copy).mode & 0o777).toBe(0o700);
    expect(digests(copy)).toEqual(before);
    expect(record().transition).toMatchObject({ kind: "up", from: 3, to: 5 });

    markGoodStart({ roots: { roubo: folder } });
    expect(exists("state-copy")).toBe(false);
    expect(record()).toEqual({ recordFormat: 1, format: 5, writtenBy: BUILD });

    runDowns({ roots: { roubo: folder }, targetFormat: 4, log, steps });
    const between = digests();
    runDowns({ roots: { roubo: folder }, targetFormat: 3, log, steps });
    expect(fs.readdirSync(folder).filter((name) => name.includes("copy"))).toEqual(["state-copy"]);
    expect(digests(copy)).toEqual(between);
    expect(record().transition).toMatchObject({ kind: "down", from: 4, to: 3 });
  });

  it("changes nothing in state of a newer format, and names the build that wrote it", () => {
    putState(7);
    const before = { ...digests(), record: record() };

    expect(open(trailSteps())).toEqual({ status: "newer", found: 7, writtenBy: OLDER_BUILD });

    expect({ ...digests(), record: record() }).toEqual(before);
    expect(exists("state-copy")).toBe(false);
  });

  it("starts on no state whose format record it cannot read", () => {
    putState(3);
    put("state-format.json", `{"recordFormat":1,`);
    const before = digests();

    expect(open(trailSteps())).toEqual({
      status: "failed",
      step: 5,
      reason: "state-format.json does not parse",
    });
    expect(digests()).toEqual(before);
  });

  it("PU-TC-056: runs no step on the production state for a build with no build record", () => {
    folder = path.join(home, ".roubo");
    vi.spyOn(os, "homedir").mockReturnValue(home);
    putState(3);
    const before = digests();
    const steps = trailSteps();
    const unstamped = { version: "0.6.0" };

    const older = open(steps, unstamped);
    expect(older).toMatchObject({ status: "failed", step: 4 });
    expect(upRuns(steps)).toEqual([]);
    expect(digests()).toEqual(before);
    expect(record().format).toBe(3);

    open(steps);
    const atHead = digests();
    const next = trailSteps();
    expect(open(next, unstamped)).toEqual({ status: "ready" });
    expect(upRuns(next)).toEqual([]);
    expect(digests()).toEqual(atHead);
  });

  it("holds back a build with no build record when only a step names the file", () => {
    folder = path.join(home, ".roubo");
    vi.spyOn(os, "homedir").mockReturnValue(home);
    put("old-settings.json", "{}");
    const renameStep: Step = { ...trailStep(2), touches: ["old-settings.json", "settings.json"] };

    expect(open([oneWayStep, renameStep], { version: "0.6.0" }).status).toBe("failed");
    expect(json("old-settings.json")).toEqual({});
  });

  it("runs the steps of a build with no build record on the state of a checkout", () => {
    putState(3);

    expect(open(trailSteps(), { version: "0.6.0" })).toEqual({ status: "ready" });
    expect(record()).toMatchObject({ format: 5, writtenBy: { version: "0.6.0" } });
  });

  it("gives a root with no state file its number and runs no step there", () => {
    const steps = trailSteps();

    expect(open(steps)).toEqual({ status: "ready" });
    expect(upRuns(steps)).toEqual([]);
    expect(record()).toEqual({ recordFormat: 1, format: 5, writtenBy: BUILD });
  });
});

describe("a step that fails", () => {
  it("leaves each file and the number of each root as they were", () => {
    putState(3);
    put("window-layout.json", `{"version":1}`, 0o644, userData);
    const steps: Step[] = [
      ...trailSteps().slice(0, 4),
      {
        ...failingStep(5, "up"),
        root: "userData",
        touches: ["window-layout.json"],
      } as Step,
    ];
    const before = [digests(), digests(userData)];

    const result = openState({ roots: { roubo: folder, userData }, build: BUILD, log, steps });

    expect(result).toEqual({
      status: "failed",
      step: 5,
      title: "trail 5",
      reason: "The layout has no windows",
    });
    expect([digests(), digests(userData)]).toEqual(before);
    expect(record()).toEqual({ recordFormat: 1, format: 3, writtenBy: OLDER_BUILD });
    expect(exists("state-format.json", userData)).toBe(false);
    expect(exists("state-copy") || exists("state-copy", userData)).toBe(false);
    expect(log.mock.calls).toEqual([
      ["step", { kind: "up", step: "4", result: "undone" }],
      ["step", { kind: "up", step: "5", result: "failed" }],
    ]);
  });

  it("names neither the folder nor the content of a file in its reason", () => {
    putState(3);
    put("settings.json", `secret-token`);
    expect(open(trailSteps())).toMatchObject({ reason: "settings.json does not parse" });

    putState(3);
    failAtWrite(1);
    const { reason } = open(trailSteps()) as Extract<OpenStateResult, { status: "failed" }>;
    expect(reason).toMatch(/^ENOSPC/);
    expect(reason).not.toContain(folder);
  });

  // One test for each step, and one retry with the later steps. So the time of a test stays
  // almost the same when more steps come.
  it.each(STEPS)(
    "PU-TC-058: leaves each state file as it was, for a fault at each write of step $to",
    ({ to }) => {
      const steps = STEPS.slice(0, to);
      const formatBefore = to - 1;
      let before: Record<string, string> = {};
      const prepare = () => {
        putState(formatBefore);
        before = digests();
      };
      const writes = forEachWrite(
        prepare,
        () => open(steps),
        (result) => {
          expect(result).toMatchObject({ status: "failed", step: to });
          expect(digests()).toEqual(before);
          expect(exists("state-format.json") ? record().format : 0).toBe(formatBefore);
        },
      );
      expect(writes).toBeGreaterThan(0);

      fs.rmSync(folder, { recursive: true });
      fs.mkdirSync(folder);
      prepare();
      const fault = failAtWrite(writes);
      expect(open(steps).status).toBe("failed");
      fault.stop();
      expect(open()).toEqual({ status: "ready" });
      expect(record().format).toBe(HEAD_FORMAT);
    },
  );

  it("leaves both roots as they were for a fault at each write", () => {
    const steps: Step[] = [
      ...trailSteps().slice(0, 4),
      { ...trailStep(5), root: "userData", touches: ["window-layout.json"] },
    ];
    let before: Record<string, string>[] = [];
    const writes = forEachWrite(
      () => {
        fs.rmSync(userData, { recursive: true });
        put("window-layout.json", `{"trail":""}`, 0o644, userData);
        put("settings.json", `{"trail": ""}`);
        putFormat(3);
        before = [digests(), digests(userData)];
      },
      () => openState({ roots: { roubo: folder, userData }, build: BUILD, log, steps }),
      (result) => {
        expect(result.status).toBe("failed");
        expect([digests(), digests(userData)]).toEqual(before);
        expect(record().format).toBe(3);
        expect(exists("state-format.json", userData)).toBe(false);
      },
    );
    expect(writes).toBeGreaterThan(20);
  });

  it("goes on at the next start when the disk also refuses the way back", () => {
    const steps = [...trailSteps().slice(0, 4), moveStep];
    const prepare = () => {
      put("settings.json", `{"trail": ""}`);
      put("permissions/demo.json", `{ "allow": [] }`);
      putFormat(4);
    };
    prepare();
    open(steps);
    const done = digests();

    const writes = forEachWrite(
      prepare,
      () => open(steps),
      (result) => {
        expect(result.status).toBe("failed");
        expect(open(steps)).toEqual({ status: "ready" });
        expect(digests()).toEqual(done);
      },
      true,
    );
    expect(writes).toBeGreaterThan(15);
  });

  /** Stops the last write of openState, so each state file is new and the number is not. */
  const interrupt = (steps: readonly Step[]) => {
    putState(3);
    const all = failAtWrite(Infinity);
    open(steps);
    all.stop();
    putState(3);
    const interruption = failAtWrite(all.count, true);
    expect(open(steps).status).toBe("failed");
    interruption.stop();
    expect(json("settings.json")).toMatchObject({ trail: "45" });
  };

  it("keeps each edit since an interruption when it puts the copy back", () => {
    const steps = trailSteps();
    interrupt(steps);
    put("settings.json.edited", "an earlier edit");
    put("settings.json", `{"theme":"light","trail":"45"}`);
    put("auth.json", `{"githubToken":"new-token"}`, 0o600);

    expect(open(steps)).toEqual({ status: "ready" });

    expect(json("settings.json")).toEqual({ theme: "dark", trail: "45" });
    expect(json("settings.json.edited-2")).toEqual({ theme: "light", trail: "45" });
    expect(fs.readFileSync(path.join(folder, "settings.json.edited"), "utf-8")).toBe(
      "an earlier edit",
    );
    expect(json("auth.json")).toEqual({ githubToken: "new-token" });
  });

  it("leaves an edited file in its place when the safety copy is damaged", () => {
    const steps = trailSteps();
    interrupt(steps);
    put("settings.json", `{"theme":"light"}`);
    put("state-copy/settings.json", "{}");

    expect(open(steps)).toMatchObject({
      status: "failed",
      reason: "The safety copy of settings.json is damaged",
    });
    expect(json("settings.json")).toEqual({ theme: "light" });
  });

  it("closes the transition before it deletes the copy, so no open one is without its copy", () => {
    putState(3);
    open(trailSteps());
    const remove = vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw new Error("The disk refuses");
    });

    expect(() => markGoodStart({ roots: { roubo: folder } })).toThrow("The disk refuses");
    remove.mockRestore();

    expect(record()).toEqual({ recordFormat: 1, format: 5, writtenBy: BUILD });
  });
});

describe("runDowns", () => {
  const down = (targetFormat: number, steps: readonly Step[]) =>
    runDowns({ roots: { roubo: folder }, targetFormat, log, steps });

  it("runs the down steps from the newest one, and keeps the copy for the older build", () => {
    putState(3);
    const steps = [...trailSteps().slice(0, 4), moveStep];
    open(steps);
    markGoodStart({ roots: { roubo: folder } });
    log.mockReset();

    expect(down(3, steps)).toEqual({ status: "ready" });

    expect(json("settings.json")).toEqual({ theme: "dark", trail: "" });
    expect(json("permissions/demo.json")).toEqual({ allow: [] });
    expect(log.mock.calls).toEqual([
      ["step", { kind: "down", step: "5", result: "done" }],
      ["step", { kind: "down", step: "4", result: "done" }],
    ]);
    expect(open(steps.slice(0, 3), OLDER_BUILD)).toEqual({ status: "ready" });
    expect(exists("state-copy")).toBe(true);
  });

  it("runs the down steps of an update whose server never started", () => {
    putState(3);
    open(trailSteps());
    expect(json("settings.json")).toMatchObject({ trail: "45" });
    expect(down(3, trailSteps())).toEqual({ status: "ready" });
    expect(json("settings.json")).toMatchObject({ trail: "" });
    expect(record().format).toBe(3);
  });

  it("puts the copy back when a down step fails", () => {
    putState(5);
    const before = digests();
    const steps = trailSteps();
    steps[3] = failingStep(4, "down");

    expect(down(3, steps)).toEqual({
      status: "failed",
      step: 4,
      title: "trail 4",
      reason: "The layout has no windows",
    });
    expect(digests()).toEqual(before);
    expect(record()).toEqual({ recordFormat: 1, format: 5, writtenBy: OLDER_BUILD });
    expect(exists("state-copy")).toBe(false);
  });

  it("leaves each state file as it was for a fault at each write", () => {
    const steps = trailSteps();
    let before: Record<string, string> = {};
    const writes = forEachWrite(
      () => {
        putState(5);
        put("settings.json", `{"trail":"45"}`);
        before = digests();
      },
      () => down(3, steps),
      (result) => {
        expect(result.status).toBe("failed");
        expect(digests()).toEqual(before);
        expect(record().format).toBe(5);
      },
    );
    expect(writes).toBeGreaterThan(0);
  });

  it("changes nothing when a one-way step stands between the two formats", () => {
    putState(3);
    const before = digests();

    expect(down(0, trailSteps())).toEqual({ status: "failed", step: 1, reason: "No way back." });
    expect(digests()).toEqual(before);
    expect(exists("state-copy")).toBe(false);
  });
});

describe("PU-TC-048: a start after an install of a return that aborted", () => {
  const abortedReturn = () => {
    putState(3);
    const steps = trailSteps();
    open(steps);
    markGoodStart({ roots: { roubo: folder } });
    const before = digests();
    expect(runDowns({ roots: { roubo: folder }, targetFormat: 3, log, steps }).status).toBe(
      "ready",
    );
    return { before, steps: trailSteps() };
  };

  it("puts the copy back when no state file changed", () => {
    const { before, steps } = abortedReturn();
    expect(digests()).not.toEqual(before);

    expect(open(steps)).toEqual({ status: "ready" });

    expect(digests()).toEqual(before);
    expect(record()).toEqual({ recordFormat: 1, format: 5, writtenBy: BUILD });
    expect(upRuns(steps)).toEqual([]);
    expect(exists("state-copy")).toBe(false);
  });

  it("runs the up steps when a state file changed, and keeps the change", () => {
    const { steps } = abortedReturn();
    put("settings.json", `{"theme":"light","trail":""}`);

    expect(open(steps)).toEqual({ status: "ready" });

    expect(json("settings.json")).toEqual({ theme: "light", trail: "45" });
    expect(steps.slice(3).map((step) => vi.mocked(step.up).mock.calls.length)).toEqual([1, 1]);
    expect(record().format).toBe(5);
  });

  it("takes a new state file as a change", () => {
    const { steps } = abortedReturn();
    put("permissions/other.json", "{}");

    open(steps);

    expect(upRuns(steps)).toEqual([4, 5]);
    expect(json("permissions/other.json")).toEqual({});
  });
});
