// POST .../delivery/v3/ledger-accept over a bench workspace on disk
// (DCB-WU-030; DCB-TC-129, DCB-TC-130, DCB-TC-131).
//
// What runs for real: the ledger route, the v3 control route, the control read
// of the delivery hooks, the record service and the v3 control store. The
// bench manager, the state file write, the terminal service and the
// operator's git identity are stand-ins.
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedBench } from "@roubo/shared";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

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
}));

vi.mock("../services/git-helpers.js", () => ({
  resolveGitIdentity: vi.fn(),
}));

import deliveryV3LedgerRouter from "./delivery-v3-ledger.js";
import { useV3Bench } from "../test/delivery-v3-bench.js";
import { deliveryV3Record } from "../../shared/test/delivery.js";

const v3 = useV3Bench(deliveryV3LedgerRouter);
const { writeRecord, postControl, kernelRead, storedCount } = v3;
const postAccept = (body: unknown) => v3.post("ledger-accept", body);

beforeEach(() => {
  persisted.length = 0;
});

type Pending = NonNullable<DeliveryV3Record["ledger"]["pending"]>;

// A change of the ledger with `digest`, with no error unless one is given.
function pendingOf(digest: string, error: string | null = null): Pending {
  return {
    digest,
    since: "2026-12-15T09:57:00.000Z",
    error,
    changes: [
      { path: "units.WU-007.status", before: "open", after: "planned" },
      { path: "units.WU-007.round", before: 2, after: 0 },
      { path: "settings.round_limit", before: 3, after: 4 },
    ],
  };
}

// The record of a running delivery whose ledger holds `pending`.
function v3Record(
  pending: Pending | null,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  const base = deliveryV3Record();
  return { ...base, phase: "running", ledger: { pending, repairs: 2 }, ...patch };
}

describe("POST /v3/ledger-accept", () => {
  it("test_dcb_tc_129_the_kernel_reads_one_ledger_accept_with_the_digest_that_the_view_showed", async () => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    const read = await kernelRead(0);
    expect(read.body.controls).toHaveLength(1);
    expect(read.body.controls[0]).toMatchObject({
      contract: "3.0.0",
      control_seq: 1,
      kind: "ledger.accept",
      target: null,
      author: "Ada Operator",
      data: { digest: "b81d07c" },
    });
  });

  it("test_dcb_tc_130_refuses_each_accept_that_the_record_no_longer_matches_and_writes_no_control", async () => {
    // 1. The record holds D2: an accept of D1 is refused.
    writeRecord(v3Record(pendingOf("D2")));
    const changed = await postAccept({ digest: "D1" });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ code: "LEDGER_CHANGED", digest: "D2" });
    expect(storedCount()).toBe(0);

    // 2. The record holds no change: an accept of D2 is refused.
    writeRecord(v3Record(null));
    const none = await postAccept({ digest: "D2" });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe("NO_PENDING");
    expect(storedCount()).toBe(0);

    // 3. The record holds D3 with an error: an accept of D3 is refused.
    const error = 'units.WU-007.status cannot go from "published" to "planned".';
    writeRecord(v3Record(pendingOf("D3", error)));
    const invalid = await postAccept({ digest: "D3" });
    expect(invalid.status).toBe(409);
    expect(invalid.body).toMatchObject({ code: "LEDGER_INVALID", ledger_error: error });
    expect(invalid.body.error).not.toContain(error);
    expect(storedCount()).toBe(0);
    expect(persisted).toEqual([]);
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });

    // 4. The record holds D2 with no error: the accept of D2 goes through.
    writeRecord(v3Record(pendingOf("D2")));
    const accepted = await postAccept({ digest: "D2" });
    expect(accepted.status).toBe(201);
    expect(accepted.body).toEqual({ control_seq: expect.any(Number) });
    const read = await kernelRead(0);
    expect(read.body.controls).toEqual([
      expect.objectContaining({ kind: "ledger.accept", data: { digest: "D2" } }),
    ]);
  });

  it("test_dcb_tc_131_a_change_with_an_error_answers_ledger_invalid_and_writes_no_control", async () => {
    writeRecord(v3Record(pendingOf("b81d07c", "The ledger has no such transition.")));
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LEDGER_INVALID");
    expect(storedCount()).toBe(0);
  });

  it.each([
    ["no digest", {}, "digest"],
    ["an empty digest", { digest: "" }, "digest"],
    ["a digest that is a number", { digest: 7 }, "digest"],
    ["another key", { digest: "b81d07c", unit: "WU-007" }, "unit"],
  ])("dcb_wu_030_answers_400_for_%s", async (_name, body, field) => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postAccept(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_030_answers_400_for_a_body_that_is_a_list", async () => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postAccept(["b81d07c"]);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "body" });
  });

  it("dcb_wu_030_answers_409_in_a_phase_that_does_not_permit_an_accept", async () => {
    writeRecord(v3Record(pendingOf("b81d07c"), { phase: "complete" }));
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "PHASE_REFUSES", kind: "ledger.accept" });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_030_answers_409_for_a_bench_with_no_v3_record", async () => {
    const res = await postAccept({ digest: "b81d07c" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOT_V3_DELIVERY");
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_030_answers_404_for_no_such_bench", async () => {
    const res = await request(v3.app)
      .post("/api/projects/demo/benches/9/delivery/v3/ledger-accept")
      .send({ digest: "b81d07c" });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });

  it("dcb_wu_030_the_controls_route_sends_a_ledger_accept_to_its_own_route", async () => {
    writeRecord(v3Record(pendingOf("b81d07c")));
    const res = await postControl({
      kind: "ledger.accept",
      target: null,
      data: { digest: "b81d07c" },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("OWN_ROUTE");
    expect(res.body.error).toContain("/v3/ledger-accept");
    expect(storedCount()).toBe(0);
  });
});
