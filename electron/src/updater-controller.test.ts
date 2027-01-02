import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDowns } from "../../shared/state-runner.js";
import type { Step } from "../../shared/state-steps/registry.js";
import { returnStatement } from "../../shared/state-steps/return-statement.js";
import { allowConsole } from "../../shared/test/console.js";
import { ChannelFeedSchema } from "../../shared/update-contracts.js";
import { QuitPipeline, type QuitPipelineDeps } from "./shutdown.js";
import { UPDATE_LOG_FILENAME, UpdateEventLog } from "./update-event-log.js";
import { UPDATE_RECORD_FILENAME, UpdateStore } from "./update-store.js";
import {
  CHECK_INTERVAL_MS,
  CHECK_LIMIT_MS,
  readFeed,
  UpdaterController,
  type UpdaterOptions,
} from "./updater-controller.js";

// UpdaterController with its store and its log in a temp folder. The feed host, the native
// updater of Electron and the clock are fakes.

const RUNNING = { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" } as const;
const NOW = new Date("2026-12-31T14:02:00.000Z");
const MAC = { isPackaged: true, platform: "darwin", arch: "arm64" } as const;
const STABLE_URL = "https://updates.roubo.dev/v1/stable.json";
const EDGE_URL = "https://updates.roubo.dev/v1/edge.json";

const build = (version: string, day: string, more: object = {}) => ({
  version,
  kind: "stable",
  buildDate: `${day}T09:00:00Z`,
  url: `https://example.com/${version}.zip`,
  size: 1024,
  sha256: "a".repeat(64),
  stateFormat: 1,
  ...more,
});
const LATER = build("0.6.2", "2026-12-29");
const SAME = build("0.6.1", "2026-12-21");
const OLDER = build("0.6.0", "2026-12-01");
/** A feed whose head is its first build. */
const feedOf = (...builds: ReturnType<typeof build>[]) => ({
  feedFormat: 1,
  channel: "stable",
  head: builds[0]?.version ?? null,
  builds,
});

let folder: string;
/** What the feed host answers to the next request. */
let host: (signal: AbortSignal) => Promise<Response>;
const requests = vi.fn((_url: string, _init: RequestInit) => undefined);
/** Stands in for `autoUpdater` of Electron. A test emits its events. */
let nativeUpdater: ReturnType<typeof makeNativeUpdater>;
const makeNativeUpdater = () =>
  Object.assign(new EventEmitter(), {
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  });
const quit = vi.fn();
let states: RouboUpdatesState[];

const serve = (feed: unknown) => {
  host = async () => new Response(typeof feed === "string" ? feed : JSON.stringify(feed));
};
/** Each release channel with its own feed. */
const serveChannels = (stable: object, edge: object) => {
  host = async () =>
    Response.json(urls().at(-1) === STABLE_URL ? stable : { ...edge, channel: "edge" });
};
const refuse = () => {
  host = () => Promise.reject(new TypeError(`connect failed for ${os.homedir()}`));
};
const neverAnswer = () => {
  host = (signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason as Error));
    });
};

function makeUpdater(options: Partial<UpdaterOptions> = {}) {
  return new UpdaterController({
    install: MAC,
    running: RUNNING,
    store: new UpdateStore(() => folder),
    log: new UpdateEventLog(folder),
    fetchFeed: (url, init) => {
      requests(String(url), init ?? {});
      return host(init?.signal as AbortSignal);
    },
    nativeUpdater,
    loadReturnLosses: async () => () => ({ isOlder: false, blocked: false, drops: [] }),
    quit,
    onState: (state) => states.push(state),
    ...options,
  });
}

/** Start the updater, and wait until its first check has ended. */
async function start(options?: Partial<UpdaterOptions>) {
  const updater = makeUpdater(options);
  updater.start();
  await vi.advanceTimersByTimeAsync(0);
  return updater;
}

const urls = () => requests.mock.calls.map(([url]) => url);
/** The native updater has downloaded the build with this release name. */
const downloaded = (name: string) => nativeUpdater.emit("update-downloaded", {}, "", name);
const pointedAt = () =>
  nativeUpdater.setFeedURL.mock.calls.map(([{ url }]) => path.basename(url, ".json"));
const readRecord = () =>
  JSON.parse(readText(UPDATE_RECORD_FILENAME)) as Record<string, { version: string } | undefined>;
const readText = (file: string) => fs.readFileSync(path.join(folder, file), "utf-8");

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-updater-"));
  states = [];
  requests.mockClear();
  nativeUpdater = makeNativeUpdater();
  quit.mockReset();
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe("a check of the feed", () => {
  it("PU-TC-001 reads the feed of the release channel at the start and offers a later head", async () => {
    serve(feedOf(LATER, SAME));
    await start();
    expect(urls()).toEqual([STABLE_URL]);
    expect(states[0].phase).toBe("checking");
    expect(states.at(-1)?.offered?.version).toBe("0.6.2");
  });

  it("PU-TC-002 runs each hour and on Check now", async () => {
    serve(feedOf(SAME));
    const updater = await start();
    expect(urls()).toEqual([STABLE_URL]);
    expect(updater.getState().phase).toBe("current");
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - 1);
    expect(requests).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveBeenCalledTimes(2);
    vi.setSystemTime("2026-12-31T15:30:00.000Z");
    await updater.check();
    expect(urls()).toEqual([STABLE_URL, STABLE_URL, STABLE_URL]);
    expect(updater.getState().checkedAt).toBe("2026-12-31T15:30:00.000Z");
  });

  it("PU-TC-003 does not offer a head that is not later than the running build", async () => {
    serve(feedOf(build("0.6.2", "2026-12-21")));
    const updater = await start();
    expect(updater.getState().phase).toBe("current");
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    serve(feedOf(build("0.7.0", "2026-12-07")));
    await updater.check();
    expect(updater.getState().phase).toBe("current");
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("PU-TC-004 offers a later build with a lower version", async () => {
    fs.writeFileSync(
      path.join(folder, UPDATE_RECORD_FILENAME),
      JSON.stringify({ channel: "edge" }),
    );
    serve({ ...feedOf(build("0.6.1", "2026-12-28")), channel: "edge" });
    const updater = await start({
      running: { version: "0.6.2-rc.a1b2c3d", kind: "draft", buildDate: "2026-12-27T09:00:00Z" },
    });
    expect(urls()).toEqual([EDGE_URL]);
    expect(updater.getState().offered?.version).toBe("0.6.1");
    expect(nativeUpdater.setFeedURL.mock.calls).toEqual([
      [{ url: "https://updates.roubo.dev/v1/builds/0.6.1.json", serverType: "default" }],
    ]);
  });

  it("takes back an offer that the feed no longer has", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    expect(updater.getState().offered?.version).toBe("0.6.2");
    serve(feedOf(SAME));
    await updater.check();
    expect(updater.getState()).not.toHaveProperty("offered");
    // Its download goes on, and macOS then installs it.
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      wanted: { version: "0.6.2" },
    });
  });

  it("keeps the offer, the builds and the time of the last good check when the next check fails", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    const { offered, targets } = updater.getState();
    refuse();
    vi.setSystemTime("2026-12-31T15:30:00.000Z");
    await updater.check();
    expect(updater.getState()).toMatchObject({
      phase: "failed",
      checkedAt: NOW.toISOString(),
      offered,
      targets,
    });
  });

  it("offers no build when the running build has no build date", async () => {
    serve(feedOf(LATER));
    const updater = await start({ running: { version: "0.6.1" } });
    expect(updater.getState()).toMatchObject({ phase: "current", running: { version: "0.6.1" } });
    expect(updater.getState()).not.toHaveProperty("offered");
  });

  it("PU-TC-013 ends after 10 seconds when the feed does not answer", async () => {
    neverAnswer();
    const updater = makeUpdater();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(CHECK_LIMIT_MS - 1);
    expect(updater.getState().phase).toBe("checking");
    await vi.advanceTimersByTimeAsync(1);
    await check;
    expect(updater.getState()).toMatchObject({ phase: "failed", error: { reason: "timeout" } });
    expect(requests.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(CHECK_LIMIT_MS).toBe(10_000);
  });

  it("also ends after 10 seconds when the host starts an answer and does not finish it", async () => {
    host = async (signal) =>
      new Response(
        new ReadableStream({
          start: (body) => signal.addEventListener("abort", () => body.error(signal.reason)),
        }),
      );
    const updater = await start();
    expect(updater.getState().phase).toBe("checking");
    await vi.advanceTimersByTimeAsync(CHECK_LIMIT_MS);
    expect(updater.getState().error?.reason).toBe("timeout");
  });

  it("PU-TC-014 keeps the start alive with the host out of reach, and checks again each hour", async () => {
    refuse();
    const updater = await start();
    expect(updater.getState()).toMatchObject({ phase: "failed", error: { reason: "unreachable" } });
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveBeenCalledTimes(2);
    serve(feedOf(SAME));
    states = [];
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(states.map(({ phase }) => phase)).toEqual(["checking", "current"]);
    for (const state of states) expect(state).not.toHaveProperty("error");
  });

  it("fails with the status in the message when the host answers with an error", async () => {
    host = async () => new Response("not found", { status: 404 });
    const updater = await start();
    expect(updater.getState().error).toEqual({
      reason: "unreachable",
      message: "The update feed answered with the status 404.",
    });
  });

  it("PU-TC-015 refuses a feed that does not match the schema, and reads one with added fields", async () => {
    serve(feedOf(build("0.6.2", "2026-12-29", { sha256: undefined })));
    const updater = makeUpdater();
    await updater.check();
    expect(updater.getState()).toMatchObject({ phase: "failed", error: { reason: "bad-feed" } });
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    const added = { added: "later" };
    serve({ ...feedOf({ ...LATER, ...added }, { ...SAME, ...added }), ...added });
    await updater.check();
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      offered: { version: "0.6.2" },
    });
  });

  it("makes one request for a call that comes during a check", async () => {
    serve(feedOf(SAME));
    const updater = makeUpdater();
    await Promise.all([updater.check(), updater.check()]);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it("sends a plain GET over HTTPS that names neither the user nor the machine", async () => {
    serve(feedOf(SAME));
    await start();
    const [url, init] = requests.mock.calls[0];
    expect(url).toBe(STABLE_URL);
    // No method is a GET, and no headers are the ones of `fetch` only.
    expect(init).toEqual({
      credentials: "omit",
      redirect: "error",
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });
});

describe("the download of the wanted build", () => {
  /** Start with an offer of 0.6.2, and let its download end. */
  async function startReady() {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    downloaded("0.6.2");
    return updater;
  }

  it("PU-TC-005 downloads the offered build, which is ready when the download ends", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    expect(nativeUpdater.setFeedURL.mock.calls).toEqual([
      [{ url: "https://updates.roubo.dev/v1/builds/0.6.2.json", serverType: "default" }],
    ]);
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(nativeUpdater.checkForUpdates.mock.invocationCallOrder[0]).toBeGreaterThan(
      nativeUpdater.setFeedURL.mock.invocationCallOrder[0],
    );
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      wanted: { version: "0.6.2" },
    });
    expect(updater.getState()).not.toHaveProperty("ready");
    expect(readRecord().wanted?.version).toBe("0.6.2");

    downloaded("0.6.2");
    expect(states.at(-1)).toMatchObject({ phase: "ready", ready: { version: "0.6.2" } });
    expect(readRecord().ready?.version).toBe("0.6.2");
  });

  it("PU-TC-006 is not ready after the download of another build", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    downloaded("0.6.1-old");
    expect(updater.getState().phase).toBe("downloading");
    expect(updater.getState()).not.toHaveProperty("ready");
    expect(readRecord()).not.toHaveProperty("ready");
  });

  it("PU-TC-007 does not point at the same build again at a later check", async () => {
    const updater = await startReady();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(pointedAt()).toEqual(["0.6.2"]);
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.getState()).toMatchObject({ phase: "ready", ready: { version: "0.6.2" } });
  });

  it("downloads one time while a download takes longer than an hour", async () => {
    serve(feedOf(LATER));
    const updater = await start();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.getState().phase).toBe("downloading");
  });

  it("PU-TC-010 replaces a ready update by a later head, and never a ready return", async () => {
    const HEAD = build("0.6.3", "2026-12-30");
    const updater = await startReady();
    serve(feedOf(HEAD, LATER, SAME));
    await updater.check();
    expect(nativeUpdater.setFeedURL).toHaveBeenCalledTimes(2);
    expect(nativeUpdater.setFeedURL).toHaveBeenLastCalledWith({
      url: "https://updates.roubo.dev/v1/builds/0.6.3.json",
      serverType: "default",
    });
    expect(updater.getState().phase).toBe("downloading");
    expect(updater.getState()).not.toHaveProperty("ready");
    expect(readRecord().wanted?.version).toBe("0.6.3");
    expect(readRecord()).not.toHaveProperty("ready");

    updater.stop();
    nativeUpdater = makeNativeUpdater();
    const OLDER = build("0.5.2", "2026-09-22");
    serve(feedOf(SAME, OLDER));
    const next = await start();
    next.chooseTarget("0.5.2");
    downloaded("0.5.2");
    // Also when the feed has dropped the release.
    for (const feed of [feedOf(HEAD, SAME, OLDER), feedOf(HEAD, SAME)]) {
      serve(feed);
      await next.check();
      expect(next.getState()).toMatchObject({
        phase: "ready",
        offered: { version: "0.6.3" },
        ready: { version: "0.5.2" },
      });
    }
    expect(pointedAt()).toEqual(["0.5.2"]);
  });

  it("keeps a build that the feed drops, because macOS installs it at the next quit", async () => {
    const updater = await startReady();
    serve(feedOf(SAME));
    await updater.check();
    expect(updater.getState()).toMatchObject({ phase: "ready", ready: { version: "0.6.2" } });
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(readRecord().ready?.version).toBe("0.6.2");
  });

  it("forgets a build that the feed drops after its download failed", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    nativeUpdater.emit("error", new Error("no space"));
    serve(feedOf(SAME));
    await updater.check();
    expect(updater.getState().phase).toBe("current");
    expect(readRecord()).not.toHaveProperty("wanted");
  });

  it("keeps the ready build when a check ends after the quit began", async () => {
    const updater = await startReady();
    serve(feedOf(build("0.6.3", "2026-12-30"), LATER, SAME));
    const check = updater.check();
    updater.stop();
    await check;
    expect(pointedAt()).toEqual(["0.6.2"]);
    expect(updater.getState().ready?.version).toBe("0.6.2");
    // No later check starts either.
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it("keeps the ready build when the next check fails", async () => {
    const updater = await startReady();
    refuse();
    await updater.check();
    expect(updater.getState()).toMatchObject({ phase: "failed", ready: { version: "0.6.2" } });
  });

  it("forgets at the start what the last run had ready", async () => {
    await startReady();
    nativeUpdater = makeNativeUpdater();
    neverAnswer();
    const updater = await start();
    expect(updater.getState()).not.toHaveProperty("ready");
    expect(readRecord()).not.toHaveProperty("wanted");
    expect(readRecord()).not.toHaveProperty("ready");
  });

  it("records the version that ran before at the first start on a new version", async () => {
    serve(feedOf(SAME));
    await start();
    expect(readRecord()).toMatchObject({ runningBuild: RUNNING });
    expect(readRecord()).not.toHaveProperty("previousBuild");
    const next = { version: "0.6.2", kind: "stable", buildDate: LATER.buildDate } as const;
    // The second start on the new version keeps the record.
    for (let starts = 0; starts < 2; starts++) {
      await start({ running: next });
      expect(readRecord()).toMatchObject({ runningBuild: next, previousBuild: RUNNING });
    }
  });

  it("fails when the download fails, and starts it again at the next check", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    nativeUpdater.emit("error", new Error(`no space in ${os.homedir()}`));
    expect(states.at(-1)).toMatchObject({
      phase: "failed",
      error: { reason: "download-failed", message: "Roubo could not download 0.6.2." },
    });
    await updater.check();
    expect(updater.getState().phase).toBe("downloading");
    expect(pointedAt()).toEqual(["0.6.2"]);
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("says while a check runs that nothing downloads after a download that failed", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    nativeUpdater.emit("error", new Error("no space"));
    neverAnswer();
    void updater.check();
    expect(updater.getState()).toMatchObject({
      phase: "checking",
      error: { reason: "download-failed" },
    });
  });

  it("counts an error against the wanted build only when no replaced download can have sent it", async () => {
    serve(feedOf(LATER, SAME, OLDER));
    const updater = await start();
    // The error comes from the download of 0.6.2, which 0.6.0 replaced.
    updater.chooseTarget("0.6.0");
    nativeUpdater.emit("error", new Error("no space"));
    expect(updater.getState().phase).toBe("downloading");
    downloaded("0.6.0");
    expect(updater.getState().ready?.version).toBe("0.6.0");

    // Both downloads fail, so one of the two errors is the one of the wanted build.
    updater.chooseTarget("0.6.2");
    updater.chooseTarget("0.6.0");
    nativeUpdater.emit("error", new Error("no space"));
    expect(updater.getState().phase).toBe("downloading");
    nativeUpdater.emit("error", new Error("no space"));
    expect(updater.getState()).toMatchObject({
      phase: "failed",
      error: { message: "Roubo could not download 0.6.0." },
    });
  });

  it("still says that the download failed when the next check fails too", async () => {
    serve(feedOf(SAME, build("0.6.0", "2026-12-07")));
    const updater = await start();
    updater.chooseTarget("0.6.0");
    refuse();
    await updater.check();
    // The download runs on, so only the check failed.
    expect(updater.getState().error?.reason).toBe("unreachable");
    nativeUpdater.emit("error", new Error("offline"));
    await updater.check();
    expect(updater.getState()).toMatchObject({
      phase: "failed",
      error: { reason: "download-failed", message: "Roubo could not download 0.6.0." },
    });
  });

  it("gives the address again after the native updater refused it", async () => {
    nativeUpdater.setFeedURL.mockImplementationOnce(() =>
      nativeUpdater.emit("error", new Error("no signature")),
    );
    serve(feedOf(LATER, SAME));
    const updater = await start();
    expect(updater.getState().error?.reason).toBe("download-failed");
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled();
    await updater.check();
    expect(pointedAt()).toEqual(["0.6.2", "0.6.2"]);
    expect(updater.getState().phase).toBe("downloading");
  });

  it("downloads the target that the user chooses, until the feed drops it", async () => {
    const updater = await startReady();
    serve(feedOf(LATER, SAME, OLDER));
    await updater.check();
    updater.chooseTarget("0.6.0");
    expect(pointedAt()).toEqual(["0.6.2", "0.6.0"]);
    expect(states.at(-1)).toMatchObject({ phase: "downloading", wanted: { version: "0.6.0" } });
    expect(readRecord().wanted).toEqual({
      version: "0.6.0",
      kind: "stable",
      buildDate: OLDER.buildDate,
      size: 1024,
    });
    const HEAD = build("0.6.3", "2026-12-30");
    serve(feedOf(HEAD, LATER, SAME, OLDER));
    await updater.check();
    expect(updater.getState()).toMatchObject({
      offered: { version: "0.6.3" },
      wanted: { version: "0.6.0" },
    });
    expect(updater.getState()).not.toHaveProperty("droppedChoice");
    serve(feedOf(HEAD, LATER, SAME));
    await updater.check();
    expect(pointedAt()).toEqual(["0.6.2", "0.6.0", "0.6.3"]);
    expect(updater.getState().droppedChoice?.version).toBe("0.6.0");
    updater.chooseTarget("0.6.2");
    expect(updater.getState()).not.toHaveProperty("droppedChoice");
  });

  it("does not wait for a choice that the feed drops while it downloads", async () => {
    serve(feedOf(SAME, OLDER));
    const updater = await start();
    updater.chooseTarget("0.6.0");
    serve(feedOf(SAME));
    await updater.check();
    const state = updater.getState();
    expect(state).toMatchObject({ phase: "current", droppedChoice: { version: "0.6.0" } });
    expect(state).not.toHaveProperty("wanted");
  });

  it("takes back a return that still downloads, and goes on with the offered build", async () => {
    serve(feedOf(LATER, SAME, OLDER));
    const updater = await start();
    updater.chooseTarget("0.6.0");
    await updater.cancelReady();
    expect(states.at(-1)).toMatchObject({ phase: "downloading", wanted: { version: "0.6.2" } });
    expect(states.at(-1)).not.toHaveProperty("droppedChoice");
    expect(pointedAt()).toEqual(["0.6.2", "0.6.0", "0.6.2"]);
    // An update that Roubo installs by itself has no cancel.
    await updater.cancelReady();
    expect(updater.getState().wanted?.version).toBe("0.6.2");
  });

  it("takes back a chosen update, which a new head of the feed does not replace", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    updater.chooseTarget("0.6.2");
    expect(updater.getState()).not.toHaveProperty("chosen");
    serve(feedOf(build("0.6.3", "2026-12-30"), LATER, SAME));
    await updater.check();
    expect(updater.getState()).toMatchObject({
      chosen: { version: "0.6.2" },
      wanted: { version: "0.6.2" },
    });
    await updater.cancelReady();
    expect(updater.getState().wanted?.version).toBe("0.6.3");
  });

  it("goes on at the next start with a choice that a quit came before", async () => {
    serve(feedOf(LATER, SAME, OLDER));
    const updater = await start();
    updater.chooseTarget("0.6.0");
    updater.stop();
    nativeUpdater = makeNativeUpdater();
    expect((await start()).getState().wanted?.version).toBe("0.6.0");
    expect(pointedAt()).toEqual(["0.6.0"]);

    // With the host out of reach, the user can still take it back.
    nativeUpdater = makeNativeUpdater();
    refuse();
    const next = await start();
    expect(next.getState()).toMatchObject({ phase: "failed", chosen: { version: "0.6.0" } });
    await next.cancelReady();
    expect(next.getState()).not.toHaveProperty("chosen");
    expect(readRecord()).not.toHaveProperty("chosen");
  });

  it.each([
    ["another version runs", "0.6.0", { running: { ...RUNNING, version: "0.6.3" } }],
    ["the recovery window had it", "9.9.9", {}],
  ])("says at the next start that a choice ended, because %s", async (_why, version, options) => {
    const found = build(version, "2026-12-01", { kind: "draft" });
    serveChannels(feedOf(LATER, SAME, OLDER), feedOf(found, LATER, SAME));
    const updater = await start();
    if (version === "9.9.9") await updater.findBuild(version);
    updater.chooseTarget(version);
    updater.stop();
    nativeUpdater = makeNativeUpdater();
    const next = (await start(options)).getState();
    expect(next.droppedChoice?.version).toBe(version);
    expect(next.wanted?.version).not.toBe(version);
  });

  it("forgets a choice that runs", async () => {
    serve(feedOf(SAME, OLDER));
    (await start()).chooseTarget("0.6.0");
    const { version, kind, buildDate } = OLDER;
    const next = await start({ running: { version, kind: kind as "stable", buildDate } });
    expect(next.getState()).not.toHaveProperty("droppedChoice");
    expect(readRecord()).not.toHaveProperty("chosen");
  });

  it("finds a draft build on the stable channel, and keeps it as the choice at the next check", async () => {
    const draft = build("0.6.3-rc.4c7b8a0", "2026-12-30", { kind: "draft", stateFormat: 2 });
    serveChannels(feedOf(LATER, SAME), feedOf(draft, LATER, SAME));
    const updater = await start();
    expect(await updater.findBuild("0.6.3-rc.a1b2c3d", 2)).toMatchObject({
      version: draft.version,
    });
    updater.chooseTarget(draft.version);
    await updater.check();
    expect(pointedAt()).toEqual(["0.6.2", draft.version]);
    const { channel, wanted, targets } = updater.getState();
    expect([channel, wanted?.version]).toEqual(["stable", draft.version]);
    expect(targets.map(({ version }) => version)).toEqual(["0.6.2"]);
  });

  it("finds a build with the edge feed out of reach only when the release channel has one", async () => {
    host = async () => {
      if (urls().at(-1) === EDGE_URL) throw new TypeError("connect failed");
      return Response.json(feedOf(LATER, SAME));
    };
    const updater = await start();
    expect(await updater.findBuild("0.6.3", 1)).toMatchObject({ version: "0.6.2" });
    expect(await updater.findBuild("0.6.3", 2)).toMatchObject({ reason: "unreachable" });
  });

  it("does nothing for a version that is no target", async () => {
    const updater = await startReady();
    updater.chooseTarget("0.6.1");
    updater.chooseTarget("9.9.9");
    expect(pointedAt()).toEqual(["0.6.2"]);
    expect(updater.getState().phase).toBe("ready");
  });
});

describe("the install of the ready build", () => {
  /** What the end of Roubo did, in its order. */
  let steps: string[];

  /** The updater and the quit pipeline, on an app whose quit sends `will-quit`. */
  async function startApp(
    feed: object,
    runDowns: QuitPipelineDeps["runDowns"] = async () => ({ status: "ready" }),
    options?: Partial<UpdaterOptions>,
  ) {
    steps = [];
    const app = new EventEmitter();
    const shutdown = async () => {
      steps.push("stop");
      await Promise.resolve();
      steps.push("stopped");
    };
    serve(feed);
    const updater = await start(options);
    const pipeline = new QuitPipeline({
      getServer: () => ({ port: 0, shutdown }),
      timeoutMs: 1_000,
      updater,
      runDowns: async (format) => {
        steps.push(`downs to ${format}`);
        const result = await runDowns(format);
        steps.push("downs ended");
        return result;
      },
      quitAndInstall: () => {
        steps.push("install");
        nativeUpdater.quitAndInstall();
      },
      relaunch: vi.fn(),
      quit,
    });
    app.on("will-quit", (event: { preventDefault: () => void }) => pipeline.onWillQuit(event));
    const willQuit = async () => {
      app.emit("will-quit", { preventDefault: () => undefined });
      await vi.advanceTimersByTimeAsync(0);
    };
    return { updater, willQuit };
  }

  beforeEach(() => void allowConsole("log", "[roubo] shutting down server..."));

  it("PU-TC-008 stops the server and then installs on Apply now, and only a ready build", async () => {
    const { updater, willQuit } = await startApp(feedOf(SAME));
    updater.applyNow();
    expect(quit).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
    expect(updater.getState().phase).toBe("current");

    serve(feedOf(LATER, SAME));
    await updater.check();
    updater.applyNow();
    expect(quit).not.toHaveBeenCalled();
    downloaded("0.6.2");
    quit.mockImplementationOnce(() => void willQuit());
    updater.applyNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).toEqual(["stop", "stopped", "install"]);
    expect(nativeUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("PU-TC-049 installs the target that the user chose while another build was ready", async () => {
    const { updater, willQuit } = await startApp(feedOf(LATER, SAME, build("0.6.0", "2026-12-07")));
    downloaded("0.6.2");
    updater.chooseTarget("0.6.0");
    expect(readRecord().wanted?.version).toBe("0.6.0");
    expect(pointedAt()).toEqual(["0.6.2", "0.6.0"]);
    expect(updater.getState().phase).toBe("downloading");

    downloaded("0.6.0");
    expect(updater.getState().ready?.version).toBe("0.6.0");
    quit.mockImplementationOnce(() => void willQuit());
    updater.applyNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).toEqual(["stop", "stopped", "downs to 1", "downs ended", "install"]);
    expect(nativeUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("PU-TC-009 installs a ready build at the next quit, and nothing when none is ready", async () => {
    const first = await startApp(feedOf(SAME));
    await first.willQuit();
    expect(steps).toEqual(["stop", "stopped"]);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(nativeUpdater.quitAndInstall).not.toHaveBeenCalled();

    const second = await startApp(feedOf(LATER, SAME));
    downloaded("0.6.2");
    await second.willQuit();
    expect(steps).toEqual(["stop", "stopped", "install"]);
    expect(nativeUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it.each(["applyNow()", "a plain quit"])(
    "PU-TC-046 stops the server, runs the down steps and then installs a return, at %s",
    async (how) => {
      const { updater, willQuit } = await startApp(
        feedOf(SAME, build("0.5.2", "2026-09-22", { stateFormat: 3 })),
      );
      updater.chooseTarget("0.5.2");
      downloaded("0.5.2");
      quit.mockImplementationOnce(() => void willQuit());
      if (how === "applyNow()") updater.applyNow();
      else await willQuit();
      await vi.advanceTimersByTimeAsync(0);
      expect(steps).toEqual(["stop", "stopped", "downs to 3", "downs ended", "install"]);
      expect(nativeUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
    },
  );

  it("runs the down steps for a later build that writes an older format of the state", async () => {
    const older = build("0.6.1-rc.1", "2026-12-29", { stateFormat: 2 });
    const { updater, willQuit } = await startApp(feedOf(older, SAME), undefined, {
      loadReturnLosses: async () => (format) => ({
        isOlder: format < 3,
        blocked: false,
        drops: [],
      }),
    });
    updater.chooseTarget(older.version);
    downloaded(older.version);
    await willQuit();
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).toEqual(["stop", "stopped", "downs to 2", "downs ended", "install"]);
    expect(readRecord().returnedFrom).toEqual(RUNNING);
  });

  /** Return from 0.6.1 to 0.5.2, up to the call of the install. */
  async function installReturn() {
    const { updater, willQuit } = await startApp(feedOf(SAME, build("0.5.2", "2026-09-22")));
    updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    await willQuit();
    updater.stop();
    expect(readRecord().returnedFrom).toEqual(RUNNING);
    nativeUpdater = makeNativeUpdater();
  }

  it("says that a return did not take place at the next start of the same build, until the user chooses a build", async () => {
    await installReturn();
    const updater = await start();
    const failedReturn = { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" };
    expect(updater.getState()).toMatchObject({ phase: "current", failedReturn });
    expect(readRecord()).toMatchObject({ failedReturn });
    expect(readRecord()).not.toHaveProperty("returnedFrom");
    // It is no news at the start after that one, and the page still says it.
    expect((await start()).getState()).toMatchObject({ failedReturn });
    updater.chooseTarget("0.5.2");
    expect(states.at(-1)).not.toHaveProperty("failedReturn");
  });

  it("keeps the build that the user left while the older one runs, and forgets it on that build", async () => {
    await installReturn();
    serve(feedOf(SAME, build("0.5.2", "2026-09-22")));
    const old = { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" } as const;
    for (let starts = 0; starts < 2; starts++) {
      const older = await start({ running: old });
      expect(older.getState()).not.toHaveProperty("failedReturn");
      expect(readRecord().returnedFrom).toEqual(RUNNING);
    }
    // The older build then updates to the one that the user left, because the user chose it.
    const older = await start({ running: old });
    older.chooseTarget("0.6.1");
    downloaded("0.6.1");
    expect(readRecord().ready?.version).toBe("0.6.1");
    const updater = await start();
    expect(updater.getState()).not.toHaveProperty("failedReturn");
    expect(readRecord()).not.toHaveProperty("returnedFrom");
  });

  it.each(["starts", "aborts"])(
    "still holds back the first build that the user left when a second return %s",
    async (end) => {
      await installReturn();
      const old = { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" } as const;
      const older = {
        version: "0.5.1",
        kind: "stable",
        buildDate: "2026-09-19T09:00:00Z",
      } as const;
      serve(feedOf(SAME, build("0.5.2", "2026-09-22"), build("0.5.1", "2026-09-19")));
      const updater = await start({ running: old });
      updater.chooseTarget("0.5.1");
      downloaded("0.5.1");
      updater.recordInstall();
      updater.stop();
      nativeUpdater = makeNativeUpdater();

      const next = await start({ running: end === "starts" ? older : old });
      expect(next.getState()).toMatchObject({ phase: "current", returnedFrom: RUNNING });
      expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
      expect(next.getState().failedReturn?.version).toBe(end === "starts" ? undefined : "0.5.1");
    },
  );

  it("PU-TC-017 gives one log line for each event of an update and of a return, with no personal data", async () => {
    const state = path.join(folder, "state");
    fs.mkdirSync(state);
    fs.writeFileSync(path.join(state, "settings.json"), "{}");
    fs.writeFileSync(
      path.join(state, "state-format.json"),
      JSON.stringify({ recordFormat: 1, format: 3, writtenBy: { version: "0.6.1" } }),
    );
    const same: Step["up"] = (files) => files;
    const twoWay = { root: "roubo", touches: ["settings.json"], drops: [] } as const;
    const downs: Step[] = [1, 2, 3].map((to) => ({
      ...twoWay,
      to,
      title: "A step.",
      up: same,
      down: same,
    }));
    const events = () =>
      readText(UPDATE_LOG_FILENAME)
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { event: string });
    const names = () => events().map(({ event }) => event);

    const first = await startApp(feedOf(LATER, SAME));
    downloaded("0.6.2");
    quit.mockImplementationOnce(() => void first.willQuit());
    first.updater.applyNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(names()).toEqual(["check", "check-result", "download", "ready", "apply"]);
    first.updater.stop();

    fs.rmSync(path.join(folder, UPDATE_LOG_FILENAME));
    nativeUpdater = makeNativeUpdater();
    const log = new UpdateEventLog(folder);
    const second = await startApp(feedOf(SAME, build("0.5.2", "2026-09-22")), async (format) =>
      runDowns({
        roots: { roubo: state },
        targetFormat: format,
        log: (event, details) => log.write(event, details),
        steps: downs,
      }),
    );
    second.updater.chooseTarget("0.5.2");
    downloaded("0.5.2");
    await second.willQuit();
    expect(nativeUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(events().slice(4)).toMatchObject([
      { event: "step", kind: "down", step: "3", result: "done" },
      { event: "step", kind: "down", step: "2", result: "done" },
      { event: "return", version: "0.5.2", from: "0.6.1", result: "install" },
    ]);
    expect(names().slice(0, 4)).toEqual(["check", "check-result", "download", "ready"]);
    expect(readText(UPDATE_LOG_FILENAME)).not.toContain(os.homedir());
    expect(readText(UPDATE_LOG_FILENAME)).not.toContain(os.userInfo().username);
  });
});

describe("the release channel", () => {
  const DRAFT = build("0.6.2-rc.a1b2c3d", "2026-12-27", { kind: "draft" });

  it("PU-TC-036 is stable with no update record", async () => {
    serveChannels(feedOf(SAME), feedOf(DRAFT, SAME));
    expect(fs.existsSync(path.join(folder, UPDATE_RECORD_FILENAME))).toBe(false);
    const updater = await start();
    expect(updater.getState().channel).toBe("stable");
    expect(urls()).toEqual([STABLE_URL]);
  });

  it("PU-TC-037 keeps a daily user on the stable releases", async () => {
    serveChannels(feedOf(SAME), feedOf(DRAFT, SAME));
    const updater = await start();
    expect(updater.getState().phase).toBe("current");
    expect(updater.getState()).not.toHaveProperty("offered");
    await vi.advanceTimersByTimeAsync(3 * CHECK_INTERVAL_MS);
    expect(urls()).toEqual([STABLE_URL, STABLE_URL, STABLE_URL, STABLE_URL]);
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();

    updater.stop();
    // The timer of the first run ends with its process.
    vi.clearAllTimers();
    nativeUpdater = makeNativeUpdater();
    const next = await start();
    expect(next.getState().channel).toBe("stable");

    serveChannels(feedOf(LATER, SAME), feedOf(DRAFT, SAME));
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(next.getState()).toMatchObject({
      phase: "downloading",
      offered: { version: "0.6.2" },
    });
    expect(urls()).not.toContain(EDGE_URL);
  });

  it("PU-TC-038 keeps the edge release channel, and downloads the head of its feed", async () => {
    serveChannels(feedOf(SAME), feedOf(DRAFT, SAME));
    const updater = await start();
    await updater.setChannel("edge");
    expect(readRecord().channel).toBe("edge");
    expect(urls()).toEqual([STABLE_URL, EDGE_URL]);
    expect(states.at(-1)).toMatchObject({
      channel: "edge",
      phase: "downloading",
      offered: { version: "0.6.2-rc.a1b2c3d" },
    });
    expect(pointedAt()).toEqual(["0.6.2-rc.a1b2c3d"]);
  });

  it("starts the check of the new channel at once, and drops the answer of the old one", async () => {
    let answerStable: (response: Response) => void = () => undefined;
    host = () => new Promise((resolve) => (answerStable = resolve));
    const updater = await start();
    serveChannels(feedOf(LATER, SAME), feedOf(DRAFT, SAME));
    const change = updater.setChannel("edge");
    expect(states.at(-1)).toMatchObject({ channel: "edge", phase: "checking" });
    // A call during the new check waits for that one.
    await Promise.all([change, updater.check()]);
    answerStable(Response.json(feedOf(LATER, SAME)));
    await vi.advanceTimersByTimeAsync(0);
    expect(urls()).toEqual([STABLE_URL, EDGE_URL]);
    expect(updater.getState().offered?.version).toBe("0.6.2-rc.a1b2c3d");
    expect(pointedAt()).toEqual(["0.6.2-rc.a1b2c3d"]);
  });

  it("waits for the check of the new channel, also after the old one ends", async () => {
    const answers: ((response: Response) => void)[] = [];
    host = () => new Promise((resolve) => void answers.push(resolve));
    const updater = await start();
    const change = updater.setChannel("edge");
    answers[0](Response.json(feedOf(SAME)));
    await vi.advanceTimersByTimeAsync(0);
    const again = updater.check();
    expect(urls()).toEqual([STABLE_URL, EDGE_URL]);
    answers[1](Response.json({ ...feedOf(DRAFT, SAME), channel: "edge" }));
    await Promise.all([change, again]);
    expect(updater.getState().offered?.version).toBe("0.6.2-rc.a1b2c3d");
  });

  it("shows no draft build on the stable channel, also when its feed is out of reach", async () => {
    serveChannels(feedOf(SAME), feedOf(DRAFT, SAME, build("0.6.0", "2026-12-07")));
    const updater = await start();
    await updater.setChannel("edge");
    expect(updater.getState().offered?.version).toBe("0.6.2-rc.a1b2c3d");
    expect(updater.getState().targets).toHaveLength(2);
    refuse();
    await updater.setChannel("stable");
    expect(updater.getState()).toMatchObject({ channel: "stable", phase: "failed" });
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(updater.getState().targets.map(({ version }) => version)).toEqual(["0.6.0"]);
  });

  it("does nothing for the present channel and for a text that is no channel", async () => {
    serve(feedOf(SAME));
    const updater = await start();
    await updater.setChannel("stable");
    await updater.setChannel("../beta" as "edge");
    expect(updater.getState().channel).toBe("stable");
    expect(requests).toHaveBeenCalledTimes(1);
  });
});

describe("the targets of a return", () => {
  const OLDER = [build("0.6.0", "2026-12-07"), build("0.5.2", "2026-09-22")];
  const step = (to: number, way: Pick<Step, "drops"> | { oneWay: string }) =>
    ({ to, title: "A step.", root: "roubo", touches: [], up: (files) => files, ...way }) as Step;
  const STEPS = [
    step(1, { oneWay: "A reason." }),
    step(2, { oneWay: "A reason." }),
    step(3, { drops: ["the order of the pinned projects"] }),
  ];
  /** The running build writes state of the format 3. */
  const loadReturnLosses = async () => (format: number) => returnStatement(3, format, STEPS);

  it("PU-TC-040 are the builds of the feed of the release channel", async () => {
    const DRAFT = build("0.6.1-rc.4c7b8a0", "2026-12-14", { kind: "draft" });
    serveChannels(feedOf(SAME, ...OLDER), feedOf(SAME, DRAFT, ...OLDER));
    const updater = await start();
    const { targets } = updater.getState();
    expect(targets.map(({ version }) => version)).toEqual(["0.6.0", "0.5.2"]);
    for (const [index, target] of targets.entries()) {
      expect(target).toMatchObject({
        kind: "stable",
        buildDate: OLDER[index].buildDate,
        drops: [],
        held: false,
        blocked: false,
      });
    }

    await updater.setChannel("edge");
    expect(updater.getState().targets.map(({ version, kind }) => [version, kind])).toEqual([
      [DRAFT.version, "draft"],
      ["0.6.0", "stable"],
      ["0.5.2", "stable"],
    ]);
  });

  it("PU-TC-041 are blocked behind a one-way step, and the updater then downloads none", async () => {
    const [near, far] = OLDER;
    serve(feedOf(SAME, { ...near, stateFormat: 2 }, { ...far, stateFormat: 1 }));
    const updater = await start({ loadReturnLosses });
    expect(updater.getState().targets).toMatchObject([
      { version: "0.6.0", blocked: false, drops: ["the order of the pinned projects"] },
      { version: "0.5.2", blocked: true },
    ]);
    updater.chooseTarget("0.5.2");
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(readRecord()).not.toHaveProperty("wanted");
  });

  it("have a later build that writes an older format, which the updater never takes by itself", async () => {
    const older = { ...LATER, stateFormat: 2 };
    serve(feedOf(older, SAME));
    const updater = await start({ loadReturnLosses });
    expect(updater.getState()).toMatchObject({
      phase: "current",
      targets: [{ version: "0.6.2", isStateOlder: true, held: false, blocked: false }],
    });
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    updater.chooseTarget("0.6.2");
    downloaded("0.6.2");
    expect(updater.getState().ready).toMatchObject({ version: "0.6.2", isStateOlder: true });
    expect(updater.readyReturn()?.version).toBe("0.6.2");
  });

  it("hide no update behind a later head that writes an older format", async () => {
    const head = build("0.6.3", "2026-12-30", { stateFormat: 2 });
    serve(feedOf(head, build("0.6.1-rc.2", "2026-12-28", { stateFormat: 3 }), SAME));
    const updater = await start({ loadReturnLosses });
    expect(updater.getState().offered?.version).toBe("0.6.1-rc.2");
    expect(pointedAt()).toEqual(["0.6.1-rc.2"]);
  });

  it("are blocked when Roubo cannot read the steps, and the check is still good", async () => {
    serve(feedOf(LATER, SAME, ...OLDER));
    const updater = await start({ loadReturnLosses: () => Promise.reject(new Error("no file")) });
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      offered: { version: "0.6.2" },
      targets: [{ blocked: true }, { blocked: true }, { blocked: true }],
    });
  });
});

describe("the builds that the updater holds back after a return", () => {
  const OLD = { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" } as const;
  const BUILDS = [SAME, build("0.6.0", "2026-12-07"), build("0.5.2", "2026-09-22")];
  const EARLIER = build("0.5.1", "2026-09-19");

  /** Start 0.5.2 after a return from this build. */
  function startAfterReturn(returnedFrom: object, ...builds: ReturnType<typeof build>[]) {
    fs.writeFileSync(path.join(folder, UPDATE_RECORD_FILENAME), JSON.stringify({ returnedFrom }));
    serve(feedOf(...builds));
    return start({ running: OLD });
  }

  const heldOf = (updater: UpdaterController) =>
    updater
      .getState()
      .targets.filter(({ held }) => held)
      .map(({ version }) => version);

  it("PU-TC-050 are each one up to the build that the user left, and a later one downloads", async () => {
    const updater = await startAfterReturn(RUNNING, ...BUILDS, EARLIER);
    expect(updater.getState()).toMatchObject({ phase: "current", returnedFrom: RUNNING });
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(nativeUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(heldOf(updater)).toEqual(["0.6.1", "0.6.0"]);

    serve(feedOf(LATER, ...BUILDS, EARLIER));
    await updater.check();
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      offered: { version: "0.6.2" },
    });
    expect(pointedAt()).toEqual(["0.6.2"]);
    expect(heldOf(updater)).toEqual(["0.6.1", "0.6.0"]);
  });

  it("download when the user chooses one, and a later check keeps that choice", async () => {
    const updater = await startAfterReturn(RUNNING, ...BUILDS);
    updater.chooseTarget("0.6.0");
    await updater.check();
    expect(pointedAt()).toEqual(["0.6.0"]);
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      wanted: { version: "0.6.0" },
    });
  });

  it("are each later one when the build that the user left has no build date", async () => {
    const updater = await startAfterReturn({ version: "0.6.1" }, LATER, ...BUILDS);
    expect(updater.getState()).not.toHaveProperty("offered");
    expect(heldOf(updater)).toEqual(["0.6.2", "0.6.1", "0.6.0"]);
  });

  it.each([
    { left: { version: "0.6.1" }, running: OLD, kept: { version: "0.6.1" } },
    { left: OLD, running: { version: "0.6.9" }, kept: { version: "0.6.9" } },
  ])(
    "stay held back after a return from $running.version when $kept.version has no build date",
    async ({ left, running, kept }) => {
      fs.writeFileSync(
        path.join(folder, UPDATE_RECORD_FILENAME),
        JSON.stringify({ returnedFrom: left }),
      );
      serve(feedOf(...BUILDS, EARLIER));
      const updater = await start({ running });
      // The recovery window takes this way, also from a build with no build date.
      await updater.findBuild("0.5.1", 1);
      updater.chooseTarget("0.5.1");
      downloaded("0.5.1");
      updater.recordInstall();
      expect(readRecord().returnedFrom).toEqual(kept);
    },
  );

  it.each([
    { left: RUNNING, kept: RUNNING },
    // With no date, the next build would hold back each later one for good.
    { left: { version: "0.6.1" }, kept: undefined },
  ])("keep $kept as the limit when a later build starts after $left", async ({ left, kept }) => {
    await startAfterReturn(left, ...BUILDS);
    // An install that stopped starts the same build again.
    await start({ running: OLD });
    expect(readRecord().returnedFrom).toEqual(left);
    await start({
      running: { version: "0.6.0", kind: "stable", buildDate: "2026-12-07T09:00:00Z" },
    });
    expect(readRecord().returnedFrom).toEqual(kept);
  });
});

describe("the notes of a version", () => {
  const NOTES = { version: "0.6.2", reviewed: true, body: "## New\n- A note." };
  /** A feed host with the feed and with the notes of 0.6.2. */
  const serveNotes = () => {
    serve(feedOf(LATER, SAME));
    const serveFeed = host;
    host = async (signal) =>
      urls().at(-1)?.includes("/notes/") ? Response.json(NOTES) : serveFeed(signal);
  };

  it("PU-TC-018 makes one plain GET for a check and one for the notes, with no identifier", async () => {
    serveNotes();
    const updater = await start();
    expect(updater.getState().offered?.version).toBe("0.6.2");
    expect(await updater.getNotes("0.6.2")).toEqual(NOTES);
    expect(await updater.getNotes("0.6.2")).toEqual(NOTES);
    expect(urls()).toEqual([STABLE_URL, "https://updates.roubo.dev/v1/notes/0.6.2.json"]);
    for (const [url, init] of requests.mock.calls) {
      const request = new Request(url, init);
      expect(request.method).toBe("GET");
      expect(new URL(request.url).protocol).toBe("https:");
      expect(new URL(request.url).search).toBe("");
      expect(request.credentials).toBe("omit");
      expect([...request.headers.keys()]).toEqual([]);
    }
  });

  it("PU-TC-068 come from the disk after a restart with the host out of reach", async () => {
    const kept = { ...NOTES, version: "0.6.1" };
    host = async () => Response.json(kept);
    expect(await makeUpdater().getNotes("0.6.1")).toEqual(kept);
    refuse();
    const updater = await start();
    expect(await updater.getNotes("0.6.1")).toEqual(kept);
    expect(urls()).toEqual(["https://updates.roubo.dev/v1/notes/0.6.1.json", STABLE_URL]);
    expect(await updater.getNotes("0.5.2")).toBeNull();
  });

  it("are null with the host out of reach, and that is no failed check", async () => {
    serve(feedOf(SAME));
    const updater = await start();
    refuse();
    expect(await updater.getNotes("0.6.2")).toBeNull();
    expect(updater.getState().phase).toBe("current");
  });

  it("say that the feed has none only on the status 404", async () => {
    host = async () => new Response("Not here", { status: 404 });
    const updater = makeUpdater();
    expect(await updater.getNotes("0.6.2")).toBe("none");
    host = async () => new Response("Not now", { status: 503 });
    expect(await updater.getNotes("0.6.2")).toBeNull();
  });

  it("puts a version that a page sends in one part of the address", async () => {
    refuse();
    await makeUpdater().getNotes("../a?b=c");
    expect(urls()).toEqual(["https://updates.roubo.dev/v1/notes/..%2Fa%3Fb%3Dc.json"]);
  });
});

// The notice on the page is PU-TC-067, in client/src/components/updates/WhatsNewNotice.test.tsx.
describe("the version whose notes the user saw", () => {
  const NEXT = { version: "0.6.2", kind: "stable", buildDate: LATER.buildDate } as const;

  it("is the version before an update, until the page marks the new one", async () => {
    serve(feedOf(LATER));
    await start();
    // The second start on the new version comes before the user answers.
    await start({ running: NEXT });
    const updater = await start({ running: NEXT });
    expect(updater.getState().notesShownFor).toBe("0.6.1");
    updater.markNotesShown("0.6.2");
    expect(states.at(-1)?.notesShownFor).toBe("0.6.2");
    expect((await start({ running: NEXT })).getState().notesShownFor).toBe("0.6.2");
  });

  it("is the running version on a new install", async () => {
    serve(feedOf(SAME));
    expect((await start()).getState().notesShownFor).toBe("0.6.1");
  });

  it("is the version before an update that ends the hold of a return", async () => {
    fs.writeFileSync(
      path.join(folder, UPDATE_RECORD_FILENAME),
      JSON.stringify({ returnedFrom: RUNNING, notesShownFor: "0.6.1" }),
    );
    serve(feedOf(LATER));
    const updater = await start({ running: NEXT });
    expect(updater.getState().notesShownFor).toBe("0.6.1");
    // The page tells of no update while this build is there.
    expect(updater.getState()).not.toHaveProperty("returnedFrom");
  });

  it("stays for a version that does not run", async () => {
    serve(feedOf(SAME));
    const updater = await start();
    updater.markNotesShown("0.6.2");
    expect(updater.getState().notesShownFor).toBe("0.6.1");
  });
});

describe("the state that the updater pushes", () => {
  it("lists each build of the feed but the running one", async () => {
    const draft = build("0.7.0-rc.a1b2c3d", "2026-12-20", { kind: "draft", size: 2048 });
    serve(feedOf(LATER, SAME, draft));
    await start();
    const unchanged = { drops: [], held: false, blocked: false };
    expect(states.at(-1)?.targets).toEqual([
      { version: "0.6.2", kind: "stable", buildDate: LATER.buildDate, size: 1024, ...unchanged },
      {
        version: draft.version,
        kind: "draft",
        buildDate: draft.buildDate,
        size: 2048,
        ...unchanged,
      },
    ]);
  });

  it("gives the status of the last run before a check ends", async () => {
    serve(feedOf(SAME));
    await start();
    neverAnswer();
    vi.setSystemTime("2027-01-01T08:00:00.000Z");
    const updater = await start();
    expect(updater.getState()).toMatchObject({
      phase: "checking",
      channel: "stable",
      checkedAt: NOW.toISOString(),
      running: RUNNING,
    });
  });
});

describe("PU-TC-016 the installs that check for updates", () => {
  it.each([
    ["a development run", { ...MAC, isPackaged: false }, "development"],
    ["another platform", { ...MAC, platform: "linux" }, "platform"],
    ["a Mac with an Intel processor", { ...MAC, arch: "x64" }, "architecture"],
  ] as const)("makes no request in %s, also on Check now", async (_name, install, reason) => {
    const updater = await start({ install });
    await updater.check();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(await updater.getNotes("0.6.1")).toBeNull();
    expect(updater.getState()).toMatchObject({ support: "none", reason });
    expect(requests).not.toHaveBeenCalled();
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it("checks in the packaged app for macOS on Apple Silicon", async () => {
    serve(feedOf(SAME));
    const updater = await start({ install: MAC });
    expect(updater.getState().support).toBe("full");
    expect(updater.getState()).not.toHaveProperty("reason");
    expect(requests).toHaveBeenCalledTimes(1);
  });
});

describe("the log of the updater", () => {
  const events = () =>
    readText(UPDATE_LOG_FILENAME)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);

  it("has one line for a check, its result, the download and the ready build", async () => {
    serve(feedOf(LATER));
    const updater = await start();
    downloaded("0.6.2");
    const at = NOW.toISOString();
    expect(events()).toEqual([
      { at, event: "check", channel: "stable", running: "0.6.1", built: RUNNING.buildDate },
      { at, event: "check-result", channel: "stable", result: "offered", head: "0.6.2" },
      { at, event: "download", version: "0.6.2" },
      { at, event: "ready", version: "0.6.2" },
    ]);
    await updater.check();
    expect(events().slice(4)).toMatchObject([{ event: "check" }, { event: "check-result" }]);
  });

  it("has one line for a failed download, with no text of the native updater", async () => {
    serve(feedOf(LATER, SAME));
    await start();
    nativeUpdater.emit("error", new Error(`no space in ${os.homedir()}`));
    // It can send more than one error for a download.
    nativeUpdater.emit("error", new Error("cancelled"));
    const at = NOW.toISOString();
    expect(events().slice(3)).toEqual([{ at, event: "download-failed", version: "0.6.2" }]);
  });

  it("gives the reason of a failed check, without the home folder in the error", async () => {
    refuse();
    await start();
    expect(events().at(-1)).toMatchObject({ result: "failed", reason: "unreachable" });
    expect(readText(UPDATE_LOG_FILENAME)).not.toContain(os.homedir());
    expect(readText(UPDATE_LOG_FILENAME)).not.toContain(os.userInfo().username);
  });
});

describe("readFeed", () => {
  const good = feedOf(LATER, SAME);

  // The desktop app cannot import the schema of the feed, so its own check must agree.
  it.each([
    ["a feed", good, true],
    ["a feed with no build", feedOf(), true],
    ["a build date with no seconds", feedOf({ ...LATER, buildDate: "2026-12-29T09:00Z" }), false],
    [
      "a build date with milliseconds",
      feedOf({ ...LATER, buildDate: "2026-12-29T09:00:00.123Z" }),
      true,
    ],
    ["another format", { ...good, feedFormat: 2 }, false],
    ["another channel", { ...good, channel: "beta" }, false],
    ["no head", { ...good, head: undefined }, false],
    ["no list of builds", { ...good, builds: {} }, false],
    ["a list", [], false],
    ["an empty version", { ...good, builds: [build("", "2026-12-29")] }, false],
    ["another kind", { ...good, builds: [{ ...LATER, kind: "beta" }] }, false],
    ["a build date in local time", feedOf({ ...LATER, buildDate: "2026-12-29T09:00:00" }), false],
    ["a day that does not exist", feedOf({ ...LATER, buildDate: "2026-02-30T09:00:00Z" }), false],
    ["an address that is none", feedOf({ ...LATER, url: "0.6.2.zip" }), false],
    ["a size of zero", feedOf({ ...LATER, size: 0 }), false],
    ["a short digest", feedOf({ ...LATER, sha256: "abc" }), false],
    ["a state format below zero", feedOf({ ...LATER, stateFormat: -1 }), false],
    ["a build that is null", { ...good, builds: [LATER, null] }, false],
  ])("agrees with the schema of the feed on %s", (_name, feed, valid) => {
    expect(ChannelFeedSchema.safeParse(feed).success).toBe(valid);
    expect(readFeed(JSON.stringify(feed), "stable") !== null).toBe(valid);
  });

  it("refuses a text that is not JSON, a head with no build, and the feed of another channel", () => {
    expect(readFeed("<html>", "stable")).toBeNull();
    expect(readFeed(JSON.stringify({ ...good, head: "9.9.9" }), "stable")).toBeNull();
    expect(readFeed(JSON.stringify({ ...good, channel: "edge" }), "stable")).toBeNull();
  });
});
