// The phase table and the status of a control (DCB-WU-009, DCB-TC-091).
import { assert, describe, expect, it } from "vitest";
import { V3_CONTROL_KINDS, V3_PHASES, type DeliveryV3Record } from "../contract";
import {
  V3_CONTROL_PHASES,
  controlAvailability,
  controlStatus,
  controlsAvailability,
  isV3ControlKind,
} from "./controls";

function controlsOf(
  handledSeq: number,
  refused: DeliveryV3Record["controls"]["refused"] = [],
): Pick<DeliveryV3Record, "controls"> {
  return { controls: { handled_seq: handledSeq, refused } };
}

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

  it("dcb_wu_009_knows_the_kinds_of_contract_3_0_0_only", () => {
    expect(isV3ControlKind("plan.edit")).toBe(true);
    expect(isV3ControlKind("merge.request")).toBe(false);
    expect(isV3ControlKind("policy.accept")).toBe(false);
    expect(isV3ControlKind(3)).toBe(false);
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
