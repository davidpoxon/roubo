import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { StartGate, type StartGateOptions } from "./start-gate.js";
import { UpdateStore } from "./update-store.js";

// PU-TC-054, PU-TC-055 and PU-TC-063 run the gate in the whole app, in main-start.test.ts.

let folder: string;
let store: UpdateStore;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-gate-"));
  store = new UpdateStore(() => folder);
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

const refuse = () => Promise.reject(new Error("no port"));

/** A gate on state that is ready, whose server starts, unless the test says otherwise. */
function makeGate(options: Partial<StartGateOptions> = {}) {
  const runner = { openState: vi.fn(() => ({ status: "ready" as const })), markGoodStart: vi.fn() };
  const deps = {
    startServer: vi.fn(async () => ({ url: "http://127.0.0.1:4711", serverHandle: null })),
    openApp: vi.fn(async () => true),
    showProblem: vi.fn(),
    startAgain: vi.fn(),
  };
  const gate = new StartGate({
    store,
    running: { version: "0.6.1" },
    roots: () => ({ roubo: folder }),
    log: vi.fn(),
    loadRunner: async () => runner,
    ...deps,
    ...options,
  });
  return { gate, runner, ...deps };
}

const failureOf = (version: string) => ({ version, message: "Error: no port", at: "2026-01-01" });

/** The record of an update of the state that ended, and that no good start followed yet. */
const WAITING = { format: 2, transition: { to: 2 } };

describe("StartGate", () => {
  it("starts the server when the failure on record is of another build, and drops the record", async () => {
    store.update({ startFailure: failureOf("0.6.0") });
    const { gate, showProblem, openApp } = makeGate();
    await gate.start();
    expect(openApp).toHaveBeenCalledTimes(1);
    expect(showProblem).not.toHaveBeenCalled();
    expect(new UpdateStore(() => folder).get()).not.toHaveProperty("startFailure");
  });

  it("shows the failure in this process when the disk refuses its record", async () => {
    expectConsole("error", "[roubo] the server did not start: Error: no port");
    expectConsole("error", "[roubo] update record not written");
    const file = path.join(folder, "file");
    fs.writeFileSync(file, "");
    expectConsole("warn", "[roubo] update record not read");
    const { gate, showProblem, startAgain } = makeGate({
      store: new UpdateStore(() => file),
      startServer: refuse,
    });
    await gate.start();
    expect(startAgain).not.toHaveBeenCalled();
    expect(showProblem.mock.calls).toEqual([
      [{ kind: "server", message: "Error: no port", isStateChanged: false }],
    ]);
  });

  it("says that the state changed while a step waits for a good start", async () => {
    store.update({ startFailure: failureOf("0.6.1") });
    fs.writeFileSync(path.join(folder, "state-format.json"), JSON.stringify({ transition: {} }));
    const { gate, showProblem } = makeGate();
    await gate.start();
    expect(showProblem.mock.calls).toMatchObject([[{ kind: "server", isStateChanged: true }]]);
  });

  it.each([
    ["an earlier update waits for a good start", WAITING, WAITING, true],
    ["the update stopped between two files", null, { format: 1, transition: { to: 2 } }, false],
    ["the disk refused the way back", null, WAITING, false],
  ])("knows if the state is as it was when %s", async (_when, before, after, isPutBack) => {
    const file = path.join(folder, "state-format.json");
    if (before) fs.writeFileSync(file, JSON.stringify(before));
    const openState = () => {
      fs.writeFileSync(file, JSON.stringify(after));
      return { status: "failed" as const, step: 3, reason: "no space" };
    };
    const { gate, showProblem } = makeGate({
      loadRunner: async () => ({ openState, markGoodStart: vi.fn() }),
    });
    await gate.start();
    expect(showProblem.mock.calls).toMatchObject([[{ kind: "failed-step", isPutBack }]]);
  });

  it("keeps a failure to load the runner as a failed start", async () => {
    expectConsole("error", "[roubo] the server did not start: Error: no port");
    const { gate, startServer, startAgain } = makeGate({ loadRunner: refuse });
    await gate.start();
    expect(startServer).not.toHaveBeenCalled();
    expect(startAgain).toHaveBeenCalledTimes(1);
  });

  it("logs the failure without the home folder of the user", async () => {
    expectConsole("error", "[roubo] the server did not start");
    const log = vi.fn();
    const error = new Error(`EACCES: open '${path.join(os.homedir(), ".roubo", "state.json")}'`);
    await makeGate({ log, startServer: () => Promise.reject(error) }).gate.start();
    const message = "Error: EACCES: open '~/.roubo/state.json'";
    expect(log.mock.calls).toEqual([["start-failed", { version: "0.6.1", message }]]);
  });

  it("starts the server one time for two tries at once", async () => {
    const { gate, startServer } = makeGate();
    await Promise.all([gate.tryAgain(), gate.tryAgain()]);
    expect(startServer).toHaveBeenCalledTimes(1);
    await gate.tryAgain();
    expect(startServer).toHaveBeenCalledTimes(2);
  });

  it("leaves the state alone in a development run, whose server opens its own", async () => {
    const { gate, runner, openApp } = makeGate({ loadRunner: async () => null });
    await gate.start();
    expect(openApp).toHaveBeenCalledTimes(1);
    expect(runner.markGoodStart).not.toHaveBeenCalled();
  });

  it("goes on when the safety copy cannot be deleted, and names no path", async () => {
    const lines = expectConsole("warn", "the safety copy of the state was not deleted (EACCES)");
    const { gate, runner } = makeGate();
    runner.markGoodStart.mockImplementation(() => {
      throw Object.assign(new Error(`EACCES: ${folder}`), { code: "EACCES" });
    });
    await gate.start();
    expect(lines.join()).not.toContain(folder);
  });
});
