// The plan confirmation of the v3 Delivery tab (DCB-WU-009): the plan in full,
// the settings read-only, the permission mode, the overrides of a unit, the
// plan.edit of a role, the marks of a plan that changed and the refusal of a
// confirmation of an old plan (DCB-TC-038, DCB-TC-040, DCB-TC-041,
// DCB-TC-042, DCB-TC-044, DCB-TC-045, DCB-TC-046, DCB-TC-132, DCB-TC-133).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { parseScreenFixture, screenFixtureView } from "@roubo/shared/delivery-v3/screen-fixture";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { ApiError } from "../../lib/api";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import PlanConfirmation from "./PlanConfirmation";
import V3DeliveryTab from "./V3DeliveryTab";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  confirmDeliveryV3Plan: vi.fn(),
  sendDeliveryV3Control: vi.fn(),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.resolve(here, "../../../../shared/delivery-v3/fixtures/screens");

// The record of a delivery that waits for the confirmation of the plan `hash`.
function record(patch: Partial<DeliveryV3Record> = {}, hash = "plan-A"): DeliveryV3Record {
  const base = v3FixtureRecord();
  return {
    ...base,
    phase: "awaiting_confirmation",
    plan: { ...base.plan, hash, confirmed: false },
    settings: {
      open_cap: 5,
      round_limit: 3,
      branch_prefix: "delivery/dcb/",
      tracker: "github",
      tracker_key_field: "number",
      allow_api_key: false,
    },
    ...patch,
  };
}

function viewOf(rec: DeliveryV3Record, controls: DeliveryV3Control[] = []): DeliveryV3View {
  return {
    contract: "v3",
    now: rec.updated_at,
    record: rec,
    controls,
    history: controls,
    session: { id: null, state: "none", attention: null },
  };
}

function plan(view: DeliveryV3View) {
  return <PlanConfirmation view={view} projectId="demo" benchId={1} />;
}

function screenView(screenName: string): DeliveryV3View {
  const raw = JSON.parse(fs.readFileSync(path.join(SCREENS, `${screenName}.json`), "utf8"));
  const parsed = parseScreenFixture(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  const view = screenFixtureView(parsed.fixture);
  if (view.contract !== "v3") throw new Error("not v3");
  return view;
}

function unitRow(unit: string): HTMLElement {
  const row = screen
    .getAllByTestId("plan-unit")
    .find((element) => element.getAttribute("data-unit") === unit);
  if (row === undefined) throw new Error(`no row ${unit}`);
  return row;
}

const confirmButton = () => screen.getByTestId("plan-confirm");

beforeEach(() => {
  vi.mocked(api.confirmDeliveryV3Plan).mockReset();
  vi.mocked(api.sendDeliveryV3Control).mockReset();
  vi.mocked(api.confirmDeliveryV3Plan).mockResolvedValue({ control_seq: 1 });
  vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
});

describe("the plan in full (the demonstration)", () => {
  it("dcb_wu_009_shows_the_stacks_the_units_with_models_and_efforts_the_roles_the_limit_and_the_estimates", () => {
    renderWithProviders(plan(viewOf(record())));
    expect(screen.getAllByTestId("plan-stack").map((s) => s.getAttribute("aria-label"))).toEqual([
      "Stack s1 · roubo",
      "Stack s2 · roubo",
      "No stack",
    ]);
    expect(screen.getAllByTestId("plan-unit")).toHaveLength(6);
    const row = unitRow("WU-003");
    expect(within(row).getByText("Show the board")).toBeTruthy();
    expect(within(row).getByLabelText<HTMLSelectElement>("Model of WU-003").value).toBe("model-a");
    expect(within(row).getByLabelText<HTMLSelectElement>("Effort of WU-003").value).toBe("medium");
    expect(screen.getAllByTestId("plan-role").map((r) => r.getAttribute("data-role"))).toEqual([
      "coder",
      "verifier",
    ]);
    expect(screen.getByTestId("plan-parallel-limit").textContent).toBe("3 units");
    expect(screen.getByTestId("plan-summary").textContent).toBe("6 units, 2 stacks, 3 at a time");
    expect(screen.getByTestId("plan-estimate-cost").textContent).toBe("USD 15");
    expect(screen.getByTestId("plan-estimate-agent-time").textContent).toBe("3 h");
    expect(screen.getByTestId("plan-estimate-run-time").textContent).toBe("about 2 h");
    expect(screen.getByTestId("plan-hash").textContent).toBe("plan-A");
  });

  it("dcb_wu_009_the_tab_of_a_record_awaiting_confirmation_shows_the_plan_in_place_of_the_board", () => {
    renderWithProviders(<V3DeliveryTab view={viewOf(record())} projectId="demo" benchId={1} />);
    expect(screen.getByTestId("plan-confirmation")).toBeTruthy();
    expect(screen.queryByTestId("stack-layer")).toBeNull();
  });

  it("dcb_wu_009_the_plan_changed_screen_shows_the_refusal_and_the_plan", () => {
    renderWithProviders(
      <V3DeliveryTab view={screenView("plan-changed")} projectId="demo" benchId={1} />,
    );
    expect(screen.getByTestId("plan-confirmation")).toBeVisible();
    expect(screen.getByTestId("plan-refusal-reason").textContent).toContain(
      "the plan changed before the confirmation",
    );
  });

  it("dcb_wu_009_the_tab_of_a_running_record_shows_the_board", () => {
    renderWithProviders(
      <V3DeliveryTab view={viewOf(v3FixtureRecord())} projectId="demo" benchId={1} />,
    );
    expect(screen.queryByTestId("plan-confirmation")).toBeNull();
    expect(screen.getAllByTestId("stack-layer").length).toBeGreaterThan(0);
  });
});

describe("DCB-TC-132: the settings read-only and the permission mode", () => {
  it("test_dcb_tc_132_shows_the_settings_with_no_input_and_the_mode_with_its_source", () => {
    renderWithProviders(
      plan(
        viewOf(
          record({
            host: {
              ...record().host,
              permission_mode: "acceptEdits",
              permission_mode_source: "option",
            },
          }),
        ),
      ),
    );
    const settings = screen.getByTestId("plan-settings");
    expect(within(settings).getByTestId("plan-setting-open-cap").textContent).toBe("5 layers");
    expect(within(settings).getByTestId("plan-setting-round-limit").textContent).toBe("3 rounds");
    expect(within(settings).getByTestId("plan-setting-branch-prefix").textContent).toBe(
      "delivery/dcb/",
    );
    expect(within(settings).getByTestId("plan-setting-tracker").textContent).toBe("GitHub");
    expect(within(settings).getByText("API key: not allowed")).toBeTruthy();
    expect(settings.querySelectorAll("input, select, textarea, button")).toHaveLength(0);
    expect(screen.getByTestId("plan-permission-mode-value").textContent).toBe("acceptEdits");
    expect(screen.getByTestId("plan-permission-mode-source").textContent).toBe(
      "from the option of init",
    );
  });

  it("test_dcb_tc_132_a_record_with_no_source_shows_the_mode_with_no_source", () => {
    renderWithProviders(plan(viewOf(record())));
    expect(screen.getByTestId("plan-permission-mode-value").textContent).toBe("acceptEdits");
    expect(screen.queryByTestId("plan-permission-mode-source")).toBeNull();
  });
});

describe("DCB-TC-133: the warning of the modes manual and dontAsk", () => {
  it.each(["manual", "dontAsk"])("test_dcb_tc_133_warns_for_%s", (mode) => {
    renderWithProviders(
      plan(viewOf(record({ host: { ...record().host, permission_mode: mode } }))),
    );
    const warning = screen.getByTestId("plan-permission-mode-warning");
    expect(warning.textContent).toContain("Each call that needs an approval is denied");
    expect(warning.textContent).toContain(mode);
  });

  it.each(["default", "acceptEdits", "auto"])("test_dcb_tc_133_no_warning_for_%s", (mode) => {
    renderWithProviders(
      plan(viewOf(record({ host: { ...record().host, permission_mode: mode } }))),
    );
    expect(screen.queryByTestId("plan-permission-mode-warning")).toBeNull();
  });
});

describe("DCB-TC-038: confirm with a changed model, a budget and a mode", () => {
  it("test_dcb_tc_038_sends_one_confirmation_with_wu_003_only_the_budget_the_mode_and_the_hash", async () => {
    renderWithProviders(plan(viewOf(record())));
    // The confirmation sums up what the operator changed.
    const changes = screen.getByText("Your changes").nextElementSibling;
    expect(changes).toHaveTextContent(/^none$/);
    await userEvent.selectOptions(screen.getByLabelText("Model of WU-003"), "model-b");
    expect(changes).toHaveTextContent(/^WU-003 model-a to model-b$/);
    expect(within(unitRow("WU-003")).getByTestId("plan-unit-edited").textContent).toBe(
      "your change",
    );
    await userEvent.clear(screen.getByLabelText("Soft budget in USD"));
    await userEvent.type(screen.getByLabelText("Soft budget in USD"), "60");
    await userEvent.selectOptions(screen.getByLabelText("Mode"), "auto");
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(api.confirmDeliveryV3Plan).toHaveBeenCalledWith("demo", 1, {
      plan_hash: "plan-A",
      overrides: [{ unit: "WU-003", model: "model-b", effort: "medium" }],
      soft_budget_usd: 60,
      mode: "auto",
    });
  });
});

describe("DCB-TC-044: confirm with no change and no budget", () => {
  it("test_dcb_tc_044_sends_empty_overrides_and_no_soft_budget", async () => {
    renderWithProviders(plan(viewOf(record())));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(api.confirmDeliveryV3Plan).toHaveBeenCalledWith("demo", 1, {
      plan_hash: "plan-A",
      overrides: [],
      soft_budget_usd: null,
      mode: "attended",
    });
  });

  it("test_dcb_tc_044_a_budget_of_minus_5_names_the_error_and_sends_no_control", async () => {
    renderWithProviders(plan(viewOf(record())));
    await userEvent.clear(screen.getByLabelText("Soft budget in USD"));
    await userEvent.type(screen.getByLabelText("Soft budget in USD"), "-5");
    await userEvent.click(confirmButton());
    expect((await screen.findByTestId("plan-soft-budget-error")).textContent).toBe(
      "The soft budget is an amount in USD of 0 or more",
    );
    expect(screen.getByLabelText("Soft budget in USD").getAttribute("aria-invalid")).toBe("true");
    expect(api.confirmDeliveryV3Plan).not.toHaveBeenCalled();
  });
});

describe("DCB-TC-040: change a role and confirm only the new plan", () => {
  it("test_dcb_tc_040_sends_one_plan_edit_waits_for_it_and_confirms_the_new_hash", async () => {
    const before = record();
    const { rerender } = renderWithProviders(plan(viewOf(before)));
    const coder = screen
      .getAllByTestId("plan-role")
      .find((row) => row.getAttribute("data-role") === "coder");
    if (coder === undefined) throw new Error("no role coder");
    await userEvent.selectOptions(within(coder).getByLabelText("Effort of the role coder"), "high");
    await userEvent.click(within(coder).getByTestId("plan-role-change"));
    await waitFor(() => expect(api.sendDeliveryV3Control).toHaveBeenCalledTimes(1));
    expect(api.sendDeliveryV3Control).toHaveBeenCalledWith("demo", 1, {
      kind: "plan.edit",
      target: null,
      data: { role: "coder", model: "model-a", effort: "high" },
    });
    // The edit waits for the kernel: no confirmation.
    const edit = {
      contract: "3.0.0",
      control_seq: 1,
      at: "2026-12-15T09:00:00Z",
      author: "Ada",
      kind: "plan.edit",
      target: null,
      data: { role: "coder", model: "model-a", effort: "high" },
    } as DeliveryV3Control;
    rerender(plan(viewOf(before, [edit])));
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(true));
    // The kernel applies the edit and writes the plan with a new hash.
    const after = record(
      {
        controls: { handled_seq: 1, refused: [] },
        plan: {
          ...before.plan,
          hash: "plan-A2",
          roles: { ...before.plan.roles, coder: { model: "model-a", effort: "high" } },
          units: before.plan.units.map((unit) =>
            unit.role === "coder" ? { ...unit, effort: "high" } : unit,
          ),
        },
      },
      "plan-A2",
    );
    rerender(plan(viewOf({ ...after, plan: { ...after.plan, hash: "plan-A2" } })));
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(false));
    expect(screen.queryByTestId("plan-changed-note")).toBeNull();
    for (const row of screen.getAllByTestId("plan-unit")) {
      expect(within(row).getByLabelText<HTMLSelectElement>(/^Effort of /).value).toBe("high");
    }
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.confirmDeliveryV3Plan).mock.calls[0]?.[2].plan_hash).toBe("plan-A2");
  });
});

describe("what the kernel gets from the plan", () => {
  it("sends the new model of a role", async () => {
    renderWithProviders(plan(viewOf(record())));
    await userEvent.selectOptions(screen.getByLabelText("Model of the role coder"), "model-b");
    const coder = screen
      .getAllByTestId("plan-role")
      .find((row) => row.getAttribute("data-role") === "coder");
    await userEvent.click(within(coder as HTMLElement).getByRole("button"));
    await waitFor(() =>
      expect(vi.mocked(api.sendDeliveryV3Control).mock.calls).toEqual([
        [
          "demo",
          1,
          {
            kind: "plan.edit",
            target: null,
            data: { role: "coder", model: "model-b", effort: "medium" },
          },
        ],
      ]),
    );
  });

  it("takes no second confirmation while the first one waits for the kernel", async () => {
    renderWithProviders(plan(viewOf(record())));
    await userEvent.click(confirmButton());
    expect(await screen.findByText(/^The confirmation is sent\./)).toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
    // Enter in the budget field confirms too.
    await userEvent.type(screen.getByLabelText("Soft budget in USD"), "{Enter}");
    expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1);
  });
});

describe("DCB-WU-009: the review fixes of the plan edits", () => {
  const editOf = (seq: number) =>
    ({
      contract: "3.0.0",
      control_seq: seq,
      at: "2026-12-15T09:00:00Z",
      author: "Ada",
      kind: "plan.edit",
      target: null,
      data: { role: "coder", model: "model-a", effort: "high" },
    }) as DeliveryV3Control;

  async function sendCoderEdit() {
    const coder = screen
      .getAllByTestId("plan-role")
      .find((row) => row.getAttribute("data-role") === "coder");
    if (coder === undefined) throw new Error("no role coder");
    await userEvent.selectOptions(within(coder).getByLabelText("Effort of the role coder"), "high");
    await userEvent.click(within(coder).getByTestId("plan-role-change"));
    await waitFor(() => expect(api.sendDeliveryV3Control).toHaveBeenCalledTimes(1));
  }

  it("dcb_wu_009_a_unit_with_no_model_shows_the_model_of_its_role_and_keeps_it_in_an_override", async () => {
    const base = record();
    const rec = record({
      plan: {
        ...base.plan,
        roles: { ...base.plan.roles, coder: { model: "model-b", effort: "medium" } },
        units: base.plan.units.map((unit) =>
          unit.id === "WU-003" ? { ...unit, model: null, effort: null } : unit,
        ),
      },
    });
    renderWithProviders(plan(viewOf(rec)));
    expect(screen.getByLabelText<HTMLSelectElement>("Model of WU-003").value).toBe("model-b");
    expect(screen.getByLabelText<HTMLSelectElement>("Effort of WU-003").value).toBe("medium");
    await userEvent.selectOptions(screen.getByLabelText("Effort of WU-003"), "low");
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.confirmDeliveryV3Plan).mock.calls[0]?.[2].overrides).toEqual([
      { unit: "WU-003", model: "model-b", effort: "low" },
    ]);
  });

  it("dcb_wu_009_a_unit_of_no_role_with_no_model_waits_for_both_fields_before_the_confirmation", async () => {
    const base = record();
    const rec = record({
      plan: {
        ...base.plan,
        units: base.plan.units.map((unit) =>
          unit.id === "WU-003" ? { ...unit, role: null, model: null, effort: null } : unit,
        ),
      },
    });
    renderWithProviders(plan(viewOf(rec)));
    expect(screen.getByLabelText<HTMLSelectElement>("Model of WU-003").value).toBe("");
    await userEvent.selectOptions(screen.getByLabelText("Effort of WU-003"), "high");
    // No model that the operator did not choose: the confirmation waits.
    expect(confirmButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("plan-confirm-note").textContent).toContain("WU-003");
    // Set back to "Not set", the effort is no edit and the confirmation opens.
    await userEvent.selectOptions(screen.getByLabelText("Effort of WU-003"), "");
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(false));
    expect(within(unitRow("WU-003")).queryByTestId("plan-unit-edited")).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Effort of WU-003"), "high");
    expect(confirmButton().hasAttribute("disabled")).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText("Model of WU-003"), "model-a");
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(false));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.confirmDeliveryV3Plan).mock.calls[0]?.[2].overrides).toEqual([
      { unit: "WU-003", model: "model-a", effort: "high" },
    ]);
  });

  it("test_dcb_tc_040_offers_no_confirmation_between_the_answer_of_the_edit_and_the_next_read", async () => {
    const before = record();
    const { rerender } = renderWithProviders(plan(viewOf(before)));
    await sendCoderEdit();
    // The view of the bench has not listed the edit yet.
    rerender(plan(viewOf(before)));
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(true));
    await userEvent.click(confirmButton());
    expect(api.confirmDeliveryV3Plan).not.toHaveBeenCalled();
  });

  it("test_dcb_tc_041_a_plan_with_more_than_the_own_role_edit_gets_its_marks", async () => {
    const before = record();
    const { rerender } = renderWithProviders(plan(viewOf(before)));
    await sendCoderEdit();
    rerender(plan(viewOf(before, [editOf(1)])));
    const second = before.plan.units[1];
    if (second === undefined) throw new Error("no unit");
    // The kernel applies the edit and also adds a unit in the same record.
    const after = record(
      {
        controls: { handled_seq: 1, refused: [] },
        plan: {
          ...before.plan,
          hash: "plan-A2",
          roles: { ...before.plan.roles, coder: { model: "model-a", effort: "high" } },
          units: [
            ...before.plan.units.map((unit) =>
              unit.role === "coder" ? { ...unit, effort: "high" } : unit,
            ),
            { ...second, id: "WU-007", title: "One more unit", effort: "high" },
          ],
        },
      },
      "plan-A2",
    );
    rerender(plan(viewOf(after)));
    await waitFor(() => expect(screen.getByTestId("plan-changed-note")).toBeTruthy());
    expect(unitRow("WU-007").getAttribute("data-changed")).toBe("true");
    // The new plan has no confirmation before the operator takes it.
    expect(screen.queryByTestId("plan-confirm")).toBeNull();
    await userEvent.click(screen.getByTestId("plan-accept-new"));
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(false));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.confirmDeliveryV3Plan).mock.calls[0]?.[2].plan_hash).toBe("plan-A2");
  });
});

describe("the groups of the plan table", () => {
  it("shows the gates as a group after the stacks, and counts them in the summary", () => {
    const base = record();
    const last = base.plan.units.at(-1);
    if (last === undefined) throw new Error("no unit");
    const gate = { ...last, id: "WU-090", title: "Verify the stacks", kind: "gate" as const };
    renderWithProviders(
      plan(viewOf({ ...base, plan: { ...base.plan, units: [...base.plan.units, gate] } })),
    );
    const table = screen.getByTestId("plan-units");
    const groups = [...table.querySelectorAll("tbody")];
    const gates = screen.getByTestId("plan-gates");
    // The group of the gates is the last one, after each stack.
    expect(groups.at(-1)).toBe(gates);
    expect(gates).toHaveTextContent("Gates");
    expect(within(gates).getAllByTestId("plan-unit")).toHaveLength(1);
    expect(unitRow("WU-090").closest("tbody")).toBe(gates);
    for (const stack of screen.getAllByTestId("plan-stack")) {
      expect(within(stack).queryByText("Verify the stacks")).toBeNull();
    }
    expect(screen.getByTestId("plan-summary").textContent).toContain("1 gate");
    // The heads of the columns read as written.
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["Unit", "Title", "Model", "Effort", "Cost", "Time"]);
  });
});

describe("DCB-TC-041: mark a plan that changed after the bench showed it", () => {
  function planB(before: DeliveryV3Record): DeliveryV3Record {
    const second = before.plan.units[1];
    if (second === undefined) throw new Error("no unit");
    return {
      ...before,
      plan: {
        ...before.plan,
        hash: "plan-B",
        units: [
          ...before.plan.units.map((unit) =>
            unit.id === "WU-002" ? { ...unit, model: "model-b" } : unit,
          ),
          { ...second, id: "WU-007", title: "One more unit" },
        ],
      },
    };
  }

  it("names a unit that only waits for another unit in the notice, with no mark on its row", () => {
    const before = record();
    const { rerender } = renderWithProviders(plan(viewOf(before)));
    const after = planB(before);
    rerender(
      plan(
        viewOf({
          ...after,
          plan: {
            ...after.plan,
            units: after.plan.units.map((unit) =>
              unit.id === "WU-001" ? { ...unit, depends_on: ["WU-007"] } : unit,
            ),
          },
        }),
      ),
    );
    expect(screen.getByTestId("plan-changed-note").textContent).toBe(
      "Plan plan-B has 3 changes: WU-002 changed, WU-007 is new, and WU-001 now needs WU-007.",
    );
    expect(unitRow("WU-001").getAttribute("data-changed")).toBe("false");
    expect(within(unitRow("WU-001")).queryByText("changed")).toBeNull();
    expect(within(unitRow("WU-001")).queryByTestId("plan-unit-change")).toBeNull();
  });

  it("test_dcb_tc_041_marks_the_new_unit_and_the_model_of_wu_002_and_sends_b_only_once_seen", async () => {
    const before = record();
    const { rerender } = renderWithProviders(plan(viewOf(before)));
    rerender(plan(viewOf(planB(before))));
    expect(unitRow("WU-007").getAttribute("data-changed")).toBe("true");
    expect(within(unitRow("WU-007")).getByText("new")).toBeTruthy();
    expect(within(unitRow("WU-007")).queryByText("changed")).toBeNull();
    expect(unitRow("WU-002").getAttribute("data-changed")).toBe("true");
    expect(within(unitRow("WU-002")).getByText("changed")).toBeTruthy();
    expect(unitRow("WU-001").getAttribute("data-changed")).toBe("false");
    expect(within(unitRow("WU-001")).queryByText("changed")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("The plan changed after you saw it");
    // Each mark says what changed, and the callout lists the changes.
    expect(within(unitRow("WU-007")).getByTestId("plan-unit-change").textContent).toBe(
      "This unit was not in plan plan-A.",
    );
    expect(within(unitRow("WU-002")).getByTestId("plan-unit-change").textContent).toBe(
      "Its model was model-a.",
    );
    expect(screen.getByTestId("plan-changed-note").textContent).toBe(
      "Plan plan-B has 2 changes: WU-002 changed and WU-007 is new.",
    );
    // The marks are on the units: the estimates of the plan carry none.
    expect(within(screen.getByTestId("plan-estimates")).queryByText("changed")).toBeNull();
    // The hash B is not sent before the operator has seen the new plan: the
    // bench offers no confirmation, and Enter in the form sends none.
    expect(screen.queryByTestId("plan-confirm")).toBeNull();
    expect(screen.getByTestId("plan-confirm-note").textContent).toBe(
      "The confirmation is available after you take the new plan. Your budget, your mode and your model changes stay.",
    );
    await userEvent.type(screen.getByLabelText("Soft budget in USD"), "{Enter}");
    expect(api.confirmDeliveryV3Plan).not.toHaveBeenCalled();
    expect(screen.getByTestId("plan-accept-new").textContent).toBe("Use the new plan");
    await userEvent.click(screen.getByTestId("plan-accept-new"));
    await waitFor(() => expect(confirmButton().hasAttribute("disabled")).toBe(false));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.confirmDeliveryV3Plan).mock.calls[0]?.[2].plan_hash).toBe("plan-B");
  });
});

describe("DCB-TC-042: the refusal of a confirmation of an old plan", () => {
  it("test_dcb_tc_042_shows_the_reason_and_the_plan_of_now", async () => {
    const before = record();
    const { rerender } = renderWithProviders(plan(viewOf(before)));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.confirmDeliveryV3Plan).mock.calls[0]?.[2].plan_hash).toBe("plan-A");
    const reason = "The plan hash plan-A is not the hash of the plan of now, plan-B";
    rerender(
      plan(
        viewOf(
          record(
            {
              controls: {
                handled_seq: 1,
                refused: [
                  {
                    source: "bench",
                    seq: 1,
                    kind: "plan.confirm",
                    reason,
                    at: "2026-12-15T09:10:00Z",
                  },
                ],
              },
            },
            "plan-B",
          ),
        ),
      ),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The kernel refused your confirmation");
    expect(screen.getByTestId("plan-refusal-reason").textContent).toContain(reason);
    expect(screen.getByTestId("plan-hash").textContent).toBe("plan-B");
    expect(screen.getByTestId("plan-changed-note")).toBeTruthy();
  });

  it("dcb_wu_009_names_a_409_plan_changed_of_the_server", async () => {
    vi.mocked(api.confirmDeliveryV3Plan).mockRejectedValue(
      new ApiError("The plan changed after the view showed it.", 409, "PLAN_CHANGED"),
    );
    renderWithProviders(plan(viewOf(record())));
    await userEvent.click(confirmButton());
    expect((await screen.findByTestId("plan-send-error")).textContent).toContain(
      "The plan changed after the view showed it.",
    );
  });
});

describe("DCB-TC-045: confirm with the keyboard only", () => {
  it("test_dcb_tc_045_each_control_is_a_native_focusable_control_with_a_visible_focus", () => {
    renderWithProviders(plan(viewOf(record())));
    const controls = [
      screen.getByLabelText("Model of WU-003"),
      screen.getByLabelText("Effort of WU-003"),
      screen.getByLabelText("Soft budget in USD"),
      screen.getByLabelText("Mode"),
      confirmButton(),
    ];
    for (const control of controls) {
      act(() => control.focus());
      expect(document.activeElement).toBe(control);
      expect(control.className).toMatch(/focus(-visible)?:ring-2/);
    }
  });

  it("test_dcb_tc_045_enter_in_the_budget_field_sends_the_confirmation", async () => {
    renderWithProviders(plan(viewOf(record())));
    const budget = screen.getByLabelText("Soft budget in USD");
    await userEvent.clear(budget);
    await userEvent.type(budget, "60{Enter}");
    await waitFor(() => expect(api.confirmDeliveryV3Plan).toHaveBeenCalledTimes(1));
  });
});

describe("DCB-TC-046: the dense fixture of the plan screen", () => {
  it("test_dcb_tc_046_shows_the_43_items_and_the_label_of_77_characters_in_full", () => {
    renderWithProviders(plan(screenView("plan")));
    const rows = screen.getAllByTestId("plan-unit");
    expect(rows).toHaveLength(43);
    const titles = screen.getAllByTestId("plan-unit-title");
    const longest = titles.reduce((a, b) =>
      (b.textContent ?? "").length > (a.textContent ?? "").length ? b : a,
    );
    expect(longest.textContent).toHaveLength(77);
    // The label wraps inside its row: it is never cut.
    expect(longest.className).toContain("break-words");
    expect(longest.className).not.toContain("truncate");
  });
});
