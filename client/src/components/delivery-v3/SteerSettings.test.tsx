// The panel "Settings" of the `steer` screen (DCB-WU-031): the open cap and
// the round limit of a running delivery, each in a field, change with one
// `settings.set` (DCB-TC-134), and a value below its least value names its
// error and sends nothing (DCB-TC-135).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3View, v3Tab, sentV3Controls } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

const SEND_DELIVERY_V3_CONTROL = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

const AT = "2026-12-15T09:40:00Z";

function record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  const base = deliveryV3Record();
  return {
    ...base,
    settings: { ...base.settings, open_cap: 5, round_limit: 3 },
    open: { ...base.open, cap: 5 },
    ...patch,
  };
}

const panel = () => screen.getByTestId("steer-settings");

async function openSteer(view: DeliveryV3View) {
  const rendered = renderWithProviders(v3Tab(view));
  await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
  return rendered;
}

async function type(label: "Open cap" | "Round limit", value: string) {
  await userEvent.clear(within(panel()).getByLabelText(label));
  await userEvent.type(within(panel()).getByLabelText(label), value);
}

function sendButton(): HTMLElement {
  return within(panel()).getByRole("button", { name: "Change the settings" });
}

function errors(): string[] {
  return within(panel())
    .queryAllByTestId("steer-setting-error")
    .map((element) => element.textContent ?? "");
}

describe("the panel Settings of Steer (the demonstration)", () => {
  it("dcb_wu_031_shows_the_open_cap_and_the_round_limit_of_the_record_and_sends_open_cap_6_alone", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    await openSteer(v3View(record()));
    expect(within(panel()).getByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("5");
    expect(within(panel()).getByLabelText("Round limit")).toHaveValue("3");
    // No setting differs from the record yet, so nothing goes.
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");

    await type("Open cap", "6");
    await userEvent.click(sendButton());
    await waitFor(() => expect(sentV3Controls()).toHaveLength(1));
    expect(sentV3Controls()).toEqual([
      { kind: "settings.set", target: null, data: { open_cap: 6 } },
    ]);
  });
});

describe("the open cap in auto mode", () => {
  it("says that the cap is not used, and says nothing of it in attended mode", async () => {
    const { rerender } = await openSteer(v3View(record({ contract: "3.3.0", mode: "auto" })));
    expect(
      within(panel()).getByText(/^Now: open cap 5 \(not used in auto mode\), round limit 3\./),
    );
    rerender(v3Tab(v3View(record({ contract: "3.3.0", mode: "attended" }))));
    expect(within(panel()).getByText(/^Now: open cap 5, round limit 3\./)).toBeInTheDocument();
  });
});

describe("DCB-TC-134: change the open cap of a running delivery", () => {
  it("test_dcb_tc_134_open_cap_6_shows_as_sent_then_as_applied_and_steer_shows_the_cap_6", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const { rerender } = await openSteer(v3View(record()));

    // 1. Set the open cap to 6 and send the change.
    await type("Open cap", "6");
    await userEvent.click(sendButton());
    await waitFor(() =>
      expect(within(panel()).getByTestId("steer-settings-state")).toHaveAttribute(
        "data-control-status",
        "sent",
      ),
    );
    expect(sentV3Controls()).toEqual([
      { kind: "settings.set", target: null, data: { open_cap: 6 } },
    ]);
    expect(within(panel()).getByTestId("steer-settings-state")).toHaveTextContent(
      "settings.set to open cap 6 sent",
    );
    // While the kernel has not read it, a second press writes nothing.
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");

    // 2. The kernel applies it, writes `settings.changed` and the record.
    const control: DeliveryV3Control = {
      contract: "3.0.0",
      control_seq: 1,
      at: AT,
      author: "Ada Operator",
      kind: "settings.set",
      target: null,
      data: { open_cap: 6 },
    };
    const applied = record();
    rerender(
      v3Tab(
        v3View(
          {
            ...applied,
            controls: { handled_seq: 1, refused: [] },
            settings: { ...applied.settings, open_cap: 6 },
            open: { ...applied.open, cap: 6 },
          },
          { history: [control], controls: [] },
        ),
      ),
    );
    expect(within(panel()).getByTestId("steer-settings-state")).toHaveAttribute(
      "data-control-status",
      "applied",
    );
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent(
      `${applied.open.count} of 6 open`,
    );
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("6");
    expect(within(panel()).getByLabelText("Round limit")).toHaveValue("3");
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");
  });

  it("test_dcb_tc_134_steer_has_a_field_for_the_open_cap_and_the_round_limit_and_no_other_setting", async () => {
    await openSteer(v3View(record()));
    const fields = within(panel()).getAllByRole("textbox");
    expect(fields.map((field) => field.getAttribute("data-setting"))).toEqual([
      "open_cap",
      "round_limit",
    ]);
    expect(panel().querySelectorAll("input, select, textarea")).toHaveLength(2);
    for (const name of ["Branch prefix", "Tracker", "API key"]) {
      expect(within(panel()).queryByLabelText(name)).toBeNull();
    }
  });
});

describe("the fields of Steer follow the record", () => {
  it("dcb_wu_031_a_new_value_of_the_record_replaces_the_typed_text_also_when_it_goes_back", async () => {
    const base = record();
    const { rerender } = await openSteer(v3View(base));
    await type("Open cap", "6");
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("6");

    // The record moves to 7 from elsewhere: the field shows 7, and nothing goes.
    rerender(v3Tab(v3View({ ...base, settings: { ...base.settings, open_cap: 7 } })));
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("7");
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");

    // The record goes back to 5: the text typed against 5 does not come back.
    rerender(v3Tab(v3View(base)));
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("5");
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");
  });
});

describe("DCB-TC-135: refuse an open cap below 0 and a round limit below 1", () => {
  it("test_dcb_tc_135_names_the_error_of_each_value_and_disables_the_send", async () => {
    await openSteer(v3View(record()));

    // 1. An open cap of -1.
    await type("Open cap", "-1");
    // The hint of the field is its error line: the rule shows one time.
    expect(errors()).toEqual(["Open cap: 0 or more. At 0 the cap is off."]);
    expect(within(panel()).getByLabelText("Open cap")).toHaveAttribute("aria-invalid", "true");
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");

    // 2. A round limit of 0, with a valid open cap.
    await type("Open cap", "5");
    await type("Round limit", "0");
    expect(errors()).toEqual(["Round limit: 1 or more. Roubo sends no change with 0."]);
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");

    // Both at once name both.
    await type("Open cap", "-1");
    expect(errors()).toEqual([
      "Open cap: 0 or more. At 0 the cap is off.",
      "Round limit: 1 or more. Roubo sends no change with 0.",
    ]);
    expect(
      within(panel()).getAllByText("Round limit: 1 or more. Roubo sends no change with 0."),
    ).toHaveLength(1);
    await userEvent.type(within(panel()).getByLabelText("Open cap"), "{Enter}");
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
  });

  it("test_dcb_tc_135_an_open_cap_of_0_sends_one_settings_set_with_open_cap_0", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    await openSteer(v3View(record()));
    await type("Open cap", "0");
    expect(errors()).toEqual([]);
    await userEvent.click(sendButton());
    await waitFor(() => expect(sentV3Controls()).toHaveLength(1));
    expect(sentV3Controls()).toEqual([
      { kind: "settings.set", target: null, data: { open_cap: 0 } },
    ]);
  });

  it("dcb_wu_031_shows_the_refusal_of_the_route", async () => {
    server.answer(
      SEND_DELIVERY_V3_CONTROL,
      refusal(400, {
        error: "The control fails the control type of contract 3.0.0: Open cap: 0 or more",
        code: "INVALID_CONTROL",
        errors: ["Open cap: 0 or more"],
      }),
    );
    await openSteer(v3View(record()));
    await type("Round limit", "4");
    await userEvent.click(sendButton());
    expect(await within(panel()).findByTestId("steer-settings-error")).toHaveTextContent(
      "Open cap: 0 or more",
    );
  });

  it("dcb_wu_031_a_phase_that_refuses_settings_set_disables_the_fields", async () => {
    await openSteer(v3View(record({ phase: "verifying" })));
    expect(within(panel()).getByLabelText("Open cap")).toBeDisabled();
    expect(within(panel()).getByLabelText("Round limit")).toBeDisabled();
    expect(sendButton()).toBeDisabled();
    expect(panel()).toHaveTextContent("does not permit settings.set");
  });
});
