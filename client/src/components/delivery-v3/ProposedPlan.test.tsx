// The dialog of a plan that a change of the spec proposes during a run
// (DCB-WU-039): the strip item opens it, it shows the texts and the hash of the
// proposal, confirms exactly that plan, and closes with the proposal
// (DCB-TC-185, DCB-TC-187, DCB-TC-188), and it works with the keyboard only
// (DCB-TC-192). Axe runs in the browser, which has the colors of both themes.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Adjustment, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  planHash,
  v3Control,
  v3ControlsOf,
  v3Proposal,
  v3RecordOfProposals,
} from "../../../../shared/test/delivery-v3";
import { useDeliveryView } from "../../hooks/useDeliveryView";
import { v3Tab, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { PRESS_HOLD_MS } from "../../hooks/usePressHold";
import { passTime, useFakeClockUser } from "../../test/fake-clock";
import { renderWithProviders } from "../../test/renderWithProviders";

const PLAN_CONFIRM = "POST /projects/:projectId/benches/:benchId/delivery/v3/plan-confirm";
const ITEM = "A new plan waits for you";
const OPEN = "Review the new plan";
const H2 = planHash("b");
const H3 = planHash("c");

type Patch = Partial<DeliveryV3Record>;

const tabOf = (adjustments?: DeliveryV3Adjustment[], patch: Patch = {}, history = v3History()) =>
  v3Tab(v3View(v3RecordOfProposals(adjustments, { ...v3ControlsOf(), ...patch }), { history }));

function v3History(...controls: ReturnType<typeof v3Control>[]) {
  return controls;
}

/** Shows the tab of a record and opens the dialog of its proposed plan. */
async function openPlan(...args: Parameters<typeof tabOf>) {
  const user = userEvent.setup();
  const { rerender } = renderWithProviders(tabOf(...args));
  await user.click(screen.getByRole("button", { name: OPEN }));
  return { user, rerender, dialog: await screen.findByRole("dialog", { name: ITEM }) };
}

/** The tab over the view that the server answers. */
function LiveTab() {
  const { data } = useDeliveryView("demo", 4);
  return data?.contract === "v3" ? v3Tab(data) : null;
}

const confirmButton = (dialog: HTMLElement) =>
  within(dialog).queryByRole("button", { name: /^Confirm plan/ });

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

describe("DCB-TC-185: change only the plan with a confirmation during a run", () => {
  it("test_dcb_tc_185_the_confirmation_has_the_hash_no_override_and_the_budget_and_the_mode_of_the_record", async () => {
    server.answer(PLAN_CONFIRM, { control_seq: 1 });
    const { cost } = v3RecordOfProposals();
    const { user, dialog } = await openPlan(undefined, {
      mode: "auto",
      cost: { ...cost, soft_budget_usd: 60 },
    });
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    expect(server.requests(PLAN_CONFIRM).map(({ body }) => body)).toEqual([
      { plan_hash: H2, overrides: [], soft_budget_usd: 60, mode: "auto" },
    ]);
    // The confirmation waits for the kernel, so a second press sends nothing. The
    // button is not disabled, because it then loses the focus in a browser.
    expect(await within(dialog).findByText(/^plan\.confirm sent\./)).toBeVisible();
    const waiting = within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" });
    expect(waiting).toHaveAttribute("aria-disabled", "true");
    expect(waiting).toBeEnabled();
    await user.click(waiting);
    expect(server.requests(PLAN_CONFIRM)).toHaveLength(1);
  });

  it("test_dcb_tc_185_the_phase_winding_down_has_no_confirm_plan_and_names_the_phases_that_have_it", async () => {
    const { dialog } = await openPlan(undefined, { phase: "winding_down" });
    expect(confirmButton(dialog)).toBeNull();
    expect(dialog).toHaveTextContent("It is open in the phases running and paused.");
  });

  it("dcb_wu_039_a_change_of_the_mode_that_the_kernel_has_not_read_holds_the_confirmation", async () => {
    const history = v3History(v3Control(1, "mode.switch", { mode: "auto" }));
    const { rerender, dialog } = await openPlan(undefined, {}, history);
    expect(confirmButton(dialog)).toHaveAttribute("aria-disabled", "true");
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "The kernel applies your change of the mode first.",
    );
    rerender(tabOf(undefined, { mode: "auto", ...v3ControlsOf(1) }, history));
    expect(confirmButton(dialog)).not.toHaveAttribute("aria-disabled");
  });
});

describe("DCB-TC-187: read the hash of a proposed plan from its texts", () => {
  it("test_dcb_tc_187_with_a_null_reason_the_button_has_the_hash_of_the_title", async () => {
    const { dialog } = await openPlan();
    expect(confirmButton(dialog)).toHaveAccessibleName("Confirm plan bbbbbbb");
    expect(dialog).toHaveTextContent("The spec adds WU-009.");
    expect(dialog).toHaveTextContent(`plan ${H2}`);
  });

  it("test_dcb_tc_187_with_a_hash_in_the_reason_the_button_has_it_and_the_dialog_shows_the_reason", async () => {
    const reason = `the hash is now ${H3}, because the confirmed plan changed`;
    const { dialog } = await openPlan([v3Proposal({ reason })]);
    expect(confirmButton(dialog)).toHaveAccessibleName("Confirm plan ccccccc");
    expect(within(dialog).getByText(reason)).toBeVisible();
  });

  it("test_dcb_tc_187_with_a_hash_of_63_characters_there_is_no_confirm_plan_and_the_dialog_names_plan_confirm", async () => {
    const title = `The spec adds WU-009. Its hash is ${H2.slice(0, -1)}.`;
    const { dialog } = await openPlan([v3Proposal({ title })]);
    expect(within(dialog).getByText(title)).toBeVisible();
    expect(confirmButton(dialog)).toBeNull();
    expect(dialog).toHaveTextContent("Confirm the plan in the main session with plan.confirm.");
  });
});

describe("DCB-TC-188: a list of units that gives no plan", () => {
  it("test_dcb_tc_188_a_refused_plan_has_no_item_in_the_strip", () => {
    renderWithProviders(
      tabOf([v3Proposal({ id: "ADJ-003", effect: "refused", reason: "WU-004 is merged." })]),
    );
    expect(screen.getByRole("region", { name: "Needs you" })).toBeVisible();
    expect(screen.queryByText(ITEM)).toBeNull();
  });

  it("test_dcb_tc_188_a_withdrawn_plan_closes_its_dialog_and_leaves_the_strip", async () => {
    const { rerender } = await openPlan([v3Proposal({ id: "ADJ-004" })]);
    rerender(tabOf([v3Proposal({ id: "ADJ-004", effect: "withdrawn" })]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(ITEM)).toBeNull();
    // A later proposal does not open the dialog by itself.
    rerender(tabOf([v3Proposal({ id: "ADJ-005" })]));
    expect(screen.getByRole("button", { name: OPEN })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a confirmation that the record or the kernel refuses", () => {
  it("dcb_wu_039_after_plan_changed_the_dialog_shows_the_new_text_and_says_that_it_changed", async () => {
    const changed = v3Proposal({ title: `The spec drops WU-009. Its hash is ${H3}.` });
    server.answer(
      "GET /projects/:projectId/benches/:benchId/delivery/view",
      v3View(v3RecordOfProposals()),
      v3View(v3RecordOfProposals([changed])),
    );
    server.answer(
      PLAN_CONFIRM,
      refusal(409, { error: "The plan changed.", code: "PLAN_CHANGED", plan_hash: H3 }),
      { control_seq: 1 },
    );
    const user = useFakeClockUser();
    renderWithProviders(<LiveTab />);
    await user.click(await screen.findByRole("button", { name: OPEN }));
    const dialog = await screen.findByRole("dialog", { name: ITEM });
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    // The refusal reads the view again, which has the new plan.
    const next = await within(dialog).findByRole("button", { name: "Use the new plan" });
    expect(dialog).toHaveTextContent("The spec drops WU-009.");
    expect(dialog).not.toHaveTextContent("The spec adds WU-009.");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "The plan changed while you read it",
    );
    // No press confirms the new plan before the operator takes it.
    expect(confirmButton(dialog)).toBeNull();
    // The second click of a double click, on the same button, confirms nothing.
    await user.dblClick(next);
    expect(confirmButton(dialog)).toHaveFocus();
    // The dialog got smaller, so that click can land beside it: it stays open.
    await user.click(document.body);
    expect(dialog).toBeInTheDocument();
    await passTime(PRESS_HOLD_MS - 100);
    expect(confirmButton(dialog)).toHaveAttribute("aria-disabled", "true");
    expect(server.requests(PLAN_CONFIRM)).toHaveLength(1);
    await passTime(100);
    expect(confirmButton(dialog)).not.toHaveAttribute("aria-disabled");
    expect(confirmButton(dialog)).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan ccccccc" }));
    expect(server.requests(PLAN_CONFIRM).map(({ body }) => body)).toEqual([
      expect.objectContaining({ plan_hash: H2 }),
      expect.objectContaining({ plan_hash: H3 }),
    ]);
  });

  it("dcb_wu_039_an_error_about_the_mode_goes_once_the_kernel_handled_the_switch", async () => {
    const message = "The kernel applies your change of the mode first.";
    server.answer(PLAN_CONFIRM, refusal(409, { error: message, code: "MODE_PENDING" }));
    const { user, rerender, dialog } = await openPlan();
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
    // The kernel refuses the switch, so the record keeps its mode.
    rerender(tabOf(undefined, v3ControlsOf(1)));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(confirmButton(dialog)).not.toHaveAttribute("aria-disabled");
  });

  it("dcb_wu_039_an_error_about_the_phase_goes_once_the_record_has_the_new_phase", async () => {
    const message = "The phase winding down does not permit plan.confirm.";
    server.answer(PLAN_CONFIRM, refusal(409, { error: message, code: "PHASE_REFUSES" }));
    const { user, rerender, dialog } = await openPlan();
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
    rerender(tabOf(undefined, { phase: "winding_down" }));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(dialog).toHaveTextContent("It is open in the phases running and paused.");
  });

  it("dcb_wu_039_an_error_of_the_send_stays_when_the_kernel_handles_another_control", async () => {
    server.answer(PLAN_CONFIRM, refusal(500, "Internal Server Error"));
    const { user, rerender, dialog } = await openPlan();
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    await within(dialog).findByRole("alert");
    rerender(tabOf(undefined, v3ControlsOf(1)));
    expect(within(dialog).getByRole("alert")).toBeVisible();
  });

  it("dcb_wu_039_shows_the_reason_of_the_kernel_and_offers_the_confirmation_again", async () => {
    const refused = v3ControlsOf(1, [
      {
        source: "bench",
        seq: 1,
        kind: "plan.confirm",
        reason: "the plan is not ready",
        at: "2026-12-15T09:39:00Z",
      },
    ]);
    const history = v3History(v3Control(1, "plan.confirm", { plan_hash: H2 }));
    const { dialog } = await openPlan(undefined, refused, history);
    expect(dialog).toHaveTextContent("The kernel refused");
    expect(dialog).toHaveTextContent("the plan is not ready");
    expect(confirmButton(dialog)).not.toHaveAttribute("aria-disabled");
  });
});

describe("a confirmation that fails after the operator closed the dialog", () => {
  const FAILED = "The confirmation of plan bbbbbbb failed: ";

  /** Confirms the plan, and closes the dialog before the answer. */
  async function confirmAndClose(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it("dcb_wu_050_the_strip_and_the_opened_dialog_show_the_error_until_the_next_confirmation", async () => {
    const { release } = server.hold(PLAN_CONFIRM);
    const { user, dialog } = await openPlan();
    await confirmAndClose(user, dialog);
    // The request still waits, so the dialog that opens again sends no other.
    await user.click(screen.getByRole("button", { name: OPEN }));
    const waiting = await screen.findByRole("dialog", { name: ITEM });
    expect(confirmButton(waiting)).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    release(refusal(500, "Internal Server Error"));
    expect(await screen.findByRole("alert")).toHaveTextContent(`${FAILED}Internal Server Error`);

    await user.click(screen.getByRole("button", { name: OPEN }));
    const again = await screen.findByRole("dialog", { name: ITEM });
    expect(within(again).getByRole("alert")).toHaveTextContent("Internal Server Error");
    server.answer(PLAN_CONFIRM, { control_seq: 1 });
    await user.click(within(again).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    expect(await within(again).findByText(/^plan\.confirm sent\./)).toBeVisible();
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("button", { name: OPEN })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("dcb_wu_050_the_strip_shows_plan_changed_until_the_operator_read_the_new_plan", async () => {
    const { release } = server.hold(PLAN_CONFIRM);
    const { user, rerender, dialog } = await openPlan();
    await confirmAndClose(user, dialog);
    release(refusal(409, { error: "The plan changed.", code: "PLAN_CHANGED", plan_hash: H3 }));
    expect(await screen.findByRole("alert")).toHaveTextContent(`${FAILED}The plan changed.`);
    // The view that the refusal reads has the new plan.
    rerender(tabOf([v3Proposal({ title: `The spec drops WU-009. Its hash is ${H3}.` })]));
    expect(screen.getByRole("alert")).toHaveTextContent(`${FAILED}The plan changed.`);
    await user.click(screen.getByRole("button", { name: OPEN }));
    const next = await screen.findByRole("dialog", { name: ITEM });
    expect(within(next).queryByRole("alert")).toBeNull();
    await user.click(within(next).getByRole("button", { name: "Not now" }));
    expect(await screen.findByRole("button", { name: OPEN })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("dcb_wu_050_the_strip_shows_a_refusal_when_the_kernel_handled_a_control_before_the_answer", async () => {
    const { release } = server.hold(PLAN_CONFIRM);
    const { user, rerender, dialog } = await openPlan();
    await user.click(within(dialog).getByRole("button", { name: "Confirm plan bbbbbbb" }));
    rerender(tabOf(undefined, v3ControlsOf(1)));
    release(refusal(409, { error: "The mode waits.", code: "MODE_PENDING" }));
    // The dialog hides a refusal about an earlier state of the record.
    await waitFor(() => expect(confirmButton(dialog)).not.toHaveAttribute("aria-disabled"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent(`${FAILED}The mode waits.`);
  });

  it("dcb_wu_050_a_later_proposal_does_not_show_the_error_of_an_earlier_one", async () => {
    server.answer(PLAN_CONFIRM, refusal(500, "Internal Server Error"));
    const { user, rerender, dialog } = await openPlan();
    await confirmAndClose(user, dialog);
    expect(await screen.findByRole("alert")).toBeVisible();
    rerender(tabOf([v3Proposal({ effect: "withdrawn" })]));
    rerender(tabOf([v3Proposal({ id: "ADJ-008" })]));
    expect(screen.getByRole("button", { name: OPEN })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a plan that the kernel proposes again after its confirmation", () => {
  it("dcb_wu_049_the_dialog_does_not_show_the_confirmation_of_the_earlier_proposal", async () => {
    // The bench sent the confirmation at 09:40, and the kernel applied it.
    const history = v3History(v3Control(1, "plan.confirm", { plan_hash: H2 }));
    const again = v3Proposal({ id: "ADJ-007", at: "2026-12-15T09:50:00Z" });
    const { dialog } = await openPlan([again], v3ControlsOf(1), history);
    expect(within(dialog).queryByText(/^plan\.confirm/)).toBeNull();
    expect(confirmButton(dialog)).not.toHaveAttribute("aria-disabled");
  });
});

describe("DCB-TC-192: confirm a proposed plan with the keyboard only", () => {
  it("test_dcb_tc_192_escape_closes_the_dialog_and_the_focus_goes_back_and_enter_confirms", async () => {
    server.answer(PLAN_CONFIRM, { control_seq: 1 });
    const user = userEvent.setup();
    renderWithProviders(tabOf());
    const open = screen.getByRole("button", { name: OPEN });
    act(() => open.focus());
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: ITEM });
    for (let press = 0; press < 4; press += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(open).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.requests(PLAN_CONFIRM)).toEqual([]);

    await user.keyboard("{Enter}");
    const again = await screen.findByRole("dialog", { name: ITEM });
    await user.tab();
    await user.tab();
    expect(within(again).getByRole("button", { name: "Confirm plan bbbbbbb" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await within(again).findByText(/^plan\.confirm sent\./)).toBeVisible();
    expect(server.requests(PLAN_CONFIRM)).toHaveLength(1);
  });
});
