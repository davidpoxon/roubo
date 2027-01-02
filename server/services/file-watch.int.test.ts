/**
 * The client of the watch process, with the real process (#2388).
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    fork: vi.fn((...args: Parameters<typeof actual.fork>) => {
      const child = actual.fork(...args);
      vi.spyOn(child, "send");
      return child;
    }),
  };
});

import { expectConsole } from "../../shared/test/console.js";
import { makeWaitFor, quiet } from "../test/waits.js";
import { endWatchProcess, openWatch, type WatchSpec } from "./file-watch.js";
import type { WatchRequest } from "./watch-process.js";

const waitFor = makeWaitFor(() => "no change came");
const started = () => vi.mocked(fork).mock.results.map(({ value }) => value as ChildProcess);

/** The requests that the first process got. */
const sent = () =>
  vi.mocked(started()[0].send).mock.calls.map(([request]) => request as unknown as WatchRequest);

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-file-watch-")));
  vi.mocked(fork).mockClear();
});

afterEach(() => {
  endWatchProcess();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function open(spec: WatchSpec) {
  const changed: string[] = [];
  const onLost = vi.fn();
  let isReady = false;
  const watch = openWatch(spec, {
    onReady: () => (isReady = true),
    onChange: (file) => changed.push(file),
    onLost,
  });
  await waitFor(() => isReady);
  return { changed, onLost, close: watch.close };
}

// On a busy Mac the system can deliver no event for ten seconds and more. There the tests
// of the input watches use the same way, and their poll backs up each event.
it.runIf(process.platform === "linux")(
  "tells a change below the folder, and none that the watch leaves out",
  async () => {
    for (const name of ["plugin/node_modules", "other"]) {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
    }
    const { changed } = await open({
      kind: "tree",
      dir,
      depth: 2,
      allow: ["plugin"],
      ignored: /(^|\/)node_modules(\/|$)/,
    });
    const folder = await open({ kind: "folder", dir: path.join(dir, "plugin") });

    fs.writeFileSync(path.join(dir, "plugin", "node_modules", "a.js"), "");
    fs.writeFileSync(path.join(dir, "other", "b.js"), "");
    const entry = path.join(dir, "plugin", "index.js");
    fs.writeFileSync(entry, "");
    await waitFor(() => changed.includes(entry) && folder.changed.length > 0);

    expect(new Set(changed)).toEqual(new Set([entry]));
  },
);

it("tells an owner nothing after the close of its watch, while another watch goes on", async () => {
  const closed = await open({ kind: "folder", dir });
  const other = await open({ kind: "folder", dir });
  const [idOfClosed, idOfOther] = sent().map(({ id }) => id);

  closed.close();
  // What the process sent before it had the request to close.
  started()[0].emit("message", { id: idOfClosed, event: "change", path: dir });
  started()[0].emit("message", { id: idOfOther, event: "change", path: dir });

  expect(closed.changed).toEqual([]);
  expect(other.changed).toContain(dir);
  expect(sent().at(-1)).toEqual({ id: idOfClosed, close: true });
  expect(started()).toHaveLength(1);
});

it("tells each owner that its watch is lost when the process ends by itself, and starts a new one for the next watch", async () => {
  const first = await open({ kind: "folder", dir });
  const warnings = expectConsole("warn", "[file-watch] the process of the file watches ended");

  started()[0].kill("SIGKILL");
  await waitFor(() => first.onLost.mock.calls.length === 1);
  // It gets ready, which only a process that runs can tell.
  await open({ kind: "folder", dir });

  expect(warnings).toHaveLength(1);
  expect(started()).toHaveLength(2);
});

it("does not start a process again that ended three times in a minute, and lets the owner go on without it", async () => {
  expectConsole("warn", "[file-watch] the process of the file watches ended");
  // The ends of the other tests count in the module that they use.
  vi.resetModules();
  const fresh = await import("./file-watch.js");
  const openFresh = async () => {
    const onLost = vi.fn();
    await new Promise<void>((onReady) => {
      fresh.openWatch({ kind: "folder", dir }, { onReady, onChange: () => {}, onLost });
    });
    return onLost;
  };
  for (const end of [0, 1, 2]) {
    const onLost = await openFresh();
    started()[end].kill("SIGKILL");
    await waitFor(() => onLost.mock.calls.length === 1);
  }

  await openFresh();

  expect(started()).toHaveLength(3);
});

it("goes on when the system cannot start the process", async () => {
  expectConsole("warn", "[file-watch] the process of the file watches ended");
  vi.resetModules();
  const fresh = await import("./file-watch.js");
  // With no free file descriptor, Node gives a child with no channel, and then an error.
  const noChannel = Object.assign(new EventEmitter(), { unref: () => {} });
  vi.mocked(fork).mockReturnValueOnce(noChannel as unknown as ChildProcess);
  vi.mocked(fork).mockImplementationOnce(() => {
    throw new Error("spawn EAGAIN");
  });
  const isReady = vi.fn();
  const openAgain = () =>
    void fresh.openWatch({ kind: "folder", dir }, { onReady: isReady, onChange: () => {} });
  const other = vi.fn();
  fresh.openWatch(
    { kind: "folder", dir },
    {
      onChange: () => {},
      onLost: () => {
        throw new Error("no space");
      },
    },
  );
  fresh.openWatch({ kind: "folder", dir }, { onChange: () => {}, onLost: openAgain });
  fresh.openWatch({ kind: "folder", dir }, { onChange: () => {}, onLost: other });
  const unopened = expectConsole("warn", "[file-watch] a watch was not opened again");

  noChannel.emit("error", new Error("spawn EMFILE"));
  await waitFor(() => isReady.mock.calls.length === 1);

  expect(unopened).toHaveLength(1);
  expect(other).toHaveBeenCalledOnce();
});

it("tells no owner of a watch that the end of the process at a shutdown closed", async () => {
  const { onLost } = await open({ kind: "folder", dir });
  const ended = new Promise((resolve) => started()[0].once("exit", resolve));

  endWatchProcess();
  await ended;
  await quiet({ settleMs: 0 });

  expect(onLost).not.toHaveBeenCalled();
});
