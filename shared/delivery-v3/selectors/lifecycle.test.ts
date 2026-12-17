// The controls of the operator over a whole delivery (DCB-WU-012): what the
// bar offers in each phase, and the state of each control that the bench sent
// (DCB-TC-093).
import { describe, expect, it } from "vitest";
import { V3_PHASES, type DeliveryV3Control, type DeliveryV3Record } from "../contract";
import {
  APPROVAL_REQUEST,
  canApprove,
  canSteer,
  controlStateText,
  controlSummary,
  lastControlOf,
  selectControlEntries,
  selectLifecycleActions,
} from "./lifecycle";

const AT = "2026-12-15T09:40:00Z";

function control(seq: number, kind: DeliveryV3Control["kind"], data = {}): DeliveryV3Control {
  return {
    contract: "3.0.0",
    control_seq: seq,
    at: AT,
    author: "Ada",
    kind,
    target: null,
    data,
  } as DeliveryV3Control;
}

function controlsOf(
  handledSeq: number,
  refused: DeliveryV3Record["controls"]["refused"] = [],
): Pick<DeliveryV3Record, "controls"> {
  return { controls: { handled_seq: handledSeq, refused } };
}

describe("the offer of the bar", () => {
  it("dcb_wu_012_each_phase_offers_its_controls_and_complete_offers_none", () => {
    const kinds = (phase: DeliveryV3Record["phase"]) =>
      selectLifecycleActions({ phase, mode: "attended" }).map((action) => action.kind);
    expect(kinds("running")).toEqual(["mode.switch", "pause", "wind_down"]);
    expect(kinds("paused")).toEqual(["mode.switch", "resume", "wind_down"]);
    expect(kinds("wound_down")).toEqual(["resume"]);
    expect(kinds("complete")).toEqual([]);
    expect(canSteer({ phase: "complete" })).toBe(false);
    expect(canSteer({ phase: "wound_down" })).toBe(false);
    expect(canSteer({ phase: "running" })).toBe(true);
  });

  it("test_dcb_tc_087_the_switch_goes_to_the_other_mode", () => {
    const [attended] = selectLifecycleActions({ phase: "running", mode: "attended" });
    expect(attended).toEqual({
      kind: "mode.switch",
      label: "Switch to auto mode",
      request: { kind: "mode.switch", target: null, data: { mode: "auto" } },
    });
    const [auto] = selectLifecycleActions({ phase: "running", mode: "auto" });
    expect(auto?.request.data).toEqual({ mode: "attended" });
  });

  it("test_dcb_tc_092_the_final_approval_is_open_in_awaiting_approval_only", () => {
    for (const phase of V3_PHASES) {
      expect(canApprove({ phase }), phase).toBe(phase === "awaiting_approval");
    }
    expect(APPROVAL_REQUEST).toEqual({ kind: "approval", target: null, data: {} });
  });
});

describe("DCB-TC-093: the state of each control that the bench sent", () => {
  const sent = [
    control(4, "pause"),
    control(5, "mode.switch", { mode: "auto" }),
    control(6, "wind_down"),
  ];

  it("test_dcb_tc_093_with_handled_seq_3_each_control_is_sent", () => {
    const entries = selectControlEntries(controlsOf(3), { controls: sent, history: sent });
    expect(entries.map((entry) => [entry.seq, entry.status])).toEqual([
      [4, "sent"],
      [5, "sent"],
      [6, "sent"],
    ]);
  });

  it("test_dcb_tc_093_with_handled_seq_6_and_5_refused_4_and_6_are_applied_and_5_refused", () => {
    const record = controlsOf(6, [
      { source: "bench", seq: 5, kind: "mode.switch", reason: "auto already", at: AT },
    ]);
    // The view lists no pending control now; the history keeps the three.
    const entries = selectControlEntries(record, { controls: [], history: sent });
    expect(entries.map((entry) => [entry.seq, entry.status, entry.reason])).toEqual([
      [4, "applied", null],
      [5, "refused", "auto already"],
      [6, "applied", null],
    ]);
    expect(controlStateText(entries[1] as (typeof entries)[number])).toBe(
      "The kernel refused mode.switch to auto: auto already",
    );
    expect(lastControlOf(entries, "wind_down")?.seq).toBe(6);
    expect(lastControlOf(entries, "approval")).toBeNull();
  });

  it("dcb_wu_012_a_control_of_this_page_that_the_view_does_not_list_yet_shows_once", () => {
    const entries = selectControlEntries(controlsOf(3), {
      controls: [sent[0] as DeliveryV3Control],
      history: [sent[0] as DeliveryV3Control],
      own: [
        { seq: 4, request: { kind: "pause", target: null, data: {} } },
        { seq: 7, request: { kind: "resume", target: null, data: {} } },
      ],
    });
    expect(entries.map((entry) => [entry.seq, entry.kind])).toEqual([
      [4, "pause"],
      [7, "resume"],
    ]);
  });

  it("dcb_wu_012_names_what_each_control_asks", () => {
    expect(controlSummary("steering.note", null, { note: "n", units: [] })).toBe(
      "steering.note to each unit",
    );
    expect(controlSummary("steering.note", null, { note: "n", units: ["WU-003", "WU-004"] })).toBe(
      "steering.note to WU-003, WU-004",
    );
    expect(controlSummary("decision.answer", "D-1", { option: "a" })).toBe(
      "decision.answer of D-1",
    );
    expect(controlSummary("thread.message", null, { text: "t" })).toBe("thread.message");
    expect(controlSummary("approval", null, {})).toBe("approval");
    expect(controlSummary("settings.set", null, { open_cap: 6 })).toBe(
      "settings.set to open cap 6",
    );
  });
});
