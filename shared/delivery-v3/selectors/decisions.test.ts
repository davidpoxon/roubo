// The decisions of a delivery of contract 3 (DCB-WU-010): the card of each
// decision and the controls that a card sends
// (DCB-TC-081, DCB-TC-082, DCB-TC-083, DCB-TC-084, DCB-TC-085,
// DCB-TC-136).
import { describe, expect, it } from "vitest";
import { validateDeliveryV3Control, type DeliveryV3Control } from "../contract";
import {
  EMPTY_ANSWER_ERROR,
  isImageEvidence,
  GATE_CASE_MET,
  GATE_CASE_NOT_MET,
  NO_OPTION_ERROR,
  answerRequest,
  caseImageName,
  decisionMarkText,
  decisionOptionText,
  decisionSubjectText,
  fixRoundsNote,
  lastDecisionControl,
  overturnRequest,
  reviewAcceptRequest,
  selectDecisionCard,
  selectDecisionCards,
  sentControlText,
  sentDecisions,
  type DecisionRequestBuild,
} from "./decisions";
import { deliveryV3Record } from "../../test/delivery.js";
import { v3Decision, v3Proposal } from "../../test/delivery-v3.js";

// The control that the bench would write for the request, checked against
// the control type of contract 3.0.0.
function asControl(built: DecisionRequestBuild, seq = 1): DeliveryV3Control {
  if (!built.ok) throw new Error(built.error);
  const checked = validateDeliveryV3Control({
    contract: "3.0.0",
    control_seq: seq,
    at: "2026-12-15T09:41:00Z",
    author: "Ada Operator",
    ...built.request,
  });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return checked.data;
}

describe("the images of a visual case", () => {
  const visual = v3Decision({ kind: "gate_case", case: "TC-013", class: "visual" });

  it("has the path of each image, and gives the reason for an absent one", () => {
    const images = { built: "images/a.png", prototype: null, reason: "No prototype" };
    expect(selectDecisionCard({ ...visual, images }).images).toEqual({
      built: "images/a.png",
      prototype: null,
      reason: "No prototype",
    });
  });

  it("names an image by the last part of its path", () => {
    expect(caseImageName("images/tc-013/a.png")).toBe("a.png");
    expect(caseImageName("images\\a.png")).toBe("a.png");
  });

  it("has no image and no reason for a visual case whose record gives none", () => {
    const none = { built: null, prototype: null, reason: null };
    expect(selectDecisionCard(visual).images).toEqual(none);
    expect(selectDecisionCard({ ...visual, images: null }).images).toEqual(none);
    expect(selectDecisionCard({ ...visual, images: { ...none, reason: " " } }).images).toEqual(
      none,
    );
  });

  it("has no images for another class or another kind", () => {
    expect(selectDecisionCard({ ...visual, class: null }).images).toBeNull();
    expect(selectDecisionCard({ ...visual, kind: "choice" }).images).toBeNull();
  });
});

describe("DCB-TC-081: answer a decision card with an option", () => {
  it("test_dcb_tc_081_the_card_has_the_question_the_options_the_evidence_the_rationale_and_the_affected_units", () => {
    const card = selectDecisionCard(v3Decision());
    expect(card).toMatchObject({
      question: "Which name does the record use for its unit?",
      options: ["unit", "unit_id", "subject"],
      evidence: "The other records name it unit.",
      rationale: "One name in each record.",
      affectedUnits: ["WU-005", "WU-006"],
      answerMode: "options",
      open: true,
    });
  });

  it("test_dcb_tc_081_the_second_option_gives_a_decision_answer_with_that_option", () => {
    const card = selectDecisionCard(v3Decision());
    const control = asControl(answerRequest(card, { option: "unit_id" }));
    expect(control).toMatchObject({
      kind: "decision.answer",
      target: "D-7",
      data: { option: "unit_id" },
    });
  });

  it("test_dcb_tc_081_an_answer_with_no_option_or_an_unknown_one_gives_no_control", () => {
    const card = selectDecisionCard(v3Decision());
    expect(answerRequest(card, {})).toEqual({ ok: false, error: NO_OPTION_ERROR });
    expect(answerRequest(card, { option: "id" })).toEqual({ ok: false, error: NO_OPTION_ERROR });
  });

  it("test_dcb_tc_081_a_reason_goes_with_the_option_and_an_empty_one_is_left_out", () => {
    const card = selectDecisionCard(v3Decision());
    expect(asControl(answerRequest(card, { option: "unit", reason: "  " })).data).toEqual({
      option: "unit",
    });
    expect(
      asControl(answerRequest(card, { option: "unit", reason: " Same as WU-004 " })).data,
    ).toEqual({
      option: "unit",
      reason: "Same as WU-004",
    });
  });
});

describe("DCB-TC-082: answer a decision with no options with text", () => {
  const card = selectDecisionCard(v3Decision({ options: [], default: null, rationale: null }));

  it("test_dcb_tc_082_the_card_takes_a_text_and_has_no_rationale", () => {
    expect(card.answerMode).toBe("text");
    expect(card.options).toEqual([]);
    expect(card.rationale).toBeNull();
  });

  it("test_dcb_tc_082_an_empty_text_gives_no_control", () => {
    expect(answerRequest(card, { text: "" })).toEqual({ ok: false, error: EMPTY_ANSWER_ERROR });
    expect(answerRequest(card, { text: "   " })).toEqual({ ok: false, error: EMPTY_ANSWER_ERROR });
  });

  it("test_dcb_tc_082_the_text_gives_a_decision_answer_with_that_text", () => {
    const control = asControl(answerRequest(card, { text: "Use the old name" }));
    expect(control).toMatchObject({
      kind: "decision.answer",
      target: "D-7",
      data: { text: "Use the old name" },
    });
  });
});

describe("DCB-TC-083: accept a review of a decision that an agent took", () => {
  const taken = v3Decision({ status: "taken", by: "agent", answer: "unit_id" });

  it("test_dcb_tc_083_a_taken_decision_of_the_agent_offers_accept_and_overturn", () => {
    const card = selectDecisionCard(taken);
    expect(card).toMatchObject({
      open: true,
      answerMode: null,
      canAcceptReview: true,
      canOverturn: true,
      answer: "unit_id",
      authorText: "the agent",
      overturnOptions: ["unit", "subject"],
    });
  });

  it("test_dcb_tc_083_accept_gives_a_review_accept_with_the_decision_id", () => {
    const control = asControl(reviewAcceptRequest(selectDecisionCard(taken)));
    expect(control).toMatchObject({ kind: "review.accept", target: "D-7", data: {} });
  });

  it("test_dcb_tc_083_once_answered_the_card_keeps_the_same_answer_and_the_same_author", () => {
    const card = selectDecisionCard({ ...taken, status: "answered" });
    expect(card).toMatchObject({ open: false, answer: "unit_id", authorText: "the agent" });
    expect(card.canAcceptReview).toBe(false);
    expect(reviewAcceptRequest(card).ok).toBe(false);
  });
});

describe("DCB-TC-084: overturn a decision that the judge took", () => {
  const taken = v3Decision({
    status: "taken",
    by: "judge",
    options: ["unit", "unit_id"],
    answer: "unit",
  });

  it("test_dcb_tc_084_the_judge_decision_offers_the_other_option_and_the_accept", () => {
    const card = selectDecisionCard(taken);
    expect(card.canAcceptReview).toBe(true);
    expect(card.overturnOptions).toEqual(["unit_id"]);
    expect(card.authorText).toBe("the judge");
  });

  it("test_dcb_tc_084_the_overturn_carries_the_option_and_the_reason", () => {
    const control = asControl(
      overturnRequest(selectDecisionCard(taken), {
        option: "unit_id",
        reason: "The API says unit_id",
      }),
    );
    expect(control).toMatchObject({
      kind: "decision.overturn",
      target: "D-7",
      data: { option: "unit_id", reason: "The API says unit_id" },
    });
  });

  it("test_dcb_tc_084_the_answer_itself_is_no_overturn", () => {
    expect(overturnRequest(selectDecisionCard(taken), { option: "unit" })).toEqual({
      ok: false,
      error: NO_OPTION_ERROR,
    });
  });

  it("overturns a taken decision with no options with a new text and an optional reason", () => {
    const card = selectDecisionCard({ ...taken, options: [], answer: "Keep the old name" });
    expect(
      asControl(overturnRequest(card, { text: " Use the new name ", reason: "It is public" })),
    ).toMatchObject({
      kind: "decision.overturn",
      target: "D-7",
      data: { text: "Use the new name", reason: "It is public" },
    });
    expect(asControl(overturnRequest(card, { text: "Use the new name" }))).toMatchObject({
      data: { text: "Use the new name" },
    });
    expect(overturnRequest(card, { text: " " })).toEqual({ ok: false, error: EMPTY_ANSWER_ERROR });
  });

  it("test_dcb_tc_084_once_overturned_the_card_shows_the_new_answer_by_the_operator", () => {
    const card = selectDecisionCard({
      ...taken,
      status: "overturned",
      answer: "unit_id",
      by: "operator",
    });
    expect(card).toMatchObject({
      open: false,
      answer: "unit_id",
      authorText: "you",
      canOverturn: false,
    });
  });

  it("test_dcb_tc_084_the_control_shows_as_sent_then_applied_or_refused_with_the_reason", () => {
    const record = deliveryV3Record();
    const own = [{ seq: 4, kind: "decision.overturn" }];
    const sent = lastDecisionControl({ controls: { handled_seq: 3, refused: [] } }, [], "D-7", own);
    expect(sent).toMatchObject({ seq: 4, status: "sent" });
    if (sent === null) throw new Error("no control");
    expect(sentControlText(sent)).toBe(
      "decision.overturn sent. The kernel applies it at its next read.",
    );
    const applied = lastDecisionControl(
      { controls: { handled_seq: 4, refused: [] } },
      [],
      "D-7",
      own,
    );
    expect(applied).toMatchObject({ status: "applied" });
    const refused = lastDecisionControl(
      {
        controls: {
          handled_seq: 4,
          refused: [
            {
              source: "bench",
              seq: 4,
              kind: "decision.overturn",
              reason: "The decision is not taken",
              at: record.updated_at,
            },
          ],
        },
      },
      [],
      "D-7",
      own,
    );
    expect(refused).toMatchObject({ status: "refused", reason: "The decision is not taken" });
    if (refused === null) throw new Error("no control");
    expect(sentControlText(refused)).toBe(
      "The kernel refused decision.overturn: The decision is not taken",
    );
  });

  it("test_dcb_tc_084_a_waiting_control_of_the_view_counts_for_its_decision_only", () => {
    const waiting = asControl(overturnRequest(selectDecisionCard(taken), { option: "unit_id" }), 9);
    const other = asControl(
      overturnRequest(selectDecisionCard({ ...taken, id: "D-8" }), { option: "unit_id" }),
      10,
    );
    const state = lastDecisionControl(
      { controls: { handled_seq: 8, refused: [] } },
      [waiting, other],
      "D-7",
      [],
    );
    expect(state).toMatchObject({ seq: 9, kind: "decision.overturn", status: "sent" });
  });
});

describe("DCB-TC-085: mark a gate case as Met or Not met", () => {
  const gate = v3Decision({
    kind: "gate_case",
    case: "DCB-TC-013",
    unit: "WU-007",
    question: "Is DCB-TC-013 met?",
    options: [],
    default: null,
    evidence: "screenshots/dcb-tc-013-strip.png",
  });

  it("test_dcb_tc_085_the_card_has_the_case_the_evidence_and_the_answers_met_and_not_met", () => {
    const card = selectDecisionCard(gate);
    expect(card).toMatchObject({
      caseId: "DCB-TC-013",
      options: [GATE_CASE_MET, GATE_CASE_NOT_MET],
      evidence: "screenshots/dcb-tc-013-strip.png",
      evidenceIsImage: true,
      answerMode: "options",
      reasonRequired: [GATE_CASE_NOT_MET],
    });
    expect(
      selectDecisionCard({ ...gate, evidence: "The strip shows two items." }).evidenceIsImage,
    ).toBe(false);
  });

  it("knows a screenshot from text as the evidence of a gate case", () => {
    expect(isImageEvidence("screenshots/dcb-tc-013-strip.png")).toBe(true);
    expect(isImageEvidence("  The screenshot is screenshots/strip.JPEG  ")).toBe(true);
    expect(isImageEvidence("screenshots/strip.webp?size=2")).toBe(true);
    expect(isImageEvidence("shots/a.png?x.gif?y")).toBe(true);
    expect(isImageEvidence("The strip shows two items.")).toBe(false);
    expect(isImageEvidence("strip.png and more text")).toBe(false);
    expect(isImageEvidence("strip.pngx")).toBe(false);
    expect(isImageEvidence("")).toBe(false);
  });

  it("reads a long evidence of the record in linear time", () => {
    // A regular expression with no anchor at its start took a time quadratic
    // in this text (CodeQL js/polynomial-redos).
    const hostile = `.png?${".gif?".repeat(200_000)} `;
    const started = performance.now();
    expect(isImageEvidence(hostile)).toBe(true);
    expect(isImageEvidence(`${hostile}x`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("test_dcb_tc_085_met_gives_a_decision_answer_with_the_option_met", () => {
    expect(asControl(answerRequest(selectDecisionCard(gate), { option: "Met" })).data).toEqual({
      option: "Met",
    });
  });

  it("test_dcb_tc_085_not_met_needs_a_reason_and_carries_it", () => {
    const card = selectDecisionCard(gate);
    expect(answerRequest(card, { option: "Not met" })).toEqual({
      ok: false,
      error: "Not met needs a reason.",
    });
    expect(
      asControl(answerRequest(card, { option: "Not met", reason: "The strip has no layer" })).data,
    ).toEqual({
      option: "Not met",
      reason: "The strip has no layer",
    });
  });

  it("test_dcb_tc_085_a_gate_case_of_another_kind_keeps_no_case", () => {
    expect(selectDecisionCard(v3Decision({ case: "DCB-TC-013" })).caseId).toBeNull();
  });
});

describe("DCB-TC-136: answer the fix_rounds decision of a unit", () => {
  const fix = v3Decision({
    kind: "fix_rounds",
    question: "WU-005 used 3 of 3 fix rounds. Give it more rounds, or skip it?",
    options: ["more rounds", "skip"],
    default: null,
    evidence: "Round 3: the check unit-tests failed.",
    affected_units: ["WU-005", "WU-008"],
  });

  it("test_dcb_tc_136_the_card_shows_the_question_the_options_the_evidence_and_the_affected_units", () => {
    expect(selectDecisionCard(fix)).toMatchObject({
      kindLabel: "fix rounds",
      options: ["more rounds", "skip"],
      evidence: "Round 3: the check unit-tests failed.",
      affectedUnits: ["WU-005", "WU-008"],
      answerMode: "options",
    });
  });

  it("test_dcb_tc_136_skip_gives_one_decision_answer_with_that_option", () => {
    const control = asControl(answerRequest(selectDecisionCard(fix), { option: "skip" }));
    expect(control).toMatchObject({
      kind: "decision.answer",
      target: "D-7",
      data: { option: "skip" },
    });
  });
});

describe("the words of a decision card", () => {
  const fix = selectDecisionCard(
    v3Decision({
      kind: "fix_rounds",
      options: ["more rounds", "skip"],
      default: null,
      affected_units: ["WU-005", "WU-008"],
    }),
  );

  it("names the id, the unit and up to two affected units, or the case of a gate case", () => {
    expect(decisionSubjectText(selectDecisionCard(v3Decision()))).toBe(
      "D-7 · WU-005, affects WU-005 and WU-006",
    );
    expect(
      decisionSubjectText(
        selectDecisionCard(
          v3Decision({ kind: "gate_case", unit: "WU-007", case: "DCB-TC-013", options: [] }),
        ),
      ),
    ).toBe("D-7 · WU-007, case DCB-TC-013");
    expect(
      decisionSubjectText(selectDecisionCard(v3Decision({ unit: "WU-008", affected_units: [] }))),
    ).toBe("D-7 · WU-008");
    expect(
      decisionSubjectText(selectDecisionCard(v3Decision({ unit: null, affected_units: [] }))),
    ).toBe("D-7");
    expect(
      decisionSubjectText(
        selectDecisionCard(v3Decision({ affected_units: ["WU-005", "WU-006", "WU-008"] })),
      ),
    ).toBe("D-7 · WU-005");
  });

  it("test_dcb_tc_136_the_options_of_a_fix_rounds_decision_name_what_they_do", () => {
    expect(decisionOptionText(fix, "more rounds", 3)).toBe("More rounds, 3 more");
    expect(decisionOptionText(fix, "skip", 3)).toBe("Skip WU-005 and WU-008");
    expect(fixRoundsNote(fix)).toBe(
      "A skip also skips WU-008, which needs WU-005 and has not merged. No option accepts a failed required check, because the forge holds that merge.",
    );
  });

  it("names a skip of one unit, and says only what holds for it", () => {
    const alone = selectDecisionCard(
      v3Decision({ kind: "fix_rounds", options: ["more rounds", "skip"], affected_units: [] }),
    );
    expect(decisionOptionText(alone, "skip", 5)).toBe("Skip WU-005");
    expect(decisionOptionText(alone, "more rounds", 5)).toBe("More rounds, 5 more");
    expect(fixRoundsNote(alone)).toBe(
      "No option accepts a failed required check, because the forge holds that merge.",
    );
    const three = selectDecisionCard(
      v3Decision({
        kind: "fix_rounds",
        options: ["more rounds", "skip"],
        affected_units: ["WU-005", "WU-006", "WU-008"],
      }),
    );
    expect(fixRoundsNote(three)).toMatch(
      /^A skip also skips WU-006 and WU-008, which need WU-005 and have not merged\. /,
    );
  });

  it("shows an option of another kind as the record has it, and gives it no note", () => {
    const choice = selectDecisionCard(v3Decision({ options: ["skip", "unit"] }));
    expect(decisionOptionText(choice, "skip", 3)).toBe("skip");
    expect(fixRoundsNote(choice)).toBeNull();
  });

  it("marks a raised decision, a taken one by its author, and a closed one by its status", () => {
    expect(decisionMarkText(selectDecisionCard(v3Decision()))).toBe("waits for you");
    expect(
      decisionMarkText(
        selectDecisionCard(v3Decision({ status: "taken", answer: "unit", by: "judge" })),
      ),
    ).toBe("decided by the judge");
    expect(
      decisionMarkText(
        selectDecisionCard(v3Decision({ status: "taken", answer: "unit", by: "agent" })),
      ),
    ).toBe("decided by the agent");
    expect(
      decisionMarkText(
        selectDecisionCard(v3Decision({ status: "answered", answer: "unit", by: "operator" })),
      ),
    ).toBe("answered");
    expect(decisionMarkText(selectDecisionCard(v3Decision({ status: "withdrawn" })))).toBe(
      "withdrawn",
    );
  });
});

describe("the advice of a decision", () => {
  const advised = v3Decision({
    title: "The name of the unit field",
    context: "Two records already have the field.",
    recommended: "unit_id",
    reason: "The API says unit_id.",
    consequences: [
      { option: "unit", text: "The field keeps its name." },
      { option: "unit_id", text: "Each reader changes one name." },
    ],
  });

  it("puts the recommended option first, with its reason and what each option does", () => {
    expect(selectDecisionCard(advised)).toMatchObject({
      title: "The name of the unit field",
      question: "Which name does the record use for its unit?",
      context: "Two records already have the field.",
      recommendedReason: "The API says unit_id.",
      choices: [
        { option: "unit_id", consequence: "Each reader changes one name.", recommended: true },
        { option: "unit", consequence: "The field keeps its name.", recommended: false },
        { option: "subject", consequence: null, recommended: false },
      ],
    });
  });

  it("shows a record of an older contract with its question as the title and its default as the recommended option", () => {
    expect(selectDecisionCard(v3Decision({ default: "subject" }))).toMatchObject({
      title: "Which name does the record use for its unit?",
      context: null,
      recommendedReason: null,
      choices: [
        { option: "subject", consequence: null, recommended: true },
        { option: "unit", consequence: null, recommended: false },
        { option: "unit_id", consequence: null, recommended: false },
      ],
    });
  });

  it("recommends nothing when the author of a new record does, also with a default", () => {
    const card = selectDecisionCard(v3Decision({ default: "subject", recommended: null }));
    expect(card.choices.some((choice) => choice.recommended)).toBe(false);
  });

  it("DCB-TC-197: recommends nothing when the record names no option, or one that the decision does not have", () => {
    for (const recommended of [undefined, null, "id"]) {
      const card = selectDecisionCard(v3Decision({ default: null, recommended, reason: "Why" }));
      expect(card.choices.some((choice) => choice.recommended)).toBe(false);
      expect(card.recommendedReason).toBeNull();
      expect(card.choices.map(({ option }) => option)).toEqual(["unit", "unit_id", "subject"]);
    }
  });
});

describe("the decisions that need the operator", () => {
  const met = v3Decision({
    id: "D-2",
    kind: "gate_case",
    unit: "WU-007",
    case: "TC-013",
    status: "taken",
    answer: "Met",
    by: "agent",
    raised_at: "2026-12-15T09:10:00Z",
  });
  const gateAt = (status: "provisional" | "passed" | "stale") => {
    const gate = deliveryV3Record().gates.find((one) => one.unit === "WU-007");
    if (gate === undefined) throw new Error("the record has no gate WU-007");
    return [{ ...gate, status }];
  };
  const ids = (cards: { id: string }[]) => cards.map((card) => card.id);

  it("keeps the raised ones, the taken ones and the closed ones apart", () => {
    const cards = selectDecisionCards({
      gates: [],
      adjustments: [],
      decisions: [
        v3Decision({ id: "D-3", raised_at: "2026-12-15T09:30:00Z" }),
        v3Decision({ id: "D-1", status: "answered", raised_at: "2026-12-15T09:00:00Z" }),
        v3Decision({ id: "D-2", status: "taken", raised_at: "2026-12-15T09:10:00Z" }),
        v3Decision({ id: "D-5", raised_at: "2026-12-15T09:20:00Z" }),
        v3Decision({ id: "D-4", status: "withdrawn", raised_at: "2026-12-15T09:40:00Z" }),
      ],
    });
    // The open ones have the oldest first, and the closed ones the newest.
    expect(ids(cards.waiting)).toEqual(["D-5", "D-3"]);
    expect(ids(cards.decided)).toEqual(["D-2"]);
    expect(ids(cards.closed)).toEqual(["D-4", "D-1"]);
  });

  it("counts a taken Met of a gate that has not passed as waiting, until a newer verdict of its case", () => {
    const cardsAt = (status: Parameters<typeof gateAt>[0], decisions = [met]) =>
      selectDecisionCards({ gates: gateAt(status), adjustments: [], decisions });
    expect(ids(cardsAt("provisional").waiting)).toEqual(["D-2"]);
    expect(ids(cardsAt("passed").decided)).toEqual(["D-2"]);
    expect(ids(cardsAt("stale").decided)).toEqual(["D-2"]);
    // An open bug of another gate holds up nothing here.
    const elsewhere = v3Proposal({
      id: "ADJ-9",
      kind: "bug",
      gate: "WU-099",
      effect: "fix_unit",
      decision: "D-2",
    });
    const cards = selectDecisionCards({
      gates: gateAt("stale"),
      adjustments: [elsewhere],
      decisions: [met],
    });
    expect(ids(cards.decided)).toEqual(["D-2"]);
    const newer = { ...met, id: "D-9", raised_at: "2026-12-15T09:50:00Z" };
    const both = cardsAt("provisional", [met, newer]);
    expect(ids(both.waiting)).toEqual(["D-9"]);
    expect(ids(both.decided)).toEqual(["D-2"]);
  });

  it("counts the last taken Met of each open bug as waiting, and that of a case with it", () => {
    const bug = (id: string, decision: string, effect = "fix_unit") =>
      v3Proposal({ id, kind: "bug", gate: "WU-007", effect, decision });
    const ofBug = (id: string, minute: number) => ({
      ...met,
      id,
      case: null,
      raised_at: `2026-12-15T09:${minute}:00Z`,
    });
    const cards = selectDecisionCards({
      gates: gateAt("stale"),
      // D-3 is of the round before D-4, and the operator accepted the bug of D-6.
      adjustments: [bug("ADJ-1", "D-4"), bug("ADJ-2", "D-5"), bug("ADJ-3", "D-6", "met")],
      decisions: [met, ofBug("D-3", 11), ofBug("D-4", 12), ofBug("D-5", 13), ofBug("D-6", 14)],
    });
    expect(ids(cards.waiting)).toEqual(["D-2", "D-4", "D-5"]);
    expect(ids(cards.decided)).toEqual(["D-3", "D-6"]);
  });

  it("knows the decisions whose answer the kernel has not read", () => {
    const decisions = [v3Decision(), v3Decision({ id: "D-8" })];
    const own = [
      { seq: 4, kind: "decision.answer", target: "D-7" },
      { seq: 5, kind: "unit.priority", target: "D-8" },
    ];
    const sent = (controls: Parameters<typeof sentDecisions>[0]["controls"]) => [
      ...sentDecisions({ decisions, controls }, [], own),
    ];
    expect(sent({ handled_seq: 3, refused: [] })).toEqual(["D-7"]);
    // A refused answer brings the decision back.
    const refused = {
      source: "bench" as const,
      seq: 4,
      kind: "decision.answer",
      reason: "The gate of the decision is closed",
      at: "2026-12-15T09:42:00Z",
    };
    expect(sent({ handled_seq: 5, refused: [refused] })).toEqual([]);
  });
});

describe("a closed decision", () => {
  it("offers no action for a closed decision", () => {
    for (const status of ["answered", "overturned", "withdrawn"] as const) {
      const card = selectDecisionCard(v3Decision({ status, answer: "unit", by: "operator" }));
      expect(card.answerMode).toBeNull();
      expect(card.canOverturn).toBe(false);
      expect(answerRequest(card, { option: "unit" }).ok).toBe(false);
    }
  });
});

describe("DCB-TC-182: answer a gate case with a null case", () => {
  const bug = v3Decision({
    kind: "gate_case",
    case: null,
    unit: "G-001",
    options: ["Met", "Not met"],
    default: null,
    affected_units: [],
  });

  it("test_dcb_tc_182_the_card_has_no_case_and_not_met_needs_a_reason", () => {
    const card = selectDecisionCard(bug);
    expect(card).toMatchObject({ caseId: null, options: ["Met", "Not met"] });
    expect(decisionSubjectText(card)).toBe("D-7 · G-001");
    expect(answerRequest(card, { option: "Not met" })).toEqual({
      ok: false,
      error: "Not met needs a reason.",
    });
  });
});

describe("DCB-TC-183: answer the fix_rounds decision of a bug", () => {
  const bug = selectDecisionCard(
    v3Decision({
      kind: "fix_rounds",
      unit: "G-001",
      options: ["one more round", "accept the bug"],
      default: null,
      affected_units: ["G-001"],
    }),
  );

  it("test_dcb_tc_183_the_options_show_as_the_record_has_them_with_no_note_of_a_skip", () => {
    expect(bug.options.map((option) => decisionOptionText(bug, option, 3))).toEqual([
      "one more round",
      "accept the bug",
    ]);
    expect(fixRoundsNote(bug)).toBeNull();
    expect(asControl(answerRequest(bug, { option: "accept the bug" })).data).toEqual({
      option: "accept the bug",
    });
  });
});
