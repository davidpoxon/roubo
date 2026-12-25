// The form "Add a bug" of the screen "Adjustments" (DCB-WU-037): the button
// that opens it, its faults, the one `fix.add` that it sends, the state of that
// control, and its use with the keyboard (DCB-TC-177, DCB-TC-178,
// DCB-TC-174).
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { expectNoAxeFindings } from "../../test/axe";
import { sentV3Controls, v3Tab, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { pasteInto } from "../../test/fields";
import { renderWithProviders } from "../../test/renderWithProviders";
import { deliveryV3Record } from "../../../../shared/test/delivery";

const gate = (unit: string) => ({
  unit,
  status: "passed" as const,
  passed: 1,
  failed: 0,
  undecided: 0,
});

const recordOf = (patch: Partial<DeliveryV3Record> = {}) =>
  deliveryV3Record({
    contract: "3.1.0",
    phase: "running",
    adjustments: [],
    gates: [gate("G-001"), gate("G-002")],
    ...patch,
  });

const addButton = () => screen.getByRole("button", { name: "Add a bug" });
const dialog = () => screen.getByRole("dialog", { name: "Add a bug" });
const field = (name: string) => within(dialog()).getByRole("textbox", { name });
const gateMenu = () => within(dialog()).getByRole("button", { name: /Verify gate/ });
const send = () => within(dialog()).getByRole("button", { name: "Send the bug" });
const faults = () =>
  within(dialog())
    .queryAllByRole("alert")
    .map((alert) => alert.textContent);

async function openScreen(record: DeliveryV3Record = recordOf()) {
  const rendered = renderWithProviders(v3Tab(v3View(record)));
  await userEvent.click(screen.getByRole("button", { name: /^Adjustments/ }));
  return rendered;
}

async function chooseGate(name: RegExp) {
  await userEvent.click(gateMenu());
  await userEvent.click(screen.getByRole("option", { name }));
}

async function fillIn() {
  await userEvent.type(field("Issue"), "#451");
  await userEvent.type(field("Title"), "No count");
  await userEvent.type(field("Text"), "The strip.");
}

beforeEach(() => {
  server.answer("POST /projects/:projectId/benches/:benchId/delivery/v3/controls", {
    control_seq: 8,
  });
});

describe("the form Add a bug", () => {
  it("dcb_tc_177_names_each_missing_field_and_sends_no_control", async () => {
    await openScreen();
    await userEvent.click(addButton());
    await userEvent.click(send());
    expect(faults()).toEqual(["Name the issue of the bug.", "Write a title.", "Write a text."]);
    expect(field("Issue")).toHaveAccessibleDescription("Name the issue of the bug.");
    expect(sentV3Controls()).toEqual([]);
  });

  it("dcb_tc_177_refuses_a_text_of_more_than_4000_characters", async () => {
    await openScreen();
    await userEvent.click(addButton());
    await userEvent.type(field("Issue"), "#451");
    await userEvent.type(field("Title"), "No count");
    await pasteInto(userEvent, field("Text"), "a".repeat(4001));
    await userEvent.click(send());
    expect(faults()).toEqual(["A text has at most 4,000 characters."]);
    expect(sentV3Controls()).toEqual([]);
  });

  it("dcb_tc_177_sends_one_fix_add_for_the_gate_that_the_operator_selects", async () => {
    await openScreen();
    await userEvent.click(addButton());
    await chooseGate(/^G-002/);
    await fillIn();
    await userEvent.click(send());
    expect(sentV3Controls()).toEqual([
      {
        kind: "fix.add",
        target: null,
        data: { gate: "G-002", ref: "#451", title: "No count", text: "The strip." },
      },
    ]);
    expect(within(dialog()).getByTestId("add-bug-state")).toHaveTextContent(
      "fix.add to G-002 sent",
    );

    // A second press while the control is sent writes no second one.
    expect(send()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(send());
    expect(sentV3Controls()).toHaveLength(1);
  });

  it("dcb_wu_037_picks_no_other_gate_when_the_chosen_one_leaves_the_record", async () => {
    const { rerender } = await openScreen();
    await userEvent.click(addButton());
    await chooseGate(/^G-002/);
    await fillIn();
    rerender(v3Tab(v3View(recordOf({ gates: [gate("G-001"), gate("G-003")] }))));
    await userEvent.click(send());
    expect(faults()).toEqual(["Choose a verify gate."]);
    expect(sentV3Controls()).toEqual([]);
  });

  it("dcb_wu_037_shows_why_the_bench_refused_a_send_and_keeps_the_values", async () => {
    server.answer(
      "POST /projects/:projectId/benches/:benchId/delivery/v3/controls",
      refusal(409, {
        error: "The phase wound down does not permit fix.add",
        code: "PHASE_REFUSES",
      }),
    );
    const { rerender } = await openScreen();
    await userEvent.click(addButton());
    await fillIn();
    await userEvent.click(send());
    await within(dialog()).findByRole("alert");
    rerender(v3Tab(v3View(recordOf({ phase: "wound_down" }))));
    expect(faults()).toEqual(["The phase wound down does not permit fix.add"]);
    expect(field("Title")).toHaveValue("No count");
    expect(send()).toHaveAttribute("aria-disabled", "true");
  });

  it("dcb_wu_037_keeps_the_values_while_the_form_is_closed", async () => {
    await openScreen();
    await userEvent.click(addButton());
    await chooseGate(/^G-002/);
    await fillIn();
    await userEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
    await userEvent.click(addButton());
    expect(gateMenu()).toHaveTextContent("G-002");
    expect(field("Title")).toHaveValue("No count");
  });

  it("dcb_wu_037_empties_the_form_only_for_the_bug_that_the_kernel_applied", async () => {
    const applied = (seq: number) =>
      recordOf({ controls: { handled_seq: seq, refused: [] } as DeliveryV3Record["controls"] });
    const close = () => userEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
    const { rerender } = await openScreen();
    await userEvent.click(addButton());
    await fillIn();
    await userEvent.click(send());
    await within(dialog()).findByTestId("add-bug-state");
    rerender(v3Tab(v3View(applied(8))));
    await close();
    await userEvent.click(addButton());
    expect(field("Title")).toHaveValue("");

    // The next bug stays, though the last bug that was sent is applied.
    await userEvent.type(field("Title"), "Another");
    await close();
    await userEvent.click(addButton());
    expect(field("Title")).toHaveValue("Another");
  });

  it("dcb_tc_177_gives_no_button_with_no_gate", async () => {
    const { rerender } = await openScreen();
    await userEvent.click(addButton());
    rerender(v3Tab(v3View(recordOf({ gates: [] }))));
    // The open form stays with what the operator wrote, and sends nothing.
    expect(dialog()).toHaveTextContent("The delivery has no verify gate.");
    expect(send()).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Add a bug" })).toBeNull();
  });

  it.each(["wound_down", "complete"] as const)(
    "dcb_wu_037_gives_no_button_in_the_phase_%s",
    async (phase) => {
      await openScreen(recordOf({ phase }));
      expect(screen.queryByRole("button", { name: "Add a bug" })).toBeNull();
    },
  );

  it("dcb_tc_178_shows_a_refused_bug_with_its_reason_and_keeps_the_four_values", async () => {
    const { rerender } = await openScreen();
    await userEvent.click(addButton());
    await chooseGate(/^G-002/);
    await fillIn();
    await userEvent.click(send());

    rerender(
      v3Tab(
        v3View(
          recordOf({
            controls: {
              handled_seq: 8,
              refused: [{ source: "bench", seq: 8, reason: "bug_open" }],
            } as DeliveryV3Record["controls"],
          }),
          { history: [] as DeliveryV3Control[] },
        ),
      ),
    );

    const state = within(dialog()).getByTestId("add-bug-state");
    expect(state).toHaveAttribute("data-control-status", "refused");
    expect(state).toHaveTextContent("bug_open");
    expect(gateMenu()).toHaveTextContent("G-002");
    expect(field("Issue")).toHaveValue("#451");
    expect(field("Title")).toHaveValue("No count");
    expect(field("Text")).toHaveValue("The strip.");
  });

  it("dcb_tc_174_works_with_the_keyboard_and_gives_the_focus_back", async () => {
    await openScreen();
    act(() => addButton().focus());
    await userEvent.keyboard("{Enter}");
    expect(dialog()).toContainElement(document.activeElement as HTMLElement);
    await userEvent.tab();
    expect(gateMenu()).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("#451");
    await userEvent.tab();
    await userEvent.keyboard("No count");
    await userEvent.tab();
    await userEvent.keyboard("The strip.");
    await userEvent.tab({ shift: true });
    await userEvent.keyboard("{Enter}");
    expect(sentV3Controls()).toHaveLength(1);
    expect(field("Title")).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(addButton()).toHaveFocus());
  });

  it("dcb_tc_174_has_no_axe_violation", async () => {
    await openScreen();
    await userEvent.click(addButton());
    await userEvent.click(send());
    expectNoAxeFindings(await axe(dialog()));
  });
});
