// The decision cards of the v3 Delivery tab (DCB-WU-010): the card of each
// decision with its answer, its review and its overturn, the `decisions`
// screen, and the queue of the strip and the list of the rail (DCB-TC-081,
// DCB-TC-082, DCB-TC-083, DCB-TC-084, DCB-TC-085, DCB-TC-136).
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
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
import { answersSentText } from "@roubo/shared/delivery-v3/selectors/strip";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { region } from "../../test/regions";
import { renderWithProviders } from "../../test/renderWithProviders";
import { makeCase } from "../../../../shared/test/testbench";
import { testbenchPlan } from "../../test/testbench-plan";
import DecisionCard from "./DecisionCard";
import V3DecisionsView from "./V3DecisionsView";
import V3DeliveryTab from "./V3DeliveryTab";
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
    // The options are the buttons of the card, the recommended one first, and
    // the rest is prose.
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
    const [first, ...others] = screen.getAllByTestId("decision-option");
    expect(first).toHaveTextContent("Recommended");
    for (const other of others) expect(other).not.toHaveTextContent("Recommended");
    // A choice has no badge for its kind, and takes no reason.
    expect(screen.queryByTestId("decision-kind")).toBeNull();
    expect(screen.queryByTestId("decision-reason")).toBeNull();
  });

  it("shows the title, the question, the context, and what each option does, with the reason of the recommended one", () => {
    renderWithProviders(
      card(
        v3Decision({
          title: "The name of the unit field",
          context: "Two records already have the field.",
          recommended: "unit_id",
          reason: "The API says unit_id.",
          consequences: [{ option: "unit_id", text: "Each reader changes one name." }],
        }),
      ),
    );
    expect(screen.getByRole("heading")).toHaveTextContent("The name of the unit field");
    expect(screen.getByTestId("decision-question")).toHaveTextContent(
      "Which name does the record use for its unit?",
    );
    expect(screen.getByTestId("decision-context")).toHaveTextContent(
      "Two records already have the field.",
    );
    const options = within(screen.getByRole("list", { name: "Options" })).getAllByRole("button");
    expect(options.map((option) => option.textContent)).toEqual(["unit_id", "unit", "subject"]);
    expect(options[0]).toHaveAccessibleDescription(
      "Recommended Each reader changes one name. The API says unit_id.",
    );
    expect(options.map(isPrimary)).toEqual([true, false, false]);
    expect(options[1]).not.toHaveAccessibleDescription();
  });

  it("marks no option when the record recommends none", () => {
    renderWithProviders(card(v3Decision({ default: null })));
    expect(screen.queryByText("Recommended")).toBeNull();
    expect(screen.getAllByRole("button").some(isPrimary)).toBe(false);
  });

  it("counts a long list of affected units, and opens it on demand", async () => {
    const affected_units = ["WU-005", "WU-006", "WU-007", "WU-008"];
    renderWithProviders(card(v3Decision({ affected_units })));
    expect(screen.getByTestId("decision-affected")).toHaveTextContent(/^D-7 · WU-005$/);
    expect(screen.queryByText(affected_units.join(", "))).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "affects 4 units" }));
    expect(screen.getByText(affected_units.join(", "))).toBeVisible();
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
    expect(screen.getByRole("button", { name: "Accept the review" })).toBeVisible();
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

describe("DCB-TC-193: the queue of the decisions in the strip", () => {
  const three = [
    v3Decision({ id: "D-1", question: "Which name?", raised_at: "2026-12-15T09:10:00Z" }),
    v3Decision({ id: "D-2", question: "Which order?", raised_at: "2026-12-15T09:20:00Z" }),
    v3Decision({ id: "D-3", question: "Which color?", raised_at: "2026-12-15T09:30:00Z" }),
  ];
  const strip = () => within(screen.getByRole("region", { name: "Needs you" }));
  const shown = () => strip().getByRole("article");
  const show = (record: DeliveryV3Record) => renderWithProviders(v3Tab(v3View(record)));

  it("shows one decision in full, and steps through the others", async () => {
    show(recordWith(three));
    expect(strip().getAllByRole("article")).toHaveLength(1);
    expect(shown()).toHaveAccessibleName("Which name?");
    expect(within(shown()).getAllByRole("button")).toHaveLength(3);
    const queue = within(strip().getByRole("group", { name: "Decisions" }));
    expect(queue.getByText("1 of 3")).toBeVisible();
    expect(queue.getByRole("button", { name: "Previous" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(queue.getByRole("button", { name: "Next" }));
    expect(shown()).toHaveAccessibleName("Which order?");
    await userEvent.click(queue.getByRole("button", { name: "Next" }));
    expect(shown()).toHaveAccessibleName("Which color?");
    expect(queue.getByText("3 of 3")).toBeVisible();
    expect(queue.getByRole("button", { name: "Next" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(queue.getByRole("button", { name: "Previous" }));
    expect(shown()).toHaveAccessibleName("Which order?");
  });

  it("test_dcb_tc_081_an_answer_brings_up_the_next_decision_with_the_focus_on_it", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    show(recordWith(three));
    act(() => within(shown()).getByRole("button", { name: "unit_id" }).focus());
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(shown()).toHaveAccessibleName("Which order?"));
    expect(sentV3Controls()).toEqual([
      { kind: "decision.answer", target: "D-1", data: { option: "unit_id" } },
    ]);
    expect(shown()).toHaveFocus();
    expect(strip().getByText("1 of 2")).toBeVisible();
    expect(strip().getByText("2 decisions wait for you")).toBeVisible();
  });

  it("keeps a typed reason while the operator reads another decision", async () => {
    const gate = v3Decision({
      id: "D-1",
      kind: "gate_case",
      options: [],
      question: "Is it met?",
      raised_at: "2026-12-15T09:10:00Z",
    });
    show(recordWith([gate, ...three.slice(1)]));
    const reason = () => within(shown()).getByLabelText(/^Reason, needed for/);
    await userEvent.type(reason(), "No layer");
    await userEvent.click(strip().getByRole("button", { name: "Next" }));
    expect(shown()).toHaveAccessibleName("Which order?");
    await userEvent.click(strip().getByRole("button", { name: "Previous" }));
    expect(reason()).toHaveValue("No layer");
  });

  it("opens each decision on the next one to answer, and does not count one whose answer was sent", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    show(recordWith(three));
    await userEvent.click(within(shown()).getByRole("button", { name: "unit_id" }));
    await waitFor(() => expect(shown()).toHaveAccessibleName("Which order?"));
    await userEvent.click(screen.getByRole("button", { name: "Open each decision" }));
    expect(openedCards().map((card) => card.dataset.decision)).toEqual(["D-2"]);
    expect(screen.getByRole("region", { name: "Decisions" })).toHaveTextContent(
      "Decisions that wait for you: 2",
    );
  });

  it("stays on the decision that shows when an older one arrives", async () => {
    const { rerender } = show(recordWith(three.slice(1)));
    expect(shown()).toHaveAccessibleName("Which order?");
    rerender(v3Tab(v3View(recordWith(three))));
    expect(shown()).toHaveAccessibleName("Which order?");
    expect(strip().getByText("2 of 3")).toBeVisible();
    expect(document.body).toHaveFocus();
  });

  it("says that the last answer was sent, and brings the decision back when the kernel refuses it", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    const { rerender } = show(recordWith([v3Decision()]));
    await userEvent.click(within(shown()).getByRole("button", { name: "unit" }));
    expect(await strip().findByText(answersSentText(1))).toBeVisible();
    expect(strip().queryByRole("article")).toBeNull();
    const refused = {
      source: "bench" as const,
      seq: 9,
      kind: "decision.answer",
      reason: "The gate of the decision is closed",
      at: "2026-12-15T09:42:00Z",
    };
    rerender(v3Tab(v3View(recordWith([v3Decision()], 9, [refused]))));
    expect(shown()).toHaveTextContent("The gate of the decision is closed");
    expect(within(shown()).getByRole("button", { name: "unit" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });

  it("keeps the decision, with the error, when the bench could not send the answer", async () => {
    server.answer(
      SEND_DELIVERY_V3_CONTROL,
      refusal(409, {
        error: "The delivery of this bench is not of contract 3",
        code: "NOT_V3_DELIVERY",
        contract: "old",
      }),
    );
    show(recordWith(three));
    await userEvent.click(within(shown()).getByRole("button", { name: "unit" }));
    expect(
      await within(shown()).findByText("The delivery of this bench is not of contract 3"),
    ).toBeVisible();
    expect(shown()).toHaveAccessibleName("Which name?");
  });
});

describe("DCB-TC-194: the decisions that were decided for the operator, in the rail", () => {
  const taken = ["D-1", "D-2", "D-3", "D-4", "D-5"].map((id, index) =>
    v3Decision({
      id,
      question: `Question ${id}?`,
      status: "taken",
      answer: "unit",
      by: index === 0 ? "judge" : "agent",
      raised_at: `2026-12-15T09:1${index}:00Z`,
    }),
  );
  const panel = () => within(screen.getByRole("region", { name: /^Decided for you/ }));
  const show = (record: DeliveryV3Record) => renderWithProviders(v3Tab(v3View(record)));

  it("lists them with the answer and its author, and the strip counts none of them", async () => {
    show(recordWith(taken));
    expect(screen.queryByText(/decisions? waits? for you/)).toBeNull();
    expect(panel().getByRole("heading")).toHaveTextContent("Decided for you 5");
    expect(panel().getAllByRole("listitem")).toHaveLength(3);
    expect(panel().getAllByRole("listitem")[0]).toHaveTextContent(
      "Question D-1?unitReviewWU-005 · the judge",
    );
    await userEvent.click(panel().getByRole("button", { name: "Show all 5" }));
    expect(panel().getAllByRole("listitem")).toHaveLength(5);
  });

  it("opens the card of one, where the operator can overturn it", async () => {
    show(recordWith(taken));
    await userEvent.click(panel().getByRole("button", { name: "Review decision D-2" }));
    const opened = openedCards();
    expect(opened.map((each) => each.dataset.decision)).toEqual(["D-2"]);
    expect(
      within(opened[0] as HTMLElement).getByRole("button", { name: "Overturn" }),
    ).toBeVisible();
  });

  it("accepts all of them with one press, one control for each", async () => {
    let seq = 0;
    server.answer(SEND_DELIVERY_V3_CONTROL, () => ({ control_seq: ++seq }));
    show(recordWith(taken));
    await userEvent.click(panel().getByRole("button", { name: "Accept all" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual(
        taken.map(({ id }) => ({ kind: "review.accept", target: id, data: {} })),
      ),
    );
    await waitFor(() => expect(panel().queryByRole("listitem")).toBeNull());
    expect(panel().queryByRole("button", { name: "Accept all" })).toBeNull();
    expect(panel().getByText(answersSentText(5))).toBeVisible();
  });

  it("sends no accept for a Met that holds up its gate, which waits in the strip", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const met = v3Decision({
      id: "D-8",
      kind: "gate_case",
      unit: "WU-007",
      case: "TC-013",
      status: "taken",
      answer: "Met",
      by: "agent",
      raised_at: "2026-12-15T09:20:00Z",
    });
    const record = recordWith([v3Decision({ id: "D-9" }), ...taken.slice(0, 2), met]);
    show({
      ...record,
      gates: record.gates.map((gate) =>
        gate.unit === "WU-007" ? { ...gate, status: "provisional" as const } : gate,
      ),
    });
    expect(screen.getByText("2 decisions wait for you")).toBeVisible();
    expect(panel().getByRole("heading")).toHaveTextContent("Decided for you 2");
    await userEvent.click(panel().getByRole("button", { name: "Accept all" }));
    await waitFor(() => expect(panel().queryByRole("listitem")).toBeNull());
    expect(sentV3Controls()).toEqual(
      ["D-1", "D-2"].map((target) => ({ kind: "review.accept", target, data: {} })),
    );
  });

  it("stops at the first accept that the bench refuses, and keeps the rest", async () => {
    server.answer(
      SEND_DELIVERY_V3_CONTROL,
      refusal(409, { error: "The bench has no delivery", code: "NO_DELIVERY" }),
    );
    show(recordWith(taken));
    await userEvent.click(panel().getByRole("button", { name: "Accept all" }));
    expect(await panel().findByRole("alert")).toHaveTextContent("The bench has no delivery");
    expect(sentV3Controls()).toHaveLength(1);
    expect(panel().getByRole("heading")).toHaveTextContent("Decided for you 5");
  });

  it("sends no more accepts once another screen takes the place of the list", async () => {
    let answer = () => {};
    const first = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.answer(SEND_DELIVERY_V3_CONTROL, async () => {
      await first;
      return { control_seq: 1 };
    });
    show(recordWith(taken));
    await userEvent.click(panel().getByRole("button", { name: "Accept all" }));
    await userEvent.click(panel().getByRole("button", { name: "Review decision D-2" }));
    answer();
    await waitFor(() => expect(screen.getAllByText("sent")).toHaveLength(1));
    expect(sentV3Controls()).toHaveLength(1);
  });

  it("leaves out a decision that the operator overturned while the accepts go on", async () => {
    const answers: (() => void)[] = [];
    server.answer(SEND_DELIVERY_V3_CONTROL, async () => {
      const seq = answers.length + 1;
      await new Promise<void>((resolve) => answers.push(resolve));
      return { control_seq: seq };
    });
    show(recordWith(taken.slice(0, 3)));
    await userEvent.click(panel().getByRole("button", { name: "Open each decision" }));
    await userEvent.click(panel().getByRole("button", { name: "Accept all" }));
    const second = within(
      panel()
        .getAllByRole("article")
        .find((card) => card.dataset.decision === "D-2") as HTMLElement,
    );
    await userEvent.click(second.getByRole("button", { name: "Overturn" }));
    await userEvent.click(
      second.getAllByRole("button", { name: /^Overturn to: / })[0] as HTMLElement,
    );
    const first = { kind: "review.accept", target: "D-1" };
    const overturn = { kind: "decision.overturn", target: "D-2" };
    await waitFor(() => expect(sentV3Controls()).toMatchObject([first, overturn]));
    // The bench takes the overturn before the accept that was sent first.
    answers[1]?.();
    await second.findByText("sent");
    answers[0]?.();
    const third = { kind: "review.accept", target: "D-3" };
    await waitFor(() => expect(sentV3Controls()).toMatchObject([first, overturn, third]));
  });

  it("gives the primary button of the screen to the next one once an accept is on its way", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    show(recordWith(taken.slice(0, 2)));
    await userEvent.click(panel().getByRole("button", { name: "Open each decision" }));
    const primaries = () =>
      panel()
        .getAllByRole("article")
        .filter((card) => within(card).queryAllByRole("button").some(isPrimary))
        .map((card) => card.dataset.decision);
    expect(primaries()).toEqual(["D-1"]);
    await userEvent.click(
      panel().getAllByRole("button", { name: "Accept the review" })[0] as HTMLElement,
    );
    await waitFor(() => expect(primaries()).toEqual(["D-2"]));
  });

  it("says on the entry why the kernel refused its accept", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 9 });
    const one = recordWith(taken.slice(0, 1));
    const { rerender } = show(one);
    await userEvent.click(panel().getByRole("button", { name: "Accept all" }));
    await waitFor(() => expect(panel().queryByRole("listitem")).toBeNull());
    const refused = {
      source: "bench" as const,
      seq: 9,
      kind: "review.accept",
      reason: "The text of the case changed",
      at: "2026-12-15T09:42:00Z",
    };
    rerender(v3Tab(v3View(recordWith(taken.slice(0, 1), 9, [refused]))));
    expect(panel().getByRole("listitem")).toHaveTextContent("The text of the case changed");
  });

  it("stays beside the summary until the final approval, while one is left to review", async () => {
    const { rerender } = show({ ...recordWith(taken), phase: "awaiting_approval" });
    await userEvent.click(panel().getByRole("button", { name: "Review decision D-1" }));
    expect(openedCards().map((card) => card.dataset.decision)).toEqual(["D-1"]);
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    rerender(v3Tab(v3View({ ...recordWith(taken), phase: "complete" })));
    expect(screen.queryByRole("region", { name: /^Decided for you/ })).toBeNull();
  });

  it("says that none waits, and still opens the decisions of the record", async () => {
    show(recordWith([v3Decision({ status: "answered", answer: "unit", by: "operator" })]));
    expect(panel().getByText("No decision of an agent waits for your review.")).toBeVisible();
    await userEvent.click(panel().getByRole("button", { name: "Open each decision" }));
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-decision", "D-7");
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
  const review = () => screen.queryByRole("region", { name: "Decided for you" });

  it("lists and counts what waits for an answer, the oldest first, and keeps what an agent decided for the review", () => {
    show(() => true);
    // D-2 was raised after D-3 and D-5. D-6 has its answer, so it comes last.
    expect(idsIn(waiting())).toEqual(["D-1", "D-3", "D-5", "D-2", "D-6"]);
    expect(waiting()).toHaveTextContent("Decisions that wait for you: 4");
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
    const { waiting } = selectDecisionCards(view.record);
    const oldest = waiting[0];
    if (oldest === undefined) throw new Error("no open decision");
    expect(waiting.length).toBeGreaterThan(1);
    renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />);
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    const opened = openedCards();
    expect(opened.map((card) => card.dataset.decision)).toEqual([oldest.id]);
    // Only the action of the opened card is a primary button (its recommended
    // option, "Send the answer" or "Accept the review").
    const primaries = within(region("decisions")).getAllByRole("button").filter(isPrimary);
    expect(primaries).toHaveLength(1);
    expect(primaries.every((button) => opened[0]?.contains(button))).toBe(true);
  });

  it("opens the decisions from the rail, and goes back to the board", async () => {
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
    await userEvent.click(screen.getByRole("button", { name: "Open each decision" }));
    expect(screen.getByTestId("decision-card")).toHaveAttribute("data-decision", "D-1");
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(screen.getByRole("region", { name: "Needs you" })).toBeVisible();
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

describe("a decision that the judge answers", () => {
  it("is on the decisions screen with its own mark and counts as none that waits, with the primary on the one of the operator", () => {
    const judged = v3Decision({ id: "D-1", waits_for: "judge" });
    const given = v3Decision({ id: "D-2", waits_for: "operator" });
    const show = (decisions: DeliveryV3Decision[]) => (
      <V3DecisionsView
        view={v3View(deliveryV3Record({ decisions }))}
        projectId="demo"
        benchId={4}
        onBack={() => {}}
      />
    );
    const { rerender } = renderWithProviders(show([judged, given]));
    const count = () => screen.getByTestId("v3-decisions-count");
    expect(count()).toHaveTextContent("Decisions that wait for you: 1");
    const items = () => screen.getAllByRole("listitem").filter((one) => one.dataset.opened);
    expect(items().map((one) => one.dataset.opened)).toEqual(["true", "false"]);
    expect(items()[1]).toHaveTextContent("the judge decides");

    rerender(show([judged]));
    expect(count()).toHaveTextContent("Decisions that wait for you: 0");
    expect(items()).toHaveLength(1);
    expect(items()[0]).toHaveTextContent("the judge decides");
  });
});
