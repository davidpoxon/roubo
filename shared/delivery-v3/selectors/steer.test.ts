// The steering of a delivery (DCB-WU-012, DCB-TC-086): the note of the
// operator, and the directive that the kernel wrote from it.
import { describe, expect, it } from "vitest";
import { DELIVERY_V3_TEXT_MAX, type DeliveryV3Record } from "../contract";
import type { V3ControlEntry } from "./lifecycle";
import { localClockText } from "./run-time";
import {
  EMPTY_NOTE_ERROR,
  NOTE_TOO_LONG_ERROR,
  selectSteer,
  steeringNoteRequest,
  withdrawRequest,
} from "./steer";

const AT = "2026-12-15T09:40:00Z";
// The local hour and minute of a time, as the bench shows it, so the case
// holds in any time zone.
const NOTE_CLOCK = localClockText(AT);

function note(seq: number, text: string, units: string[], status: V3ControlEntry["status"]) {
  return {
    seq,
    kind: "steering.note",
    target: null,
    data: { note: text, units },
    summary: "steering.note",
    title: "Steering note",
    at: AT,
    status,
    reason: null,
  } satisfies V3ControlEntry;
}

const RECORD: Pick<DeliveryV3Record, "contract" | "plan" | "directives" | "units"> = {
  contract: "3.1.0",
  units: [],
  plan: {
    hash: "h",
    confirmed: true,
    parallel_limit: 2,
    est_cost_usd: 0,
    est_minutes: 0,
    est_run_minutes: null,
    roles: {},
    units: ["WU-003", "WU-004"].map((id) => ({
      id,
      title: `Unit ${id}`,
      kind: "code" as const,
      repo: "roubo",
      stack: null,
      depends_on: [],
      role: null,
      model: null,
      effort: null,
      est_cost_usd: 0,
      est_minutes: 0,
    })),
  },
  directives: [
    {
      id: "dir-1",
      source: "bench",
      seq: 1,
      text: "To two units.",
      units: ["WU-003", "WU-004"],
      at: AT,
      withdrawn_at: null,
    },
    {
      id: "dir-2",
      source: "bench",
      seq: 2,
      text: "To each unit.",
      units: [],
      at: AT,
      withdrawn_at: null,
    },
    {
      id: "dir-3",
      source: "session",
      seq: 1,
      text: "From the session.",
      units: [],
      at: AT,
      withdrawn_at: null,
    },
  ],
};

describe("DCB-TC-086: a steering note to chosen units and to each unit", () => {
  it("test_dcb_tc_086_a_note_names_its_units_or_an_empty_units_for_each_unit", () => {
    expect(steeringNoteRequest(" Keep it small ", ["WU-003", "WU-004"])).toEqual({
      ok: true,
      request: {
        kind: "steering.note",
        target: null,
        data: { note: "Keep it small", units: ["WU-003", "WU-004"] },
      },
    });
    expect(steeringNoteRequest("Name the tests", [])).toEqual({
      ok: true,
      request: { kind: "steering.note", target: null, data: { note: "Name the tests", units: [] } },
    });
    expect(steeringNoteRequest("  ", [])).toEqual({ ok: false, error: EMPTY_NOTE_ERROR });
    expect(steeringNoteRequest("x".repeat(DELIVERY_V3_TEXT_MAX + 1), [])).toEqual({
      ok: false,
      error: NOTE_TOO_LONG_ERROR,
    });
  });

  it("test_dcb_tc_086_each_note_shows_the_directive_that_came_from_it", () => {
    const model = selectSteer(RECORD, [
      note(1, "Share the layer", ["WU-003", "WU-004"], "applied"),
      note(2, "Name the tests", [], "applied"),
      note(3, "Not handled yet", ["WU-003"], "sent"),
    ]);
    expect(model.units.map((unit) => unit.id)).toEqual(["WU-003", "WU-004"]);
    expect(
      model.notes.map((entry) => [entry.seq, entry.unitsText, entry.directive?.id ?? null]),
    ).toEqual([
      [3, "WU-003", null],
      [2, "each unit", "dir-2"],
      [1, "WU-003, WU-004", "dir-1"],
    ]);
    // A directive of the session has the same seq as a note, but no note of the bench.
    expect(model.directives.map((directive) => directive.id)).toEqual(["dir-3"]);
    // Each directive says where it came from, with its units.
    expect(model.notes.map((entry) => entry.directive?.fromText ?? null)).toEqual([
      null,
      `from your note of ${NOTE_CLOCK}, each unit`,
      `from your note of ${NOTE_CLOCK}, WU-003, WU-004`,
    ]);
    expect(model.directives.map((directive) => directive.fromText)).toEqual([
      "from the session, each unit",
    ]);
  });

  it("names the day of a note that the bench sent on another day", () => {
    // Built from local calendar parts, so the case holds in any time zone.
    const sent = { ...note(1, "Share the layer", ["WU-003", "WU-004"], "applied") };
    sent.at = new Date(2026, 11, 16, 9, 20).toISOString();
    const sameDay = new Date(2026, 11, 16, 18, 0).toISOString();
    const twoDaysOn = new Date(2026, 11, 18, 8, 0).toISOString();
    expect(selectSteer(RECORD, [sent], sameDay).notes[0]?.directive?.fromText).toBe(
      "from your note of 09:20, WU-003, WU-004",
    );
    expect(selectSteer(RECORD, [sent], twoDaysOn).notes[0]?.directive?.fromText).toBe(
      "from your note of 16 Dec, 09:20, WU-003, WU-004",
    );
  });

  it("names no time for the directive of a note that only this page knows", () => {
    const own = { ...note(1, "Share the layer", ["WU-003", "WU-004"], "applied"), at: null };
    expect(selectSteer(RECORD, [own]).notes[0]?.directive?.fromText).toBe(
      "from your note, WU-003, WU-004",
    );
  });

  it("offers only the units that a note can reach", () => {
    const status = (id: string, value: DeliveryV3Record["units"][number]["status"]) =>
      ({ id, status: value }) as DeliveryV3Record["units"][number];
    for (const closed of ["merged", "skipped", "retired"] as const) {
      const model = selectSteer(
        { ...RECORD, units: [status("WU-003", closed), status("WU-004", "started")] },
        [],
      );
      expect(model.units.map((unit) => unit.id)).toEqual(["WU-004"]);
    }
    for (const open of ["planned", "started", "done"] as const) {
      const model = selectSteer({ ...RECORD, units: [status("WU-003", open)] }, []);
      expect(model.units.map((unit) => unit.id)).toEqual(["WU-003", "WU-004"]);
    }
  });
});

function withdrawal(seq: number, directive: string, status: V3ControlEntry["status"]) {
  return {
    ...note(seq, "", [], status),
    kind: "steering.withdraw",
    data: { directive },
  } satisfies V3ControlEntry;
}

/** RECORD with the directives `ids` withdrawn, each at its time. */
function withdrawnRecord(ids: Record<string, string>) {
  return {
    ...RECORD,
    directives: RECORD.directives.map((directive) => ({
      ...directive,
      withdrawn_at: ids[directive.id] ?? null,
    })),
  };
}

describe("DCB-TC-180: withdrawn directives apart from the live ones", () => {
  it("test_dcb_tc_180_a_withdrawn_directive_is_not_live_also_when_it_came_from_a_note", () => {
    const earlier = "2026-12-15T09:45:00Z";
    const later = "2026-12-15T09:50:00Z";
    const model = selectSteer(withdrawnRecord({ "dir-1": earlier, "dir-3": later }), [
      note(1, "Share the layer", ["WU-003", "WU-004"], "applied"),
      note(2, "Name the tests", [], "applied"),
    ]);
    expect(model.notes.map((entry) => entry.directive?.id)).toEqual(["dir-2"]);
    expect(model.directives).toEqual([]);
    // The last withdrawal first. A directive of the session has no note.
    expect(
      model.withdrawn.map((directive) => [directive.id, directive.withdrawnAt, directive.note]),
    ).toEqual([
      ["dir-3", later, null],
      ["dir-1", earlier, "Share the layer"],
    ]);
    expect(model.withdrawn[1]?.withdrawnText).toBe(localClockText(earlier));
  });

  it("says whether the contract of the delivery can withdraw", () => {
    expect(selectSteer(RECORD, []).withdraws).toBe(true);
    expect(selectSteer({ ...RECORD, contract: "3.0.0" }, []).withdraws).toBe(false);
  });
});

describe("DCB-TC-181: withdraw a live directive", () => {
  it("test_dcb_tc_181_the_control_names_the_directive_and_only_that_directive_carries_it", () => {
    expect(withdrawRequest("dir-1")).toEqual({
      kind: "steering.withdraw",
      target: null,
      data: { directive: "dir-1" },
    });
    const model = selectSteer(RECORD, [
      withdrawal(4, "dir-3", "refused"),
      withdrawal(5, "dir-3", "sent"),
    ]);
    // The last control about the directive.
    expect(model.directives.map((directive) => directive.withdrawal?.seq ?? null)).toEqual([
      5,
      null,
      null,
    ]);
  });
});
