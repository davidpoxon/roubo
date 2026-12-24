// The record service of a v3 delivery (DCB-FR-003, DCB-FR-010, DCB-NFR-006;
// DCB-TC-010, DCB-TC-011, DCB-TC-012): the read of the record file by its
// reader, the last good view of a half-written record, and the watch that
// tells the clients of a change of the file.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

vi.mock("../sse.js", () => ({
  broadcastDeliveryFrame: vi.fn(),
  getClientCount: vi.fn(() => 1),
}));

vi.mock("../terminal.js", () => ({
  getSession: vi.fn(),
}));

import { broadcastDeliveryFrame, getClientCount } from "../sse.js";
import {
  POLL_INTERVAL_MS,
  READ_ERROR_GRACE_MS,
  WATCH_IDLE_MS,
  _resetRecordServiceForTest,
  committedV3SpecDelivery,
  forgetBenchDeliveryRecord,
  isLiveV3DeliveryHost,
  peekBenchV3DeliveryId,
  pollWatchedBenches,
  readBenchDeliveryView,
  recordServiceCounters,
} from "./record-service.js";
import { at } from "../../../shared/test/items.js";
import { deliveryV3Record as v3Record } from "../../../shared/test/delivery.js";
import { fakeIntervals } from "../../test/waits.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_RECORD = path.resolve(here, "../../../shared/__fixtures__/delivery-record.json");

/** A record of `units` units in `stacks` stacks, each layer open, as a dense delivery. */
export function denseRecord(units: number, stacks: number): DeliveryV3Record {
  const base = v3Record();
  const template = at(at(base.stacks, 0).layers, 0);
  const unitTemplate = at(base.units, 0);
  const ids = Array.from({ length: units }, (_, i) => `WU-${String(i + 1).padStart(3, "0")}`);
  return {
    ...base,
    stacks: Array.from({ length: stacks }, (_, s) => ({
      id: `s${s + 1}`,
      repo: "roubo",
      status: "open" as const,
      layers: ids
        .filter((_, i) => i % stacks === s)
        .map((unit, i, layers) => ({
          ...template,
          unit,
          base: i === 0 ? null : at(layers, i - 1),
          state: "open" as const,
        })),
    })),
    units: ids.map((id) => ({ ...unitTemplate, id, status: "started" as const })),
    open: { count: units, cap: 0, units: ids, ready_units: [] },
  };
}

let tmp: string;
let bench: Pick<
  Bench,
  "projectId" | "id" | "workspacePath" | "focusedSpecPath" | "deliverySessionId"
>;
let recordFile: string;

function write(text: string): void {
  fs.writeFileSync(recordFile, text);
}

function writeRecord(record: unknown): void {
  write(`${JSON.stringify(record, null, 2)}\n`);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-record-"));
  const folder = path.join(tmp, ".specifications", "demo-spec");
  fs.mkdirSync(folder, { recursive: true });
  recordFile = path.join(folder, "delivery-observation.json");
  bench = {
    projectId: "demo",
    id: 1,
    workspacePath: tmp,
    focusedSpecPath: folder,
    deliverySessionId: undefined,
  };
  _resetRecordServiceForTest();
  vi.mocked(broadcastDeliveryFrame).mockReset();
  vi.mocked(getClientCount).mockReturnValue(1);
});

afterEach(() => {
  _resetRecordServiceForTest();
  vi.useRealTimers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Lets one interval of the watch pass, and gives the time that its poll took.
function passOneInterval(): number {
  const started = performance.now();
  vi.advanceTimersByTime(POLL_INTERVAL_MS);
  return performance.now() - started;
}

describe("the reader of the record file", () => {
  it("gives none with no record file, old for the old contract and unknown for major 4", () => {
    expect(readBenchDeliveryView(bench)).toEqual({ contract: "none" });
    write(fs.readFileSync(OLD_RECORD, "utf8"));
    expect(readBenchDeliveryView(bench)).toEqual({ contract: "old" });
    writeRecord({ ...v3Record(), contract: "4.0.0" });
    expect(readBenchDeliveryView(bench)).toEqual({
      contract: "unknown",
      found: "4.0.0",
      supported: [1, 3],
    });
  });

  it("gives invalid for a first read that cannot be read, with no last good record", () => {
    write("{ not json");
    const view = readBenchDeliveryView(bench);
    expect(view.contract).toBe("invalid");
    writeRecord({ ...v3Record(), phase: "sleeping" });
    const invalid = readBenchDeliveryView(bench);
    expect(invalid.contract === "invalid" && invalid.error.error).toMatch(/contract 3\.0\.0/);
  });

  it("gives invalid for an unsafe spec folder", () => {
    const view = readBenchDeliveryView({ ...bench, focusedSpecPath: "/x/.." });
    expect(view.contract).toBe("invalid");
    expect(view.contract === "invalid" && view.error.error).toMatch(/unsafe/);
  });

  it("gives invalid, with no record, for a record file that links out of the spec folder", () => {
    const outside = path.join(tmp, "outside.json");
    fs.writeFileSync(outside, `${JSON.stringify(v3Record(), null, 2)}\n`);
    fs.symlinkSync(outside, recordFile);
    const view = readBenchDeliveryView(bench);
    expect(view.contract).toBe("invalid");
    expect(view.contract === "invalid" && view.error.error).toMatch(/unsafe/);
  });

  it("gives invalid at once, with no grace, when the path turns unsafe after a good read", () => {
    const t0 = 500_000;
    writeRecord(v3Record());
    expect(readBenchDeliveryView(bench, t0).contract).toBe("v3");
    const view = readBenchDeliveryView({ ...bench, focusedSpecPath: "/x/.." }, t0 + 1_000);
    expect(view.contract).toBe("invalid");
    // The safe path again finds no last good record to keep.
    write("{");
    expect(readBenchDeliveryView(bench, t0 + 2_000).contract).toBe("invalid");
  });

  it("gives invalid at once, with no grace, when the record file turns into a link out of the spec folder", () => {
    const t0 = 550_000;
    writeRecord(v3Record());
    expect(readBenchDeliveryView(bench, t0).contract).toBe("v3");
    const outside = path.join(tmp, "outside.json");
    fs.writeFileSync(outside, `${JSON.stringify({ ...v3Record(), seq: 99 }, null, 2)}\n`);
    fs.rmSync(recordFile);
    fs.symlinkSync(outside, recordFile);
    const view = readBenchDeliveryView(bench, t0 + 1_000);
    expect(view.contract).toBe("invalid");
    expect(view.contract === "invalid" && view.error.error).toMatch(/unsafe/);
  });

  it("keeps the old view while a record of the old contract is half written", () => {
    const t0 = 600_000;
    write(fs.readFileSync(OLD_RECORD, "utf8"));
    expect(readBenchDeliveryView(bench, t0)).toEqual({ contract: "old" });
    write("{");
    expect(readBenchDeliveryView(bench, t0 + 1_000)).toEqual({ contract: "old" });
    expect(readBenchDeliveryView(bench, t0 + 1_000 + READ_ERROR_GRACE_MS).contract).toBe("invalid");
  });

  it("reads the file only when its stat changed", () => {
    writeRecord(v3Record());
    readBenchDeliveryView(bench);
    const before = recordServiceCounters();
    readBenchDeliveryView(bench);
    pollWatchedBenches();
    const after = recordServiceCounters();
    expect(after.reads).toBe(before.reads);
    expect(after.stats).toBe(before.stats + 2);
    writeRecord({ ...v3Record(), seq: 43 });
    readBenchDeliveryView(bench);
    expect(recordServiceCounters().reads).toBe(after.reads + 1);
  });
});

describe("DCB-TC-011: the last good view of a half-written record", () => {
  it("dcb_tc_011 keeps the last good view, reads the file again on the next poll, and shows the read error after 10 seconds", () => {
    const t0 = 1_000_000;
    writeRecord(v3Record());
    const good = readBenchDeliveryView(bench, t0);
    expect(good.contract === "v3" && good.record.seq).toBe(42);

    // The first half of a record.
    const next = { ...v3Record(), seq: 43 };
    const text = `${JSON.stringify(next, null, 2)}\n`;
    write(text.slice(0, Math.floor(text.length / 2)));
    const half = readBenchDeliveryView(bench, t0 + 1_000);
    expect(half.contract === "v3" && half.record.seq).toBe(42);

    // The next poll reads the file again, though its stat did not change.
    const reads = recordServiceCounters().reads;
    pollWatchedBenches(t0 + 2_000);
    expect(recordServiceCounters().reads).toBe(reads + 1);

    // The full record, written after 3 seconds.
    write(text);
    const full = readBenchDeliveryView(bench, t0 + 4_000);
    expect(full.contract).toBe("v3");
    expect(full.contract === "v3" && full.record.seq).toBe(43);

    // A broken record, left for 11 seconds.
    write('{"contract": "3.0.0", "seq": ');
    expect(readBenchDeliveryView(bench, t0 + 5_000).contract).toBe("v3");
    expect(readBenchDeliveryView(bench, t0 + 5_000 + READ_ERROR_GRACE_MS - 1).contract).toBe("v3");
    const error = readBenchDeliveryView(bench, t0 + 5_000 + 11_000);
    expect(error.contract).toBe("invalid");
    expect(error.contract === "invalid" && error.error.error).toMatch(/not valid JSON/);
  });

  it("dcb_tc_011 the poll tells the clients when the grace ends, so the tab shows the read error", () => {
    const t0 = 2_000_000;
    writeRecord(v3Record());
    readBenchDeliveryView(bench, t0);
    write("{");
    pollWatchedBenches(t0 + 1_000);
    vi.mocked(broadcastDeliveryFrame).mockClear();
    pollWatchedBenches(t0 + 2_000);
    expect(broadcastDeliveryFrame).not.toHaveBeenCalled();
    // Keep the bench watched, as the client's interval read does.
    readBenchDeliveryView(bench, t0 + 9_000);
    pollWatchedBenches(t0 + 1_000 + READ_ERROR_GRACE_MS);
    expect(broadcastDeliveryFrame).toHaveBeenCalledWith("demo", 1, 0, "record");
  });
});

describe("DCB-TC-010: a later delivery of another contract", () => {
  it("dcb_tc_010 a record of the old contract drops the last good v3 record", () => {
    const t0 = 3_000_000;
    writeRecord(v3Record());
    readBenchDeliveryView(bench, t0);
    write(fs.readFileSync(OLD_RECORD, "utf8"));
    expect(readBenchDeliveryView(bench, t0 + 1_000)).toEqual({ contract: "old" });
    // A half-written record now keeps the old view, and no earlier v3 record.
    write("{");
    expect(readBenchDeliveryView(bench, t0 + 2_000)).toEqual({ contract: "old" });
  });
});

describe("the watch", () => {
  it("sends the record frame on a change of the file, with the record's seq", () => {
    writeRecord(v3Record());
    readBenchDeliveryView(bench);
    pollWatchedBenches();
    expect(broadcastDeliveryFrame).not.toHaveBeenCalled();
    writeRecord({ ...v3Record(), seq: 44 });
    pollWatchedBenches();
    expect(broadcastDeliveryFrame).toHaveBeenCalledWith("demo", 1, 44, "record");
  });

  it("sends the record frame when a read of the view finds a change before the poll", () => {
    writeRecord(v3Record());
    readBenchDeliveryView(bench);
    writeRecord({ ...v3Record(), seq: 45 });
    // One client reads the view first; each other client hears of the change.
    expect(readBenchDeliveryView(bench).contract).toBe("v3");
    expect(broadcastDeliveryFrame).toHaveBeenCalledWith("demo", 1, 45, "record");
    vi.mocked(broadcastDeliveryFrame).mockClear();
    pollWatchedBenches();
    expect(broadcastDeliveryFrame).not.toHaveBeenCalled();
  });

  it("stops watching a bench whose view no client read within WATCH_IDLE_MS", () => {
    const t0 = 4_000_000;
    writeRecord(v3Record());
    readBenchDeliveryView(bench, t0);
    pollWatchedBenches(t0 + WATCH_IDLE_MS + 1);
    const stats = recordServiceCounters().stats;
    pollWatchedBenches(t0 + WATCH_IDLE_MS + 2);
    expect(recordServiceCounters().stats).toBe(stats);
  });

  it("peeks at the delivery id of a bench and watches nothing", () => {
    writeRecord(v3Record());
    expect(peekBenchV3DeliveryId(bench)).toBe(v3Record().delivery_id);
    // The peek tells no client and starts no watch: a poll stats no file.
    expect(broadcastDeliveryFrame).not.toHaveBeenCalled();
    const stats = recordServiceCounters().stats;
    pollWatchedBenches();
    expect(recordServiceCounters().stats).toBe(stats);
    // A watched bench answers from its record file too, so the answer is
    // never older than the file, also once no client is connected.
    readBenchDeliveryView(bench);
    vi.mocked(getClientCount).mockReturnValue(0);
    writeRecord({ ...v3Record(), delivery_id: "demo-delivery-4" });
    expect(peekBenchV3DeliveryId(bench)).toBe("demo-delivery-4");
  });

  it("peeks no delivery id for a record that is missing, old or unreadable", () => {
    expect(peekBenchV3DeliveryId(bench)).toBeUndefined();
    write(fs.readFileSync(OLD_RECORD, "utf8"));
    expect(peekBenchV3DeliveryId(bench)).toBeUndefined();
    write("{ not json");
    expect(peekBenchV3DeliveryId(bench)).toBeUndefined();
    expect(peekBenchV3DeliveryId({ ...bench, focusedSpecPath: "/etc" })).toBeUndefined();
  });

  it("forgets a bench that goes", () => {
    writeRecord(v3Record());
    readBenchDeliveryView(bench);
    forgetBenchDeliveryRecord("demo", 1);
    const stats = recordServiceCounters().stats;
    pollWatchedBenches();
    expect(recordServiceCounters().stats).toBe(stats);
  });

  it("dcb_wu_028_keeps_polling_the_other_benches_when_the_record_of_one_cannot_be_stat", () => {
    const t0 = 5_000_000;
    // Bench 2 comes first in the poll, and its record file is a link loop
    // (ELOOP), which no stat of it can follow.
    const loopRoot = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-loop-"));
    try {
      const loopFolder = path.join(loopRoot, ".specifications", "demo-spec");
      fs.mkdirSync(loopFolder, { recursive: true });
      const loopFile = path.join(loopFolder, "delivery-observation.json");
      fs.symlinkSync(loopFile, loopFile);
      const loopBench = { ...bench, id: 2, workspacePath: loopRoot, focusedSpecPath: loopFolder };
      // With no last good view, the record that cannot be read shows at once.
      expect(readBenchDeliveryView(loopBench, t0).contract).toBe("invalid");
      writeRecord(v3Record());
      readBenchDeliveryView(bench, t0);
      writeRecord({ ...v3Record(), seq: 46 });
      expect(() => pollWatchedBenches(t0 + 1_000)).not.toThrow();
      expect(broadcastDeliveryFrame).toHaveBeenCalledWith("demo", 1, 46, "record");
      const view = readBenchDeliveryView(loopBench, t0 + 1_000 + READ_ERROR_GRACE_MS);
      expect(view.contract).toBe("invalid");
      expect(view.contract === "invalid" && view.error.error).toMatch(/cannot be read/);
    } finally {
      fs.rmSync(loopRoot, { recursive: true, force: true });
    }
  });

  it("polls nothing while no client is connected to the stream", () => {
    fakeIntervals();
    vi.mocked(getClientCount).mockReturnValue(0);
    writeRecord(v3Record());
    readBenchDeliveryView(bench);
    const polls = recordServiceCounters().polls;
    passOneInterval();
    passOneInterval();
    expect(recordServiceCounters().polls).toBe(polls);
  });

  it("polls once each POLL_INTERVAL_MS while a client is connected", () => {
    fakeIntervals();
    writeRecord(v3Record());
    readBenchDeliveryView(bench);
    const polls = recordServiceCounters().polls;
    vi.advanceTimersByTime(POLL_INTERVAL_MS - 1);
    expect(recordServiceCounters().polls).toBe(polls);
    vi.advanceTimersByTime(1);
    expect(recordServiceCounters().polls).toBe(polls + 1);
    passOneInterval();
    expect(recordServiceCounters().polls).toBe(polls + 2);
  });
});

// A change waits at most one interval for the next poll. So its time to the
// view is at most POLL_INTERVAL_MS and the time of the poll that sends it.
function timeToViewOfNextPoll(): number {
  const frames = vi.mocked(broadcastDeliveryFrame).mock.calls.length;
  const pollMs = passOneInterval();
  expect(vi.mocked(broadcastDeliveryFrame).mock.calls.length).toBeGreaterThan(frames);
  return POLL_INTERVAL_MS + pollMs;
}

describe("DCB-TC-012: a record change reaches the view in at most 2 seconds", () => {
  it("dcb_tc_012 with 50 units in 10 stacks, 20 changes of one layer state each reach the view in at most 2 s", () => {
    fakeIntervals();
    let record = denseRecord(50, 10);
    writeRecord(record);
    readBenchDeliveryView(bench);
    const times: number[] = [];
    for (let run = 0; run < 20; run += 1) {
      record = structuredClone(record);
      const layer = at(at(record.stacks, run % 10).layers, 0);
      layer.state = layer.state === "open" ? "published" : "open";
      writeRecord(record);
      const elapsed = timeToViewOfNextPoll();
      const view = readBenchDeliveryView(bench);
      expect(view.contract === "v3" && at(at(view.record.stacks, run % 10).layers, 0).state).toBe(
        layer.state,
      );
      times.push(elapsed);
    }
    expect(times).toHaveLength(20);
    for (const time of times) expect(time).toBeLessThanOrEqual(2_000);
  });

  it("dcb_tc_012 a change of host.run_seen_at alone, with no event, reaches the view in at most 2 s", () => {
    fakeIntervals();
    const record = denseRecord(50, 10);
    writeRecord(record);
    readBenchDeliveryView(bench);
    writeRecord({ ...record, host: { ...record.host, run_seen_at: "2026-12-15T09:41:07Z" } });
    expect(timeToViewOfNextPoll()).toBeLessThanOrEqual(2_000);
    const view = readBenchDeliveryView(bench);
    expect(view.contract === "v3" && view.record.host.run_seen_at).toBe("2026-12-15T09:41:07Z");
  });
});

describe("the live host check (DCB-FR-055)", () => {
  it("is true only for the delivery session of the bench while its v3 record is live", () => {
    const host = { ...bench, deliverySessionId: "session-1" };
    expect(isLiveV3DeliveryHost(host, "session-1")).toBe(false);
    writeRecord(v3Record());
    expect(isLiveV3DeliveryHost(host, "session-1")).toBe(true);
    expect(isLiveV3DeliveryHost(host, "another-session")).toBe(false);
    write("{ half written");
    expect(isLiveV3DeliveryHost(host, "session-1")).toBe(false);
    expect(isLiveV3DeliveryHost({ ...host, focusedSpecPath: "/x/.." }, "session-1")).toBe(false);
  });
});

describe("the set-up summary of a committed v3 record", () => {
  function git(cwd: string, ...args: string[]): void {
    execFileSync("git", args, {
      cwd,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.test",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.test",
      },
    });
  }

  it("summarizes a committed record of contract 3, and nothing for none", async () => {
    git(tmp, "init", "-q", "-b", "main");
    git(tmp, "config", "core.hooksPath", "/dev/null");
    expect(await committedV3SpecDelivery(tmp, "HEAD", "demo-spec")).toBeUndefined();
    writeRecord(v3Record());
    git(tmp, "add", "--", recordFile);
    git(tmp, "commit", "-q", "-m", "record");
    expect(await committedV3SpecDelivery(tmp, "HEAD", "demo-spec")).toEqual({
      deliveryId: "demo-delivery-3",
      lifecycleState: "running",
      unitsDone: 4,
      units: 6,
    });
  });
});
