// POST .../delivery/v3/controls and the control read of the kernel over a
// bench workspace on disk (DCB-WU-009; DCB-TC-091, DCB-TC-094), and the
// controls of the operator over a whole delivery (DCB-WU-012; DCB-TC-086 to
// DCB-TC-093, DCB-TC-105).
//
// What runs for real: the v3 control route, the view route, the control read
// of the delivery hooks, the record service, the v3 control store and the old
// control outbox. The bench manager, the state file write, the terminal
// service, the operator's git identity and the launch of a session are
// stand-ins.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, PersistedBench } from "@roubo/shared";
import {
  V3_CONTROL_KINDS,
  V3_PHASES,
  type DeliveryV3ControlKind,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { V3_CONTROL_PHASES } from "@roubo/shared/delivery-v3/selectors/controls";

const persisted: PersistedBench[] = [];

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));
vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn((bench: PersistedBench) => {
    persisted.push(structuredClone(bench));
  }),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));
vi.mock("../services/terminal.js", () => ({
  getSession: vi.fn(),
  getSessionAttention: vi.fn(() => null),
}));
vi.mock("../services/git-helpers.js", () => ({
  resolveGitIdentity: vi.fn(),
}));
vi.mock("../services/delivery-session-launcher.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/delivery-session-launcher.js")>()),
  launchDeliverySession: vi.fn(),
}));

import * as benchManager from "../services/bench-manager.js";
import { getSession } from "../services/terminal.js";
import { resolveGitIdentity } from "../services/git-helpers.js";
import { launchDeliverySession } from "../services/delivery-session-launcher.js";
import {
  forgetDeliveryControlMemory,
  hasDeliveryControlWaiter,
  issueDeliveryControl,
} from "../services/delivery-control-outbox.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import {
  READ_ERROR_GRACE_MS,
  _resetRecordServiceForTest,
  peekBenchV3Record,
  pollWatchedBenches,
  recordServiceCounters,
} from "../services/delivery-v3/record-service.js";
import { makeBench } from "../test/fixtures.js";
import deliveryHooksRouter from "./delivery-hooks.js";
import deliveryV3Router from "./delivery-v3.js";
import deliveryV3ControlsRouter from "./delivery-v3-controls.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const V3_RECORD = path.resolve(
  here,
  "../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");
const TOKEN = "delivery-token-for-the-v3-controls";
const BASE = "/api/projects/demo/benches/1/delivery";

function v3Record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  return {
    ...(JSON.parse(fs.readFileSync(V3_RECORD, "utf8")) as DeliveryV3Record),
    ...patch,
  };
}

let tmp: string;
let specFolder: string;
let bench: Bench;
let app: express.Express;
let written = 0;

function writeRecord(record: unknown): void {
  // A new seq each time, so the stat of the file changes.
  written += 1;
  const file = path.join(specFolder, "delivery-observation.json");
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  const time = new Date(Date.now() + written * 1000);
  fs.utimesSync(file, time, time);
}

function appOf(): express.Express {
  const server = express();
  server.use(express.json());
  server.use("/api/projects", deliveryV3Router);
  server.use("/api/projects", deliveryV3ControlsRouter);
  server.use("/api/hooks", deliveryHooksRouter);
  return server;
}

function postControl(body: unknown) {
  return request(app)
    .post(`${BASE}/v3/controls`)
    .send(body as object);
}

function kernelRead(after: number, wait?: number) {
  const query = wait === undefined ? "" : `&wait=${wait}`;
  return request(app)
    .get(`/api/hooks/delivery-controls?projectId=demo&benchId=1&after=${after}${query}`)
    .set("Authorization", `Bearer ${TOKEN}`);
}

function storedCount(): number {
  return bench.deliveryV3Controls?.controls.length ?? 0;
}

// A control of each kind that its own data makes valid.
const SAMPLE: Record<DeliveryV3ControlKind, { target: string | null; data: object }> = {
  "plan.confirm": {
    target: null,
    data: { plan_hash: "plan-7f3a", overrides: [], soft_budget_usd: 0, mode: "auto" },
  },
  "plan.edit": { target: null, data: { role: "coder", model: "model-b", effort: "high" } },
  "decision.answer": { target: "D-1", data: { option: "yes" } },
  "decision.overturn": { target: "D-1", data: { option: "no" } },
  "review.accept": { target: "D-1", data: {} },
  "thread.message": { target: null, data: { text: "Hello" } },
  "steering.note": { target: null, data: { note: "Keep it small", units: [] } },
  "mode.switch": { target: null, data: { mode: "auto" } },
  "ledger.accept": { target: null, data: { digest: "d" } },
  "settings.set": { target: null, data: { open_cap: 4 } },
  pause: { target: null, data: {} },
  resume: { target: null, data: {} },
  wind_down: { target: null, data: {} },
  approval: { target: null, data: {} },
};

beforeEach(() => {
  persisted.length = 0;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-controls-"));
  specFolder = path.join(tmp, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = makeBench({
    id: 1,
    projectId: "demo",
    workspacePath: tmp,
    variant: "specbench",
    focusedSpecPath: path.join(tmp, ".specifications", "demo-spec"),
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, id) =>
    projectId === "demo" && id === 1 ? bench : undefined,
  );
  vi.mocked(getSession).mockReturnValue(undefined);
  vi.mocked(launchDeliverySession).mockReset();
  vi.mocked(launchDeliverySession).mockResolvedValue({ sessionId: "host-2" });
  vi.mocked(resolveGitIdentity).mockResolvedValue({
    name: "Ada Operator",
    email: "ada@example.test",
  });
  forgetDeliveryControlMemory();
  _resetClientsForTest();
  _resetRecordServiceForTest();
  app = appOf();
});

afterEach(() => {
  forgetDeliveryControlMemory();
  _resetRecordServiceForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("POST /v3/controls", () => {
  it("dcb_tc_091_answers_201_with_the_control_seq_and_the_kernel_reads_the_control", async () => {
    writeRecord(v3Record());
    const res = await postControl({ kind: "pause", target: null, data: { reason: "lunch" } });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    const read = await kernelRead(0);
    expect(read.status).toBe(200);
    expect(read.body.latestSeq).toBe(1);
    expect(read.body.controls).toEqual([
      expect.objectContaining({
        contract: "3.0.0",
        control_seq: 1,
        kind: "pause",
        target: null,
        data: { reason: "lunch" },
        author: "Ada Operator",
      }),
    ]);
  });

  it.each([
    ["a list", [{ kind: "pause", target: null, data: {} }], "body"],
    ["another key", { kind: "pause", target: null, data: {}, seq: 1 }, "seq"],
    ["no kind", { target: null, data: {} }, "kind"],
    ["an empty target", { kind: "pause", target: "", data: {} }, "target"],
    ["no target", { kind: "pause", data: {} }, "target"],
    ["data that is not an object", { kind: "pause", target: null, data: [] }, "data"],
  ])("dcb_tc_091_answers_400_for_a_wrong_shape_%s", async (_name, body, field) => {
    writeRecord(v3Record());
    const res = await postControl(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field });
    expect(storedCount()).toBe(0);
  });

  it.each(["plan.confirm", "ledger.accept"])(
    "dcb_wu_009_refuses_%s_with_400_because_it_has_its_own_route",
    async (kind) => {
      writeRecord(v3Record({ phase: "awaiting_confirmation" }));
      const sample = SAMPLE[kind as DeliveryV3ControlKind];
      const res = await postControl({ kind, ...sample });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "OWN_ROUTE", kind });
      expect(storedCount()).toBe(0);
    },
  );

  it.each(["merge.request", "merge.cancel", "policy.accept", "no.such"])(
    "dcb_wu_009_refuses_%s_with_400_because_contract_3_0_0_has_no_such_kind",
    async (kind) => {
      writeRecord(v3Record());
      const res = await postControl({ kind, target: null, data: {} });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "UNKNOWN_KIND", kind });
      expect(storedCount()).toBe(0);
    },
  );

  it("dcb_wu_009_answers_400_for_a_control_that_fails_the_control_type", async () => {
    writeRecord(v3Record());
    const res = await postControl({ kind: "pause", target: null, data: { reason: 3 } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_CONTROL");
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_009_answers_409_for_a_bench_whose_record_is_not_of_contract_3", async () => {
    writeRecord(JSON.parse(fs.readFileSync(OLD_RECORD, "utf8")));
    const res = await postControl({ kind: "pause", target: null, data: {} });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "NOT_V3_DELIVERY", contract: "old" });
  });

  it("dcb_wu_009_answers_404_for_a_bench_that_is_not_there", async () => {
    const res = await request(app)
      .post("/api/projects/demo/benches/9/delivery/v3/controls")
      .send({ kind: "pause", target: null, data: {} });
    expect(res.status).toBe(404);
  });
});

describe("DCB-TC-127: no merge command and no merge route", () => {
  it("test_dcb_tc_127_answers_404_for_post_v3_merges_and_400_for_a_merge_request_control", async () => {
    writeRecord(v3Record());
    const merges = await request(app).post(`${BASE}/v3/merges`).send({ unit: "WU-002" });
    expect(merges.status).toBe(404);
    const control = await postControl({ kind: "merge.request", target: "WU-002", data: {} });
    expect(control.status).toBe(400);
    expect(control.body).toMatchObject({ code: "UNKNOWN_KIND", kind: "merge.request" });
    // The control store has no new control, and no process started.
    expect(storedCount()).toBe(0);
    expect(launchDeliverySession).not.toHaveBeenCalled();
  });
});

describe("DCB-TC-091: refuse a control in a phase that does not permit it", () => {
  // Each phase in turn, with one kind it permits and one it refuses. The
  // whole table is in shared/delivery-v3/selectors/controls.test.ts; the
  // route holds the operator to the rate limit of its presses.
  it("test_dcb_tc_091_each_phase_permits_its_kinds_and_refuses_another_with_409", async () => {
    const own = new Set<string>(["plan.confirm", "ledger.accept"]);
    const tried = { permitted: 0, refused: 0 };
    for (const phase of V3_PHASES) {
      writeRecord(v3Record({ phase }));
      const sendable = V3_CONTROL_KINDS.filter((kind) => !own.has(kind));
      // The first kind that the phase permits and the first that it refuses.
      // A phase can have none of one of them, so each is a list of 0 or 1.
      const permitted = sendable.filter((kind) => V3_CONTROL_PHASES[kind].includes(phase));
      const refused = sendable.filter((kind) => !V3_CONTROL_PHASES[kind].includes(phase));
      for (const kind of permitted.slice(0, 1)) {
        const res = await postControl({ kind, ...SAMPLE[kind] });
        expect(res.status, `${kind} in ${phase}`).toBe(201);
        tried.permitted += 1;
      }
      for (const kind of refused.slice(0, 1)) {
        const before = storedCount();
        const res = await postControl({ kind, ...SAMPLE[kind] });
        expect(res.status, `${kind} in ${phase}`).toBe(409);
        expect(res.body).toMatchObject({ code: "PHASE_REFUSES", phase, kind });
        expect(res.body.error).toContain(`does not permit ${kind}`);
        expect(storedCount()).toBe(before);
        tried.refused += 1;
      }
    }
    // The table has a phase of each sort, so each branch above ran.
    expect(tried.permitted).toBeGreaterThan(0);
    expect(tried.refused).toBeGreaterThan(0);
  });

  it("test_dcb_tc_091_a_pause_in_the_phase_complete_answers_409_and_writes_no_control", async () => {
    writeRecord(v3Record({ phase: "complete" }));
    const res = await postControl({ kind: "pause", target: null, data: {} });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PHASE_REFUSES");
    expect(storedCount()).toBe(0);
    expect(persisted).toEqual([]);
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
  });
});

describe("the control read of the delivery hooks", () => {
  it("dcb_wu_009_selects_the_v3_store_for_a_record_of_contract_3", async () => {
    writeRecord(v3Record());
    await postControl({ kind: "pause", target: null, data: {} });
    const read = await kernelRead(0);
    expect(read.body.controls.map((c: { kind: string }) => c.kind)).toEqual(["pause"]);
    expect(Object.keys(read.body).sort()).toEqual(["controls", "latestSeq"]);
  });

  it("dcb_wu_009_the_read_of_the_kernel_keeps_no_bench_watched", async () => {
    writeRecord(v3Record());
    const read = await kernelRead(0);
    expect(read.status).toBe(200);
    // No client read the view, so the poll stats no record file.
    const stats = recordServiceCounters().stats;
    pollWatchedBenches();
    expect(recordServiceCounters().stats).toBe(stats);
  });

  it("dcb_wu_009_a_record_half_written_keeps_the_v3_store_for_the_grace_of_a_read_error", async () => {
    writeRecord(v3Record());
    // The kernel reads first: its peek, not a view, holds the last record.
    expect((await kernelRead(0)).status).toBe(200);
    await postControl({ kind: "pause", target: null, data: {} });
    // The kernel writes the file in place: a read finds it half written.
    written += 1;
    fs.writeFileSync(path.join(specFolder, "delivery-observation.json"), '{"contract": "3.');
    const read = await kernelRead(0);
    expect(read.body.controls.map((c: { kind: string }) => c.kind)).toEqual(["pause"]);
    expect(read.body.superseded).toBeUndefined();
    // The grace counts from the first failed read; past it, no record.
    const failed = Date.now();
    expect(peekBenchV3Record(bench, failed + READ_ERROR_GRACE_MS - 1_000)).toBeDefined();
    expect(peekBenchV3Record(bench, failed + READ_ERROR_GRACE_MS + 1_000)).toBeUndefined();
  });

  it("dcb_wu_009_an_old_delivery_reads_the_old_outbox_as_today", async () => {
    const old = JSON.parse(fs.readFileSync(OLD_RECORD, "utf8")) as { delivery_id: string };
    writeRecord(old);
    const issued = issueDeliveryControl(bench, {
      deliveryId: old.delivery_id,
      kind: "pause",
      body: {},
      author: { name: "Ada Operator", email: "ada@example.test" },
    });
    expect(issued.ok).toBe(true);
    const read = await kernelRead(0);
    expect(read.status).toBe(200);
    expect(read.body.controls).toHaveLength(1);
    expect(read.body.controls[0]).toMatchObject({ kind: "pause", status: "delivered" });
    expect(bench.deliveryV3Controls).toBeUndefined();
  });

  it("dcb_wu_009_serves_the_controls_of_the_delivery_of_the_record_only", async () => {
    writeRecord(v3Record({ delivery_id: "earlier-delivery" }));
    await postControl({ kind: "pause", target: null, data: {} });
    writeRecord(v3Record());
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
    const res = await postControl({ kind: "pause", target: null, data: {} });
    expect(res.body).toEqual({ control_seq: 1 });
  });

  it("dcb_wu_009_a_held_read_wakes_with_the_control_written", async () => {
    writeRecord(v3Record());
    const held = kernelRead(0, 5_000).then((res) => res);
    // Let the read reach its hold first.
    await vi.waitFor(() => expect(hasDeliveryControlWaiter(bench)).toBe(true));
    await postControl({ kind: "pause", target: null, data: {} });
    const res = await held;
    expect(res.status).toBe(200);
    expect(res.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([1]);
  });

  it("dcb_wu_009_the_view_lists_the_controls_the_kernel_has_not_handled", async () => {
    writeRecord(v3Record());
    await postControl({ kind: "pause", target: null, data: {} });
    await postControl({ kind: "thread.message", target: null, data: { text: "Hi" } });
    let view = await request(app).get(`${BASE}/view`);
    expect(view.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([1, 2]);
    writeRecord(v3Record({ controls: { handled_seq: 1, refused: [] } }));
    view = await request(app).get(`${BASE}/view`);
    expect(view.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([2]);
  });
});

describe("DCB-TC-094: each control one time and in order over a restart", () => {
  it("test_dcb_tc_094_the_kernel_reads_1_2_3_then_2_3_and_the_next_control_is_4", async () => {
    writeRecord(v3Record());
    // 1. Write three controls, and stop the server before the kernel reads them.
    for (const text of ["one", "two", "three"]) {
      const res = await postControl({ kind: "thread.message", target: null, data: { text } });
      expect(res.status).toBe(201);
    }
    const saved = persisted.at(-1)?.deliveryV3Controls;
    expect(saved?.controls).toHaveLength(3);
    // The restart: the memory goes, and the bench comes back from state.json.
    forgetDeliveryControlMemory();
    _resetRecordServiceForTest();
    bench = { ...bench, deliveryV3Controls: structuredClone(saved) };
    app = appOf();
    // 2. Read the controls above 0.
    const first = await kernelRead(0);
    expect(first.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([
      1, 2, 3,
    ]);
    expect(first.body.controls.map((c: { data: { text: string } }) => c.data.text)).toEqual([
      "one",
      "two",
      "three",
    ]);
    // 3. Read again above 1.
    const second = await kernelRead(1);
    expect(second.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([2, 3]);
    // 4. Write handled_seq 3 and send one more control.
    writeRecord(v3Record({ controls: { handled_seq: 3, refused: [] } }));
    const next = await postControl({ kind: "thread.message", target: null, data: { text: "4" } });
    expect(next.body).toEqual({ control_seq: 4 });
    const last = await kernelRead(3);
    expect(last.body).toMatchObject({ latestSeq: 4 });
    expect(last.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([4]);
  });
});

// ── DCB-WU-012: the controls of the operator over a whole delivery ──

async function readKinds(after = 0): Promise<Array<Record<string, unknown>>> {
  const read = await kernelRead(after);
  expect(read.status).toBe(200);
  return read.body.controls as Array<Record<string, unknown>>;
}

function liveSession(id: string): void {
  bench.deliverySessionId = id;
  vi.mocked(getSession).mockImplementation((sessionId: string) =>
    sessionId === id ? ({ id, status: "live" } as ReturnType<typeof getSession>) : undefined,
  );
}

describe("DCB-TC-086: send a steering note to chosen units and to each unit", () => {
  it("test_dcb_tc_086_the_kernel_reads_a_note_with_two_units_and_a_note_with_empty_units", async () => {
    writeRecord(v3Record());
    const chosen = await postControl({
      kind: "steering.note",
      target: null,
      data: { note: "Keep the parser small", units: ["WU-003", "WU-004"] },
    });
    expect(chosen.status).toBe(201);
    const each = await postControl({
      kind: "steering.note",
      target: null,
      data: { note: "Name each test after its case", units: [] },
    });
    expect(each.status).toBe(201);
    const controls = await readKinds();
    expect(controls).toEqual([
      expect.objectContaining({
        kind: "steering.note",
        target: null,
        data: { note: "Keep the parser small", units: ["WU-003", "WU-004"] },
      }),
      expect.objectContaining({
        kind: "steering.note",
        target: null,
        data: { note: "Name each test after its case", units: [] },
      }),
    ]);
  });
});

describe("DCB-TC-087: switch the mode of a delivery", () => {
  it("test_dcb_tc_087_the_kernel_reads_mode_switch_with_the_mode_auto", async () => {
    writeRecord(v3Record({ phase: "running", mode: "attended" }));
    const res = await postControl({ kind: "mode.switch", target: null, data: { mode: "auto" } });
    expect(res.status).toBe(201);
    expect(await readKinds()).toEqual([
      expect.objectContaining({ kind: "mode.switch", target: null, data: { mode: "auto" } }),
    ]);
  });
});

describe("DCB-TC-088: pause a delivery", () => {
  it("test_dcb_tc_088_the_kernel_reads_one_pause_and_a_paused_delivery_refuses_another", async () => {
    writeRecord(v3Record({ phase: "running" }));
    expect((await postControl({ kind: "pause", target: null, data: {} })).status).toBe(201);
    expect((await readKinds()).map((control) => control.kind)).toEqual(["pause"]);
    writeRecord(v3Record({ phase: "paused", controls: { handled_seq: 1, refused: [] } }));
    const again = await postControl({ kind: "pause", target: null, data: {} });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("PHASE_REFUSES");
  });
});

describe("DCB-TC-089: resume a paused delivery", () => {
  it("test_dcb_tc_089_the_kernel_reads_one_resume_and_roubo_starts_no_second_host_session", async () => {
    liveSession("host-1");
    writeRecord(v3Record({ phase: "paused" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    expect((await readKinds()).map((control) => control.kind)).toEqual(["resume"]);
    expect(launchDeliverySession).not.toHaveBeenCalled();
    expect(bench.deliverySessionId).toBe("host-1");
  });
});

describe("DCB-TC-090: wind down a delivery", () => {
  it("test_dcb_tc_090_the_kernel_reads_one_wind_down_and_a_wound_down_delivery_permits_a_resume_only", async () => {
    writeRecord(v3Record({ phase: "running" }));
    expect((await postControl({ kind: "wind_down", target: null, data: {} })).status).toBe(201);
    expect((await readKinds()).map((control) => control.kind)).toEqual(["wind_down"]);
    writeRecord(v3Record({ phase: "wound_down", controls: { handled_seq: 1, refused: [] } }));
    const pause = await postControl({ kind: "pause", target: null, data: {} });
    expect(pause.status).toBe(409);
    const resume = await postControl({ kind: "resume", target: null, data: {} });
    expect(resume.status).toBe(201);
  });
});

describe("DCB-TC-092: give the final approval only in its phase", () => {
  it("test_dcb_tc_092_the_approval_is_refused_in_verifying_and_read_with_a_null_target_in_awaiting_approval", async () => {
    writeRecord(v3Record({ phase: "verifying" }));
    const early = await postControl({ kind: "approval", target: null, data: {} });
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: "PHASE_REFUSES", kind: "approval" });
    expect(storedCount()).toBe(0);
    writeRecord(v3Record({ phase: "awaiting_approval" }));
    const approval = await postControl({ kind: "approval", target: null, data: {} });
    expect(approval.status).toBe(201);
    expect(await readKinds()).toEqual([
      expect.objectContaining({ kind: "approval", target: null, data: {} }),
    ]);
    writeRecord(v3Record({ phase: "complete", controls: { handled_seq: 1, refused: [] } }));
    for (const kind of ["pause", "resume", "wind_down", "approval", "steering.note"] as const) {
      const res = await postControl({ kind, ...SAMPLE[kind] });
      expect(res.status, kind).toBe(409);
    }
  });
});

describe("DCB-TC-093: show a control as sent, as applied and as refused", () => {
  it("test_dcb_tc_093_the_history_of_the_view_keeps_controls_4_5_and_6_after_the_kernel_handled_them", async () => {
    writeRecord(v3Record({ controls: { handled_seq: 3, refused: [] } }));
    for (const kind of ["pause", "mode.switch", "wind_down"] as const) {
      expect((await postControl({ kind, ...SAMPLE[kind] })).status).toBe(201);
    }
    let view = await request(app).get(`${BASE}/view`);
    expect(view.body.history.map((c: { control_seq: number }) => c.control_seq)).toEqual([4, 5, 6]);
    expect(view.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([
      4, 5, 6,
    ]);
    writeRecord(
      v3Record({
        controls: {
          handled_seq: 6,
          refused: [
            {
              source: "bench",
              seq: 5,
              kind: "mode.switch",
              reason: "the mode is auto already",
              at: "2026-12-15T09:40:00Z",
            },
          ],
        },
      }),
    );
    // The read of the kernel moves the handled controls out of the store.
    expect((await kernelRead(6)).body.controls).toEqual([]);
    expect(storedCount()).toBe(0);
    // A reload reads the view again: the history keeps the three controls.
    view = await request(app).get(`${BASE}/view`);
    expect(view.body.controls).toEqual([]);
    expect(view.body.history.map((c: { control_seq: number }) => c.control_seq)).toEqual([4, 5, 6]);
    // A restart keeps them too: the store went to state.json.
    expect(
      persisted.at(-1)?.deliveryV3Controls?.handled?.map((entry) => entry.control.control_seq),
    ).toEqual([4, 5, 6]);
  });
});

describe("DCB-TC-134: change the open cap of a running delivery", () => {
  it("test_dcb_tc_134_the_kernel_reads_one_settings_set_with_open_cap_6_and_the_view_shows_it_applied", async () => {
    const running = v3Record();
    writeRecord(running);
    expect(running.settings).toMatchObject({ open_cap: 5, round_limit: 3 });
    // 1. Set the open cap to 6.
    const res = await postControl({ kind: "settings.set", target: null, data: { open_cap: 6 } });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    const read = await kernelRead(0);
    expect(read.body.controls).toHaveLength(1);
    expect(read.body.controls[0]).toMatchObject({ kind: "settings.set", target: null });
    expect(read.body.controls[0].data).toEqual({ open_cap: 6 });
    // 2. The kernel applies it and writes the record with the new cap.
    writeRecord(
      v3Record({
        controls: { handled_seq: 1, refused: [] },
        settings: { ...running.settings, open_cap: 6 },
        open: { ...running.open, cap: 6 },
      }),
    );
    const view = await request(app).get(`${BASE}/view`);
    expect(view.body.record.settings).toMatchObject({ open_cap: 6, round_limit: 3 });
    expect(view.body.record.open.cap).toBe(6);
    expect(view.body.controls).toEqual([]);
    expect(view.body.history.map((c: { kind: string; data: object }) => [c.kind, c.data])).toEqual([
      ["settings.set", { open_cap: 6 }],
    ]);
  });
});

describe("DCB-TC-135: refuse an open cap below 0 and a round limit below 1", () => {
  it.each([
    ["open_cap -1", { open_cap: -1 }, "Open cap: 0 or more"],
    ["round_limit 0", { round_limit: 0 }, "Round limit: 1 or more"],
    ["open_cap 2.5", { open_cap: 2.5 }, "Open cap: a whole number"],
    ["open_cap 1e20", { open_cap: 1e20 }, "Open cap: a whole number"],
    [
      "branch_prefix x/",
      { branch_prefix: "x/" },
      "A settings.set has no setting branch_prefix: it sets open_cap and round_limit",
    ],
    ["no setting", {}, "A settings.set names at least one setting"],
  ])(
    "test_dcb_tc_135_a_settings_set_with_%s_answers_400_and_writes_no_control",
    async (_name, data, error) => {
      writeRecord(v3Record());
      const res = await postControl({ kind: "settings.set", target: null, data });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "INVALID_CONTROL", errors: [error] });
      expect(storedCount()).toBe(0);
      expect(persisted).toEqual([]);
      expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
    },
  );

  it("test_dcb_tc_135_an_open_cap_of_0_writes_one_settings_set_with_open_cap_0", async () => {
    writeRecord(v3Record());
    const res = await postControl({ kind: "settings.set", target: null, data: { open_cap: 0 } });
    expect(res.status).toBe(201);
    const read = await kernelRead(0);
    expect(read.body.controls.map((c: { kind: string; data: object }) => [c.kind, c.data])).toEqual(
      [["settings.set", { open_cap: 0 }]],
    );
  });
});

describe("DCB-TC-105: resume a delivery after a wind-down", () => {
  it("test_dcb_tc_105_a_resume_in_wound_down_starts_one_host_session_and_writes_one_resume", async () => {
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1, sessionId: "host-2" });
    expect(launchDeliverySession).toHaveBeenCalledTimes(1);
    expect(launchDeliverySession).toHaveBeenCalledWith(bench, {
      resume: "demo-delivery-3",
      kernel: "next",
    });
    expect((await readKinds()).map((control) => control.kind)).toEqual(["resume"]);
  });

  it("test_dcb_tc_105_a_resume_in_wound_down_with_a_live_session_starts_none_and_writes_nothing", async () => {
    liveSession("host-1");
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "DELIVERY_SESSION_LIVE", state: "wound_down" });
    expect(launchDeliverySession).not.toHaveBeenCalled();
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_012_an_invalid_resume_in_wound_down_starts_no_host_session_and_writes_nothing", async () => {
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: "WU-1", data: {} });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_CONTROL");
    expect(launchDeliverySession).not.toHaveBeenCalled();
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_012_a_host_that_started_gets_its_resume_when_the_record_is_not_v3_after_the_start", async () => {
    writeRecord(v3Record({ phase: "wound_down" }));
    vi.mocked(launchDeliverySession).mockImplementation(async () => {
      // The read after the start finds no record of contract 3.
      fs.rmSync(path.join(specFolder, "delivery-observation.json"));
      return { sessionId: "host-2" };
    });
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1, sessionId: "host-2" });
    expect(bench.deliveryV3Controls?.controls.map((entry) => entry.control.kind)).toEqual([
      "resume",
    ]);
  });

  it("test_dcb_tc_105_a_host_that_does_not_start_leaves_no_resume", async () => {
    vi.mocked(launchDeliverySession).mockRejectedValue(new Error("no agent"));
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("DELIVERY_LAUNCH_FAILED");
    expect(storedCount()).toBe(0);
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
  });
});
