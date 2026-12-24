// POST .../delivery/v3/plan-confirm and the plan.edit of a role over a bench
// workspace on disk (DCB-WU-009; DCB-TC-038, DCB-TC-040, DCB-TC-043,
// DCB-TC-044).
//
// What runs for real: the plan route, the v3 control route, the control read
// of the delivery hooks, the record service and the v3 control store. The bench manager, the state file write, the terminal
// service and the operator's git identity are stand-ins.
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

import deliveryV3PlanRouter from "./delivery-v3-plan.js";
import { useV3Bench } from "../test/delivery-v3-bench.js";
import { deliveryV3Record } from "../../shared/test/delivery.js";

const v3 = useV3Bench(deliveryV3PlanRouter);
const { writeRecord, postControl, kernelRead, storedCount } = v3;
const postConfirm = (body: unknown) => v3.post("plan-confirm", body);

beforeEach(() => {
  persisted.length = 0;
});

// The record of a delivery that waits for the confirmation of the plan `hash`.
function v3Record(patch: Partial<DeliveryV3Record> = {}, hash = "plan-A"): DeliveryV3Record {
  const base = deliveryV3Record();
  return {
    ...base,
    phase: "awaiting_confirmation",
    plan: { ...base.plan, hash, confirmed: false },
    ...patch,
  };
}

describe("POST /v3/plan-confirm", () => {
  it("test_dcb_tc_038_the_kernel_reads_one_plan_confirm_with_the_override_the_budget_the_mode_and_the_hash", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [{ unit: "WU-003", model: "model-b", effort: "medium" }],
      soft_budget_usd: 60,
      mode: "auto",
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ control_seq: 1 });
    const read = await kernelRead(0);
    expect(read.body.controls).toHaveLength(1);
    expect(read.body.controls[0]).toMatchObject({
      kind: "plan.confirm",
      target: null,
      data: {
        plan_hash: "plan-A",
        overrides: [{ unit: "WU-003", model: "model-b", effort: "medium" }],
        soft_budget_usd: 60,
        mode: "auto",
      },
    });
  });

  it("test_dcb_tc_043_answers_409_plan_changed_and_writes_no_control", async () => {
    writeRecord(v3Record({}, "plan-B"));
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "PLAN_CHANGED", plan_hash: "plan-B" });
    expect(storedCount()).toBe(0);
    expect(persisted).toEqual([]);
    expect((await kernelRead(0)).body).toEqual({ controls: [], latestSeq: 0 });
  });

  it("test_dcb_tc_044_a_confirmation_with_no_change_and_no_budget_sends_empty_overrides", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(res.status).toBe(201);
    const read = await kernelRead(0);
    // Contract 3.0.0 has a number for the soft budget, and reads 0 as none.
    expect(read.body.controls[0].data).toEqual({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: 0,
      mode: "attended",
    });
  });

  it("test_dcb_tc_044_a_soft_budget_of_minus_5_answers_400_and_writes_no_control", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: -5,
      mode: "attended",
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "soft_budget_usd" });
    expect(storedCount()).toBe(0);
  });

  it.each([
    ["no hash", { overrides: [], soft_budget_usd: null, mode: "auto" }, "plan_hash"],
    [
      "another key",
      { plan_hash: "plan-A", overrides: [], soft_budget_usd: null, mode: "auto", x: 1 },
      "x",
    ],
    [
      "an override of two keys",
      {
        plan_hash: "plan-A",
        overrides: [{ unit: "WU-001", model: "m" }],
        soft_budget_usd: null,
        mode: "auto",
      },
      "overrides.0",
    ],
    [
      "a mode of another name",
      { plan_hash: "plan-A", overrides: [], soft_budget_usd: null, mode: "fast" },
      "mode",
    ],
    [
      "a budget that is text",
      { plan_hash: "plan-A", overrides: [], soft_budget_usd: "60", mode: "auto" },
      "soft_budget_usd",
    ],
  ])("dcb_wu_009_answers_400_for_%s", async (_name, body, field) => {
    writeRecord(v3Record());
    const res = await postConfirm(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_009_answers_400_for_an_override_of_a_unit_that_the_plan_does_not_hold", async () => {
    writeRecord(v3Record());
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [{ unit: "WU-099", model: "model-b", effort: "high" }],
      soft_budget_usd: null,
      mode: "auto",
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "overrides.0.unit" });
    expect(storedCount()).toBe(0);
  });

  it("dcb_wu_009_answers_409_in_a_phase_that_does_not_permit_a_confirmation", async () => {
    writeRecord(v3Record({ phase: "running" }));
    const res = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "auto",
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PHASE_REFUSES");
    expect(storedCount()).toBe(0);
  });
});

describe("DCB-TC-040: the plan.edit of a role", () => {
  it("test_dcb_tc_040_the_kernel_reads_one_plan_edit_and_the_confirmation_then_has_the_new_hash", async () => {
    writeRecord(v3Record());
    const edit = await postControl({
      kind: "plan.edit",
      target: null,
      data: { role: "coder", model: "model-a", effort: "high" },
    });
    expect(edit.status).toBe(201);
    const read = await kernelRead(0);
    expect(read.body.controls).toEqual([
      expect.objectContaining({
        kind: "plan.edit",
        data: { role: "coder", model: "model-a", effort: "high" },
      }),
    ]);
    // The kernel applies the edit and writes a new plan hash. A confirmation
    // of the old hash is refused; one of the new hash goes through.
    writeRecord(v3Record({ controls: { handled_seq: 1, refused: [] } }, "plan-A2"));
    const old = await postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(old.status).toBe(409);
    const confirm = await postConfirm({
      plan_hash: "plan-A2",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
    expect(confirm.body).toEqual({ control_seq: 2 });
    const next = await kernelRead(1);
    expect(
      next.body.controls.map((c: { data: { plan_hash?: string } }) => c.data.plan_hash),
    ).toEqual(["plan-A2"]);
  });
});
