import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("chokidar", () => ({ watch: vi.fn() }));

import { watch, type ChokidarOptions, type FSWatcher } from "chokidar";
import { serveWatches, type WatchEvent, type WatchSpec } from "./watch-process.js";

const DIR = "/demo/plugins";
const SPEC: WatchSpec = { kind: "tree", dir: DIR };

let watched: Record<string, string[]>;
let events: WatchEvent[];
let take: ReturnType<typeof serveWatches>;
const close = vi.fn(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  close.mockClear();
  events = [];
  watched = { [DIR]: [] };
  take = serveWatches((event) => events.push(event));
});

afterEach(() => vi.useRealTimers());

/** Open watch 1 on a chokidar that says only what the test lets it say. */
function open(spec: WatchSpec = SPEC) {
  const watcher = Object.assign(new EventEmitter(), { getWatched: () => watched, close });
  vi.mocked(watch).mockReturnValue(watcher as unknown as FSWatcher);
  take({ id: 1, open: spec });
  const options = vi.mocked(watch).mock.lastCall?.[1] as ChokidarOptions;
  return { watcher, isIgnored: options.ignored as (file: string) => boolean };
}

it.each([
  { file: DIR, ignored: false },
  // On Linux chokidar asks for this path before it says that the folder is gone.
  { file: `${DIR}/plugins`, ignored: false },
  { file: `${DIR}/one`, ignored: false },
  { file: `${DIR}/one/dist/index.js`, ignored: false },
  { file: `${DIR}/one/logs`, ignored: true },
  { file: `${DIR}/two`, ignored: true },
])("leaves out $file: $ignored", ({ file, ignored }) => {
  const { isIgnored } = open({ ...SPEC, allow: ["one"], ignored: /^[^/]+\/logs(\/|$)/ });

  expect(isIgnored(file)).toBe(ignored);
});

it("tells each change, and that the watch is lost when its own folder went away", () => {
  const { watcher } = open();

  watcher.emit("all", "add", `${DIR}/one`);
  watcher.emit("all", "unlinkDir", DIR);

  expect(events).toEqual([
    { id: 1, event: "change", path: `${DIR}/one` },
    { id: 1, event: "lost" },
  ]);
});

it("tells that a ready watch is lost when chokidar dropped the folder with no event", () => {
  const { watcher } = open();
  watched = {};
  vi.advanceTimersByTime(1_000);
  expect(events).toEqual([]);

  watcher.emit("ready");
  vi.advanceTimersByTime(1_000);

  expect(events).toEqual([
    { id: 1, event: "ready" },
    { id: 1, event: "lost" },
  ]);
});

it("closes a watch a moment after the request, so that the start of a new one comes first", () => {
  open();

  take({ id: 1, close: true });
  expect(close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);

  expect(close).toHaveBeenCalledOnce();
});

it("tells the error of a folder that it cannot watch, and that the start ended", () => {
  take({ id: 2, open: { kind: "folder", dir: "/demo/no such folder" } });

  expect(events).toEqual([
    { id: 2, event: "error", code: "ENOENT" },
    { id: 2, event: "ready" },
  ]);
});
