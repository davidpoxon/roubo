// The decision cards of the v3 Delivery tab (DCB-WU-010): the card of each
// decision with its answer, its review and its overturn, the `decisions`
// screen, and the open action of the strip and the rail (DCB-TC-081,
// DCB-TC-082, DCB-TC-083, DCB-TC-084, DCB-TC-085, DCB-TC-136).
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DeliveryV3Control,
  DeliveryV3Decision,
  DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import {
  selectDecisionCard,
  selectDecisionCards,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { region } from "../../test/regions";
import { renderWithProviders } from "../../test/renderWithProviders";
import { makeCase } from "../../../../shared/test/testbench";
import { testbenchPlan } from "../../test/testbench-plan";
import DecisionCard from "./DecisionCard";
import V3DecisionsView from "./V3DecisionsView";
import V3DeliveryTab from "./V3DeliveryTab";
import V3Rail from "./V3Rail";
import { pasteInto } from "../../test/fields";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { sentV3Controls, v3View, v3Tab, screenTab } from "../../test/delivery-v3";
import { v3Decision, v3ControlsOf, screenView } from "../../../../shared/test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

const SEND_DELIVERY_V3_CONTROL = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

function card(
  d: DeliveryV3Decision,
  record: DeliveryV3Record = recordWith([d]),
  controls: DeliveryV3Control[] = [],
) {
  return (
    <DecisionCard
      card={selectDecisionCard(d)}
      record={record}
      controls={controls}
      projectId="demo"
      benchId={4}
      primary
    />
  );
}

const recordWith = (decisions: DeliveryV3Decision[], ...handled: Parameters<typeof v3ControlsOf>) =>
  deliveryV3Record({ decisions, ...v3ControlsOf(...handled) });

/** The cards that the screen opens on. */
function openedCards(): HTMLElement[] {
  return screen
    .getAllByRole("article")
    .filter((each) => each.closest('[data-opened="true"]') !== null);
}

const isPrimary = (button: HTMLElement) => button.classList.contains("bg-accent");

describe("DCB-TC-081: answer a decision card with an option", () => {
  it("test_dcb_tc_081_the_card_shows_the_question_the_options_the_evidence_the_rationale_and_the_affected_units", () => {
    renderWithProviders(card(v3Decision()));
    const article = screen.getByTestId("decision-card");
    expect(within(article).getByRole("heading")).toHaveTextContent(
      "Which name does the record use for its unit?",
    );
    // The options are the buttons of the card, and the rest is prose.
    expect(screen.getAllByTestId("decision-answer-option").map((o) => o.textContent)).toEqual([
      "unit",
      "unit_id",
      "subject",
    ]);
    expect(screen.getByTestId("decision-evidence")).toHaveTextContent(
      "Evidence: The other records name it unit.",
    );
    expect(screen.getByTestId("decision-rationale")).toHaveTextContent(
      "Rationale: One name in each record.",
    );
    expect(screen.getByTestId("decision-affected")).toHaveTextContent(
      "D-7 · WU-005, affects WU-005 and WU-006",
    );
    expect(screen.getByTestId("decision-status")).toHaveTextContent("waits for you");
    // A choice has no badge for its kind, and takes no reason.
    expect(screen.queryByTestId("decision-kind")).toBeNull();
    expect(screen.queryByTestId("decision-reason")).toBeNull();
  });

  it("test_dcb_tc_081_choosing_the_second_option_sends_decision_answer_with_that_option", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    renderWithProviders(card(v3Decision()));
    await userEvent.click(screen.getByRole("button", { name: "unit_id" }));
    await waitFor(() => expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toHaveLength(1));
    expect(sentV3Controls()).toEqual([
      { kind: "decision.answer", target: "D-7", data: { option: "unit_id" } },
    ]);
    expect(await screen.findByTestId("decision-control")).toHaveAttribute(
      "data-control-status",
      "sent",
    );
  });

  it("sends no control in a phase that does not permit an answer, and says why", () => {
    const d = v3Decision();
    renderWithProviders(card(d, { ...recordWith([d]), phase: "complete" }));
    expect(screen.getByRole("button", { name: "unit_id" })).toBeDisabled();
    expect(screen.getByTestId("decision-blocked")).toHaveTextContent(
      "The phase complete does not permit decision.answer",
    );
  });
});

describe("DCB-TC-082: answer a decision with no options with text", () => {
  const noOptions = v3Decision({ options: [], default: null, rationale: null });

  it("test_dcb_tc_082_the_card_shows_a_text_field_no_option_and_no_empty_rationale", () => {
    renderWithProviders(card(noOptions));
    expect(screen.getByLabelText("Answer")).toBeInTheDocument();
    expect(screen.getByTestId("decision-card")).toHaveTextContent(
      "This decision has no option. Write the answer.",
    );
    expect(screen.queryByTestId("decision-answer-option")).toBeNull();
    expect(screen.queryByTestId("decision-rationale")).toBeNull();
  });

  it("test_dcb_tc_082_an_empty_text_sends_no_control", async () => {
    renderWithProviders(card(noOptions));
    await userEvent.click(screen.getByRole("button", { name: "Send the answer" }));
    expect(await screen.findByTestId("decision-error")).toHaveTextContent("Write an answer first.");
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
  });

  it("test_dcb_tc_082_the_text_goes_as_decision_answer", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    renderWithProviders(card(noOptions));
    await userEvent.type(screen.getByLabelText("Answer"), "Use the old name");
    await userEvent.click(screen.getByRole("button", { name: "Send the answer" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-7", data: { text: "Use the old name" } },
      ]),
    );
  });
});

describe("DCB-TC-083: accept a review of a decision that an agent took", () => {
  const taken = v3Decision({ status: "taken", by: "agent", answer: "unit_id" });

  it("test_dcb_tc_083_accept_sends_review_accept_with_the_decision_id", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 3 });
    renderWithProviders(card(taken));
    expect(screen.getByTestId("decision-status")).toHaveTextContent("decided by the agent");
    expect(screen.getByTestId("decision-answer")).toHaveTextContent(/^Answer: unit_id$/);
    await userEvent.click(screen.getByRole("button", { name: "Accept the review" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([{ kind: "review.accept", target: "D-7", data: {} }]),
    );
  });

  it("makes Accept the review the primary button of the opened card, and Overturn a secondary one", () => {
    renderWithProviders(card(taken));
    expect(screen.getByRole("button", { name: "Accept the review" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByRole("button", { name: "Overturn" })).toHaveAttribute(
      "data-variant",
      "secondary",
    );
  });

  it("test_dcb_tc_083_once_the_kernel_writes_answered_the_card_shows_the_same_answer_and_author", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 3 });
    const { rerender } = renderWithProviders(card(taken));
    await userEvent.click(screen.getByRole("button", { name: "Accept the review" }));
    await waitFor(() => expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toHaveLength(1));
    const answered = { ...taken, status: "answered" as const };
    rerender(card(answered, recordWith([answered], 3)));
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-status", "answered");
    expect(screen.getByTestId("decision-answer")).toHaveTextContent("unit_id · by the agent");
    expect(screen.queryByRole("button", { name: "Accept the review" })).toBeNull();
    expect(screen.getByTestId("decision-control")).toHaveAttribute(
      "data-control-status",
      "applied",
    );
  });
});

describe("DCB-TC-084: overturn a decision that the judge took", () => {
  const taken = v3Decision({
    status: "taken",
    by: "judge",
    options: ["unit", "unit_id"],
    default: null,
    answer: "unit",
  });

  it("test_dcb_tc_084_the_other_option_with_a_reason_sends_decision_overturn_shown_as_sent_then_applied", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 4 });
    const { rerender } = renderWithProviders(card(taken));
    expect(screen.queryByRole("button", { name: "Accept the review" })).toBeNull();
    expect(screen.getByTestId("decision-status")).toHaveTextContent("decided by the judge");
    // The choice of the overturn shows once the operator asks for it.
    expect(screen.queryByTestId("decision-overturn-form")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Overturn" }));
    await pasteInto(
      userEvent,
      screen.getByLabelText("Reason for the overturn, if any"),
      "The API says unit_id",
    );
    await userEvent.click(screen.getByRole("button", { name: "Overturn to: unit_id" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        {
          kind: "decision.overturn",
          target: "D-7",
          data: { option: "unit_id", reason: "The API says unit_id" },
        },
      ]),
    );
    expect(await screen.findByTestId("decision-control")).toHaveAttribute(
      "data-control-status",
      "sent",
    );
    // The kernel applies the overturn and writes the new answer by the operator.
    const overturned = {
      ...taken,
      status: "overturned" as const,
      answer: "unit_id",
      by: "operator" as const,
    };
    rerender(card(overturned, recordWith([overturned], 4)));
    expect(screen.getByTestId("decision-control")).toHaveAttribute(
      "data-control-status",
      "applied",
    );
    expect(screen.getByTestId("decision-answer")).toHaveTextContent("unit_id · by you");
  });

  it("gives the focus back to Overturn when the sent form leaves the page", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 4 });
    renderWithProviders(card(taken));
    const overturn = screen.getByRole("button", { name: "Overturn" });
    await userEvent.click(overturn);
    await userEvent.click(screen.getByRole("button", { name: "Overturn to: unit_id" }));
    await waitFor(() => expect(screen.queryByTestId("decision-overturn-form")).toBeNull());
    expect(overturn).toHaveFocus();
  });

  it("sends the new answer and the reason of an overturn for a decision with no option", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 4 });
    renderWithProviders(card({ ...taken, options: [] }));
    await userEvent.click(screen.getByRole("button", { name: "Overturn" }));
    await pasteInto(userEvent, screen.getByLabelText("New answer"), "unit_id");
    await pasteInto(
      userEvent,
      screen.getByLabelText("Reason for the overturn, if any"),
      "The API says unit_id",
    );
    await userEvent.click(screen.getByRole("button", { name: "Send the overturn" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        {
          kind: "decision.overturn",
          target: "D-7",
          data: { text: "unit_id", reason: "The API says unit_id" },
        },
      ]),
    );
  });

  it("test_dcb_tc_084_a_refused_overturn_shows_the_reason_and_the_old_answer", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 5 });
    const { rerender } = renderWithProviders(card(taken));
    await userEvent.click(screen.getByRole("button", { name: "Overturn" }));
    await userEvent.click(screen.getByRole("button", { name: "Overturn to: unit_id" }));
    await waitFor(() => expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toHaveLength(1));
    rerender(
      card(
        taken,
        recordWith([taken], 5, [
          {
            source: "bench",
            seq: 5,
            kind: "decision.overturn",
            reason: "The gate of the decision is closed",
            at: "2026-12-15T09:42:00Z",
          },
        ]),
      ),
    );
    const control = screen.getByTestId("decision-control");
    expect(control).toHaveAttribute("data-control-status", "refused");
    expect(control).toHaveTextContent("The gate of the decision is closed");
    expect(screen.getByTestId("decision-answer")).toHaveTextContent(/^Answer: unit$/);
    expect(screen.getByTestId("decision-status")).toHaveTextContent("decided by the judge");
  });

  it("shows a control of the view that waits for the kernel as sent", () => {
    const control: DeliveryV3Control = {
      contract: "3.0.0",
      control_seq: 7,
      at: "2026-12-15T09:41:00Z",
      author: "Ada",
      kind: "decision.overturn",
      target: "D-7",
      data: { option: "unit_id" },
    };
    renderWithProviders(card(taken, recordWith([taken], 6), [control]));
    expect(screen.getByTestId("decision-control")).toHaveAttribute("data-control-status", "sent");
    expect(screen.getByRole("button", { name: "Overturn" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe("DCB-TC-085: mark a gate case as Met or Not met", () => {
  const first = v3Decision({
    id: "D-5",
    kind: "gate_case",
    case: "DCB-TC-013",
    unit: "WU-007",
    question: "Is DCB-TC-013 met?",
    options: ["Met", "Not met"],
    default: null,
    rationale: null,
    evidence: "screenshots/dcb-tc-013-strip.png",
  });
  const second = { ...first, id: "D-6", case: "DCB-TC-014", evidence: "The strip lists 5 items." };

  function planWithCase() {
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      testbenchPlan([
        {
          ...makeCase("DCB-TC-013", {
            title: "Find what needs the operator and act on it from the strip",
          }),
          steps: [
            {
              id: "S1",
              instruction: "Open the Delivery tab",
              observations: [{ id: "O1", expected: "The strip has the layer first" }],
            },
          ],
        },
      ]),
    );
  }

  it("test_dcb_tc_085_the_card_shows_the_case_with_its_steps_the_evidence_and_met_and_not_met", async () => {
    planWithCase();
    renderWithProviders(card(first));
    expect(screen.getByTestId("decision-case")).toHaveTextContent("DCB-TC-013");
    expect(await screen.findByTestId("decision-case-steps")).toHaveTextContent(
      "Open the Delivery tab",
    );
    // The operator judges the case, so the card says what the step expects.
    expect(screen.getByText("Expected: The strip has the layer first")).toBeVisible();
    expect(
      screen.getByText("Find what needs the operator and act on it from the strip"),
    ).toBeVisible();
    const evidence = screen.getByTestId("decision-evidence");
    expect(evidence).toHaveTextContent("Evidence, a screenshot");
    expect(evidence).toHaveTextContent("screenshots/dcb-tc-013-strip.png");
    expect(
      screen.getAllByTestId("decision-answer-option").map((button) => button.textContent),
    ).toEqual(["Met", "Not met"]);
  });

  it("test_dcb_tc_085_met_sends_decision_answer_with_the_option_met", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    renderWithProviders(card(first));
    await userEvent.click(screen.getByRole("button", { name: "Met" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-5", data: { option: "Met" } },
      ]),
    );
  });

  it("test_dcb_tc_085_not_met_needs_a_reason_and_sends_it", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    renderWithProviders(card(second, recordWith([first, second])));
    await userEvent.click(screen.getByRole("button", { name: "Not met" }));
    expect(await screen.findByTestId("decision-error")).toHaveTextContent(
      "Not met needs a reason.",
    );
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
    await pasteInto(
      userEvent,
      screen.getByLabelText("Reason, needed for Not met"),
      "The strip has no decision item",
    );
    await userEvent.click(screen.getByRole("button", { name: "Not met" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        {
          kind: "decision.answer",
          target: "D-6",
          data: { option: "Not met", reason: "The strip has no decision item" },
        },
      ]),
    );
  });

  it("test_dcb_tc_085_an_overturn_of_a_taken_gate_case_to_not_met_names_the_reason_that_it_needs", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    const taken = { ...second, status: "taken" as const, by: "judge" as const, answer: "Met" };
    renderWithProviders(card(taken, recordWith([taken])));
    await userEvent.click(screen.getByRole("button", { name: "Overturn" }));
    // The label says that Not met needs the reason, as the kernel does.
    const reason = screen.getByLabelText("Reason, needed for Not met");
    expect(screen.queryByLabelText("Reason for the overturn, if any")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Overturn to: Not met" }));
    expect(await screen.findByTestId("decision-error")).toHaveTextContent(
      "Not met needs a reason.",
    );
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
    await pasteInto(userEvent, reason, "The strip has no decision item");
    await userEvent.click(screen.getByRole("button", { name: "Overturn to: Not met" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        {
          kind: "decision.overturn",
          target: "D-6",
          data: { option: "Not met", reason: "The strip has no decision item" },
        },
      ]),
    );
  });

  it("names no reason as needed in an overturn that does not offer Not met", async () => {
    // The answer of now is no option of an overturn, so a case that the
    // judge answered Not met offers Met only, and Met needs no reason.
    const taken = { ...second, status: "taken" as const, by: "judge" as const, answer: "Not met" };
    renderWithProviders(card(taken, recordWith([taken])));
    await userEvent.click(screen.getByRole("button", { name: "Overturn" }));
    expect(screen.getByRole("button", { name: "Overturn to: Met" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Overturn to: Not met" })).toBeNull();
    expect(screen.getByLabelText("Reason for the overturn, if any")).toBeInTheDocument();
    expect(screen.queryByLabelText("Reason, needed for Not met")).toBeNull();
  });

  it("says so when the test plan has no such case", async () => {
    renderWithProviders(card(first));
    expect(await screen.findByTestId("decision-case-unread")).toHaveTextContent(
      "The test plan of the workspace has no case DCB-TC-013.",
    );
  });
});

describe("Ask about this decision", () => {
  function asked(d: DeliveryV3Decision) {
    const onAsk = vi.fn();
    renderWithProviders(
      <DecisionCard
        card={selectDecisionCard(d)}
        record={recordWith([d])}
        controls={[]}
        projectId="demo"
        benchId={4}
        onAsk={onAsk}
      />,
    );
    return onAsk;
  }

  it("stands on a decision with options and on a decision for review, and names the decision", async () => {
    const onAsk = asked(v3Decision());
    await userEvent.click(screen.getByRole("button", { name: "Ask about this decision" }));
    expect(onAsk).toHaveBeenCalledWith("D-7");
  });

  it("stands on a decision that an agent took", () => {
    asked(v3Decision({ status: "taken", by: "agent", answer: "unit_id" }));
    expect(screen.getByRole("button", { name: "Ask about this decision" })).toBeInTheDocument();
  });

  it.each([
    [
      "a gate case",
      { kind: "gate_case" as const, case: "DCB-TC-013", options: ["Met", "Not met"] },
    ],
    ["a decision with no option", { options: [], default: null }],
    [
      "an answered decision",
      { status: "answered" as const, by: "operator" as const, answer: "unit" },
    ],
  ])("does not stand on %s", (_name, patch) => {
    asked(v3Decision(patch));
    expect(screen.queryByRole("button", { name: "Ask about this decision" })).toBeNull();
  });
});

describe("DCB-TC-136: answer the fix_rounds decision of a unit", () => {
  it("test_dcb_tc_136_the_decisions_screen_shows_the_fix_rounds_card_and_skip_sends_one_answer", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const view = screenView("decisions");
    renderWithProviders(
      <V3DeliveryTab
        view={view}
        projectId="demo"
        benchId={4}
        initialView={{ name: "decisions", decision: "D-2" }}
        countOn={false}
      />,
    );
    const fix = screen
      .getAllByTestId("decision-card")
      .find((element) => element.getAttribute("data-decision") === "D-2");
    if (fix === undefined) throw new Error("no card D-2");
    expect(fix).toHaveAttribute("data-kind", "fix_rounds");
    expect(within(fix).getByTestId("decision-kind")).toHaveTextContent("fix rounds");
    expect(within(fix).getByRole("heading")).toHaveTextContent("WU-005 used 3 of 3 fix rounds");
    // Each option names what it does, with a line about the skip.
    expect(
      within(fix)
        .getAllByTestId("decision-answer-option")
        .map((option) => option.textContent),
    ).toEqual(["More rounds, 3 more", "Skip WU-005 and WU-008"]);
    expect(within(fix).getByTestId("decision-skip-note")).toHaveTextContent(
      "A skip also skips WU-008, which needs WU-005 and has not merged.",
    );
    expect(within(fix).getByTestId("decision-evidence")).toHaveTextContent("Round 3");
    expect(within(fix).getByTestId("decision-affected")).toHaveTextContent(
      "D-2 · WU-005, affects WU-005 and WU-008",
    );
    await userEvent.click(within(fix).getByRole("button", { name: "Skip WU-005 and WU-008" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-2", data: { option: "skip" } },
      ]),
    );
  });

  it("test_dcb_tc_136_the_layer_of_wu_005_owes_decide_you_round_3_of_3", () => {
    const view = screenView("decisions");
    renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />);
    const layer = screen
      .getAllByTestId("stack-layer")
      .find((element) => element.getAttribute("data-unit") === "WU-005");
    if (layer === undefined) throw new Error("no layer WU-005");
    expect(within(layer).getByTestId("layer-owed")).toHaveTextContent(
      "owes decide · you, round 3 of 3",
    );
  });
});

describe("DCB-TC-182: answer a gate case with a null case", () => {
  const bug = v3Decision({
    id: "D-8",
    kind: "gate_case",
    case: null,
    unit: "G-001",
    question: "Is the bug of the empty strip fixed?",
    options: ["Met", "Not met"],
    default: null,
    rationale: null,
    evidence: "The strip is still empty on the first load.",
  });

  it("test_dcb_tc_182_the_card_has_the_question_the_evidence_and_the_answers_and_no_case", () => {
    renderWithProviders(card(bug));
    const article = screen.getByRole("article", { name: "Is the bug of the empty strip fixed?" });
    expect(screen.getByTestId("decision-evidence")).toHaveTextContent(
      "Evidence: The strip is still empty on the first load.",
    );
    expect(
      within(article)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Met", "Not met"]);
    expect(screen.queryByTestId("decision-case")).toBeNull();
    expect(article).not.toHaveTextContent("test plan");
  });

  it("test_dcb_tc_182_not_met_asks_for_a_reason_and_then_sends_one_answer", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    renderWithProviders(card(bug));
    await userEvent.click(screen.getByRole("button", { name: "Not met" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not met needs a reason.");
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
    await pasteInto(
      userEvent,
      screen.getByLabelText("Reason, needed for Not met"),
      "The strip is empty",
    );
    await userEvent.click(screen.getByRole("button", { name: "Not met" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        {
          kind: "decision.answer",
          target: "D-8",
          data: { option: "Not met", reason: "The strip is empty" },
        },
      ]),
    );
  });
});

describe("DCB-TC-183: answer the fix_rounds decision of a bug", () => {
  it("test_dcb_tc_183_the_card_has_both_options_as_buttons_no_skip_and_sends_accept_the_bug", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    renderWithProviders(
      card(
        v3Decision({
          id: "D-9",
          kind: "fix_rounds",
          unit: "G-001",
          question: "The bug of G-001 is not fixed after 3 rounds.",
          options: ["one more round", "accept the bug"],
          default: null,
          rationale: null,
          evidence: null,
          affected_units: ["G-001"],
        }),
      ),
    );
    const article = screen.getByRole("article", {
      name: "The bug of G-001 is not fixed after 3 rounds.",
    });
    expect(
      within(article)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["one more round", "accept the bug"]);
    expect(article).not.toHaveTextContent(/skip|required check/i);
    await userEvent.click(screen.getByRole("button", { name: "accept the bug" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-9", data: { option: "accept the bug" } },
      ]),
    );
  });
});

describe("the decisions in the rail", () => {
  it("test_dcb_wu_010_the_rail_of_a_record_with_one_open_decision_shows_its_card", () => {
    const view = screenView("decisions");
    const open = view.record.decisions.find((entry) => entry.id === "D-1");
    if (open === undefined) throw new Error("no decision D-1");
    const record = { ...view.record, decisions: [open] };
    renderWithProviders(
      <V3DeliveryTab view={{ ...view, record }} projectId="demo" benchId={4} countOn={false} />,
    );
    const rail = screen.getByRole("complementary", { name: "Rail" });
    const items = within(rail).getAllByTestId("v3-rail-decision");
    expect(items.map((item) => item.getAttribute("data-decision"))).toEqual(["D-1"]);
    const item = items[0] as HTMLElement;
    expect(item).toHaveTextContent("waits for you");
    expect(within(item).getByTestId("v3-rail-decision-question")).toHaveTextContent(open.question);
    expect(within(item).getByTestId("v3-rail-decision-rationale")).toHaveTextContent(
      open.rationale ?? "no rationale",
    );
    // One small button for each option, and none of them primary.
    const options = within(item).getAllByTestId("v3-rail-answer-option");
    expect(options.map((option) => option.textContent)).toEqual([
      "On the control",
      "In the talk",
      "In a notice",
    ]);
    expect(options.every((option) => !option.className.split(/\s+/).includes("bg-accent"))).toBe(
      true,
    );
    // The evidence and the affected units are on the full card.
    expect(item).not.toHaveTextContent(open.evidence ?? "no evidence");
    expect(item).not.toHaveTextContent("WU-005, WU-006");
    expect(within(rail).getByTestId("v3-rail-decisions-count")).toHaveTextContent(/^1$/);
    expect(within(rail).getByTestId("v3-open-decisions")).toHaveTextContent("Open each decision");
  });

  function railOf(record: DeliveryV3Record) {
    const view = v3View(record);
    const tab = (rec: DeliveryV3Record) => v3Tab({ ...view, record: rec });
    return { ...renderWithProviders(tab(record)), tab };
  }

  it("test_dcb_tc_081_an_option_of_the_rail_sends_the_answer_and_says_that_it_was_sent", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    railOf(recordWith([v3Decision()]));
    const item = screen.getByTestId("v3-rail-decision");
    await userEvent.click(
      within(item).getByRole("button", { name: /^unit_id: answer of decision D-7$/ }),
    );
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-7", data: { option: "unit_id" } },
      ]),
    );
    const control = await within(item).findByTestId("v3-rail-answer-control");
    expect(control).toHaveAttribute("data-control-status", "sent");
    expect(control).toHaveTextContent("decision.answer sent");
    // While the answer waits for the kernel, no second one can go out.
    for (const option of within(item).getAllByTestId("v3-rail-answer-option")) {
      expect(option).toHaveAttribute("aria-disabled", "true");
    }
    // The rail did not open the decisions screen.
    expect(screen.queryByTestId("decision-card")).toBeNull();
  });

  it("shows the reason of the kernel for a refused answer of the rail, and takes another one", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    const { rerender, tab } = railOf(recordWith([v3Decision()]));
    await userEvent.click(screen.getByRole("button", { name: /^unit: answer of decision D-7$/ }));
    await screen.findByTestId("v3-rail-answer-control");
    rerender(
      tab(
        recordWith([v3Decision()], 9, [
          {
            source: "bench",
            seq: 9,
            kind: "decision.answer",
            reason: "The gate of the decision is closed",
            at: "2026-12-15T09:42:00Z",
          },
        ]),
      ),
    );
    const control = screen.getByTestId("v3-rail-answer-control");
    expect(control).toHaveAttribute("data-control-status", "refused");
    expect(control).toHaveTextContent("The gate of the decision is closed");
    for (const option of screen.getAllByTestId("v3-rail-answer-option")) {
      expect(option).not.toHaveAttribute("aria-disabled");
    }
  });

  it("test_dcb_tc_085_a_gate_case_takes_no_answer_from_the_rail_and_its_one_button_opens_the_card", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 3 });
    railOf(
      recordWith([
        v3Decision({
          id: "D-5",
          kind: "gate_case",
          case: "DCB-TC-013",
          options: [],
          default: null,
          evidence: "screenshots/dcb-tc-013-strip.png",
        }),
      ]),
    );
    // The rail shows neither the case nor the evidence, so it has no Met and
    // no Not met.
    const rail = screen.getByRole("complementary", { name: "Rail" });
    expect(within(rail).queryByTestId("v3-rail-answer-option")).toBeNull();
    await userEvent.click(within(rail).getByRole("button", { name: "Answer decision D-5" }));
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
    // The card shows the case and the evidence, and takes the answer.
    const opened = screen.getByTestId("decision-card");
    expect(opened).toHaveAttribute("data-decision", "D-5");
    expect(within(opened).getByTestId("decision-case")).toHaveTextContent("DCB-TC-013");
    expect(within(opened).getByTestId("decision-evidence")).toHaveTextContent(
      "screenshots/dcb-tc-013-strip.png",
    );
    await userEvent.click(within(opened).getByRole("button", { name: "Met" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-5", data: { option: "Met" } },
      ]),
    );
  });

  it("shows the error of an answer that the bench could not send, and takes another one", async () => {
    server.answer(
      SEND_DELIVERY_V3_CONTROL,
      refusal(409, {
        error: "The delivery of this bench is not of contract 3",
        code: "NOT_V3_DELIVERY",
        contract: "old",
      }),
    );
    railOf(recordWith([v3Decision()]));
    const item = screen.getByTestId("v3-rail-decision");
    await userEvent.click(
      within(item).getByRole("button", { name: /^unit: answer of decision D-7$/ }),
    );
    expect(await within(item).findByTestId("v3-rail-answer-error")).toHaveTextContent(
      "The delivery of this bench is not of contract 3",
    );
    expect(within(item).queryByTestId("v3-rail-answer-control")).toBeNull();
    for (const option of within(item).getAllByTestId("v3-rail-answer-option")) {
      expect(option).not.toHaveAttribute("aria-disabled");
    }
  });

  it("test_dcb_tc_136_the_rail_names_what_each_option_does_and_what_a_skip_takes_with_it", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const view = screenView("decisions");
    renderWithProviders(
      <V3Rail
        record={view.record}
        now={view.now}
        bench={{ controls: [], projectId: "demo", benchId: 4 }}
      />,
    );
    const fix = screen
      .getAllByTestId("v3-rail-decision")
      .find((element) => element.getAttribute("data-decision") === "D-2");
    if (fix === undefined) throw new Error("no decision D-2 in the rail");
    // One press sends the answer, so the button says what the answer does.
    expect(
      within(fix)
        .getAllByTestId("v3-rail-answer-option")
        .map((option) => option.textContent),
    ).toEqual(["More rounds, 3 more", "Skip WU-005 and WU-008"]);
    expect(within(fix).getByTestId("v3-rail-answer-note")).toHaveTextContent(
      "A skip also skips WU-008, which needs WU-005 and has not merged.",
    );
    await userEvent.click(
      within(fix).getByRole("button", {
        name: "Skip WU-005 and WU-008: answer of decision D-2",
      }),
    );
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "decision.answer", target: "D-2", data: { option: "skip" } },
      ]),
    );
  });

  it("with no decisions screen to open, the rail takes the answer of a choice and gives a gate case no button", () => {
    const record = recordWith([
      v3Decision(),
      v3Decision({
        id: "D-5",
        kind: "gate_case",
        case: "DCB-TC-013",
        options: [],
        default: null,
      }),
    ]);
    renderWithProviders(
      <V3Rail
        record={record}
        now={record.updated_at}
        bench={{ controls: [], projectId: "demo", benchId: 4 }}
      />,
    );
    const [choice, gate] = screen.getAllByTestId("v3-rail-decision");
    if (choice === undefined || gate === undefined) throw new Error("no decision");
    expect(
      within(choice)
        .getAllByTestId("v3-rail-answer-option")
        .map((option) => option.getAttribute("data-option")),
    ).toEqual(["unit", "unit_id", "subject"]);
    // The case and the evidence are on the card only, so the rail has no Met.
    expect(gate).toHaveAttribute("data-decision", "D-5");
    expect(within(gate).queryByRole("button")).toBeNull();
    expect(screen.queryByTestId("v3-open-decisions")).toBeNull();
  });

  it("gives one button that opens the card for a decision with no option, a taken one, and a phase that takes no answer", async () => {
    const text = v3Decision({ id: "D-3", options: [], default: null });
    const taken = v3Decision({ id: "D-4", status: "taken", answer: "unit", by: "agent" });
    const { rerender, tab } = railOf(recordWith([text, taken]));
    const items = screen.getAllByTestId("v3-rail-decision");
    expect(items.map((item) => item.getAttribute("data-decision"))).toEqual(["D-3", "D-4"]);
    expect(screen.queryByTestId("v3-rail-answer-option")).toBeNull();
    expect(
      within(items[0] as HTMLElement).getByRole("button", { name: "Answer decision D-3" }),
    ).toBeInTheDocument();
    expect(items[1]).toHaveTextContent("taken, waits for your review");
    await userEvent.click(
      within(items[1] as HTMLElement).getByRole("button", { name: "Review decision D-4" }),
    );
    expect(
      screen
        .getAllByTestId("decision-card")
        .some((entry) => entry.getAttribute("data-decision") === "D-4"),
    ).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    // A wound-down delivery takes no answer.
    rerender(tab({ ...recordWith([v3Decision()]), phase: "wound_down" }));
    const rail = screen.getByRole("complementary", { name: "Rail" });
    expect(within(rail).queryByTestId("v3-rail-answer-option")).toBeNull();
    expect(within(rail).getByRole("button", { name: "Answer decision D-7" })).toBeInTheDocument();
  });

  it("says that no decision waits, and still opens the decisions of the record", async () => {
    railOf(recordWith([v3Decision({ status: "answered", answer: "unit", by: "operator" })]));
    const rail = screen.getByRole("complementary", { name: "Rail" });
    expect(within(rail).getByTestId("v3-rail-decisions-count")).toHaveTextContent(/^0$/);
    expect(within(rail).getByTestId("v3-rail-no-decision")).toHaveTextContent(
      "No decision waits for you.",
    );
    expect(within(rail).queryByTestId("v3-rail-decision")).toBeNull();
    await userEvent.click(within(rail).getByTestId("v3-open-decisions"));
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-decision", "D-7");
  });

  it("shows no rationale part in the rail for a decision whose rationale is null", () => {
    const view = screenView("decisions");
    const open = view.record.decisions.find((entry) => entry.id === "D-1");
    if (open === undefined) throw new Error("no decision D-1");
    const record = { ...view.record, decisions: [{ ...open, rationale: null }] };
    renderWithProviders(
      <V3DeliveryTab view={{ ...view, record }} projectId="demo" benchId={4} countOn={false} />,
    );
    const item = screen.getByTestId("v3-rail-decision");
    expect(within(item).queryByTestId("v3-rail-decision-rationale")).toBeNull();
  });
});

describe("the two panels of the decisions screen", () => {
  function show(keep: (each: DeliveryV3Decision) => boolean) {
    const view = screenView("decisions");
    const record = { ...view.record, decisions: view.record.decisions.filter(keep) };
    renderWithProviders(
      <V3DecisionsView view={{ ...view, record }} projectId="demo" benchId={4} onBack={vi.fn()} />,
    );
  }
  const idsIn = (panel: HTMLElement) =>
    within(panel)
      .getAllByRole("article")
      .map((each) => each.dataset.decision);
  const waiting = () => screen.getByRole("region", { name: "Decisions" });
  const review = () => screen.queryByRole("region", { name: "For your review" });

  it("lists and counts what waits for an answer, the oldest first, and keeps what an agent decided for the review", () => {
    show(() => true);
    // D-2 was raised after D-3 and D-5. D-6 has its answer, so it comes last.
    expect(idsIn(waiting())).toEqual(["D-1", "D-3", "D-5", "D-2", "D-6"]);
    expect(waiting()).toHaveTextContent("Decisions that wait for an answer: 4");
    const taken = review();
    assert(taken !== null);
    expect(idsIn(taken)).toEqual(["D-4"]);
    expect(within(taken).getByRole("button", { name: "Accept the review" })).toBeVisible();
  });

  it("has no review panel when no agent decided", () => {
    show((each) => each.status !== "taken");
    expect(review()).toBeNull();
    expect(idsIn(waiting())).toEqual(["D-1", "D-3", "D-5", "D-2", "D-6"]);
  });

  it("says that nothing waits for an answer, and that the delivery has no decision", () => {
    show((each) => each.status === "taken");
    expect(waiting()).toHaveTextContent("No decision waits for an answer.");
    cleanup();
    show(() => false);
    expect(waiting()).toHaveTextContent("The delivery has no decision.");
  });
});

describe("the decisions screen and the ways to it", () => {
  it("opens the card that the way to the screen names", () => {
    renderWithProviders(
      screenTab("decisions", {
        initialView: { name: "decisions", decision: "D-2" },
        countOn: false,
      }),
    );
    expect(openedCards().map((card) => card.dataset.decision)).toEqual(["D-2"]);
  });

  it("shows the refusal of an answer after the operator goes back to the board and opens the card again", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 7 });
    const base = deliveryV3Record();
    const viewOfRecord = (record: DeliveryV3Record): DeliveryV3View => ({
      contract: "v3",
      now: record.updated_at,
      record,
      controls: [],
      history: [],
      session: { id: null, state: "none", attention: null },
    });
    const { rerender } = renderWithProviders(
      <V3DeliveryTab view={viewOfRecord(base)} projectId="demo" benchId={4} countOn={false} />,
    );
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    await userEvent.click(screen.getAllByTestId("decision-answer-option")[0] as HTMLElement);
    await screen.findByTestId("decision-control");
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    // The kernel refuses the answer while the card is closed.
    const refused: DeliveryV3Record = {
      ...base,
      controls: {
        handled_seq: 7,
        refused: [
          {
            source: "bench",
            seq: 7,
            kind: "decision.answer",
            reason: "The gate of the decision is closed",
            at: "2026-12-15T09:42:00Z",
          },
        ],
      },
    };
    rerender(
      <V3DeliveryTab view={viewOfRecord(refused)} projectId="demo" benchId={4} countOn={false} />,
    );
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    const control = screen.getByTestId("decision-control");
    expect(control).toHaveAttribute("data-control-status", "refused");
    expect(control).toHaveTextContent("The gate of the decision is closed");
  });

  it("opens each decision on the oldest open card, and no other card holds a primary button", async () => {
    const view = screenView("decisions");
    const oldest = selectDecisionCards(view.record).open[0];
    if (oldest === undefined) throw new Error("no open decision");
    expect(selectDecisionCards(view.record).open.length).toBeGreaterThan(1);
    renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />);
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    const opened = openedCards();
    expect(opened.map((card) => card.dataset.decision)).toEqual([oldest.id]);
    // Only the action of the opened card is a primary button (its recorded
    // default, "Send the answer" or "Accept the review"), so the card of
    // another decision with a default holds none.
    const primaries = within(region("decisions")).getAllByRole("button").filter(isPrimary);
    expect(primaries).toHaveLength(1);
    expect(primaries.every((button) => opened[0]?.contains(button))).toBe(true);
    const withDefault = selectDecisionCards(view.record).open.find(
      (card) => card.defaultOption !== null && card.id !== oldest.id,
    );
    assert(withDefault !== undefined);
    const other = screen
      .getAllByRole("article")
      .find((card) => card.dataset.decision === withDefault.id);
    assert(other !== undefined);
    expect(within(other).queryAllByRole("button").filter(isPrimary)).toHaveLength(0);
  });

  it("opens the card of a decision from the strip and from the rail, and goes back to the board", async () => {
    const record = deliveryV3Record();
    const view: DeliveryV3View = {
      contract: "v3",
      now: record.updated_at,
      record,
      controls: [],
      history: [],
      session: { id: null, state: "none", attention: null },
    };
    renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />);
    await userEvent.click(screen.getByTestId("needs-you-open-decision"));
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-decision", "D-1");
    expect(screen.queryByTestId("needs-you-item")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-decision", "D-1");
  });
});

describe("a visual case", () => {
  const visual = (patch: Partial<DeliveryV3Decision> = {}) =>
    v3Decision({
      kind: "gate_case",
      unit: "WU-007",
      case: "TC-013",
      options: ["Met", "Not met"],
      default: null,
      class: "visual",
      images: {
        built: "images/tc-013-built.png",
        prototype: "images/tc-013-prototype.png",
        reason: null,
      },
      ...patch,
    });
  const frame = (side: string) =>
    screen.getByRole("button", { name: `Open the ${side} image at full size` });
  const answers = () =>
    screen.getAllByRole("button", { name: /^(Met|Not met)$/ }).map((option) => option.textContent);

  it("DCP-TC-056 shows the two images on the card, opens them on tabs, and keeps them on the answered card", async () => {
    const { rerender } = renderWithProviders(card(visual()));
    expect(screen.getByTestId("decision-class")).toHaveTextContent(/^visual$/);
    const pair = within(screen.getByRole("group", { name: "Images of TC-013" }));
    expect(pair.getByText("Built")).toBeInTheDocument();
    expect(pair.getByText("tc-013-built.png")).toBeInTheDocument();
    expect(pair.getByText("Prototype")).toBeInTheDocument();
    expect(pair.getByText("tc-013-prototype.png")).toBeInTheDocument();
    expect(answers()).toEqual(["Met", "Not met"]);

    await userEvent.click(frame("built"));
    const dialog = screen.getByRole("dialog", { name: "Images of TC-013" });
    expect(within(dialog).getByRole("tab", { name: "Built" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const images = "/api/projects/demo/benches/4/delivery/v3/decisions/D-7/images";
    expect(within(dialog).getByRole("img")).toHaveAttribute(
      "src",
      `${images}/built?image=demo-delivery-3%2Fimages%2Ftc-013-built.png`,
    );

    await userEvent.click(within(dialog).getByRole("tab", { name: "Prototype" }));
    expect(within(dialog).getByRole("img")).toHaveAttribute(
      "src",
      `${images}/prototype?image=demo-delivery-3%2Fimages%2Ftc-013-prototype.png`,
    );

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    rerender(card(visual({ status: "answered", answer: "Met", by: "operator" })));
    expect(screen.getByTestId("decision-answer")).toHaveTextContent("Met · by you");
    expect(frame("built")).toBeInTheDocument();
    expect(frame("prototype")).toBeInTheDocument();
  });

  it("DCP-TC-057 gives the reason in place of the images, and marks one absent image", () => {
    const reason = "The start command failed.";
    const { rerender } = renderWithProviders(
      card(visual({ images: { built: null, prototype: null, reason } })),
    );
    const note = screen.getByRole("note");
    expect(within(note).getByText("No image")).toBeInTheDocument();
    expect(within(note).getByText(reason)).toBeInTheDocument();
    expect(answers()).toEqual(["Met", "Not met"]);
    expect(screen.queryByRole("button", { name: /image at full size/ })).toBeNull();

    rerender(card(visual({ images: { built: "images/a.png", prototype: null, reason: null } })));
    expect(frame("built")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /prototype image/ })).toBeNull();
    expect(screen.getByTestId("case-image-absent")).toHaveTextContent("No imagePrototype");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("has no badge and no image for a gate case of no class", () => {
    renderWithProviders(card(visual({ class: null })));
    expect(screen.queryByTestId("decision-class")).toBeNull();
    expect(screen.queryByRole("group", { name: "Images of TC-013" })).toBeNull();
  });
});
