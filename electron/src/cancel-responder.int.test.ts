import { hash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as runner from "../../shared/state-runner.js";
import type { Step } from "../../shared/state-steps/registry.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";
import { CANCEL_LIMIT_MS, CancelResponder } from "./cancel-responder.js";
import { QuitPipeline } from "./shutdown.js";
import { UPDATE_LOG_FILENAME, UpdateEventLog } from "./update-event-log.js";
import { UpdateStore } from "./update-store.js";
import { UpdaterController } from "./updater-controller.js";

// The cancel of a build that is ready, and the returns that end with one. The sockets are
// real. The native updater is a fake that sends the request of a check as the real one does.

/** What the native updater asked of this machine, with the status of each answer. */
let answers: { url: string; status: number }[];

class FakeUpdater extends EventEmitter {
  url = "";
  readonly quitAndInstall = vi.fn();
  setFeedURL = vi.fn(({ url }: { url: string }) => void (this.url = url));
  checkForUpdates = vi.fn(() => {
    if (!this.url.startsWith("http://127.0.0.1:")) return;
    void fetch(this.url).then(({ status }) => {
      answers.push({ url: this.url, status });
      this.emit(status === 204 ? "update-not-available" : "error", new Error("no answer"));
    });
  });
}

beforeEach(() => void (answers = []));

afterEach(() => vi.useRealTimers());

describe("CancelResponder", () => {
  it("answers one GET / on 127.0.0.1 with 204, and then no request", async () => {
    const updater = new FakeUpdater();
    const listen = vi.spyOn(net.Server.prototype, "listen");
    expect(await new CancelResponder(updater).cancel()).toBe(true);
    expect(listen.mock.calls).toEqual([[0, "127.0.0.1"]]);
    listen.mockRestore();
    expect(answers).toEqual([
      { url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/) as string, status: 204 },
    ]);
    expect(updater.setFeedURL).toHaveBeenCalledWith({ url: updater.url, serverType: "default" });
    await expect(fetch(updater.url)).rejects.toThrow();
    expect(updater.eventNames()).toEqual([]);
  });

  it("keeps the answer for the check when another request comes first", async () => {
    const updater = new FakeUpdater();
    const check = updater.checkForUpdates.getMockImplementation();
    const others: number[] = [];
    updater.checkForUpdates.mockImplementation(() => {
      void (async () => {
        others.push((await fetch(`${updater.url}favicon.ico`)).status);
        others.push((await fetch(updater.url, { method: "POST" })).status);
        check?.();
      })();
    });
    expect(await new CancelResponder(updater).cancel()).toBe(true);
    expect(others).toEqual([404, 404]);
  });

  it("starts no check when the native updater refuses the address", async () => {
    const updater = new FakeUpdater();
    updater.setFeedURL.mockImplementation(() => void updater.emit("error"));
    expect(await new CancelResponder(updater).cancel()).toBe(false);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("ends after its limit when the native updater confirms nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockImplementation(() => undefined);
    const cancel = new CancelResponder(updater).cancel();
    await vi.waitFor(() => expect(updater.checkForUpdates).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(CANCEL_LIMIT_MS);
    expect(await cancel).toBe(false);
    await expect(fetch(updater.url)).rejects.toThrow();
  });
});

describe("a return that does not take place", () => {
  const STOP_LIMIT_MS = 20_000;
  const RUNNING = { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" } as const;
  const FILES = ["projects.json", "settings.json", "state.json"];
  /** The running build writes state of the format 3, and 0.5.2 reads the format 1. */
  const STEPS = [1, 2, 3].map((to): Step => ({
    to,
    title: "A step.",
    root: "roubo",
    touches: ["settings.json"],
    up: (files) => files,
    down: () => {
      if (to === 2) throw new Error("The settings have no theme");
      return new Map([["settings.json", { format: to - 1 }]]);
    },
    drops: [],
  }));
  let folder: string;

  const digests = () =>
    FILES.map((file) => hash("sha256", fs.readFileSync(path.join(folder, file))));
  const formatNumber = () =>
    (
      JSON.parse(fs.readFileSync(path.join(folder, "state-format.json"), "utf-8")) as {
        format: number;
      }
    ).format;

  /** The result of each return in updates.log, with its reason. */
  const returnResults = () =>
    fs
      .readFileSync(path.join(folder, UPDATE_LOG_FILENAME), "utf-8")
      .match(/"result":"cancel[a-z-]*","reason":"[a-z-]+"/g);

  /** 0.6.1 runs, and its first check has ended. */
  async function startRoubo(stopServer: () => Promise<void>) {
    const native = new FakeUpdater();
    const log = new UpdateEventLog(folder);
    const feed = {
      feedFormat: 1,
      channel: "stable",
      head: RUNNING.version,
      builds: [RUNNING, { ...RUNNING, version: "0.5.2", buildDate: "2026-09-22T09:00:00Z" }].map(
        (each, index) => ({
          ...each,
          url: "https://example.com/roubo.zip",
          size: 1,
          sha256: "a".repeat(64),
          stateFormat: index === 0 ? 3 : 1,
        }),
      ),
    };
    const ended = vi.fn();
    const updater = new UpdaterController({
      install: { isPackaged: true, platform: "darwin", arch: "arm64" },
      running: RUNNING,
      store: new UpdateStore(() => folder),
      log,
      fetchFeed: async () => Response.json(feed),
      nativeUpdater: native,
      loadReturnLosses: async () => () => ({ blocked: false, drops: [] }),
      quit: () => pipeline.onWillQuit({ preventDefault: () => undefined }),
      onState: () => undefined,
    });
    const runDowns = vi.fn(async (targetFormat: number) =>
      runner.runDowns({
        roots: { roubo: folder },
        targetFormat,
        log: (event, details) => log.write(event, details),
        steps: STEPS,
      }),
    );
    const relaunch = vi.fn();
    const pipeline = new QuitPipeline({
      getServer: () => ({ port: 0, shutdown: stopServer }),
      timeoutMs: STOP_LIMIT_MS,
      updater,
      runDowns,
      quitAndInstall: native.quitAndInstall,
      relaunch,
      quit: ended,
    });
    updater.start();
    await vi.waitFor(() => expect(updater.getState().phase).toBe("current"));
    return { native, updater, runDowns, relaunch, ended };
  }

  /** 0.5.2 is ready as a return, and the user applies it. */
  async function applyReturn(stopServer: () => Promise<void>) {
    const app = await startRoubo(stopServer);
    app.updater.chooseTarget("0.5.2");
    app.native.emit("update-downloaded", {}, "", "0.5.2");
    expect(app.updater.getState().ready?.version).toBe("0.5.2");
    app.updater.applyNow();
    return app;
  }

  /** Nothing installed, and the next start of Roubo says so. */
  async function expectNoReturn({ native, relaunch }: Awaited<ReturnType<typeof applyReturn>>) {
    expect(native.quitAndInstall).not.toHaveBeenCalled();
    expect(answers.map(({ status }) => status)).toEqual([204]);
    expect(relaunch).toHaveBeenCalledTimes(1);
    const { updater } = await startRoubo(async () => undefined);
    expect(updater.getState()).toMatchObject({
      phase: "current",
      failedReturn: { version: "0.5.2" },
    });
    expect(updater.getState()).not.toHaveProperty("ready");
  }

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-return-"));
    for (const file of FILES) fs.writeFileSync(path.join(folder, file), `{ "file": "${file}" }`);
    const record = { recordFormat: 1, format: 3, writtenBy: { version: "0.6.1" } };
    fs.writeFileSync(path.join(folder, "state-format.json"), JSON.stringify(record));
    allowConsole("log", "[roubo] shutting down server...");
    // The checks of each hour.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
  });

  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  it("PU-TC-047 installs nothing and leaves the state as it was when a down step fails", async () => {
    expectConsole("error", /step 2 of the return failed: The settings have no theme/);
    const before = digests();
    const app = await applyReturn(async () => undefined);
    await vi.waitFor(() => expect(app.ended).toHaveBeenCalledTimes(1));
    expect(app.runDowns.mock.calls).toEqual([[1]]);
    expect(digests()).toEqual(before);
    expect(formatNumber()).toBe(3);
    expect(returnResults()).toEqual(['"result":"cancelled","reason":"down-step"']);
    await expectNoReturn(app);
  });

  it("does not log a cancel that the native updater did not confirm", async () => {
    expectConsole("error", /step 2 of the return failed/);
    expectConsole("error", /the return to 0\.5\.2 is not cancelled/);
    const app = await startRoubo(async () => undefined);
    app.updater.chooseTarget("0.5.2");
    app.native.emit("update-downloaded", {}, "", "0.5.2");
    app.native.checkForUpdates.mockImplementation(() => void app.native.emit("error", new Error()));
    app.updater.applyNow();
    await vi.waitFor(() => expect(app.ended).toHaveBeenCalledTimes(1));
    expect(returnResults()).toEqual(['"result":"cancel-failed","reason":"down-step"']);
    expect(app.native.quitAndInstall).not.toHaveBeenCalled();
  });

  it("PU-TC-125 runs no down step and installs nothing when the server does not stop in 20 seconds", async () => {
    expectConsole("warn", /shutdown timed out after 20000ms/);
    const before = digests();
    const app = await applyReturn(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(STOP_LIMIT_MS - 1);
    expect(answers).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(app.ended).toHaveBeenCalledTimes(1));
    expect(app.runDowns).not.toHaveBeenCalled();
    expect(digests()).toEqual(before);
    expect(formatNumber()).toBe(3);
    expect(returnResults()).toEqual(['"result":"cancelled","reason":"server-stop"']);
    await expectNoReturn(app);
  });
});
