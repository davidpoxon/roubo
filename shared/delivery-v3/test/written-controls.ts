// One control of each kind, as the routes of the bench write them. The
// contract test gives each one to the validator of Roubo. The schema agreement
// guard (scripts/schema-agreement-guard.ts) gives each one to the copied
// control schema of each contract that has its kind.
import {
  DELIVERY_V3_CONTRACT,
  type DeliveryV3Contract,
  type DeliveryV3Control,
  type DeliveryV3ControlKind,
} from "../contract";

export const WRITTEN_AT = "2026-12-15T09:40:00Z";

export const WRITTEN_CONTROL_DATA: Record<
  DeliveryV3ControlKind,
  { target: string | null; data: object }
> = {
  "plan.confirm": {
    target: null,
    data: {
      plan_hash: "plan-7f3a",
      overrides: [{ unit: "WU-002", model: "model-b", effort: "high" }],
      soft_budget_usd: 20,
      mode: "attended",
    },
  },
  "plan.edit": { target: null, data: { role: "coder", model: "model-a", effort: "low" } },
  "decision.answer": { target: "D-1", data: { option: "On the control", reason: "It is closest" } },
  "decision.overturn": { target: "D-2", data: { text: "Use a notice", reason: "It lasts" } },
  "review.accept": { target: "D-3", data: { summary: "Fine as taken" } },
  "thread.message": { target: null, data: { text: "Why is WU-005 above WU-004?" } },
  "steering.note": { target: null, data: { note: "Keep the board dense", units: ["WU-003"] } },
  "mode.switch": { target: null, data: { mode: "auto" } },
  "ledger.accept": { target: null, data: { digest: "sha256-1" } },
  "settings.set": { target: null, data: { open_cap: 4, round_limit: 2 } },
  pause: { target: null, data: { reason: "Lunch" } },
  resume: { target: null, data: {} },
  wind_down: { target: null, data: {} },
  approval: { target: null, data: { reason: "The gate passed" } },
  "fix.add": {
    target: null,
    data: { gate: "WU-007", ref: "TC-012", title: "The strip shows no count", text: "" },
  },
  "finding.promote": { target: null, data: { adjustment: "adj-1" } },
  "finding.leave": { target: null, data: { adjustment: "adj-1", reason: "It is known" } },
  "steering.withdraw": { target: null, data: { directive: "dir-1" } },
};

export function writtenControl(
  kind: DeliveryV3ControlKind,
  contract: DeliveryV3Contract = DELIVERY_V3_CONTRACT,
): DeliveryV3Control {
  return {
    contract,
    control_seq: 1,
    at: WRITTEN_AT,
    kind,
    ...WRITTEN_CONTROL_DATA[kind],
    author: "operator@example.com",
  } as DeliveryV3Control;
}
