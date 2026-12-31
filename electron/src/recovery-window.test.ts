import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecoveryWindow, registerRecoveryIpc } from "./recovery-window.js";
import type { StartProblem } from "./start-gate.js";
import { UpdateStore } from "./update-store.js";

// What the window shows and the start of the app behind it are in main-start.test.ts.

vi.mock("electron", () => ({
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn() };
    on = vi.fn();
    loadFile = () => Promise.resolve();
  },
}));

const NEWER: StartProblem = { kind: "newer", writtenBy: "0.6.1" };
const SERVER: StartProblem = { kind: "server", message: "Error: no port", isStateChanged: false };
const TARGET = {
  version: "0.6.1",
  kind: "stable" as const,
  buildDate: "2026-12-21T09:00:00Z",
  size: 1,
  drops: [],
  held: false,
  blocked: false,
};

let folder: string;
let state: RouboUpdatesState;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-recovery-"));
  state = {
    support: "full",
    running: { version: "0.5.2" },
    channel: "stable",
    phase: "current",
    targets: [],
  };
});

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

function makeRecovery() {
  const store = new UpdateStore(() => folder);
  const updater = {
    getState: () => state,
    check: vi.fn(async () => undefined),
    chooseTarget: vi.fn(),
    applyNow: vi.fn(),
  };
  const recovery = new RecoveryWindow({
    running: state.running,
    store,
    updater,
    logFile: "~/updates.log",
    windowOpenHandler: () => ({ action: "deny" }),
  });
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, handler: (...args: never[]) => unknown) =>
      void handlers.set(channel, handler as (...args: unknown[]) => unknown),
  };
  registerRecoveryIpc(ipcMain, { recovery, updater, tryAgain: async () => undefined });
  const call = (name: string, ...args: unknown[]) =>
    handlers.get(`recovery:${name}`)?.({}, ...args);
  return { store, updater, recovery, call };
}

describe("the build that the recovery window offers", () => {
  it("is the one that wrote newer state, and else the one that ran before", () => {
    const { recovery, store, call } = makeRecovery();
    recovery.show(SERVER);
    expect(call("getState")).not.toHaveProperty("offered");
    store.update({ previousBuild: { version: "0.5.1" } });
    expect(call("getState")).toEqual({
      running: "0.5.2",
      problem: SERVER,
      offered: "0.5.1",
      logFile: "~/updates.log",
    });
    recovery.show(NEWER);
    expect(call("getState")).toMatchObject({ problem: NEWER, offered: "0.6.1" });
  });

  it("is none in an install that cannot update itself", () => {
    state.support = "none";
    const { recovery, call } = makeRecovery();
    recovery.show(NEWER);
    expect(call("getState")).not.toHaveProperty("offered");
  });
});

describe("the choice of a build in the recovery window", () => {
  it("waits for the check when the updater does not know the build yet", async () => {
    const { updater, call } = makeRecovery();
    updater.check.mockImplementation(async () => {
      expect(updater.chooseTarget).not.toHaveBeenCalled();
      state.targets = [TARGET];
    });
    await call("chooseTarget", "0.6.1");
    expect(updater.chooseTarget.mock.calls).toEqual([["0.6.1"]]);
    await call("chooseTarget", "0.6.1");
    expect(updater.check).toHaveBeenCalledTimes(1);
  });
});
