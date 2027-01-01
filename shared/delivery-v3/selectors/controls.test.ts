// The phase table and the status of a control (DCB-WU-009, DCB-TC-091).
import { assert, describe, expect, it } from "vitest";
import {
  V3_CONTROL_KINDS,
  V3_CONTROL_KINDS_3_0,
  V3_CONTROL_KINDS_3_1,
  V3_CONTROL_KINDS_3_4,
  V3_PHASES,
} from "../contract";
import {
  V3_CONTROL_PHASES,
  contractAvailability,
  controlAvailability,
  controlStatus,
  controlsAvailability,
  isV3ControlKind,
  takesAdjustments,
} from "./controls";
import { v3ControlsOf as controlsOf } from "../../test/delivery-v3.js";

describe("DCB-TC-091: the controls that each phase permits", () => {
  it("test_dcb_tc_091_each_of_the_nine_phases_permits_its_kinds_and_says_why_for_the_rest", () => {
    expect(V3_PHASES).toHaveLength(9);
    for (const phase of V3_PHASES) {
      const availability = controlsAvailability({ phase });
      for (const kind of V3_CONTROL_KINDS) {
        const entry = availability[kind];
        expect(entry.available, `${kind} in ${phase}`).toBe(
          V3_CONTROL_PHASES[kind].includes(phase),
        );
      }
      // A kind that the phase does not permit says why.
      const refused = V3_CONTROL_KINDS.filter((each) => !V3_CONTROL_PHASES[each].includes(phase));
      for (const kind of refused) {
        const entry = availability[kind];
        assert(!entry.available);
        expect(entry.reason).toContain(`does not permit ${kind}`);
        expect(entry.reason).toContain(phase.replaceAll("_", " "));
      }
    }
  });

  it("test_dcb_tc_091_the_phase_complete_permits_no_control", () => {
    for (const kind of V3_CONTROL_KINDS) {
      expect(controlAvailability("complete", kind).available).toBe(false);
    }
    expect(controlAvailability("complete", "pause")).toEqual({
      available: false,
      reason:
        "The phase complete does not permit pause. It is open in the phases running or verifying.",
    });
  });

  it("dcb_wu_009_the_plan_controls_are_open_only_while_the_plan_waits_for_confirmation", () => {
    for (const phase of V3_PHASES) {
      const open = phase === "awaiting_confirmation";
      expect(controlAvailability(phase, "plan.confirm").available).toBe(open);
      expect(controlAvailability(phase, "plan.edit").available).toBe(open);
    }
  });

  it("dcb_wu_012_a_resume_is_open_in_the_phases_paused_and_wound_down_only", () => {
    for (const phase of V3_PHASES) {
      expect(controlAvailability(phase, "resume").available, phase).toBe(
        phase === "paused" || phase === "wound_down",
      );
    }
  });

  it("dcb_wu_009_knows_the_kinds_of_contract_3_only", () => {
    expect(isV3ControlKind("plan.edit")).toBe(true);
    expect(isV3ControlKind("fix.add")).toBe(true);
    expect(isV3ControlKind("merge.request")).toBe(false);
    expect(isV3ControlKind("policy.accept")).toBe(false);
    expect(isV3ControlKind(3)).toBe(false);
  });
});

describe("DCB-WU-035: the kinds that a later minor adds", () => {
  it.each([...V3_CONTROL_KINDS_3_1, ...V3_CONTROL_KINDS_3_4])(
    "dcb_wu_035_%s_is_open_where_a_steering_note_is",
    (kind) => {
      for (const phase of V3_PHASES) {
        expect(controlAvailability(phase, kind).available, phase).toBe(
          phase !== "wound_down" && phase !== "complete",
        );
      }
    },
  );

  it("dcb_wu_035_a_record_has_adjustments_from_contract_3_1_0_on", () => {
    const takes = (contract: string) => takesAdjustments({ contract });
    expect(["3.0.0", "3.0.7", "3.1.0", "3.12.0"].map(takes)).toEqual([false, false, true, true]);
  });

  it("dcb_wu_035_a_delivery_takes_the_kinds_of_its_own_contract_only", () => {
    const taken = (contract: string) =>
      V3_CONTROL_KINDS.filter((kind) => contractAvailability({ contract }, kind).available);
    expect(taken("3.0.0")).toEqual([...V3_CONTROL_KINDS_3_0]);
    const since31 = [...V3_CONTROL_KINDS_3_0, ...V3_CONTROL_KINDS_3_1];
    expect(taken("3.1.0")).toEqual(since31);
    expect(taken("3.3.0")).toEqual(since31);
    expect(taken("3.4.0")).toEqual([...V3_CONTROL_KINDS]);
    expect(contractAvailability({ contract: "3.3.0" }, "finding.leave")).toEqual({
      available: false,
      reason:
        "A delivery of contract 3.3.0 does not take finding.leave. It is open from contract 3.4.0.",
    });
    expect(contractAvailability({ contract: "3.0.0" }, "fix.add")).toEqual({
      available: false,
      reason: "A delivery of contract 3.0.0 does not take fix.add. It is open from contract 3.1.0.",
    });
  });
});

describe("controlStatus", () => {
  it("dcb_wu_009_is_sent_until_the_handled_seq_reaches_the_control", () => {
    expect(controlStatus(controlsOf(2), 3)).toEqual({ status: "sent" });
    expect(controlStatus(controlsOf(3), 3)).toEqual({ status: "applied" });
  });

  it("dcb_wu_009_is_refused_with_the_reason_of_controls_refused", () => {
    const refused = [
      {
        source: "bench" as const,
        seq: 3,
        kind: "plan.confirm",
        reason: "the plan changed",
        at: "2026-12-15T09:00:00Z",
      },
      {
        source: "session" as const,
        seq: 2,
        kind: "pause",
        reason: "not the bench",
        at: "2026-12-15T09:00:00Z",
      },
    ];
    expect(controlStatus(controlsOf(4, refused), 3)).toEqual({
      status: "refused",
      reason: "the plan changed",
    });
    // A refusal of a control of the session is not one of the bench.
    expect(controlStatus(controlsOf(4, refused), 2)).toEqual({ status: "applied" });
  });
});
