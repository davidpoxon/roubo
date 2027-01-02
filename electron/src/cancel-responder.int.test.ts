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

// The cancel of a build that is ready, by the user, by a switch to the stable release channel
// and by a return that does not take place. The sockets are real. The native updater is a fake
// that sends the request of a check as the real one does.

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
      loadReturnLosses: async () => () => ({ isOlder: false, blocked: false, drops: [] }),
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

describe("a ready build that the user does not want any more", () => {
  const STABLE = { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" } as const;
  const OLDER = { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" } as const;
  const LATER = { version: "0.6.2", kind: "stable", buildDate: "2026-12-29T09:00:00Z" } as const;
  const RUNNING_DRAFT = {
    version: "0.6.2-rc.a1b2c3d",
    kind: "draft",
    buildDate: "2026-12-27T09:00:00Z",
  } as const;
  const DRAFT = {
    ...RUNNING_DRAFT,
    version: "0.6.2-rc.b2c3d4e",
    buildDate: "2026-12-28T09:00:00Z",
  };
  interface Build {
    version: string;
    kind: "stable" | "draft";
    buildDate: string;
  }
  let folder: string;

  const feedOf = (channel: string, builds: Build[]) => ({
    feedFormat: 1,
    channel,
    head: builds[0].version,
    builds: builds.map((each) => ({
      ...each,
      url: "https://example.com/roubo.zip",
      size: 1,
      sha256: "a".repeat(64),
      stateFormat: 1,
    })),
  });

  /** Roubo runs on `channel` with these feeds, and its first check has ended. */
  async function startRoubo(
    running: Build,
    channel: "stable" | "edge",
    feeds: { stable: Build[]; edge?: Build[] },
  ) {
    const native = new FakeUpdater();
    const store = new UpdateStore(() => folder);
    store.update({ channel });
    const updater = new UpdaterController({
      install: { isPackaged: true, platform: "darwin", arch: "arm64" },
      running,
      store,
      log: new UpdateEventLog(folder),
      fetchFeed: async (url) => {
        const name = path.basename(String(url), ".json") as "stable" | "edge";
        return Response.json(feedOf(name, feeds[name] ?? []));
      },
      nativeUpdater: native,
      loadReturnLosses: async () => () => ({ isOlder: false, blocked: false, drops: [] }),
      quit: vi.fn(),
      onState: () => undefined,
    });
    updater.start();
    await vi.waitFor(() => expect(updater.getState().phase).not.toBe("checking"));
    const downloaded = (version: string) => native.emit("update-downloaded", {}, "", version);
    return { native, updater, downloaded };
  }

  const readRecord = () =>
    JSON.parse(fs.readFileSync(path.join(folder, "updates.json"), "utf-8")) as object;
  const cancels = () =>
    fs
      .readFileSync(path.join(folder, UPDATE_LOG_FILENAME), "utf-8")
      .match(/"event":"(apply|return)".*$/gm)
      ?.map((line) => line.replaceAll('"', ""));
  const pointedAt = ({ setFeedURL }: FakeUpdater) =>
    setFeedURL.mock.calls.map(([{ url }]) => path.basename(url, ".json"));
  const statuses = () => answers.map(({ status }) => status);

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-cancel-"));
    // The checks of each hour.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
  });

  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  it("PU-TC-045 deletes the return that the user cancels, and a quit then installs nothing", async () => {
    const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    expect(updater.getState().phase).toBe("ready");
    // The second press comes while the first one runs.
    await Promise.all([updater.cancelReady(), updater.cancelReady()]);
    expect(statuses()).toEqual([204]);
    expect(updater.getState().phase).toBe("current");
    expect(updater.getState()).not.toHaveProperty("ready");
    expect(updater.getState()).not.toHaveProperty("failedReturn");
    expect(readRecord()).not.toHaveProperty("wanted");
    expect(readRecord()).not.toHaveProperty("ready");
    expect(cancels()).toEqual([
      "event:return,version:0.5.2,from:0.6.1,result:cancelled,reason:user}",
    ]);

    const { runDowns } = await willQuit(updater, native);
    expect(runDowns).not.toHaveBeenCalled();
    expect(native.quitAndInstall).not.toHaveBeenCalled();
  });

  /** Quit Roubo, and wait for the end of its quit. */
  async function willQuit(updater: UpdaterController, native: FakeUpdater) {
    const runDowns = vi.fn(async () => ({ status: "ready" }) as const);
    const quit = vi.fn();
    const pipeline = new QuitPipeline({
      getServer: () => ({ port: 0, shutdown: async () => undefined }),
      timeoutMs: 1_000,
      updater,
      runDowns,
      quitAndInstall: native.quitAndInstall,
      relaunch: vi.fn(),
      quit,
    });
    allowConsole("log", "[roubo] shutting down server...");
    const app = new EventEmitter();
    app.on("will-quit", (event: { preventDefault: () => void }) => pipeline.onWillQuit(event));
    app.emit("will-quit", { preventDefault: () => undefined });
    await vi.waitFor(() => {
      const ends = [...quit.mock.calls, ...native.quitAndInstall.mock.calls];
      expect(ends).toHaveLength(1);
    });
    return { runDowns };
  }

  it("installs nothing when the user quits while the cancel runs", async () => {
    const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    const check = native.checkForUpdates.getMockImplementation();
    let goOn: () => void = () => undefined;
    native.checkForUpdates.mockImplementationOnce(() => void (goOn = () => check?.()));
    const cancel = updater.cancelReady();
    await vi.waitFor(() => expect(native.setFeedURL).toHaveBeenCalledTimes(2));
    const settle = vi.spyOn(updater, "settleCancel");
    const end = willQuit(updater, native);
    // The server has stopped, and only the cancel holds the quit.
    await vi.waitFor(() => expect(settle).toHaveBeenCalled());
    goOn();
    const { runDowns } = await end;
    await cancel;
    expect(runDowns).not.toHaveBeenCalled();
    expect(native.quitAndInstall).not.toHaveBeenCalled();
  });

  it("still takes the state back for a return whose cancel the native updater refuses at a quit", async () => {
    expectConsole("error", /the return to 0\.5\.2 is not cancelled/);
    const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
    const cancel = updater.cancelReady();
    const { runDowns } = await willQuit(updater, native);
    await cancel;
    expect(runDowns).toHaveBeenCalledTimes(1);
    expect(native.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("downloads the offered build after the cancel of a return, and not before its end", async () => {
    const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [LATER, STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    const cancel = updater.cancelReady();
    expect(updater.getState().cancel).toEqual({ version: "0.5.2", phase: "running" });
    await updater.check();
    expect(pointedAt(native)).toEqual(["0.6.2", "0.5.2"]);
    await cancel;
    expect(pointedAt(native)).toEqual(["0.6.2", "0.5.2", expect.any(String), "0.6.2"]);
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      wanted: { version: "0.6.2" },
    });
  });

  it("keeps the return ready when the native updater does not confirm the cancel", async () => {
    expectConsole("error", /the return to 0\.5\.2 is not cancelled/);
    const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
    await updater.cancelReady();
    expect(updater.getState()).toMatchObject({
      phase: "ready",
      ready: { version: "0.5.2" },
      cancel: { version: "0.5.2", phase: "failed" },
    });
    await updater.cancelReady();
    expect(updater.getState().phase).toBe("current");
    expect(updater.getState()).not.toHaveProperty("cancel");
  });

  it("deletes a replaced build whose download ends after the wanted one, and gets that one again", async () => {
    const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [LATER, STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    await updater.cancelReady();
    downloaded("0.6.2");
    downloaded("0.5.2");
    await updater.settleCancel();
    expect(pointedAt(native).slice(-2)).toEqual([expect.any(String), "0.6.2"]);
    const wanted = { phase: "downloading", wanted: { version: "0.6.2" } };
    expect(updater.getState()).toMatchObject(wanted);
    expect(cancels()).toEqual([
      "event:return,version:0.5.2,from:0.6.1,result:cancelled,reason:user}",
    ]);
  });

  it.each(["before", "after"])(
    "deletes a replaced build that ends %s the error of the wanted one, and gets that one again",
    async (order) => {
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
        stable: [STABLE, OLDER, { ...OLDER, version: "0.5.1" }],
      });
      updater.chooseTarget("0.5.2");
      updater.chooseTarget("0.5.1");
      if (order === "before") downloaded("0.5.2");
      native.emit("error", new Error("no space"));
      if (order === "after") downloaded("0.5.2");
      await updater.settleCancel();
      expect(pointedAt(native)).toEqual(["0.5.2", "0.5.1", expect.any(String), "0.5.1"]);
      expect(updater.getState()).toMatchObject({ phase: "downloading" });
      native.emit("error", new Error("no space"));
      expect(updater.getState().phase).toBe("failed");
    },
  );

  it("says that a draft build is dropped only when the next quit does not install it", async () => {
    const { updater, downloaded } = await startRoubo(STABLE, "edge", {
      stable: [STABLE],
      edge: [DRAFT, STABLE],
    });
    updater.chooseTarget(DRAFT.version);
    downloaded(DRAFT.version);
    const change = updater.setChannel("stable");
    expect(updater.getState()).toMatchObject({ ready: { version: DRAFT.version } });
    expect(updater.getState()).not.toHaveProperty("droppedChoice");
    await change;
    expect(updater.getState().droppedChoice?.version).toBe(DRAFT.version);
  });

  it("cancels again when a second download of the same version ends during the cancel", async () => {
    const { updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [STABLE, OLDER],
    });
    updater.chooseTarget("0.5.2");
    await updater.cancelReady();
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    const cancel = updater.cancelReady();
    downloaded("0.5.2");
    await cancel;
    expect(statuses()).toEqual([204, 204]);
    expect(updater.getState().phase).toBe("current");
  });

  it.each(["ends", "fails"])(
    "cancels a return also when the download of a replaced build %s during the cancel",
    async (how) => {
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", {
        stable: [STABLE, OLDER, { ...OLDER, version: "0.5.1" }],
      });
      updater.chooseTarget("0.5.2");
      updater.chooseTarget("0.5.1");
      downloaded("0.5.1");
      const cancel = updater.cancelReady();
      if (how === "ends") downloaded("0.5.2");
      else native.emit("error", new Error("no space"));
      await cancel;
      // The first cancel can have missed a build that came while it ran.
      expect(statuses()).toEqual(how === "ends" ? [204, 204] : [204]);
      expect(updater.getState().phase).toBe("current");
      expect(updater.getState()).not.toHaveProperty("cancel");
    },
  );

  it("says nothing of a failed cancel once the build can stay again", async () => {
    expectConsole("error", /the install of .* is not cancelled/);
    const { native, updater, downloaded } = await startRoubo(STABLE, "edge", {
      stable: [STABLE],
      edge: [DRAFT, STABLE],
    });
    downloaded(DRAFT.version);
    native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
    await updater.setChannel("stable");
    expect(updater.getState().cancel?.phase).toBe("failed");
    await updater.setChannel("edge");
    expect(updater.getState()).toMatchObject({ phase: "ready", ready: { version: DRAFT.version } });
    expect(updater.getState()).not.toHaveProperty("cancel");
  });

  it("does not cancel a ready update", async () => {
    const { updater, downloaded } = await startRoubo(STABLE, "stable", {
      stable: [LATER, STABLE],
    });
    downloaded("0.6.2");
    await updater.cancelReady();
    expect(updater.getState().ready?.version).toBe("0.6.2");
    expect(answers).toEqual([]);
  });

  it("PU-TC-039 installs nothing by itself after a switch to stable on a draft build", async () => {
    const { native, updater, downloaded } = await startRoubo(RUNNING_DRAFT, "edge", {
      stable: [STABLE, OLDER],
      edge: [DRAFT, RUNNING_DRAFT, STABLE, OLDER],
    });
    downloaded(DRAFT.version);
    expect(updater.getState().ready?.version).toBe(DRAFT.version);

    await updater.setChannel("stable");
    expect(statuses()).toEqual([204]);
    expect(updater.getState()).not.toHaveProperty("ready");
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(readRecord()).toMatchObject({ channel: "stable" });
    expect(updater.getState()).toMatchObject({
      phase: "current",
      targets: [{ version: "0.6.1", blocked: false }, { version: "0.5.2" }],
    });
    expect(native.quitAndInstall).not.toHaveBeenCalled();
    expect(cancels()).toEqual([
      `event:apply,version:${DRAFT.version},from:${RUNNING_DRAFT.version},result:cancelled,reason:channel}`,
    ]);
  });

  it("deletes a draft build whose download ends after the switch to stable", async () => {
    const { updater, downloaded } = await startRoubo(RUNNING_DRAFT, "edge", {
      stable: [STABLE],
      edge: [DRAFT, RUNNING_DRAFT, STABLE],
    });
    expect(updater.getState().phase).toBe("downloading");
    await updater.setChannel("stable");
    expect(updater.getState().phase).toBe("current");
    expect(answers).toEqual([]);
    downloaded(DRAFT.version);
    await vi.waitFor(() => expect(cancels()).toHaveLength(1));
    expect(statuses()).toEqual([204]);
    expect(updater.getState()).not.toHaveProperty("ready");
  });

  /** Switch to stable with a ready draft build, whose first cancel the native updater refuses. */
  async function refuseDropOfDraft() {
    expectConsole("error", /the install of 0\.6\.2-rc\.b2c3d4e is not cancelled/);
    const app = await startRoubo(RUNNING_DRAFT, "edge", {
      stable: [STABLE],
      edge: [DRAFT, RUNNING_DRAFT, STABLE],
    });
    app.downloaded(DRAFT.version);
    app.native.checkForUpdates.mockImplementationOnce(
      () => void app.native.emit("error", new Error()),
    );
    await app.updater.setChannel("stable");
    expect(app.updater.getState().ready?.version).toBe(DRAFT.version);
    return app;
  }

  it("tries the cancel of a ready draft build again at the next check", async () => {
    const { updater } = await refuseDropOfDraft();
    await updater.check();
    await updater.settleCancel();
    expect(statuses()).toEqual([204]);
    expect(updater.getState().phase).toBe("current");
    expect(updater.getState()).not.toHaveProperty("ready");
  });

  it("tries the cancel of a ready draft build again at a quit, which then installs nothing", async () => {
    const { native, updater } = await refuseDropOfDraft();
    await willQuit(updater, native);
    expect(statuses()).toEqual([204]);
    expect(native.quitAndInstall).not.toHaveBeenCalled();
  });

  it("tries the cancel of a draft return again when the switch to stable comes during it", async () => {
    expectConsole("error", /the return to 0\.6\.2-rc\.0000000 is not cancelled/);
    const older = { ...DRAFT, version: "0.6.2-rc.0000000", buildDate: "2026-12-26T09:00:00Z" };
    const { native, updater, downloaded } = await startRoubo(RUNNING_DRAFT, "edge", {
      stable: [STABLE],
      edge: [RUNNING_DRAFT, older, STABLE],
    });
    updater.chooseTarget(older.version);
    downloaded(older.version);
    native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
    await Promise.all([updater.cancelReady(), updater.setChannel("stable")]);
    expect(updater.getState().ready?.version).toBe(older.version);
    const { runDowns } = await willQuit(updater, native);
    expect(statuses()).toEqual([204]);
    expect(runDowns).not.toHaveBeenCalled();
    expect(native.quitAndInstall).not.toHaveBeenCalled();
  });

  it("keeps the draft build of a refused cancel after a switch back to edge", async () => {
    const { updater } = await refuseDropOfDraft();
    await updater.setChannel("edge");
    await updater.settleCancel();
    expect(answers).toEqual([]);
    expect(updater.getState().ready?.version).toBe(DRAFT.version);
  });

  it("tries the cancel of a draft build that no one wants again at the next check", async () => {
    expectConsole("error", /the install of 0\.6\.2-rc\.b2c3d4e is not cancelled/);
    const { native, updater, downloaded } = await startRoubo(RUNNING_DRAFT, "edge", {
      stable: [STABLE],
      edge: [DRAFT, RUNNING_DRAFT, STABLE],
    });
    await updater.setChannel("stable");
    native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
    downloaded(DRAFT.version);
    await vi.waitFor(() => expect(cancels()).toHaveLength(1));
    expect(answers).toEqual([]);
    const check = updater.check();
    await vi.waitFor(() => expect(cancels()).toHaveLength(2));
    await check;
    expect(statuses()).toEqual([204]);
  });

  describe("because the feed withdrew it", () => {
    const BEFORE_LATER = { ...LATER, version: "0.6.2-a", buildDate: "2026-12-28T09:00:00Z" };
    const line = (event: string, version: string, result = "cancelled") =>
      `event:${event},version:${version},from:0.6.1,result:${result},reason:feed}`;

    it("deletes a ready update, and the next quit installs nothing", async () => {
      const feeds = { stable: [LATER, STABLE] as Build[] };
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      downloaded("0.6.2");
      feeds.stable = [STABLE];
      await updater.check();
      // Until the end of the cancel, a quit can still install it.
      expect(updater.getState()).toMatchObject({ ready: { version: "0.6.2" } });
      await willQuit(updater, native);
      expect(native.quitAndInstall).not.toHaveBeenCalled();
      expect(updater.getState().phase).toBe("current");
      expect(readRecord()).not.toHaveProperty("ready");
      expect(cancels()).toEqual([line("apply", "0.6.2")]);
    });

    it("deletes a ready return that the user chose, says so, and goes on with the offered build", async () => {
      const feeds = { stable: [LATER, STABLE, OLDER] as Build[] };
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      updater.chooseTarget("0.5.2");
      downloaded("0.5.2");
      feeds.stable = [LATER, STABLE];
      await updater.check();
      await updater.settleCancel();
      expect(updater.getState()).toMatchObject({
        phase: "downloading",
        wanted: { version: "0.6.2" },
        droppedChoice: { version: "0.5.2" },
      });
      expect(pointedAt(native)).toEqual(["0.6.2", "0.5.2", expect.any(String), "0.6.2"]);
      expect(cancels()).toEqual([line("return", "0.5.2")]);
    });

    it("deletes one whose download ends after the withdrawal", async () => {
      const feeds = { stable: [LATER, STABLE] as Build[] };
      const { updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      feeds.stable = [STABLE];
      await updater.check();
      expect(updater.getState().phase).toBe("current");
      downloaded("0.6.2");
      expect(updater.getState()).not.toHaveProperty("ready");
      await updater.settleCancel();
      expect(statuses()).toEqual([204]);
      expect(cancels()).toEqual([line("apply", "0.6.2")]);
    });

    it.each(["before", "after"])(
      "deletes one whose download ends %s the withdrawal, while the next one still runs",
      async (order) => {
        const feeds = { stable: [BEFORE_LATER, STABLE] as Build[] };
        const { native, updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
        feeds.stable = [LATER, BEFORE_LATER, STABLE];
        await updater.check();
        if (order === "before") downloaded("0.6.2-a");
        expect(answers).toEqual([]);
        feeds.stable = [LATER, STABLE];
        await updater.check();
        if (order === "after") downloaded("0.6.2-a");
        await updater.settleCancel();
        expect(cancels()).toEqual([line("apply", "0.6.2-a")]);
        expect(pointedAt(native)).toEqual(["0.6.2-a", "0.6.2", expect.any(String), "0.6.2"]);
        expect(updater.getState()).toMatchObject({
          phase: "downloading",
          wanted: { version: "0.6.2" },
        });
      },
    );

    it("tries again at the quit when the native updater refuses the cancel", async () => {
      expectConsole("error", /the install of 0\.6\.2 is not cancelled/);
      const feeds = { stable: [LATER, STABLE] as Build[] };
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      downloaded("0.6.2");
      feeds.stable = [STABLE];
      native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
      await updater.check();
      await updater.cancelEnd();
      expect(updater.getState()).toMatchObject({
        ready: { version: "0.6.2" },
        cancel: { version: "0.6.2", phase: "failed" },
      });
      await willQuit(updater, native);
      expect(native.quitAndInstall).not.toHaveBeenCalled();
      expect(cancels()).toEqual([line("apply", "0.6.2", "cancel-failed"), line("apply", "0.6.2")]);
    });

    it("replaces one by the offered build when the native updater refuses each cancel", async () => {
      expectConsole("error", /the install of 0\.6\.2-a is not cancelled/);
      const feeds = { stable: [BEFORE_LATER, STABLE] as Build[] };
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      downloaded("0.6.2-a");
      feeds.stable = [LATER, STABLE];
      native.checkForUpdates.mockImplementationOnce(() => void native.emit("error", new Error()));
      await updater.check();
      await updater.cancelEnd();
      expect(pointedAt(native)).toEqual(["0.6.2-a", expect.any(String), "0.6.2"]);
      expect(updater.getState()).toMatchObject({
        phase: "downloading",
        wanted: { version: "0.6.2" },
      });
      expect(updater.getState()).not.toHaveProperty("cancel");
    });

    it("takes the state back for a withdrawn return whose cancel fails at a quit", async () => {
      expectConsole("error", /the return to 0\.5\.2 is not cancelled/);
      const feeds = { stable: [STABLE, OLDER] as Build[] };
      const { native, updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      updater.chooseTarget("0.5.2");
      downloaded("0.5.2");
      feeds.stable = [LATER, STABLE];
      native.checkForUpdates.mockImplementation(() => void native.emit("error", new Error()));
      await updater.check();
      updater.stop();
      const { runDowns } = await willQuit(updater, native);
      // macOS installs it, so the state must have its format.
      expect(runDowns).toHaveBeenCalledTimes(1);
      expect(native.quitAndInstall).toHaveBeenCalledTimes(1);
    });

    it("gives the reason of each build when the next one ends during the cancel", async () => {
      const feeds = { stable: [BEFORE_LATER, STABLE] as Build[] };
      const { updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      feeds.stable = [LATER, BEFORE_LATER, STABLE];
      await updater.check();
      feeds.stable = [LATER, STABLE];
      await updater.check();
      downloaded("0.6.2-a");
      downloaded("0.6.2");
      await updater.settleCancel();
      expect(cancels()).toEqual([
        line("apply", "0.6.2-a"),
        line("apply", "0.6.2").replace("reason:feed", "reason:user"),
      ]);
      expect(updater.getState()).toMatchObject({
        phase: "downloading",
        wanted: { version: "0.6.2" },
      });
    });

    it("gives the reason of a build whose download ends after the user cancelled a return", async () => {
      const feeds = { stable: [BEFORE_LATER, STABLE, OLDER] as Build[] };
      const { updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      updater.chooseTarget("0.5.2");
      feeds.stable = [STABLE, OLDER];
      await updater.check();
      await updater.cancelReady();
      downloaded("0.6.2-a");
      await updater.settleCancel();
      expect(cancels()).toEqual([line("apply", "0.6.2-a")]);
    });

    it("keeps a draft build of the recovery window, which the stable feed never has", async () => {
      const feeds = { stable: [STABLE] as Build[], edge: [DRAFT, STABLE] as Build[] };
      const { updater, downloaded } = await startRoubo(STABLE, "stable", feeds);
      await updater.findBuild(DRAFT.version);
      updater.chooseTarget(DRAFT.version);
      downloaded(DRAFT.version);
      await updater.check();
      await updater.settleCancel();
      expect(updater.getState().ready?.version).toBe(DRAFT.version);
      expect(answers).toEqual([]);
      // The edge feed has each draft build, so there the missing one is withdrawn.
      feeds.edge = [STABLE];
      await updater.setChannel("edge");
      await updater.settleCancel();
      expect(updater.getState()).not.toHaveProperty("ready");
      expect(updater.getState().droppedChoice?.version).toBe(DRAFT.version);
    });
  });
});
