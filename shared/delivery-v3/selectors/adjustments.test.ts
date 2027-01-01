// The adjustments of a delivery of contract 3.1.0 (DCB-WU-036): which state
// filter holds each one, their order, their counts and the facts of an entry.
import { describe, expect, it } from "vitest";
import { adjustmentCounts, findingsToReview, selectAdjustments } from "./adjustments";
import type { DeliveryV3Adjustment } from "../contract";
import { deliveryAdjustment } from "../../test/delivery-v3";

const stateOf = (kind: string, effect: string, ref: string | null = null) =>
  selectAdjustments({ adjustments: [deliveryAdjustment({ kind, effect, ref })] }).entries[0]?.state;

describe("the state of an adjustment", () => {
  it.each([
    ["plan", "proposed"],
    ["plan", "refused"],
    ["unit", "asked"],
    ["bug", "fix_unit"],
    ["finding", "issue"],
  ])("dcb_tc_170_a_%s_with_the_effect_%s_and_no_reference_is_open", (kind, effect) => {
    expect(stateOf(kind, effect)).toBe("open");
  });

  it("dcb_tc_170_a_notice_is_in_notices_and_each_other_entry_is_closed", () => {
    expect(stateOf("finding", "notice")).toBe("notices");
    expect(stateOf("finding", "issue", "demo#12")).toBe("closed");
    expect(stateOf("bug", "met")).toBe("closed");
    expect(stateOf("bug", "issue")).toBe("closed");
    expect(stateOf("unit", "proposed")).toBe("closed");
    expect(stateOf("case", "fix_unit")).toBe("closed");
  });

  it("dcb_tc_168_an_effect_of_a_later_minor_version_is_closed", () => {
    expect(stateOf("audit", "queued")).toBe("closed");
  });
});

describe("selectAdjustments", () => {
  it("dcb_tc_169_lists_the_newest_first_and_of_one_time_by_the_id", () => {
    const { entries } = selectAdjustments({
      adjustments: [
        deliveryAdjustment({ id: "adj-1", at: "2026-12-15T09:00:00Z" }),
        deliveryAdjustment({ id: "adj-10", at: "2026-12-15T11:00:00+01:00" }),
        deliveryAdjustment({ id: "adj-3", at: "2026-12-15T10:30:00Z" }),
        deliveryAdjustment({ id: "adj-2", at: "2026-12-15T10:00:00Z" }),
      ],
    });
    expect(entries.map((entry) => entry.id)).toEqual(["adj-3", "adj-2", "adj-10", "adj-1"]);
  });

  it("dcb_wu_036_gives_a_row_the_first_line_of_the_title_only", () => {
    const { entries } = selectAdjustments({
      adjustments: [deliveryAdjustment({ title: "The strip\nshows no count" })],
    });
    expect(entries[0]).toMatchObject({
      title: "The strip\nshows no count",
      titleLine: "The strip",
    });
  });

  it("dcb_tc_169_gives_a_fact_for_each_field_that_is_not_null", () => {
    const { entries } = selectAdjustments({
      adjustments: [deliveryAdjustment({ title: null, text: "A stale name.", anchor: "a.ts:1" })],
    });
    expect(entries[0]).toMatchObject({ titleLine: null, authorText: "no author" });
    expect(entries[0]?.facts).toEqual([
      { label: "ID", value: "adj-1" },
      { label: "Source", value: "agent" },
      { label: "Place", value: "a.ts:1" },
      { label: "Text", value: "A stale name." },
    ]);
  });

  it("dcb_tc_168_adds_a_kind_of_a_later_minor_version_to_the_kinds", () => {
    const model = selectAdjustments({
      adjustments: [deliveryAdjustment({ kind: "audit", effect: "queued" })],
    });
    expect(model.kinds).toEqual(["bug", "unit", "case", "plan", "finding", "audit"]);
    expect(model.entries[0]).toMatchObject({ kindText: "audit", effectText: "queued" });
  });

  it("dcb_tc_170_counts_each_state", () => {
    const record = {
      adjustments: ["asked", "notice", "notice", "met"].map((effect, index) =>
        deliveryAdjustment({ id: `adj-${index}`, effect }),
      ),
    };
    expect(selectAdjustments(record).counts).toEqual({ open: 1, notices: 2, closed: 1, all: 4 });
  });

  it("gives an entry the severity of a finding, and none for a bug", () => {
    const { entries } = selectAdjustments({
      adjustments: [
        deliveryAdjustment({ id: "adj-1", severity: "medium" }),
        deliveryAdjustment({ id: "adj-2", kind: "bug", severity: "medium" }),
      ],
    });
    expect(entries.map((entry) => entry.severity)).toEqual(["medium", null]);
  });

  it("gives the mark of a finding as facts, also with no action", () => {
    const factsWith = (action: string | null, reason: string | null) =>
      selectAdjustments({
        adjustments: [deliveryAdjustment({ needs_person: { action, reason } })],
      }).entries[0]?.facts.slice(2);
    expect(factsWith("Rotate the key", "It is in the log")).toEqual([
      { label: "Needs a person", value: "Rotate the key" },
      { label: "Why", value: "It is in the log" },
    ]);
    expect(factsWith(null, null)).toEqual([
      { label: "Needs a person", value: "The agent names no action." },
    ]);
  });
});

describe("the findings that wait for a review", () => {
  const phase = "running" as const;
  const idsOf = (adjustments: DeliveryV3Adjustment[]) =>
    findingsToReview({ adjustments, phase }).map((finding) => finding.id);

  it("lists a marked finding first, then the higher severity, then the newer one", () => {
    const at = (hour: number) => `2026-12-15T${hour}:00:00Z`;
    expect(
      idsOf([
        deliveryAdjustment({ id: "low-new", severity: "low", at: at(15) }),
        deliveryAdjustment({ id: "medium-old", severity: "medium", at: at(10) }),
        deliveryAdjustment({ id: "none", at: at(16) }),
        deliveryAdjustment({ id: "medium-new", severity: "medium", at: at(11) }),
        deliveryAdjustment({
          id: "low-marked",
          severity: "low",
          at: at(9),
          needs_person: { action: "Tell the team", reason: null },
        }),
      ]),
    ).toEqual(["low-marked", "medium-new", "medium-old", "low-new", "none"]);
  });

  it("holds a finding that is a notice only, and none of a complete delivery", () => {
    const notice = deliveryAdjustment({ id: "notice" });
    const adjustments = [
      notice,
      deliveryAdjustment({ id: "left", effect: "left" }),
      deliveryAdjustment({ id: "asked", effect: "asked" }),
      deliveryAdjustment({ id: "bug", kind: "bug" }),
    ];
    expect(idsOf(adjustments)).toEqual(["notice"]);
    expect(findingsToReview({ adjustments, phase: "complete" })).toEqual([]);
  });

  it("names a finding with no title by the first line of its text, or by its id", () => {
    const titleWith = (text: string | null) =>
      findingsToReview({ adjustments: [deliveryAdjustment({ text })], phase })[0]?.title;
    expect(titleWith("A stale name.\nIt is in the parser.")).toBe("A stale name.");
    expect(titleWith(null)).toBe("adj-1");
  });

  it("counts the open adjustments and the findings to review", () => {
    const adjustments = ["asked", "notice", "left"].map((effect) => deliveryAdjustment({ effect }));
    expect(adjustmentCounts({ adjustments, phase })).toEqual({
      total: 2,
      text: "1 open, 1 finding to review",
    });
  });
});
