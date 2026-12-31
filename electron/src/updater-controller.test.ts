import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelFeedSchema } from "../../shared/update-contracts.js";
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
const setFeedURL = vi.fn();
let states: RouboUpdatesState[];

const serve = (feed: unknown) => {
  host = async () => new Response(typeof feed === "string" ? feed : JSON.stringify(feed));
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
    nativeUpdater: { setFeedURL },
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
const readText = (file: string) => fs.readFileSync(path.join(folder, file), "utf-8");

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-updater-"));
  states = [];
  requests.mockClear();
  setFeedURL.mockClear();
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
    expect(setFeedURL).not.toHaveBeenCalled();
    serve(feedOf(build("0.7.0", "2026-12-07")));
    await updater.check();
    expect(updater.getState().phase).toBe("current");
    expect(setFeedURL).not.toHaveBeenCalled();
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
    expect(urls()).toEqual(["https://updates.roubo.dev/v1/edge.json"]);
    expect(updater.getState().offered?.version).toBe("0.6.1");
    expect(setFeedURL.mock.calls).toEqual([
      [{ url: "https://updates.roubo.dev/v1/builds/0.6.1.json", serverType: "default" }],
    ]);
  });

  it("takes back an offer that the feed no longer has", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    expect(updater.getState().offered?.version).toBe("0.6.2");
    serve(feedOf(SAME));
    await updater.check();
    expect(updater.getState().phase).toBe("current");
    expect(updater.getState()).not.toHaveProperty("offered");
  });

  it("keeps the offer and the builds when the next check fails, and gives its time", async () => {
    serve(feedOf(LATER, SAME));
    const updater = await start();
    const { offered, targets } = updater.getState();
    refuse();
    vi.setSystemTime("2026-12-31T15:30:00.000Z");
    await updater.check();
    expect(updater.getState()).toMatchObject({
      phase: "failed",
      checkedAt: "2026-12-31T15:30:00.000Z",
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

  it("points the native updater one time at a build that each check offers", async () => {
    serve(feedOf(LATER));
    const updater = await start();
    await updater.check();
    expect(setFeedURL).toHaveBeenCalledTimes(1);
    expect(updater.getState()).toMatchObject({
      phase: "downloading",
      wanted: { version: "0.6.2" },
    });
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
    expect(setFeedURL).not.toHaveBeenCalled();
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

  it("has one line for a check and one for its result", async () => {
    serve(feedOf(LATER));
    await start();
    const at = NOW.toISOString();
    expect(events()).toEqual([
      { at, event: "check", channel: "stable", running: "0.6.1", built: RUNNING.buildDate },
      { at, event: "check-result", channel: "stable", result: "offered", head: "0.6.2" },
    ]);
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
