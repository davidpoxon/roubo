/**
 * InputWatcher against real temp directories and real chokidar. Only the state
 * dir and the registered project roots are redirected, so the allowlist cases
 * are deterministic; `atomicWrite` stays real so the self-write path is the one
 * the server runs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const hoisted = vi.hoisted(() => ({
  rouboDir: "",
  projects: [] as { id: string; repoPath: string }[],
}));

vi.mock("./state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./state.js")>();
  return {
    ...actual,
    getRouboDir: () => hoisted.rouboDir,
    loadProjects: () => ({ projects: hoisted.projects }),
  };
});

vi.mock("chokidar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("chokidar")>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

import { watch, type FSWatcher } from "chokidar";
import { atomicWrite } from "./state.js";
import {
  DEFAULT_OUTCOME_REASONS,
  WatchRootError,
  formatApplyLogLine,
  hashInputFiles,
  DEFAULT_REARM_POLL_MS,
  logApply,
  watchInput,
  __test as inputWatcherTest,
  type Disposable,
  type HandlerResult,
  type InputChange,
} from "./input-watcher.js";
import {
  SELF_WRITE_TTL_MS,
  consumeSelfWrite,
  consumeSelfWrites,
  hashContent,
  markSelfWrite,
  noteInputContent,
  resetSelfWriteTokens,
} from "./self-write-tokens.js";
import { makeWaitFor, quiet, fakeIntervals } from "../test/waits.js";
import { inputEventsOf } from "../test/input-events.js";
import { useStreamedFrames } from "../test/sse-frames.js";
import { allowConsole, expectConsole, unexpectedConsole } from "../../shared/test/console.js";

const LINE_RE =
  /^\[input-watcher\] surface=\S+ path=\S+ outcome=(applied|rejected|deduped|self-write|refused) hash8=([0-9a-f]{8}|none) durationMs=\d+$/;

let base: string;
let stateDir: string;
let projectDir: string;
let outsideDir: string;
let lines: string[];
let watches: Disposable[];

const waitFor = makeWaitFor(() => `log so far:\n${lines.join("\n")}`);

// The timings that the tests below give their watch. A quiet follows them
// (see ../test/waits.ts). Each watch has a poll of 100 ms or less: the
// poll backs up a file event that the system dropped, so with the default poll
// of one second a test that lost an event waited that second. The two tests
// of a rename within one poll are the exception: their poll is on a fake clock.
const SETTLE = { settleMs: 50 };
const SETTLE_AND_POLL = { settleMs: 50, pollMs: 100 };

const rearmedLines = () => lines.filter((l) => l.startsWith("[input-watcher] re-armed "));

// A check for waitFor, for a watch whose poll is on a fake clock: each look
// that does not hold lets one poll pass. So the poll backs up a file event that
// the system dropped, as it does with a real clock.
function withPolls(check: () => boolean, passPoll: () => void): () => boolean {
  return () => {
    if (check()) return true;
    passPoll();
    return false;
  };
}

/**
 * Rename `dir` away and back within one lifecycle poll, with a watch that knows
 * that its directory was gone. The poll of the watch is on a fake clock
 * (fakeIntervals), so no poll runs while the directory is away. The caller then
 * lets one poll interval pass.
 *
 * On Linux, chokidar tells the watch, and the directory stays away until then.
 * macOS can send the event of the rename late or never, more so on a loaded
 * machine (#2277). So there the test sends what chokidar sends for the directory
 * itself when the event comes.
 */
async function renameAwayAndBackWithinOnePoll(dir: string, away: string): Promise<void> {
  const watcher = vi.mocked(watch).mock.results.at(-1)?.value as FSWatcher;
  let gone = false;
  watcher.on("all", (event, p) => {
    if (event === "unlinkDir" && p === dir) gone = true;
  });
  fs.renameSync(dir, away);
  if (process.platform === "darwin") watcher.emit("all", "unlinkDir", dir);
  await waitFor(() => gone);
  fs.renameSync(away, dir);
}

function applyLines(): string[] {
  return lines.filter((l) => l.includes(" outcome="));
}

function outcomeCount(outcome: string): number {
  return applyLines().filter((l) => l.includes(` outcome=${outcome} `)).length;
}

function track<T extends Disposable>(d: T): T {
  watches.push(d);
  return d;
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-input-watcher-")));
  stateDir = path.join(base, "state");
  projectDir = path.join(base, "project");
  outsideDir = path.join(base, "outside");
  for (const d of [stateDir, projectDir, outsideDir]) fs.mkdirSync(d, { recursive: true });
  hoisted.rouboDir = stateDir;
  hoisted.projects = [{ id: "proj", repoPath: projectDir }];
  resetSelfWriteTokens();
  // The log line of each apply, and of each watch that arms again.
  lines = allowConsole("info", "[input-watcher] ");
  watches = [];
});

afterEach(async () => {
  for (const w of watches) await w.dispose();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("watchInput allowlist", () => {
  it("HR-TC-046 rejects /etc/hosts with WatchRootError and creates no watcher", () => {
    const before = vi.mocked(watch).mock.calls.length;
    expect(() => watchInput("/etc/hosts", { surface: "test", settleMs: 50 }, vi.fn())).toThrow(
      WatchRootError,
    );
    expect(vi.mocked(watch).mock.calls.length).toBe(before);
  });

  it("HR-TC-046 accepts a path inside a project root and one inside the state dir", async () => {
    const inProject = path.join(projectDir, "roubo.yaml");
    const inState = path.join(stateDir, "settings.json");
    fs.writeFileSync(inProject, "a: 1\n");
    fs.writeFileSync(inState, "{}");
    const a = track(
      watchInput(inProject, { surface: "project", settleMs: 50, rearmPollMs: 100 }, vi.fn()),
    );
    const b = track(
      watchInput(inState, { surface: "settings", settleMs: 50, rearmPollMs: 100 }, vi.fn()),
    );
    await expect(Promise.all([a.ready, b.ready])).resolves.toHaveLength(2);
  });

  it("HR-TC-046 rejects a symlink inside a project root that resolves outside it", () => {
    const secret = path.join(outsideDir, "secret.json");
    fs.writeFileSync(secret, "{}");
    const link = path.join(projectDir, "linked.json");
    fs.symlinkSync(secret, link);
    const before = vi.mocked(watch).mock.calls.length;
    expect(() => watchInput(link, { surface: "project", settleMs: 50 }, vi.fn())).toThrow(
      WatchRootError,
    );
    expect(vi.mocked(watch).mock.calls.length).toBe(before);
  });

  it("HR-TC-046 refuses to arm a missing directory that later appears as a symlink outside every root", async () => {
    fs.writeFileSync(path.join(outsideDir, "a.txt"), "a");
    fs.writeFileSync(path.join(outsideDir, "b.txt"), "b");
    const plugins = path.join(stateDir, "plugins");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(plugins, { surface: "plugin", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;
    const before = vi.mocked(watch).mock.calls.length;

    const refused = expectConsole("warn", "[input-watcher] arm refused");
    fs.symlinkSync(outsideDir, plugins);
    await waitFor(() => refused.length > 0);
    fs.writeFileSync(path.join(outsideDir, "a.txt"), "changed");
    await quiet(SETTLE_AND_POLL);

    expect(handler).not.toHaveBeenCalled();
    expect(applyLines()).toEqual([]);
    expect(vi.mocked(watch).mock.calls.length).toBe(before);
    expect(refused).toEqual([`[input-watcher] arm refused path=${plugins} reason=outside-roots`]);
  });

  it("HR-TC-046 refuses unread an entry of a watched directory that is a symlink outside every root", async () => {
    fs.writeFileSync(path.join(outsideDir, "roubo-plugin.yaml"), "id: outside\n");
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async (): Promise<boolean> => true);
    const w = track(
      watchInput(plugins, { surface: "plugin", settleMs: 50, rearmPollMs: 100, settled }, handler),
    );
    await w.ready;

    const link = path.join(plugins, "linked");
    fs.symlinkSync(outsideDir, link);
    await waitFor(() => outcomeCount("refused") === 1);
    await quiet(SETTLE);

    expect(handler).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    expect(applyLines()).toHaveLength(1);
    expect(applyLines()[0]).toMatch(LINE_RE);
    expect(applyLines()[0]).toContain(`path=${link} outcome=refused hash8=none `);
  });

  it.each([
    { says: "is complete", answer: ["roubo-plugin.yaml"] },
    { says: "is not complete", answer: false as const },
  ])(
    "HR-TC-046 refuses unread a directory that becomes a symlink outside every root while its gate waits, when the gate says it $says",
    async ({ answer }) => {
      fs.writeFileSync(path.join(outsideDir, "roubo-plugin.yaml"), "id: outside\n");
      const plugins = path.join(stateDir, "plugins");
      fs.mkdirSync(plugins);
      const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
      const settled = vi.fn(async (unit: string) => {
        fs.rmSync(unit, { recursive: true });
        fs.symlinkSync(outsideDir, unit);
        return answer;
      });
      const w = track(
        watchInput(
          plugins,
          { surface: "plugin", settleMs: 50, rearmPollMs: 100, settled },
          handler,
        ),
      );
      await w.ready;

      const unit = path.join(plugins, "copying");
      fs.mkdirSync(unit);
      fs.writeFileSync(path.join(unit, "roubo-plugin.yaml"), "id: copying\n");
      await waitFor(() => applyLines().length > 0);
      await quiet(SETTLE_AND_POLL);

      expect(applyLines()).toHaveLength(1);
      expect(applyLines()[0]).toContain(`path=${unit} outcome=refused hash8=none `);
      expect(handler).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledTimes(1);
    },
  );

  it("HR-NFR-001 refuses a symlink into a project that is removed while its gate waits", async () => {
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async () => {
      hoisted.projects = [];
      return true;
    });
    const w = track(
      watchInput(plugins, { surface: "plugin", settleMs: 50, rearmPollMs: 100, settled }, handler),
    );
    await w.ready;

    const link = path.join(plugins, "linked");
    fs.symlinkSync(projectDir, link);
    await waitFor(() => applyLines().length > 0);
    await quiet(SETTLE_AND_POLL);

    expect(applyLines()).toHaveLength(1);
    expect(applyLines()[0]).toContain(`path=${link} outcome=refused hash8=none `);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("watchInput dedupe and self-write", () => {
  it("HR-TC-050 two events with identical content give one applied run and one deduped line", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(file, { surface: "project", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("applied") === 1);
    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("deduped") === 1);
    await quiet(SETTLE);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ path: file, hash: hashContent("name: two\n") });
    expect(outcomeCount("applied")).toBe(1);
    expect(outcomeCount("deduped")).toBe(1);
  });

  it("atomicWrite marks its own write, so the matching event runs no handler and logs self-write", async () => {
    const file = path.join(stateDir, "settings.json");
    fs.writeFileSync(file, "{}");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(file, { surface: "settings", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    atomicWrite(file, '{"theme":"dark"}');
    await waitFor(() => outcomeCount("self-write") === 1);
    await quiet(SETTLE);

    expect(handler).not.toHaveBeenCalled();
    expect(applyLines()).toHaveLength(1);
  });

  it("HR-TC-005 a delete after a rejected save runs the handler with a null hash, not deduped", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (change: InputChange): Promise<HandlerResult> =>
      change.hash === hashContent("name: bad\n") ? "rejected" : "applied",
    );
    const w = track(
      watchInput(file, { surface: "project", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: bad\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    fs.unlinkSync(file);
    await waitFor(() => handler.mock.calls.length === 2);
    await waitFor(() => outcomeCount("applied") === 1);

    expect(handler).toHaveBeenLastCalledWith({ path: file, hash: null });
    expect(outcomeCount("deduped")).toBe(0);
  });

  it("HR-TC-005 a save that restores the last applied content after a rejection runs the handler", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (change: InputChange): Promise<HandlerResult> =>
      change.hash === hashContent("name: bad\n") ? "rejected" : "applied",
    );
    const w = track(
      watchInput(file, { surface: "project", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: bad\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    fs.writeFileSync(file, "name: one\n");
    await waitFor(() => outcomeCount("applied") === 1);

    expect(handler).toHaveBeenLastCalledWith({ path: file, hash: hashContent("name: one\n") });
    expect(outcomeCount("deduped")).toBe(0);
  });

  it("HR-TC-052 a re-arm rescan does not run the handler again on unchanged rejected content", async () => {
    const dir = path.join(projectDir, "conf");
    const away = path.join(projectDir, "conf-away");
    fs.mkdirSync(dir);
    const file = path.join(dir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => "rejected");
    const w = track(
      watchInput(file, { surface: "project", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: bad\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    fs.renameSync(dir, away);
    await quiet(SETTLE_AND_POLL);
    fs.renameSync(away, dir);
    await waitFor(() => lines.some((l) => l.startsWith("[input-watcher] re-armed ")));
    await quiet(SETTLE_AND_POLL);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(outcomeCount("rejected")).toBe(1);
  });

  it("HR-TC-004 markRejected keeps a rejected app write rejected, so a hand save of the same content runs the handler", async () => {
    const file = path.join(stateDir, "settings.json");
    fs.writeFileSync(file, "{}");
    const handler = vi.fn(async (): Promise<HandlerResult> => "rejected");
    const w = track(
      watchInput(file, { surface: "settings", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    const content = '{"theme":42}';
    atomicWrite(file, content);
    w.markRejected(file, hashContent(content));
    await waitFor(() => outcomeCount("self-write") === 1);
    expect(handler).not.toHaveBeenCalled();

    fs.writeFileSync(file, content);
    await waitFor(() => handler.mock.calls.length === 1);

    expect(handler).toHaveBeenCalledWith({ path: file, hash: hashContent(content) });
    expect(outcomeCount("deduped")).toBe(0);
  });

  it("HR-TC-041 markApplied drops a rejected record, so the next save of the same content is deduped", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => "rejected");
    const w = track(
      watchInput(file, { surface: "project", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("rejected") === 1);

    // The surface applies the same content outside the watch.
    w.markApplied(file, hashContent("name: two\n"));
    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("deduped") === 1);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(outcomeCount("rejected")).toBe(1);
  });

  it("holds self-write tokens as a multiset that consumes the oldest match and expires", () => {
    const file = path.join(stateDir, "state.json");
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    markSelfWrite(file, "h1");
    markSelfWrite(file, "h1");
    expect(consumeSelfWrite(file, "h2")).toBe(false);
    expect(consumeSelfWrite(file, "h1")).toBe(true);
    expect(consumeSelfWrite(file, "h1")).toBe(true);
    expect(consumeSelfWrite(file, "h1")).toBe(false);

    markSelfWrite(file, "h3");
    now.mockReturnValue(1_000_000 + SELF_WRITE_TTL_MS + 1);
    expect(consumeSelfWrite(file, "h3")).toBe(false);
  });

  it("HR-TC-030 a change that matches no token clears the hand edit an earlier token carries", () => {
    const file = path.join(stateDir, "tracked.json");
    const write = (content: string) => fs.writeFileSync(file, content);
    write("seed");
    noteInputContent(file, hashContent("seed"));
    // H1, then app write A lands on it and carries the hand edit.
    write("h1");
    markSelfWrite(file, hashContent("a"), "a");
    write("a");
    // H2 before the run: the run reads H2 and matches no token.
    write("h2");
    noteInputContent(file, hashContent("h2"));
    expect(consumeSelfWrites(file, hashContent("h2"))).toEqual({
      hashes: [],
      carriesHandEdit: false,
    });
    // App write B: the run takes A and B in as the app's own writes.
    markSelfWrite(file, hashContent("b"), "b");
    write("b");
    expect(consumeSelfWrites(file, hashContent("b"))).toEqual({
      hashes: [hashContent("a"), hashContent("b")],
      carriesHandEdit: false,
    });
  });

  it("HR-TC-030 a hand edit back to an app write clears the hand edit that a later token carries", () => {
    const file = path.join(stateDir, "back.json");
    const write = (content: string) => fs.writeFileSync(file, content);
    const appWrite = (content: string) => {
      markSelfWrite(file, hashContent(content), content);
      write(content);
    };
    write("seed");
    noteInputContent(file, hashContent("seed"));
    write("h1");
    appWrite("a");
    appWrite("b");
    write("a");
    // The run reads the hand edit back to A, and takes in H1 with it.
    noteInputContent(file, hashContent("a"));
    expect(consumeSelfWrites(file, hashContent("a")).carriesHandEdit).toBe(true);
    appWrite("c");
    noteInputContent(file, hashContent("c"));
    expect(consumeSelfWrites(file, hashContent("c")).carriesHandEdit).toBe(false);
  });

  it("HR-TC-030 an absent input clears the hand edit an earlier token carries", () => {
    const file = path.join(stateDir, "gone.json");
    fs.writeFileSync(file, "seed");
    noteInputContent(file, hashContent("seed"));
    fs.writeFileSync(file, "h1");
    markSelfWrite(file, hashContent("a"), "a");
    fs.writeFileSync(file, "a");
    fs.rmSync(file);
    noteInputContent(file, null);
    expect(consumeSelfWrites(file, null)).toEqual({ hashes: [], carriesHandEdit: false });
    markSelfWrite(file, hashContent("b"), "b");
    fs.writeFileSync(file, "b");
    expect(consumeSelfWrites(file, hashContent("b")).carriesHandEdit).toBe(false);
  });
});

describe("watchInput lifecycle", () => {
  it("HR-TC-052 re-arms a watched directory that is renamed away and back, then handles a later change", async () => {
    const plugins = path.join(stateDir, "plugins");
    const away = path.join(stateDir, "plugins-away");
    fs.mkdirSync(path.join(plugins, "existing"), { recursive: true });
    fs.writeFileSync(path.join(plugins, "existing", "roubo-plugin.yaml"), "id: existing\n");
    const seen: InputChange[] = [];
    const handler = vi.fn(async (change: InputChange): Promise<HandlerResult> => {
      seen.push(change);
      return { outcome: "applied", action: "register" };
    });
    const w = track(
      watchInput(plugins, { surface: "plugin", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.renameSync(plugins, away);
    await quiet(SETTLE_AND_POLL);
    fs.renameSync(away, plugins);
    await waitFor(() => lines.some((l) => l.startsWith("[input-watcher] re-armed ")));

    const added = path.join(plugins, "fresh");
    const startedAt = Date.now();
    fs.mkdirSync(added);
    fs.writeFileSync(path.join(added, "roubo-plugin.yaml"), "id: fresh\n");
    await waitFor(() => seen.some((c) => c.path === added));
    expect(Date.now() - startedAt).toBeLessThan(2_000);

    const rearmed = lines.filter((l) => l.includes("re-armed"));
    expect(rearmed).toEqual([`[input-watcher] re-armed path=${plugins}`]);
    expect(rearmed[0]).not.toContain("outcome=");
    expect(unexpectedConsole()).toEqual([]);
    expect(seen.every((c) => c.path !== path.join(plugins, "existing"))).toBe(true);
    await waitFor(() => applyLines().some((l) => l.endsWith(" action=register")));
  });

  it("HR-TC-052 re-arms a directory renamed away and back within one default poll interval", async () => {
    const plugins = path.join(stateDir, "plugins");
    const away = path.join(stateDir, "plugins-away");
    fs.mkdirSync(path.join(plugins, "existing"), { recursive: true });
    fs.writeFileSync(path.join(plugins, "existing", "roubo-plugin.yaml"), "id: existing\n");
    const seen: InputChange[] = [];
    const handler = vi.fn(async (change: InputChange): Promise<HandlerResult> => {
      seen.push(change);
      return "applied";
    });
    // The interval of the lifecycle poll is on a fake clock, so the test lets
    // the default poll of one second pass and does not wait for it.
    fakeIntervals();
    try {
      // No rearmPollMs: the default one-second lifecycle poll.
      const w = track(watchInput(plugins, { surface: "plugin", settleMs: 50 }, handler));
      await w.ready;

      const passPoll = () => vi.advanceTimersByTime(DEFAULT_REARM_POLL_MS);
      await renameAwayAndBackWithinOnePoll(plugins, away);
      // The poll has not run by one millisecond before its time.
      vi.advanceTimersByTime(DEFAULT_REARM_POLL_MS - 1);
      await quiet(SETTLE);
      expect(rearmedLines()).toEqual([]);
      vi.advanceTimersByTime(1);
      await waitFor(() => rearmedLines().length > 0);

      const added = path.join(plugins, "fresh");
      fs.mkdirSync(added);
      fs.writeFileSync(path.join(added, "roubo-plugin.yaml"), "id: fresh\n");
      await waitFor(withPolls(() => seen.some((c) => c.path === added), passPoll));
      // Two more polls: a re-arm must not repeat once the watch is healthy.
      passPoll();
      await quiet(SETTLE);
      passPoll();
      await quiet(SETTLE);

      expect(lines.filter((l) => l.includes("re-armed"))).toEqual([
        `[input-watcher] re-armed path=${plugins}`,
      ]);
      expect(unexpectedConsole()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("HR-TC-052 re-arms a file watch whose parent directory is renamed away and back within one poll", async () => {
    const dir = path.join(projectDir, "conf");
    const away = path.join(projectDir, "conf-away");
    fs.mkdirSync(dir);
    const file = path.join(dir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    // The poll is on a fake clock: none runs while the directory is away, so
    // the watch re-arms only because it lost its directory, and the test does
    // not wait for the poll.
    fakeIntervals();
    try {
      const w = track(watchInput(file, { surface: "project", settleMs: 50 }, handler));
      await w.ready;

      const passPoll = () => {
        vi.advanceTimersByTime(DEFAULT_REARM_POLL_MS);
      };
      await renameAwayAndBackWithinOnePoll(dir, away);
      passPoll();
      await waitFor(() => rearmedLines().length > 0);

      fs.writeFileSync(file, "name: two\n");
      await waitFor(withPolls(() => outcomeCount("applied") === 1, passPoll));
      expect(handler).toHaveBeenCalledWith({ path: file, hash: hashContent("name: two\n") });
      expect(lines.filter((l) => l.includes("re-armed"))).toEqual([
        `[input-watcher] re-armed path=${dir}`,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("HR-TC-055 arms a file watch on a missing file and handles the file once it appears", async () => {
    const file = path.join(stateDir, "settings.json");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(
        file,
        { surface: "settings", settleMs: 50, rearmPollMs: 100, kind: "file" },
        handler,
      ),
    );
    await w.ready;

    fs.writeFileSync(file, '{"theme":"dark"}');
    await waitFor(() => outcomeCount("applied") === 1);
    await quiet(SETTLE);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ path: file, hash: hashContent('{"theme":"dark"}') });
    expect(applyLines()).toHaveLength(1);
    expect(applyLines()[0]).toMatch(LINE_RE);
    expect(applyLines()[0]).toContain(`path=${file} outcome=applied `);
  });

  it("settles ready when the watch is disposed before chokidar is ready", async () => {
    const dir = path.join(stateDir, "plugins");
    fs.mkdirSync(dir);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = watchInput(dir, { surface: "plugin", settleMs: 50, rearmPollMs: 100 }, handler);
    await w.dispose();

    let settled = false;
    void w.ready.then(() => {
      settled = true;
    });
    await waitFor(() => settled);
    expect(handler).not.toHaveBeenCalled();
  });
});

/**
 * Arm the next watch on a chokidar stand-in that delivers only the events a
 * case sends. On macOS the system can drop the event of a save, repeat it, or
 * deliver one for a write made before the watch was armed; this makes each of
 * those happen every time.
 */
function silentChokidar(
  dir: string,
  {
    close = async () => {},
    ready = Promise.resolve(),
  }: { close?: () => Promise<void>; ready?: Promise<void> } = {},
): (event: string, file: string) => void {
  const fake = Object.assign(new EventEmitter(), {
    getWatched: () => ({ [dir]: [] }),
    close,
  });
  vi.mocked(watch).mockImplementationOnce(() => {
    setImmediate(() => void ready.then(() => fake.emit("ready")));
    return fake as unknown as FSWatcher;
  });
  return (event, file) => void fake.emit("all", event, file);
}

// Its real close can block the process for seconds on macOS (#2350).
it("does not close the watch of the system when its dispose leaves it open, and then does nothing for it", async () => {
  const close = vi.fn(async () => {});
  const send = silentChokidar(stateDir, { close });
  const file = path.join(stateDir, "settings.json");
  fs.writeFileSync(file, "{}");
  const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
  const w = watchInput(file, { surface: "state", settleMs: 20, rearmPollMs: 50 }, handler);
  await w.ready;

  await w.dispose({ leaveOpen: true });

  fs.writeFileSync(file, '{"theme":"dark"}');
  send("change", file);
  await quiet({ settleMs: 20, pollMs: 50 });
  expect(close).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});

describe("watchInput with a chokidar close that never ends (#2149)", () => {
  // As chokidar 6.0.0 does on macOS after a directory below a watch with a
  // `depth` was replaced by a symlink.
  const OPTS = { surface: "plugin", settleMs: 20, rearmPollMs: 50 };

  it("ends its dispose, says so, and calls no handler after it", async () => {
    const send = silentChokidar(stateDir, { close: () => new Promise(() => {}) });
    const file = path.join(stateDir, "settings.json");
    fs.writeFileSync(file, "{}");
    const warnings = expectConsole("warn", "watch close not ended");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = watchInput(file, OPTS, handler);
    await w.ready;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let ended = false;
    const end = w.dispose().then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await end;
    vi.useRealTimers();

    expect(warnings).toHaveLength(1);
    fs.writeFileSync(file, '{"theme":"dark"}');
    send("change", file);
    await quiet({ settleMs: OPTS.settleMs, pollMs: OPTS.rearmPollMs });
    expect(handler).not.toHaveBeenCalled();
  });

  // The limit of one second is real here: the second watcher is a real one, and
  // its events do not come on a fake clock.
  it("arms again after its directory was replaced", async () => {
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    silentChokidar(plugins, { close: () => new Promise(() => {}) });
    expectConsole("warn", "watch close not ended");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(plugins, OPTS, handler));
    await w.ready;

    fs.renameSync(plugins, path.join(stateDir, "away"));
    fs.mkdirSync(plugins);
    await waitFor(() => rearmedLines().length === 1);
    fs.mkdirSync(path.join(plugins, "p1"));

    await waitFor(() => handler.mock.calls.length === 1);
  });
});

describe("watchInput when the system drops, repeats or delays events", () => {
  // As a gate that names this one file, with no wait.
  const ungatedHash = (unit: string) => hashInputFiles(unit, ["entry.js"]);
  const OPTS = { surface: "project-config", settleMs: 20, rearmPollMs: 50 };
  const QUIET = { settleMs: OPTS.settleMs, pollMs: OPTS.rearmPollMs };

  it.each([
    { input: "a file", options: {} },
    { input: "a file with a loaded hash", options: { loadedHash: () => hashContent("one") } },
    { input: "a directory", options: { settled: async () => ["entry.js"], ungatedHash } },
  ])(
    "takes the event of a write from before the arm as no change of $input, and applies a save during the arm once (#2128)",
    async ({ options }) => {
      const inputs = path.join(stateDir, "inputs");
      const early = path.join(inputs, "early");
      const saved = path.join(inputs, "saved");
      fs.mkdirSync(inputs);
      const fileOf = (unit: string) => ("settled" in options ? path.join(unit, "entry.js") : unit);
      for (const unit of [early, saved]) {
        if ("settled" in options) fs.mkdirSync(unit);
        fs.writeFileSync(fileOf(unit), "one");
      }
      let armed = () => {};
      const send = silentChokidar(inputs, { ready: new Promise((resolve) => (armed = resolve)) });
      const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
      const w = track(watchInput(inputs, { ...OPTS, ...options }, handler));

      fs.writeFileSync(fileOf(saved), "two");
      send("change", fileOf(early));
      send("change", fileOf(saved));
      await waitFor(() => outcomeCount("applied") === 1);
      armed();
      await w.ready;
      await quiet(QUIET);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ path: saved }));
      expect(outcomeCount("applied")).toBe(1);
    },
  );

  it("applies a save that lands while the run of an event from before the arm waits for the input to settle (#2128)", async () => {
    const inputs = path.join(stateDir, "inputs");
    const unit = path.join(inputs, "p1");
    const entry = path.join(unit, "entry.js");
    fs.mkdirSync(unit, { recursive: true });
    fs.writeFileSync(entry, "one");
    let settled = () => {};
    const gate = vi.fn(async () => {
      await new Promise<void>((resolve) => (settled = resolve));
      return ["entry.js"];
    });
    let armed = () => {};
    const send = silentChokidar(inputs, { ready: new Promise((resolve) => (armed = resolve)) });
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(inputs, { ...OPTS, settled: gate, ungatedHash }, handler));
    send("change", entry);
    await waitFor(() => gate.mock.calls.length === 1);

    fs.writeFileSync(entry, "two");
    settled();

    await waitFor(() => outcomeCount("applied") === 1);
    expect(handler).toHaveBeenCalledTimes(1);
    gate.mockResolvedValue(["entry.js"]);
    armed();
    await w.ready;
  });

  it.each<{
    what: string;
    calls: number;
    linkedEntry?: true;
    change: (unit: string, target: string) => void;
  }>([
    {
      what: "a save of a file that the hash covers",
      calls: 1,
      change: (unit) => fs.writeFileSync(path.join(unit, "entry.js"), "two"),
    },
    {
      what: "a save of a file that the hash does not cover",
      calls: 0,
      change: (unit) => fs.writeFileSync(path.join(unit, "cache.json"), "two"),
    },
    {
      what: "a save of the file that the covered one links to",
      calls: 1,
      linkedEntry: true,
      change: (unit) => fs.writeFileSync(path.join(unit, "built.js"), "two"),
    },
    {
      what: "a link of the input to another directory",
      calls: 1,
      change: (unit, target) => {
        fs.renameSync(unit, `${target}-old`);
        fs.symlinkSync(target, unit);
      },
    },
    {
      what: "a removal of the input",
      calls: 1,
      change: (unit) => fs.rmSync(unit, { recursive: true }),
    },
  ])(
    "calls the handler $calls times for $what while the initial scan waits for the input to settle",
    async ({ change, calls, linkedEntry }) => {
      const inputs = path.join(stateDir, "inputs");
      const unit = path.join(inputs, "p1");
      const target = path.join(stateDir, "other");
      for (const at of [unit, target]) fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(target, "entry.js"), "two");
      if (linkedEntry) {
        fs.writeFileSync(path.join(unit, "built.js"), "one");
        fs.symlinkSync("built.js", path.join(unit, "entry.js"));
      } else {
        fs.writeFileSync(path.join(unit, "entry.js"), "one");
      }
      silentChokidar(inputs);
      const gate = vi.fn(async () => ["entry.js"]);
      gate.mockImplementationOnce(async () => {
        change(unit, target);
        return ["entry.js"];
      });
      const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
      const w = track(watchInput(inputs, { ...OPTS, settled: gate, ungatedHash }, handler));

      await w.ready;
      await quiet(QUIET);

      expect(handler).toHaveBeenCalledTimes(calls);
    },
  );

  it.each(["hold", "settled"] as const)(
    "takes an app write that ends during the %s of the first run as applied",
    async (wait) => {
      const inputs = path.join(stateDir, "inputs");
      const unit = path.join(inputs, "p1");
      const entry = path.join(unit, "entry.js");
      fs.mkdirSync(unit, { recursive: true });
      fs.writeFileSync(entry, "one");
      silentChokidar(inputs);
      const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
      const appWrite = () => {
        fs.writeFileSync(entry, "two");
        w.markApplied(unit, ungatedHash(unit));
      };
      const w = track(
        watchInput(
          inputs,
          {
            ...OPTS,
            ungatedHash,
            hold: vi
              .fn(async () => {})
              .mockImplementationOnce(async () => {
                if (wait === "hold") appWrite();
              }),
            settled: vi
              .fn(async () => ["entry.js"])
              .mockImplementationOnce(async () => {
                if (wait === "settled") appWrite();
                return ["entry.js"];
              }),
          },
          handler,
        ),
      );

      await w.ready;
      await quiet(QUIET);

      expect(handler).not.toHaveBeenCalled();
    },
  );

  it("applies an input that is made and one that is removed while the watch arms", async () => {
    const inputs = path.join(stateDir, "inputs");
    const removed = path.join(inputs, "removed");
    fs.mkdirSync(inputs);
    fs.writeFileSync(removed, "one");
    silentChokidar(inputs);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(inputs, OPTS, handler));

    fs.writeFileSync(path.join(inputs, "added"), "one");
    fs.rmSync(removed);
    await w.ready;

    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledWith({ path: removed, hash: null });
  });

  it("applies a save, a delete and a new file whose events never arrive, once each", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    silentChokidar(projectDir);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(file, OPTS, handler));
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("applied") === 1);
    expect(handler).toHaveBeenLastCalledWith({ path: file, hash: hashContent("name: two\n") });
    fs.unlinkSync(file);
    await waitFor(() => outcomeCount("applied") === 2);
    expect(handler).toHaveBeenLastCalledWith({ path: file, hash: null });
    fs.writeFileSync(file, "name: three\n");
    await waitFor(() => outcomeCount("applied") === 3);
    await quiet(QUIET);

    expect(handler).toHaveBeenCalledTimes(3);
    expect(applyLines()).toHaveLength(3);
  });

  it("takes an app write whose event never arrives as a self-write", async () => {
    const file = path.join(stateDir, "settings.json");
    fs.writeFileSync(file, "{}");
    silentChokidar(stateDir);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(file, OPTS, handler));
    await w.ready;

    atomicWrite(file, '{"theme":"dark"}');
    await waitFor(() => outcomeCount("self-write") === 1);
    await quiet(QUIET);

    expect(handler).not.toHaveBeenCalled();
    expect(applyLines()).toHaveLength(1);
  });

  it("sees a directory added, changed in a listed nested file and removed with no event, and no change of an ignored entry", async () => {
    const plugins = path.join(stateDir, "plugins");
    const p1 = path.join(plugins, "p1");
    const entry = path.join(p1, "dist", "index.js");
    fs.mkdirSync(plugins);
    silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async () => ["roubo-plugin.yaml", path.join("dist", "index.js")]);
    const ignored = (p: string) => path.basename(p) === "logs";
    const w = track(watchInput(plugins, { ...OPTS, surface: "plugin", settled, ignored }, handler));
    await w.ready;

    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "one");
    fs.writeFileSync(path.join(p1, "roubo-plugin.yaml"), "id: p1\n");
    await waitFor(() => outcomeCount("applied") >= 1);
    await quiet(QUIET);
    const afterAdd = handler.mock.calls.length;

    fs.writeFileSync(entry, "two");
    await waitFor(() => handler.mock.calls.length === afterAdd + 1);
    await quiet(QUIET);
    const looks = settled.mock.calls.length;
    fs.mkdirSync(path.join(p1, "logs"));
    fs.writeFileSync(path.join(p1, "logs", "out.log"), "line");
    await quiet(QUIET);
    expect(settled).toHaveBeenCalledTimes(looks);

    fs.rmSync(p1, { recursive: true });
    await waitFor(() => handler.mock.calls.length === afterAdd + 2);
    expect(handler).toHaveBeenLastCalledWith({ path: p1, hash: null });
  });

  it("logs nothing for an event of a write made before the watch was armed", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const send = silentChokidar(projectDir);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(file, OPTS, handler));
    await w.ready;

    send("change", file);
    await quiet(QUIET);

    expect(handler).not.toHaveBeenCalled();
    expect(applyLines()).toEqual([]);
  });

  it("HR-NFR-003 runs a rejected save once when its event arrives twice, and again when it is saved again", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const send = silentChokidar(projectDir);
    const handler = vi.fn(async (): Promise<HandlerResult> => "rejected");
    const w = track(watchInput(file, OPTS, handler));
    await w.ready;

    fs.writeFileSync(file, "name: bad\n");
    send("change", file);
    await waitFor(() => outcomeCount("rejected") === 1);
    send("change", file);
    await quiet(QUIET);
    expect(handler).toHaveBeenCalledTimes(1);

    fs.writeFileSync(file, "name: bad\n");
    send("change", file);
    await waitFor(() => outcomeCount("rejected") === 2);
    expect(applyLines()).toHaveLength(2);
  });

  it("HR-NFR-003 refuses a symlink outside every root once, however many events it gets", async () => {
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    const send = silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(plugins, { ...OPTS, surface: "plugin" }, handler));
    await w.ready;

    const link = path.join(plugins, "linked");
    fs.symlinkSync(outsideDir, link);
    await waitFor(() => outcomeCount("refused") === 1);
    send("add", link);
    await quiet(QUIET);

    expect(handler).not.toHaveBeenCalled();
    expect(applyLines()).toHaveLength(1);
  });

  it("runs a rejected directory again when a file outside its settled list is saved, and not for a repeated event", async () => {
    const plugins = path.join(stateDir, "plugins");
    const p1 = path.join(plugins, "p1");
    const readme = path.join(p1, "docs", "README.md");
    fs.mkdirSync(plugins);
    const send = silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "rejected");
    const settled = vi.fn(async () => ["roubo-plugin.yaml"]);
    const w = track(watchInput(plugins, { ...OPTS, surface: "plugin", settled }, handler));
    await w.ready;

    fs.mkdirSync(path.dirname(readme), { recursive: true });
    fs.writeFileSync(readme, "one");
    fs.writeFileSync(path.join(p1, "roubo-plugin.yaml"), "id: p1\n");
    send("addDir", p1);
    await waitFor(() => outcomeCount("rejected") === 1);
    send("change", readme);
    await quiet(QUIET);
    expect(handler).toHaveBeenCalledTimes(1);

    fs.writeFileSync(readme, "two");
    send("change", readme);
    await waitFor(() => outcomeCount("rejected") === 2);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("finds that an incomplete directory was completed by a nested file with no event", async () => {
    const plugins = path.join(stateDir, "plugins");
    const entry = path.join(plugins, "p1", "dist", "index.js");
    fs.mkdirSync(plugins);
    silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async () => fs.existsSync(entry) && [path.join("dist", "index.js")]);
    const w = track(watchInput(plugins, { ...OPTS, surface: "plugin", settled }, handler));
    await w.ready;

    fs.mkdirSync(path.dirname(entry), { recursive: true });
    await waitFor(() => outcomeCount("rejected") === 1);
    fs.writeFileSync(entry, "one");
    await waitFor(() => outcomeCount("applied") === 1);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("finds a file that completes a directory after the completeness gate looked", async () => {
    const plugins = path.join(stateDir, "plugins");
    const entry = path.join(plugins, "p1", "index.js");
    fs.mkdirSync(plugins);
    silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async () => {
      if (fs.existsSync(entry)) return ["index.js"];
      fs.writeFileSync(entry, "one");
      return false;
    });
    const w = track(watchInput(plugins, { ...OPTS, surface: "plugin", settled }, handler));
    await w.ready;

    fs.mkdirSync(path.dirname(entry));
    await waitFor(() => outcomeCount("applied") === 1);

    expect(outcomeCount("rejected")).toBe(1);
  });

  it("HR-NFR-001 lists nothing of an input whose watched directory became a symlink out of every root", async () => {
    const plugins = path.join(stateDir, "plugins");
    const p1 = path.join(plugins, "p1");
    fs.mkdirSync(p1, { recursive: true });
    fs.mkdirSync(path.join(outsideDir, "p1"));
    const send = silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(plugins, { ...OPTS, surface: "plugin", rearmPollMs: 60_000 }, handler),
    );
    await w.ready;

    send("change", p1);
    fs.renameSync(plugins, path.join(stateDir, "plugins-away"));
    fs.symlinkSync(outsideDir, plugins);
    const readdir = vi.spyOn(fs, "readdirSync");
    await waitFor(() => outcomeCount("refused") === 1);

    expect(readdir).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("HR-NFR-001 lists nothing of a watched directory that became a symlink out of every root before its watch was ready", async () => {
    const watched = path.join(projectDir, ".roubo");
    fs.mkdirSync(watched);
    fs.mkdirSync(path.join(outsideDir, "p1"));
    silentChokidar(watched);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(watchInput(watched, { ...OPTS, rearmPollMs: 60_000 }, handler));
    fs.renameSync(watched, path.join(projectDir, "roubo-away"));
    fs.symlinkSync(outsideDir, watched);
    const readdir = vi.spyOn(fs, "readdirSync");
    await w.ready;

    expect(readdir).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("rejects an incomplete directory once while nothing in it changes", async () => {
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    silentChokidar(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async (): Promise<boolean> => false);
    const w = track(watchInput(plugins, { ...OPTS, surface: "plugin", settled }, handler));
    await w.ready;

    fs.mkdirSync(path.join(plugins, "p1"));
    await waitFor(() => outcomeCount("rejected") === 1);
    await quiet(QUIET);

    expect(handler).not.toHaveBeenCalled();
    expect(applyLines()).toHaveLength(1);
  });
});

describe("watchInput logging", () => {
  it("HR-TC-055 writes exactly one key=value line per outcome and no other line naming the paths", async () => {
    const dir = path.join(projectDir, "inputs");
    fs.mkdirSync(dir);
    const names = ["applied.json", "rejected.json", "refused.json", "self.json"];
    for (const name of names) fs.writeFileSync(path.join(dir, name), "{}");
    const plan: Record<string, () => HandlerResult> = {
      "applied.json": () => "applied",
      "rejected.json": () => {
        throw new Error("bad input");
      },
      "refused.json": () => "refused",
    };
    const handler = vi.fn(async (change: InputChange) => plan[path.basename(change.path)]());
    const w = track(
      watchInput(
        dir,
        { surface: "settings", settleMs: 50, rearmPollMs: 100, allow: names },
        handler,
      ),
    );
    await w.ready;

    fs.writeFileSync(path.join(dir, "applied.json"), '{"a":1}');
    await waitFor(() => outcomeCount("applied") === 1);
    fs.writeFileSync(path.join(dir, "applied.json"), '{"a":1}');
    await waitFor(() => outcomeCount("deduped") === 1);
    fs.writeFileSync(path.join(dir, "rejected.json"), '{"b":');
    await waitFor(() => outcomeCount("rejected") === 1);
    fs.writeFileSync(path.join(dir, "refused.json"), '{"c":1}');
    await waitFor(() => outcomeCount("refused") === 1);
    atomicWrite(path.join(dir, "self.json"), '{"d":1}');
    await waitFor(() => outcomeCount("self-write") === 1);
    await quiet(SETTLE_AND_POLL);

    const outcomeLines = applyLines();
    expect(outcomeLines).toHaveLength(5);
    for (const line of outcomeLines) {
      expect(line).toMatch(LINE_RE);
      expect(line.trim().startsWith("{")).toBe(false);
    }
    const mentions = lines.filter((l) => l.includes(dir));
    expect(mentions).toEqual(outcomeLines);
  });

  it("HR-TC-055 still writes exactly one outcome line when disposed while the handler is awaited", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    let release: (value: HandlerResult) => void = () => {};
    const handler = vi.fn(
      () =>
        new Promise<HandlerResult>((resolve) => {
          release = resolve;
        }),
    );
    const w = track(
      watchInput(file, { surface: "project", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => handler.mock.calls.length === 1);
    await w.dispose();
    release("applied");
    await waitFor(() => applyLines().length === 1);
    await quiet(SETTLE);

    expect(applyLines()).toHaveLength(1);
    expect(applyLines()[0]).toMatch(LINE_RE);
    expect(applyLines()[0]).toContain(
      `path=${file} outcome=applied hash8=${hashContent("name: two\n").slice(0, 8)} `,
    );
  });

  it("HR-TC-055 keeps the caller's depth for a directory watch with allow", async () => {
    const plugins = path.join(stateDir, "plugins");
    const manifest = path.join(plugins, "p1", "roubo-plugin.yaml");
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, "id: p1\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(
        stateDir,
        { surface: "plugin", settleMs: 50, rearmPollMs: 100, allow: ["plugins"], depth: 3 },
        handler,
      ),
    );
    await w.ready;

    fs.writeFileSync(manifest, "id: p1\nversion: 2\n");
    await waitFor(() => outcomeCount("applied") === 1);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ path: plugins }));
    expect(applyLines()[0]).toMatch(LINE_RE);
  });

  it("HR-TC-055 adds action=<action> on the plugin surface", () => {
    expect(
      formatApplyLogLine({
        surface: "plugin",
        path: "/p/x",
        outcome: "applied",
        hash8: "0123abcd",
        durationMs: 12,
        action: "register",
      }),
    ).toBe(
      "[input-watcher] surface=plugin path=/p/x outcome=applied hash8=0123abcd durationMs=12 action=register",
    );
  });

  it("mirrors no apply line into the e2e tap outside an e2e run", () => {
    const original = process.env.ROUBO_E2E;
    const line = {
      surface: "project-config",
      path: "/p/.roubo/roubo.yaml",
      outcome: "applied" as const,
      hash8: "0123abcd",
      durationMs: 3,
    };
    try {
      inputWatcherTest.resetE2EApplyLogTap();
      delete process.env.ROUBO_E2E;
      logApply(line);
      expect(inputWatcherTest.getE2EApplyLogTap()).toEqual([]);
    } finally {
      if (original === undefined) delete process.env.ROUBO_E2E;
      else process.env.ROUBO_E2E = original;
    }
  });

  it("HR-TC-047 never puts file content in a log line or a handler event", async () => {
    const settings = path.join(stateDir, "settings.json");
    const auth = path.join(stateDir, "auth.json");
    fs.writeFileSync(settings, "{}");
    fs.writeFileSync(auth, "{}");
    const events: InputChange[] = [];
    const handler = vi.fn(async (change: InputChange): Promise<HandlerResult> => {
      events.push(change);
      return "applied";
    });
    const w = track(
      watchInput(
        stateDir,
        {
          surface: "settings",
          settleMs: 50,
          rearmPollMs: 100,
          allow: ["settings.json", "auth.json"],
        },
        handler,
      ),
    );
    await w.ready;

    fs.writeFileSync(settings, '{"token":"SECRET-MARKER"}');
    await waitFor(() => events.some((e) => e.path === settings));
    fs.writeFileSync(auth, '{"apiKey":"SECRET-MARKER-AUTH"}');
    await waitFor(() => events.some((e) => e.path === auth));
    await quiet(SETTLE);

    expect(lines.some((l) => l.includes("SECRET-MARKER"))).toBe(false);
    expect(events.some((e) => JSON.stringify(e).includes("SECRET-MARKER"))).toBe(false);
    for (const e of events) expect(Object.keys(e).sort()).toEqual(["hash", "path"]);
    const authLine = applyLines().find((l) => l.includes(`path=${auth} `));
    expect(authLine).toMatch(LINE_RE);
    expect(
      authLine
        ?.split(" ")
        .slice(1)
        .map((kv) => kv.split("=")[0]),
    ).toEqual(["surface", "path", "outcome", "hash8", "durationMs"]);
  });
});

describe("watchInput input-changed events", () => {
  const streamed = useStreamedFrames();

  const inputEvents = () => inputEventsOf(streamed);

  it("HR-TC-040 an applied roubo.yaml under two benches sends one event with surface, outcome, projectId, benchIds and summary", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => ({
      outcome: "applied",
      event: { projectId: "proj", benchIds: [3, 7], summary: "Project config applied" },
    }));
    const w = track(
      watchInput(file, { surface: "project-config", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("applied") === 1);
    await quiet(SETTLE);

    const events = inputEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "input-changed",
      surface: "project-config",
      outcome: "applied",
      projectId: "proj",
      benchIds: [3, 7],
      summary: "Project config applied",
    });
    expect(JSON.stringify(events[0])).not.toContain("name: two");
  });

  it("HR-TC-040 an invalid roubo.yaml sends one rejected event with error.path and error.first", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => ({
      outcome: "rejected",
      event: {
        projectId: "proj",
        error: { path: "roubo.yaml", first: "benches.max: expected a number" },
      },
    }));
    const w = track(
      watchInput(file, { surface: "project-config", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "benches: {max: many}\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    await quiet(SETTLE);

    const events = inputEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "input-changed",
      surface: "project-config",
      outcome: "rejected",
      projectId: "proj",
      error: { path: "roubo.yaml", first: "benches.max: expected a number" },
    });
    expect(events[0].summary).toMatch(/^Project /);
  });

  it("HR-TC-040 a deduped run and a self-write run send no event", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(file, { surface: "project-config", settleMs: 50, rearmPollMs: 100 }, handler),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("applied") === 1);
    expect(inputEvents()).toHaveLength(1);
    expect(inputEvents()[0].summary).toBe("Project change applied");

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("deduped") === 1);
    atomicWrite(file, "name: three\n");
    await waitFor(() => outcomeCount("self-write") === 1);
    await quiet(SETTLE);

    expect(inputEvents()).toHaveLength(1);
  });

  it("sends no event for a surface outside the six known surfaces", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const w = track(
      watchInput(
        file,
        { surface: "project", settleMs: 50, rearmPollMs: 100 },
        async () => "applied" as const,
      ),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("applied") === 1);
    await quiet(SETTLE);

    expect(inputEvents()).toHaveLength(0);
  });

  it("HR-TC-040 a throwing handler sends a rejected event with the watch's projectId, error.path and error.first", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => {
      throw new Error("bad yaml near SECRET-MARKER");
    });
    const w = track(
      watchInput(
        file,
        {
          surface: "project-config",
          settleMs: 50,
          rearmPollMs: 100,
          target: { projectId: "proj" },
        },
        handler,
      ),
    );
    await w.ready;

    fs.writeFileSync(file, "benches: [SECRET-MARKER\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    await quiet(SETTLE);

    const events = inputEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "input-changed",
      surface: "project-config",
      outcome: "rejected",
      projectId: "proj",
      summary: "Project change rejected",
      error: { path: "roubo.yaml", first: DEFAULT_OUTCOME_REASONS.threw },
    });
    expect(JSON.stringify(events[0])).not.toContain("SECRET-MARKER");
  });

  it("HR-TC-040 a symlink refused outside every root sends a refused event with the watch's pluginId, error.path and error.first", async () => {
    fs.writeFileSync(path.join(outsideDir, "roubo-plugin.yaml"), "id: outside\n");
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const w = track(
      watchInput(
        plugins,
        { surface: "plugin", settleMs: 50, rearmPollMs: 100, target: { pluginId: "linked" } },
        handler,
      ),
    );
    await w.ready;

    fs.symlinkSync(outsideDir, path.join(plugins, "linked"));
    await waitFor(() => outcomeCount("refused") === 1);
    await quiet(SETTLE);

    expect(handler).not.toHaveBeenCalled();
    const events = inputEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "input-changed",
      surface: "plugin",
      outcome: "refused",
      pluginId: "linked",
      summary: "Plugin change refused",
      error: {
        path: path.join("plugins", "linked"),
        first: DEFAULT_OUTCOME_REASONS.outside,
      },
    });
  });

  it("HR-TC-040 an incomplete directory sends a rejected event with the watch's pluginId, error.path and error.first", async () => {
    const plugins = path.join(stateDir, "plugins");
    fs.mkdirSync(plugins);
    const handler = vi.fn(async (): Promise<HandlerResult> => "applied");
    const settled = vi.fn(async (): Promise<boolean> => false);
    const w = track(
      watchInput(
        plugins,
        { surface: "plugin", settleMs: 50, rearmPollMs: 100, settled, target: { pluginId: "p1" } },
        handler,
      ),
    );
    await w.ready;

    fs.mkdirSync(path.join(plugins, "p1"));
    fs.writeFileSync(path.join(plugins, "p1", "partial.txt"), "x");
    await waitFor(() => outcomeCount("rejected") >= 1);
    await quiet(SETTLE);

    expect(handler).not.toHaveBeenCalled();
    const events = inputEvents();
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0]).toMatchObject({
      outcome: "rejected",
      pluginId: "p1",
      error: { path: path.join("plugins", "p1"), first: DEFAULT_OUTCOME_REASONS.incomplete },
    });
  });

  it("HR-TC-040 a handler's own ids and error win over the watch's target and the default error", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const handler = vi.fn(async (): Promise<HandlerResult> => ({
      outcome: "rejected",
      event: {
        projectId: "other",
        error: { path: "roubo.yaml", first: "benches.max: expected a number" },
      },
    }));
    const w = track(
      watchInput(
        file,
        {
          surface: "project-config",
          settleMs: 50,
          rearmPollMs: 100,
          target: { projectId: "proj" },
        },
        handler,
      ),
    );
    await w.ready;

    fs.writeFileSync(file, "benches: {max: many}\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    await quiet(SETTLE);

    expect(inputEvents()).toHaveLength(1);
    expect(inputEvents()[0]).toMatchObject({
      projectId: "other",
      error: { path: "roubo.yaml", first: "benches.max: expected a number" },
    });
  });

  it("HR-TC-040 a handler's rejection with no error still sends error.path and error.first", async () => {
    const file = path.join(projectDir, "roubo.yaml");
    fs.writeFileSync(file, "name: one\n");
    const w = track(
      watchInput(
        file,
        {
          surface: "project-config",
          settleMs: 50,
          rearmPollMs: 100,
          target: { projectId: "proj" },
        },
        async () => "rejected" as const,
      ),
    );
    await w.ready;

    fs.writeFileSync(file, "name: two\n");
    await waitFor(() => outcomeCount("rejected") === 1);
    await quiet(SETTLE);

    expect(inputEvents()).toHaveLength(1);
    expect(inputEvents()[0]).toMatchObject({
      projectId: "proj",
      error: { path: "roubo.yaml", first: DEFAULT_OUTCOME_REASONS.rejected },
    });
  });
});
