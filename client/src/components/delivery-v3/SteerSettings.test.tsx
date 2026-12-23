// The panel "Settings" of the `steer` screen (DCB-WU-031): the open cap and
// the round limit of a running delivery, each in a field, change with one
// `settings.set` (DCB-TC-134), and a value below its least value names its
// error and sends nothing (DCB-TC-135).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  sendDeliveryV3Control: vi.fn(),
  fetchTestbenchPlan: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(api.sendDeliveryV3Control).mockReset();
  vi.mocked(api.fetchTestbenchPlan).mockRejectedValue(new api.ApiError("no plan", 404));
});

const AT = "2026-12-15T09:40:00Z";

function record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  const base = v3FixtureRecord();
  return {
    ...base,
    settings: { ...base.settings, open_cap: 5, round_limit: 3 },
    open: { ...base.open, cap: 5 },
    ...patch,
  };
}

function viewOf(rec: DeliveryV3Record, history: DeliveryV3Control[] = []): DeliveryV3View {
  return {
    contract: "v3",
    now: rec.updated_at,
    record: rec,
    controls: [],
    history,
    session: { id: null, state: "none", attention: null },
  };
}

function tab(view: DeliveryV3View) {
  return <V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />;
}

function sentRequests() {
  return vi.mocked(api.sendDeliveryV3Control).mock.calls.map(([, , request]) => request);
}

function panel(): HTMLElement {
  return screen.getByTestId("steer-settings");
}

async function openSteer(view: DeliveryV3View) {
  const rendered = renderWithProviders(tab(view));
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
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    await openSteer(viewOf(record()));
    expect(within(panel()).getByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("5");
    expect(within(panel()).getByLabelText("Round limit")).toHaveValue("3");
    // No setting differs from the record yet, so nothing goes.
    expect(sendButton()).toBeDisabled();

    await type("Open cap", "6");
    await userEvent.click(sendButton());
    await waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()).toEqual([{ kind: "settings.set", target: null, data: { open_cap: 6 } }]);
  });
});

describe("DCB-TC-134: change the open cap of a running delivery", () => {
  it("test_dcb_tc_134_open_cap_6_shows_as_sent_then_as_applied_and_steer_shows_the_cap_6", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    const { rerender } = await openSteer(viewOf(record()));

    // 1. Set the open cap to 6 and send the change.
    await type("Open cap", "6");
    await userEvent.click(sendButton());
    await waitFor(() =>
      expect(within(panel()).getByTestId("steer-settings-state")).toHaveAttribute(
        "data-control-status",
        "sent",
      ),
    );
    expect(sentRequests()).toEqual([{ kind: "settings.set", target: null, data: { open_cap: 6 } }]);
    const [request] = sentRequests();
    expect(Object.keys(request?.data ?? {})).toEqual(["open_cap"]);
    expect(within(panel()).getByTestId("steer-settings-state")).toHaveTextContent(
      "settings.set to open cap 6 sent",
    );
    // While the kernel has not read it, a second press writes nothing.
    expect(sendButton()).toBeDisabled();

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
      tab(
        viewOf(
          {
            ...applied,
            controls: { handled_seq: 1, refused: [] },
            settings: { ...applied.settings, open_cap: 6 },
            open: { ...applied.open, cap: 6 },
          },
          [control],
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
    expect(sendButton()).toBeDisabled();
  });

  it("test_dcb_tc_134_steer_has_a_field_for_the_open_cap_and_the_round_limit_and_no_other_setting", async () => {
    await openSteer(viewOf(record()));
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
    const { rerender } = await openSteer(viewOf(base));
    await type("Open cap", "6");
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("6");

    // The record moves to 7 from elsewhere: the field shows 7, and nothing goes.
    rerender(tab(viewOf({ ...base, settings: { ...base.settings, open_cap: 7 } })));
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("7");
    expect(sendButton()).toBeDisabled();

    // The record goes back to 5: the text typed against 5 does not come back.
    rerender(tab(viewOf(base)));
    expect(within(panel()).getByLabelText("Open cap")).toHaveValue("5");
    expect(sendButton()).toBeDisabled();
  });
});

describe("DCB-TC-135: refuse an open cap below 0 and a round limit below 1", () => {
  it("test_dcb_tc_135_names_the_error_of_each_value_and_disables_the_send", async () => {
    await openSteer(viewOf(record()));

    // 1. An open cap of -1.
    await type("Open cap", "-1");
    // The hint of the field is its error line: the rule shows one time.
    expect(errors()).toEqual(["Open cap: 0 or more. At 0 the cap is off."]);
    expect(within(panel()).getByLabelText("Open cap")).toHaveAttribute("aria-invalid", "true");
    expect(sendButton()).toBeDisabled();

    // 2. A round limit of 0, with a valid open cap.
    await type("Open cap", "5");
    await type("Round limit", "0");
    expect(errors()).toEqual(["Round limit: 1 or more. Roubo sends no change with 0."]);
    expect(sendButton()).toBeDisabled();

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
    expect(api.sendDeliveryV3Control).not.toHaveBeenCalled();
  });

  it("test_dcb_tc_135_an_open_cap_of_0_sends_one_settings_set_with_open_cap_0", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    await openSteer(viewOf(record()));
    await type("Open cap", "0");
    expect(errors()).toEqual([]);
    await userEvent.click(sendButton());
    await waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()).toEqual([{ kind: "settings.set", target: null, data: { open_cap: 0 } }]);
  });

  it("dcb_wu_031_shows_the_refusal_of_the_route", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockRejectedValue(
      new api.ApiError("Open cap: 0 or more", 400, "INVALID_CONTROL"),
    );
    await openSteer(viewOf(record()));
    await type("Round limit", "4");
    await userEvent.click(sendButton());
    expect(await within(panel()).findByTestId("steer-settings-error")).toHaveTextContent(
      "Open cap: 0 or more",
    );
  });

  it("dcb_wu_031_a_phase_that_refuses_settings_set_disables_the_fields", async () => {
    await openSteer(viewOf(record({ phase: "verifying" })));
    expect(within(panel()).getByLabelText("Open cap")).toBeDisabled();
    expect(within(panel()).getByLabelText("Round limit")).toBeDisabled();
    expect(sendButton()).toBeDisabled();
    expect(panel()).toHaveTextContent("does not permit settings.set");
  });
});
