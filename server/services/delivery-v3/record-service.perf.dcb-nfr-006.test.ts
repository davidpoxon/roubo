/**
 * The cost of the record service with 10 Spec Benches open, each with a
 * connected client (DCB-NFR-006): the CPU time the service spends and the
 * stats and reads of the record files it makes.
 *
 * Each bench holds a record of 50 units in 10 stacks. Each client reads its
 * bench's view every DELIVERY_VIEW_REFETCH_MS (5 s), as the Delivery tab does,
 * and the watch polls each bench every second. Two minutes of time are run on
 * a simulated clock: an idle delivery, whose record does not change, and a busy
 * one, whose host writes a beat to the record every second and whose client
 * reads the view again on each frame. Only the calls into the service are
 * timed, never the writes of the stand-in kernel.
 *
 * The figures go to stdout as a perf-evidence record. Gated behind
 * RUN_PERF_HARNESS=1 (the repo's perf convention):
 * `npm run test:perf -- record-service.perf`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

vi.mock("../sse.js", () => ({
  broadcastDeliveryFrame: vi.fn(),
  getClientCount: vi.fn(() => 10),
}));
vi.mock("../terminal.js", () => ({
  getSession: vi.fn(),
}));

import { broadcastDeliveryFrame } from "../sse.js";
import {
  _resetRecordServiceForTest,
  pollWatchedBenches,
  readBenchDeliveryView,
  recordServiceCounters,
} from "./record-service.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const BENCHES = 10;
const SECONDS = 120;
const CLIENT_READ_EVERY_S = 5;

const here = path.dirname(fileURLToPath(import.meta.url));
const V3_RECORD = path.resolve(
  here,
  "../../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);

type ServiceBench = Pick<
  Bench,
  "projectId" | "id" | "workspacePath" | "focusedSpecPath" | "deliverySessionId"
>;

function denseRecord(): DeliveryV3Record {
  const base = JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record;
  const [template] = base.stacks[0]?.layers ?? [];
  const [unit] = base.units;
  if (template === undefined || unit === undefined) throw new Error("the fixture has a layer");
  const ids = Array.from({ length: 50 }, (_, i) => `WU-${String(i + 1).padStart(3, "0")}`);
  return {
    ...base,
    stacks: Array.from({ length: 10 }, (_, s) => ({
      id: `s${s + 1}`,
      repo: "roubo",
      status: "open" as const,
      layers: ids.filter((_, i) => i % 10 === s).map((id) => ({ ...template, unit: id })),
    })),
    units: ids.map((id) => ({ ...unit, id })),
  };
}

let tmp: string;
let benches: { bench: ServiceBench; file: string; record: DeliveryV3Record }[];

function cpuMs(usage: NodeJS.CpuUsage): number {
  return (usage.user + usage.system) / 1000;
}

interface Figures {
  scenario: string;
  cpuMs: number;
  cpuMsPerSecond: number;
  polls: number;
  stats: number;
  reads: number;
  viewReads: number;
  frames: number;
}

function run(scenario: string, beat: boolean): Figures {
  _resetRecordServiceForTest();
  vi.mocked(broadcastDeliveryFrame).mockClear();
  const t0 = 10_000_000;
  let cpu = 0;
  let viewReads = 0;
  const timed = (call: () => void) => {
    const start = process.cpuUsage();
    call();
    cpu += cpuMs(process.cpuUsage(start));
  };
  for (const { bench } of benches) {
    timed(() => readBenchDeliveryView(bench, t0));
    viewReads += 1;
  }
  const start = recordServiceCounters();
  for (let second = 1; second <= SECONDS; second += 1) {
    const now = t0 + second * 1_000;
    if (beat) {
      for (const entry of benches) {
        entry.record = {
          ...entry.record,
          host: { ...entry.record.host, run_seen_at: new Date(now).toISOString() },
        };
        fs.writeFileSync(entry.file, `${JSON.stringify(entry.record, null, 2)}\n`);
      }
    }
    const frames = vi.mocked(broadcastDeliveryFrame).mock.calls.length;
    timed(() => pollWatchedBenches(now));
    // Each frame makes its client read the view again.
    const framed = vi.mocked(broadcastDeliveryFrame).mock.calls.slice(frames);
    for (const [, benchId] of framed) {
      const entry = benches.find(({ bench }) => bench.id === benchId);
      if (entry !== undefined) {
        timed(() => readBenchDeliveryView(entry.bench, now));
        viewReads += 1;
      }
    }
    if (second % CLIENT_READ_EVERY_S === 0) {
      for (const { bench } of benches) {
        timed(() => readBenchDeliveryView(bench, now));
        viewReads += 1;
      }
    }
  }
  const end = recordServiceCounters();
  return {
    scenario,
    cpuMs: Math.round(cpu * 10) / 10,
    cpuMsPerSecond: Math.round((cpu / SECONDS) * 100) / 100,
    polls: end.polls - start.polls,
    stats: end.stats - start.stats,
    reads: end.reads - start.reads,
    viewReads,
    frames: vi.mocked(broadcastDeliveryFrame).mock.calls.length,
  };
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-perf-"));
  benches = Array.from({ length: BENCHES }, (_, index) => {
    const workspace = path.join(tmp, `bench-${index + 1}`);
    const folder = path.join(workspace, ".specifications", "demo-spec");
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, "delivery-observation.json");
    const record = denseRecord();
    fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    return {
      bench: {
        projectId: "demo",
        id: index + 1,
        workspacePath: workspace,
        focusedSpecPath: folder,
        deliverySessionId: undefined,
      },
      file,
      record,
    };
  });
});

afterAll(() => {
  _resetRecordServiceForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("DCB-NFR-006: the record service with 10 Spec Benches open", () => {
  it.runIf(RUN)("reports the CPU time and the file reads of an idle and a busy delivery", () => {
    const idle = run("idle: no record changes", false);
    const busy = run("busy: a beat of each host each second", true);
    process.stdout.write(
      `${JSON.stringify({ kind: "perf-evidence", tc: "DCB-NFR-006", idle, busy }, null, 2)}\n`,
    );
    // Idle, the service stats each file once a second and reads none of them.
    expect(idle.reads).toBe(0);
    expect(idle.stats).toBe(BENCHES * SECONDS + idle.viewReads - BENCHES);
    // Busy, it reads each changed file once on the poll, and a view read after
    // a frame costs a stat only.
    expect(busy.reads).toBe(BENCHES * SECONDS);
  });
});
