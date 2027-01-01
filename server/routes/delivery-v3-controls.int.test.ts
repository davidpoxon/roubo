// POST .../delivery/v3/controls and the control read of the kernel over a
// bench workspace on disk (DCB-WU-009; DCB-TC-091, DCB-TC-094), and the
// controls of the operator over a whole delivery (DCB-WU-012; DCB-TC-086 to
// DCB-TC-093, DCB-TC-105). Also the held control read (SB-TC-100, SB-TC-101).
//
// The server runs for real, with its state file. The process of a terminal
// session, the operator that git names and the launch port are stand-ins.
import { useV3Bench, V3_BENCH_ROUTE as BASE } from "../test/delivery-v3-bench.js";
import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  V3_CONTROL_KINDS,
  V3_CONTROL_KINDS_3_1,
  V3_PHASES,
  type DeliveryV3ControlKind,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { V3_CONTROL_PHASES } from "@roubo/shared/delivery-v3/selectors/controls";

import {
  hasDeliveryControlWaiter,
  releaseDeliveryControlWaiters,
} from "../services/delivery-control-wait.js";
import { mintDeliveryToken, revokeDeliveryToken } from "../services/delivery-token-registry.js";
import {
  READ_ERROR_GRACE_MS,
  peekBenchV3Record,
  pollWatchedBenches,
  recordServiceCounters,
} from "../services/delivery-v3/record-service.js";
import { useDeliveryLaunches } from "../test/delivery-launches.js";
import { waitFor, waitUntil } from "../test/waits.js";
import { at } from "../../shared/test/items.js";
import { deliveryV3Record, retiredDeliveryRecord } from "../../shared/test/delivery.js";

const v3 = useV3Bench();
const { writeRecord, postControl, kernelRead, storedCount } = v3;

const launches = useDeliveryLaunches();

function v3Record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  return {
    ...deliveryV3Record(),
    ...patch,
  };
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
  "fix.add": {
    target: null,
    data: { gate: "WU-007", ref: "TC-012", title: "The strip shows no count", text: "" },
  },
  "finding.promote": { target: null, data: { adjustment: "adj-1" } },
  "finding.leave": { target: null, data: { adjustment: "adj-1" } },
  "steering.withdraw": { target: null, data: { directive: "dir-1" } },
};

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

  it("refuses thread.message with 400, because the operator talks in the terminal", async () => {
    writeRecord(v3Record());
    const res = await postControl({ kind: "thread.message", ...SAMPLE["thread.message"] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "NOT_OFFERED", kind: "thread.message" });
    expect(storedCount()).toBe(0);
  });

  it.each(["merge.request", "merge.cancel", "policy.accept", "no.such"])(
    "dcb_wu_009_refuses_%s_with_400_because_the_contract_has_no_such_kind",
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
    writeRecord(retiredDeliveryRecord());
    const res = await postControl({ kind: "pause", target: null, data: {} });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "NOT_V3_DELIVERY", contract: "none" });
  });

  it("dcb_wu_009_answers_404_for_a_bench_that_is_not_there", async () => {
    const res = await request(v3.app)
      .post("/api/projects/demo/benches/9/delivery/v3/controls")
      .send({ kind: "pause", target: null, data: {} });
    expect(res.status).toBe(404);
  });
});

describe("DCB-TC-127: no merge command and no merge route", () => {
  it("test_dcb_tc_127_answers_404_for_post_v3_merges_and_400_for_a_merge_request_control", async () => {
    writeRecord(v3Record());
    const merges = await request(v3.app).post(`${BASE}/v3/merges`).send({ unit: "WU-002" });
    expect(merges.status).toBe(404);
    const control = await postControl({ kind: "merge.request", target: "WU-002", data: {} });
    expect(control.status).toBe(400);
    expect(control.body).toMatchObject({ code: "UNKNOWN_KIND", kind: "merge.request" });
    // The control store has no new control, and no process started.
    expect(storedCount()).toBe(0);
    expect(launches.requests).toEqual([]);
  });
});

describe("DCB-TC-091: refuse a control in a phase that does not permit it", () => {
  // Each phase in turn, with one kind it permits and one it refuses. The
  // whole table is in shared/delivery-v3/selectors/controls.test.ts; the
  // route holds the operator to the rate limit of its presses.
  it("test_dcb_tc_091_each_phase_permits_its_kinds_and_refuses_another_with_409", async () => {
    // The kinds that this route refuses in each phase.
    const own = new Set<string>(["plan.confirm", "ledger.accept", "thread.message"]);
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
    expect(v3.persisted()?.deliveryV3Controls).toBeUndefined();
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
  });
});

describe("DCB-TC-167: refuse a new control for a record that cannot take it", () => {
  it("test_dcb_tc_167_a_record_of_3_0_0_refuses_the_three_new_kinds_and_takes_a_pause_of_3_0_0", async () => {
    writeRecord(v3Record({ contract: "3.0.0" }));
    for (const kind of V3_CONTROL_KINDS_3_1) {
      const res = await postControl({ kind, ...SAMPLE[kind] });
      expect(res.status, kind).toBe(409);
      expect(res.body).toMatchObject({ code: "CONTRACT_REFUSES", contract: "3.0.0", kind });
    }
    expect(storedCount()).toBe(0);
    expect(v3.persisted()?.deliveryV3Controls).toBeUndefined();
    expect((await postControl({ kind: "pause", ...SAMPLE.pause })).status).toBe(201);
    expect(storedContracts()).toEqual([["pause", "3.0.0"]]);
  });

  it("test_dcb_tc_167_a_record_of_3_1_0_takes_the_same_four_controls_with_the_contract_3_1_0", async () => {
    writeRecord(v3Record({ contract: "3.1.0" }));
    const kinds = [...V3_CONTROL_KINDS_3_1, "pause"] as const;
    for (const kind of kinds) {
      expect((await postControl({ kind, ...SAMPLE[kind] })).status, kind).toBe(201);
    }
    expect(storedContracts()).toEqual(kinds.map((kind) => [kind, "3.1.0"]));
  });

  it.each(["wound_down", "complete"] as const)(
    "dcb_wu_035_the_phase_%s_refuses_the_three_new_kinds",
    async (phase) => {
      writeRecord(v3Record({ contract: "3.1.0", phase }));
      for (const kind of V3_CONTROL_KINDS_3_1) {
        const res = await postControl({ kind, ...SAMPLE[kind] });
        expect(res.status, kind).toBe(409);
        expect(res.body).toMatchObject({ code: "PHASE_REFUSES", phase, kind });
      }
      expect(storedCount()).toBe(0);
    },
  );

  // The kind and the contract of each control in the state file.
  function storedContracts(): string[][] {
    const stored = v3.persisted()?.deliveryV3Controls?.controls ?? [];
    return stored.map(({ control }) => [control.kind, control.contract]);
  }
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
    fs.writeFileSync(path.join(v3.specFolder, "delivery-observation.json"), '{"contract": "3.');
    const read = await kernelRead(0);
    expect(read.body.controls.map((c: { kind: string }) => c.kind)).toEqual(["pause"]);
    expect(read.body.superseded).toBeUndefined();
    // The grace counts from the first failed read; past it, no record.
    const failed = Date.now();
    expect(peekBenchV3Record(v3.bench, failed + READ_ERROR_GRACE_MS - 1_000)).toBeDefined();
    expect(peekBenchV3Record(v3.bench, failed + READ_ERROR_GRACE_MS + 1_000)).toBeUndefined();
  });

  it("dcb_wu_009_a_bench_with_no_delivery_has_no_control", async () => {
    for (const record of [undefined, retiredDeliveryRecord()]) {
      if (record !== undefined) writeRecord(record);
      const read = await kernelRead(0);
      expect(read.status).toBe(200);
      expect(read.body).toEqual({ controls: [], latestSeq: 0 });
    }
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
    await vi.waitFor(() => expect(hasDeliveryControlWaiter(v3.bench)).toBe(true));
    await postControl({ kind: "pause", target: null, data: {} });
    const res = await held;
    expect(res.status).toBe(200);
    expect(res.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([1]);
  });

  it("dcb_wu_009_the_view_lists_the_controls_the_kernel_has_not_handled", async () => {
    writeRecord(v3Record());
    await postControl({ kind: "pause", target: null, data: {} });
    await sendNote("Hi");
    let view = await request(v3.app).get(`${BASE}/view`);
    expect(view.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([1, 2]);
    writeRecord(v3Record({ controls: { handled_seq: 1, refused: [] } }));
    view = await request(v3.app).get(`${BASE}/view`);
    expect(view.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([2]);
  });
});

describe("DCB-TC-094: each control one time and in order over a restart", () => {
  it("test_dcb_tc_094_the_kernel_reads_1_2_3_then_2_3_and_the_next_control_is_4", async () => {
    writeRecord(v3Record());
    // 1. Write three controls, and stop the server before the kernel reads them.
    for (const text of ["one", "two", "three"]) {
      await sendNote(text);
    }
    // The restart: the memory goes, and the bench comes back from state.json.
    v3.restart();
    expect(storedCount()).toBe(3);
    // 2. Read the controls above 0.
    const first = await kernelRead(0);
    expect(first.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([
      1, 2, 3,
    ]);
    expect(first.body.controls.map((c: { data: { note: string } }) => c.data.note)).toEqual([
      "one",
      "two",
      "three",
    ]);
    // 3. Read again above 1.
    const second = await kernelRead(1);
    expect(second.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([2, 3]);
    // 4. Write handled_seq 3 and send one more control.
    writeRecord(v3Record({ controls: { handled_seq: 3, refused: [] } }));
    const next = await postControl({ kind: "pause", target: null, data: {} });
    expect(next.body).toEqual({ control_seq: 4 });
    const last = await kernelRead(3);
    expect(last.body).toMatchObject({ latestSeq: 4 });
    expect(last.body.controls.map((c: { control_seq: number }) => c.control_seq)).toEqual([4]);
  });
});

// ── The held control read (SB-FR-041) ──

type Reply = { status: number; body: Record<string, unknown> };

// Send a control read with a wait, and answer once the bench holds it. supertest sends a request at its first `then`.
async function holdRead(after: number, wait = 5_000): Promise<{ reply: Promise<Reply> }> {
  expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
  const reply = kernelRead(after, wait).then((res): Reply => res);
  await waitFor(() => hasDeliveryControlWaiter(v3.bench));
  return { reply };
}

async function sendNote(note: string): Promise<void> {
  const res = await postControl({ kind: "steering.note", target: null, data: { note, units: [] } });
  expect(res.status).toBe(201);
}

function seqsOf(reply: Reply): number[] {
  return (reply.body.controls as Array<{ control_seq: number }>).map((c) => c.control_seq);
}

describe("SB-TC-100: a control read can wait", () => {
  it("SB-TC-100 a held read with no new control ends after its wait with an empty list and the last seq", async () => {
    writeRecord(v3Record());
    await sendNote("one");
    // The wait passes on a fake clock. Only `setTimeout` and `clearTimeout` are fake, so the sockets of the request go on.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const reply = kernelRead(1, 5_000).then((res): Reply => res);
      const deadline = performance.now() + 5_000;
      while (!hasDeliveryControlWaiter(v3.bench) && performance.now() < deadline) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      vi.advanceTimersByTime(4_999);
      expect(hasDeliveryControlWaiter(v3.bench)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
      expect(await reply).toMatchObject({ status: 200, body: { controls: [], latestSeq: 1 } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("SB-TC-100 a second held read ends the first with an empty list and waits in its place", async () => {
    writeRecord(v3Record());
    await sendNote("one");
    const first = await holdRead(1, 25_000);
    const heldAt = performance.now();
    const second = kernelRead(1, 25_000).then((res): Reply => res);
    const ended = await first.reply;
    // Far below its wait, so the second read ended it and not the wait.
    expect(performance.now() - heldAt).toBeLessThan(10_000);
    expect(ended.status).toBe(200);
    expect(ended.body).toEqual({ controls: [], latestSeq: 1 });
    expect(hasDeliveryControlWaiter(v3.bench)).toBe(true);
    await sendNote("two");
    expect(seqsOf(await second)).toEqual([2]);
  });

  it.each(["-1", "x", "1.5", "25001", "30000", ""])(
    "SB-TC-100 answers 400 INVALID_WAIT for the wait %j, and holds nothing",
    async (wait) => {
      const read = await request(v3.app)
        .get(`/api/hooks/delivery-controls?projectId=demo&benchId=1&wait=${wait}`)
        .set("Authorization", `Bearer ${v3.token}`);
      expect(read.status).toBe(400);
      expect(read.body).toMatchObject({ code: "INVALID_WAIT", field: "wait" });
      expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
    },
  );

  it("SB-TC-100 holds a read with the longest wait, and a shutdown ends it with an empty list", async () => {
    writeRecord(v3Record());
    await sendNote("one");
    const held = await holdRead(1, 25_000);
    releaseDeliveryControlWaiters();
    // The reply of a wait that passed is the same, so this tells that the shutdown ended the hold.
    expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
    const ended = await held.reply;
    expect(ended.status).toBe(200);
    expect(ended.body).toEqual({ controls: [], latestSeq: 1 });
  });

  it("SB-TC-100 a revoked token and a new token each end a held read with 401", async () => {
    writeRecord(v3Record());
    for (const end of [mintDeliveryToken, revokeDeliveryToken]) {
      const held = await holdRead(0);
      const token = end(v3.bench);
      // A wait that passed also gives 401, so this tells that the change of the token ended the hold.
      expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
      const refused = await held.reply;
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ code: "UNAUTHORIZED" });
      if (token !== undefined) v3.token = token;
    }
  });

  it("SB-TC-100 a reader that goes away drops its hold", async () => {
    // supertest closes its server only after a reply, so this read has a server of its own.
    const server = v3.app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const reader = new AbortController();
      const read = fetch(
        `http://127.0.0.1:${port}/api/hooks/delivery-controls?projectId=demo&benchId=1&wait=25000`,
        { headers: { Authorization: `Bearer ${v3.token}` }, signal: reader.signal },
      );
      const aborted = expect(read).rejects.toThrow("aborted");
      await waitFor(() => hasDeliveryControlWaiter(v3.bench));
      reader.abort();
      await aborted;
      // Far below the wait of 25 s, so the reader ended the hold and not the wait.
      expect(await waitUntil(() => !hasDeliveryControlWaiter(v3.bench), 10_000)).toBe(true);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("SB-TC-100 a read with no wait, or with a control above its cursor, answers at once with each control in order", async () => {
    writeRecord(v3Record());
    await sendNote("one");
    await postControl({ kind: "pause", target: null, data: {} });
    for (const wait of [0, 25_000]) {
      const startedAt = performance.now();
      const read = await kernelRead(0, wait);
      // Far below the longest wait, so the read was not held.
      expect(performance.now() - startedAt).toBeLessThan(10_000);
      expect(read.body.latestSeq).toBe(2);
      expect(read.body.controls.map((c: { kind: string }) => c.kind)).toEqual([
        "steering.note",
        "pause",
      ]);
      expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
    }
  });
});

describe("the refusals of the control read", () => {
  it("answers 401 for no token, a wrong token and a bench that is not there, and holds nothing", async () => {
    writeRecord(v3Record());
    const url = "/api/hooks/delivery-controls?projectId=demo&wait=5000";
    const reads = [
      request(v3.app).get(`${url}&benchId=1`),
      request(v3.app).get(`${url}&benchId=1`).set("Authorization", "Bearer not-the-token"),
      request(v3.app).get(`${url}&benchId=99`).set("Authorization", `Bearer ${v3.token}`),
    ];
    for (const read of reads) {
      const res = await read;
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: "A valid delivery token is required",
        code: "UNAUTHORIZED",
      });
      expect(hasDeliveryControlWaiter(v3.bench)).toBe(false);
    }
  });

  it.each(["-1", "x", "1.5"])("answers 400 INVALID_QUERY for the cursor %j", async (after) => {
    const read = await request(v3.app)
      .get(`/api/hooks/delivery-controls?projectId=demo&benchId=1&after=${after}`)
      .set("Authorization", `Bearer ${v3.token}`);
    expect(read.status).toBe(400);
    expect(read.body).toMatchObject({ code: "INVALID_QUERY", field: "after" });
  });
});

describe("SB-TC-101: a control reaches a held read", () => {
  it("SB-TC-101 each of 20 controls reaches a held read within 2 seconds", async () => {
    writeRecord(v3Record());
    for (let seq = 1; seq <= 20; seq++) {
      const held = await holdRead(seq - 1);
      const sentAt = performance.now();
      const arrival = held.reply.then((reply) => ({ reply, ms: performance.now() - sentAt }));
      await sendNote(`Message ${seq}`);
      const { reply, ms } = await arrival;
      expect(seqsOf(reply)).toEqual([seq]);
      expect(reply.body.latestSeq).toBe(seq);
      expect(ms).toBeLessThan(2_000);
    }
  });
});

// ── DCB-WU-012: the controls of the operator over a whole delivery ──

async function readKinds(after = 0): Promise<Array<Record<string, unknown>>> {
  const read = await kernelRead(after);
  expect(read.status).toBe(200);
  return read.body.controls as Array<Record<string, unknown>>;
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
    const host = v3.openHostSession();
    writeRecord(v3Record({ phase: "paused" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    expect((await readKinds()).map((control) => control.kind)).toEqual(["resume"]);
    expect(launches.requests).toEqual([]);
    expect(v3.bench.deliverySessionId).toBe(host);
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
    let view = await request(v3.app).get(`${BASE}/view`);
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
    view = await request(v3.app).get(`${BASE}/view`);
    expect(view.body.controls).toEqual([]);
    expect(view.body.history.map((c: { control_seq: number }) => c.control_seq)).toEqual([4, 5, 6]);
    // A restart keeps them too: the store went to state.json.
    expect(
      v3.persisted()?.deliveryV3Controls?.handled?.map((entry) => entry.control.control_seq),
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
    const view = await request(v3.app).get(`${BASE}/view`);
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
      expect(v3.persisted()?.deliveryV3Controls).toBeUndefined();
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
    expect(launches.requests).toHaveLength(1);
    expect(launches.requests).toMatchObject([{ descriptor: { resume: "demo-delivery-3" } }]);
    v3.token = at(launches.requests, 0).descriptor.token;
    expect((await readKinds()).map((control) => control.kind)).toEqual(["resume"]);
  });

  it("test_dcb_tc_105_a_resume_in_wound_down_with_a_live_session_starts_none_and_writes_nothing", async () => {
    v3.openHostSession();
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "DELIVERY_SESSION_LIVE", state: "wound_down" });
    expect(launches.requests).toEqual([]);
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_012_an_invalid_resume_in_wound_down_starts_no_host_session_and_writes_nothing", async () => {
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: "WU-1", data: {} });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_CONTROL");
    expect(launches.requests).toEqual([]);
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_012_a_host_that_started_gets_its_resume_when_the_record_is_not_v3_after_the_start", async () => {
    writeRecord(v3Record({ phase: "wound_down" }));
    launches.start = async () => {
      // The read after the start finds no record of contract 3.
      fs.rmSync(path.join(v3.specFolder, "delivery-observation.json"));
      return { sessionId: "host-2" };
    };
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1, sessionId: "host-2" });
    expect(v3.bench.deliveryV3Controls?.controls.map((entry) => entry.control.kind)).toEqual([
      "resume",
    ]);
  });

  it("test_dcb_tc_105_a_host_that_does_not_start_leaves_no_resume", async () => {
    launches.start = () => Promise.reject(new Error("no agent"));
    writeRecord(v3Record({ phase: "wound_down" }));
    const res = await postControl({ kind: "resume", target: null, data: {} });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("DELIVERY_LAUNCH_FAILED");
    expect(storedCount()).toBe(0);
    v3.token = at(launches.requests, 0).descriptor.token;
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
  });
});
