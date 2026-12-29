// POST .../delivery/v3/plan-confirm and the plan.edit of a role over a bench
// workspace on disk (DCB-WU-009; DCB-TC-038, DCB-TC-040, DCB-TC-043,
// DCB-TC-044), and the confirmation of a plan that is proposed during a run
// (DCB-WU-039; DCB-TC-185, DCB-TC-186).
//
// The server runs for real, with its state file. The operator that git names is a
// stand-in.
import { useV3Bench } from "../test/delivery-v3-bench.js";
import { describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";

import deliveryV3PlanRouter from "./delivery-v3-plan.js";
import { deliveryV3Record } from "../../shared/test/delivery.js";
import {
  planHash,
  screenView,
  v3Proposal,
  v3RecordOfProposals,
} from "../../shared/test/delivery-v3.js";

const v3 = useV3Bench(deliveryV3PlanRouter);
const { writeRecord, postControl, kernelRead, storedCount } = v3;
const postConfirm = (body: unknown) => v3.post("plan-confirm", body);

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
    expect(v3.persisted()?.deliveryV3Controls).toBeUndefined();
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

describe("DCB-TC-196: the permission mode of the agents with the plan (#2198)", () => {
  const confirmWith = (permission_mode: unknown) =>
    postConfirm({
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
      permission_mode,
    });
  // The record of the `plan` screen has the figures of a plan that contract 3.2.0 adds.
  const recordOf = (contract: string): DeliveryV3Record => {
    const { record } = screenView("plan");
    return { ...record, contract, plan: { ...record.plan, hash: "plan-A" } };
  };

  it("goes to the kernel in a control of contract 3.3.0", async () => {
    writeRecord(recordOf("3.3.0"));
    expect((await confirmWith("acceptEdits")).status).toBe(201);
    const read = await kernelRead(0);
    expect(read.body.controls[0]).toMatchObject({
      contract: "3.3.0",
      data: { plan_hash: "plan-A", permission_mode: "acceptEdits" },
    });
  });

  it.each([
    ["a mode that no agent has", recordOf("3.3.0"), "plan"],
    ["a mode for a record before contract 3.3.0", recordOf("3.2.0"), "auto"],
    ["bypassPermissions that the record does not have", recordOf("3.3.0"), "bypassPermissions"],
  ])("refuses %s and writes no control", async (_name, record, mode) => {
    writeRecord(record);
    const res = await confirmWith(mode);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_BODY", field: "permission_mode" });
    expect(storedCount()).toBe(0);
  });
});

describe("the confirmation of a plan that is proposed during a run", () => {
  const H1 = planHash("a");
  const H2 = planHash("b");
  const H3 = planHash("c");
  const OF_H3 = v3Proposal({ title: `The spec adds WU-009. Its hash is ${H3}.` });
  const confirmOf = (hash: string, patch: Record<string, unknown> = {}) =>
    postConfirm({
      plan_hash: hash,
      overrides: [],
      soft_budget_usd: 60,
      mode: "auto",
      ...patch,
    });
  const proposing = (patch: Partial<DeliveryV3Record> = {}) => {
    const base = v3RecordOfProposals();
    return {
      ...base,
      mode: "auto" as const,
      cost: { ...base.cost, soft_budget_usd: 60 },
      ...patch,
    };
  };

  it.each(["running", "paused"] as const)(
    "test_dcb_tc_185_in_the_phase_%s_the_control_has_the_hash_of_the_proposal_and_changes_the_plan_only",
    async (phase) => {
      writeRecord(proposing({ phase }));
      const res = await confirmOf(H2);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ control_seq: 1 });
      const read = await kernelRead(0);
      expect(read.body.controls).toEqual([
        expect.objectContaining({
          contract: "3.1.0",
          kind: "plan.confirm",
          target: null,
          data: { plan_hash: H2, overrides: [], soft_budget_usd: 60, mode: "auto" },
        }),
      ]);
    },
  );

  it("dcb_wu_039_a_view_behind_the_record_changes_neither_the_budget_nor_a_mode", async () => {
    writeRecord(proposing());
    const res = await confirmOf(H2, {
      soft_budget_usd: null,
      mode: "attended",
      permission_mode: "manual",
    });
    expect(res.status).toBe(201);
    const read = await kernelRead(0);
    expect(read.body.controls[0].data).toEqual({
      plan_hash: H2,
      overrides: [],
      soft_budget_usd: 60,
      mode: "auto",
    });
  });

  it("dcb_wu_039_a_mode_switch_that_the_kernel_has_not_handled_holds_the_confirmation", async () => {
    writeRecord(proposing({ mode: "attended" }));
    const mode = await postControl({ kind: "mode.switch", target: null, data: { mode: "auto" } });
    expect(mode.status).toBe(201);
    const early = await confirmOf(H2);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("MODE_PENDING");
    expect(storedCount()).toBe(1);
    writeRecord(proposing({ controls: { handled_seq: 1, refused: [] } }));
    expect((await confirmOf(H2)).status).toBe(201);
  });

  it.each([
    [
      "the_hash_of_an_older_proposal",
      [OF_H3],
      H2,
      {},
      409,
      { code: "PLAN_CHANGED", plan_hash: H3 },
    ],
    [
      "the_hash_of_the_confirmed_plan",
      [OF_H3],
      H1,
      {},
      409,
      { code: "PLAN_CHANGED", plan_hash: H3 },
    ],
    [
      "an_override",
      [OF_H3],
      H3,
      { overrides: [{ unit: "WU-003", model: "model-b", effort: "high" }] },
      400,
      { code: "INVALID_BODY", field: "overrides" },
    ],
    [
      "a_proposal_with_no_hash",
      [v3Proposal({ title: "The spec adds WU-009.", reason: "The spec changed." })],
      H3,
      {},
      409,
      { code: "PLAN_HASH_UNREAD" },
    ],
    ["no_proposal", [], H1, {}, 409, { code: "PHASE_REFUSES", phase: "running" }],
  ])(
    "test_dcb_tc_186_refuses_%s_and_writes_no_control",
    async (_name, adjustments, hash, patch, status, body) => {
      writeRecord(proposing({ adjustments }));
      const res = await confirmOf(hash, patch);
      expect(res.status).toBe(status);
      expect(res.body).toMatchObject(body);
      expect(storedCount()).toBe(0);
    },
  );

  it("dcb_wu_039_answers_409_for_a_proposal_in_a_phase_that_takes_no_confirmation", async () => {
    writeRecord(proposing({ phase: "winding_down" }));
    const res = await confirmOf(H2);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PHASE_REFUSES");
    expect(storedCount()).toBe(0);
  });
});
