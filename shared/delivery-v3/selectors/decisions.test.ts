// The decisions and the talk of a delivery of contract 3 (DCB-WU-010): the
// card of each decision, the controls that a card sends and the talk
// (DCB-TC-081, DCB-TC-082, DCB-TC-083, DCB-TC-084, DCB-TC-085, DCB-TC-095,
// DCB-TC-136).
import { describe, expect, it } from "vitest";
import {
  validateDeliveryV3Control,
  type DeliveryV3Control,
  type DeliveryV3Record,
} from "../contract";
import {
  EMPTY_ANSWER_ERROR,
  isImageEvidence,
  GATE_CASE_MET,
  GATE_CASE_NOT_MET,
  NO_OPTION_ERROR,
  TALK_PENDING_TEXT,
  answerRequest,
  caseImageName,
  decisionMarkText,
  decisionName,
  decisionOptionText,
  decisionSubjectText,
  fixRoundsNote,
  lastDecisionControl,
  overturnRequest,
  reviewAcceptRequest,
  selectDecisionCard,
  selectDecisionCards,
  selectTalk,
  sentControlText,
  threadMessageRequest,
  type DecisionRequestBuild,
} from "./decisions";
import { deliveryV3Record } from "../../test/delivery.js";
import { v3Decision } from "../../test/delivery-v3.js";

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
      defaultOption: "unit",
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

  it("test_dcb_tc_084_the_judge_decision_offers_the_other_option_and_no_accept", () => {
    const card = selectDecisionCard(taken);
    expect(card.canAcceptReview).toBe(false);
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

  it("names the id, the unit and the affected units, or the case of a gate case", () => {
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
    ).toBe("D-7 · WU-005, affects WU-005, WU-006 and WU-008");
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

describe("the decisions of the rail", () => {
  it("lists the raised and the taken decisions as open, the oldest first, and the rest as closed, the newest first", () => {
    const cards = selectDecisionCards({
      decisions: [
        v3Decision({ id: "D-3", raised_at: "2026-12-15T09:30:00Z" }),
        v3Decision({
          id: "D-1",
          status: "answered",
          answer: "unit",
          by: "operator",
          raised_at: "2026-12-15T09:00:00Z",
        }),
        v3Decision({
          id: "D-2",
          status: "taken",
          answer: "unit",
          by: "agent",
          raised_at: "2026-12-15T09:10:00Z",
        }),
        v3Decision({ id: "D-4", status: "withdrawn", raised_at: "2026-12-15T09:40:00Z" }),
      ],
    });
    expect(cards.open.map((card) => card.id)).toEqual(["D-2", "D-3"]);
    expect(cards.closed.map((card) => card.id)).toEqual(["D-4", "D-1"]);
  });

  it("offers no action for a closed decision", () => {
    for (const status of ["answered", "overturned", "withdrawn"] as const) {
      const card = selectDecisionCard(v3Decision({ status, answer: "unit", by: "operator" }));
      expect(card.answerMode).toBeNull();
      expect(card.canOverturn).toBe(false);
      expect(answerRequest(card, { option: "unit" }).ok).toBe(false);
    }
  });

  it("names a decision by its id and its question", () => {
    expect(decisionName(v3Decision())).toBe("D-7 · Which name does the record use for its unit?");
  });
});

describe("DCB-TC-095: talk with the agent about the delivery and read its reply", () => {
  it("test_dcb_tc_095_a_message_gives_a_thread_message_with_the_text_and_a_target_of_null", () => {
    const control = asControl(threadMessageRequest(" Why is WU-005 above WU-004? ", null));
    expect(control).toMatchObject({
      kind: "thread.message",
      target: null,
      data: { text: "Why is WU-005 above WU-004?" },
    });
    expect(threadMessageRequest("  ", null).ok).toBe(false);
  });

  it("test_dcb_tc_095_a_message_about_a_decision_carries_the_decision_id", () => {
    expect(asControl(threadMessageRequest("Why skip it?", "D-7")).target).toBe("D-7");
  });

  it("test_dcb_tc_095_the_sent_message_shows_until_the_kernel_handles_it_and_the_reply_comes_under_it", () => {
    const record: DeliveryV3Record = {
      ...deliveryV3Record(),
      thread: [],
      decisions: [v3Decision()],
    };
    const message = asControl(threadMessageRequest("Why is WU-005 above WU-004?", null), 1);
    const sent = selectTalk({ ...record, controls: { handled_seq: 0, refused: [] } }, [message]);
    expect(sent).toEqual([
      expect.objectContaining({
        from: "operator",
        text: "Why is WU-005 above WU-004?",
        state: "sent",
      }),
    ]);
    expect(TALK_PENDING_TEXT).toBe("Sent. It arrives at the next yield.");

    // The kernel handles the message and writes it and its reply in the thread.
    const replied = selectTalk(
      {
        ...record,
        controls: { handled_seq: 1, refused: [] },
        thread: [
          {
            id: "t-2",
            decision: null,
            from: "agent",
            text: "It builds on WU-004.",
            at: "2026-12-15T09:42:00Z",
          },
          {
            id: "t-1",
            decision: null,
            from: "operator",
            text: "Why is WU-005 above WU-004?",
            at: "2026-12-15T09:41:00Z",
          },
        ],
      },
      [],
      [{ seq: 1, text: "Why is WU-005 above WU-004?", target: null }],
    );
    expect(replied.map((entry) => [entry.from, entry.state])).toEqual([
      ["operator", "recorded"],
      ["agent", "recorded"],
    ]);
  });

  it("test_dcb_tc_095_a_reply_about_a_decision_has_the_name_of_that_decision", () => {
    const record: DeliveryV3Record = {
      ...deliveryV3Record(),
      decisions: [v3Decision()],
      thread: [
        {
          id: "t-9",
          decision: "D-7",
          from: "agent",
          text: "The record names it unit.",
          at: "2026-12-15T09:45:00Z",
        },
      ],
    };
    const [entry] = selectTalk(record, []);
    expect(entry?.decision).toEqual({
      id: "D-7",
      name: "D-7 · Which name does the record use for its unit?",
    });
  });

  it("shows a refused message with the reason of the kernel, and one message once", () => {
    const record = deliveryV3Record();
    const message = asControl(threadMessageRequest("Hello", null), 5);
    const entries = selectTalk(
      {
        ...record,
        thread: [],
        controls: {
          handled_seq: 5,
          refused: [
            {
              source: "bench",
              seq: 5,
              kind: "thread.message",
              reason: "No yield is open",
              at: record.updated_at,
            },
          ],
        },
      },
      [message],
      [{ seq: 5, text: "Hello", target: null }],
    );
    expect(entries).toEqual([
      expect.objectContaining({ state: "refused", reason: "No yield is open", text: "Hello" }),
    ]);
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
