// The plan confirmation selectors (DCB-WU-009; DCB-TC-038, DCB-TC-041,
// DCB-TC-042, DCB-TC-044, DCB-TC-132, DCB-TC-133).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "../contract";
import {
  PERMISSION_DENIAL_TEXT,
  SOFT_BUDGET_ERROR,
  incompleteOverrides,
  onlyRoleChanges,
  parseSoftBudget,
  planChanges,
  planChoices,
  planOverrides,
  plannedParams,
  selectPermissionMode,
  selectPlan,
  selectPlanRefusal,
  selectPlanSettings,
  unitChanged,
  waitingPlanConfirm,
  waitingPlanEdits,
} from "./plan";

const here = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.resolve(here, "../fixtures/delivery-record.running.valid.json");

function record(): DeliveryV3Record {
  return JSON.parse(fs.readFileSync(RECORD, "utf8")) as DeliveryV3Record;
}

function control(
  seq: number,
  kind: DeliveryV3Control["kind"],
  data: Record<string, unknown>,
): DeliveryV3Control {
  return {
    contract: "3.0.0",
    control_seq: seq,
    at: "2026-12-15T09:00:00Z",
    author: "Ada",
    kind,
    target: null,
    data,
  } as DeliveryV3Control;
}

describe("selectPlan", () => {
  it("dcb_wu_009_shows_the_stacks_the_units_the_roles_the_limit_and_the_estimates", () => {
    const plan = selectPlan(record());
    expect(plan.hash).toBe("plan-7f3a");
    expect(plan.stacks.map((stack) => stack.label)).toEqual([
      "Stack s1 · roubo",
      "Stack s2 · roubo",
      "No stack",
    ]);
    expect(plan.stacks[2]?.units.map((unit) => unit.id)).toEqual(["WU-006"]);
    expect(plan.unitCount).toBe(6);
    expect(plan.stacks[0]?.units.map((unit) => unit.id)).toEqual(["WU-001", "WU-002", "WU-003"]);
    expect(plan.stacks[0]?.units[0]).toMatchObject({
      model: "model-a",
      effort: "medium",
      estimateText: "USD 2.50 · 30 min",
    });
    expect(plan.roles).toEqual([
      { role: "coder", model: "model-a", effort: "medium", units: 6 },
      { role: "verifier", model: "model-b", effort: "high", units: 0 },
    ]);
    expect(plan.parallelLimit).toBe(3);
    expect(plan.costText).toBe("USD 15");
    expect(plan.agentTimeText).toBe("3 h");
    expect(plan.runTimeText).toBe("2 h");
  });

  it("dcb_wu_009_puts_the_units_of_no_stack_last_and_names_an_unknown_run_time", () => {
    const base = record();
    const first = base.plan.units[0];
    if (first === undefined) throw new Error("no unit");
    const plan = selectPlan({
      stacks: [],
      plan: {
        ...base.plan,
        est_run_minutes: null,
        units: [{ ...first, id: "WU-X", stack: null }, first],
      },
    });
    expect(plan.stacks.map((stack) => stack.label)).toEqual(["Stack s1 · roubo", "No stack"]);
    expect(plan.runTimeText).toBe("not known");
  });

  it("dcb_wu_009_offers_the_models_of_the_plan_and_the_efforts_low_medium_and_high", () => {
    expect(planChoices(record().plan)).toEqual({
      models: ["model-a", "model-b"],
      efforts: ["high", "low", "medium"],
    });
  });
});

describe("DCB-TC-132: the settings read-only and the permission mode with its source", () => {
  it("test_dcb_tc_132_shows_the_open_cap_the_round_limit_the_prefix_the_tracker_and_the_api_key", () => {
    expect(
      selectPlanSettings({
        open_cap: 5,
        round_limit: 3,
        branch_prefix: "delivery/dcb/",
        tracker: "github",
        tracker_key_field: "number",
        allow_api_key: false,
      }),
    ).toEqual({
      openCapText: "5",
      roundLimitText: "3",
      branchPrefix: "delivery/dcb/",
      trackerText: "GitHub",
      apiKeyText: "API key: not allowed",
    });
  });

  it("test_dcb_tc_132_names_the_source_of_the_option_of_init_and_no_source_without_one", () => {
    const host = record().host;
    expect(
      selectPermissionMode({
        ...host,
        permission_mode: "acceptEdits",
        permission_mode_source: "option",
      }),
    ).toEqual({ mode: "acceptEdits", sourceText: "from the option of init", warning: null });
    expect(selectPermissionMode({ ...host, permission_mode: "acceptEdits" })).toEqual({
      mode: "acceptEdits",
      sourceText: null,
      warning: null,
    });
  });
});

describe("DCB-TC-133: the warning of the modes manual and dontAsk", () => {
  it.each(["manual", "dontAsk"])("test_dcb_tc_133_warns_for_the_mode_%s", (mode) => {
    const model = selectPermissionMode({ ...record().host, permission_mode: mode });
    expect(model.warning).toContain(PERMISSION_DENIAL_TEXT);
    expect(model.warning).toContain(mode);
  });

  it.each(["default", "acceptEdits", "auto"])("test_dcb_tc_133_does_not_warn_for_%s", (mode) => {
    expect(selectPermissionMode({ ...record().host, permission_mode: mode }).warning).toBeNull();
  });
});

describe("DCB-TC-041: the changes of a plan", () => {
  it("test_dcb_tc_041_marks_the_new_unit_and_the_model_of_wu_002", () => {
    const before = record().plan;
    const second = before.units[1];
    if (second === undefined) throw new Error("no unit");
    const after = {
      ...before,
      hash: "plan-B",
      units: [
        ...before.units.map((unit) =>
          unit.id === "WU-002" ? { ...unit, model: "model-b" } : unit,
        ),
        { ...second, id: "WU-007", title: "One more unit" },
      ],
    };
    const changes = planChanges(before, after);
    expect(changes.units).toEqual({ "WU-002": ["model"], "WU-007": "added" });
    expect(changes.any).toBe(true);
    expect(unitChanged(changes, "WU-002", "model")).toBe(true);
    expect(unitChanged(changes, "WU-002", "effort")).toBe(false);
    expect(unitChanged(changes, "WU-007")).toBe(true);
    expect(unitChanged(changes, "WU-001")).toBe(false);
  });

  it("dcb_wu_009_marks_a_removed_unit_a_changed_role_the_limit_and_the_estimates", () => {
    const before = record().plan;
    const after = {
      ...before,
      parallel_limit: 4,
      est_cost_usd: 20,
      roles: { coder: { model: "model-a", effort: "high" } },
      units: before.units.slice(1),
    };
    const changes = planChanges(before, after);
    expect(changes.removed).toEqual(["WU-001"]);
    expect(changes.roles).toEqual({ coder: ["effort"], verifier: "removed" });
    expect(changes.parallelLimit).toBe(true);
    expect(changes.estimates).toBe(true);
  });

  it("test_dcb_tc_041_a_plan_with_a_change_beside_an_own_role_edit_is_not_only_the_edit", () => {
    const before = record().plan;
    const edited = {
      ...before,
      hash: "plan-A2",
      est_cost_usd: before.est_cost_usd + 1,
      roles: { ...before.roles, coder: { model: "model-a", effort: "high" } },
      units: before.units.map((unit) =>
        unit.role === "coder"
          ? { ...unit, effort: "high", est_cost_usd: unit.est_cost_usd + 1 }
          : unit,
      ),
    };
    expect(onlyRoleChanges(planChanges(before, edited), edited, ["coder"])).toBe(true);
    // The edit of another role is not the operator's.
    expect(onlyRoleChanges(planChanges(before, edited), edited, ["verifier"])).toBe(false);
    const second = edited.units[1];
    if (second === undefined) throw new Error("no unit");
    const more = { ...edited, units: [...edited.units, { ...second, id: "WU-007" }] };
    expect(onlyRoleChanges(planChanges(before, more), more, ["coder"])).toBe(false);
    const limit = { ...edited, parallel_limit: edited.parallel_limit + 1 };
    expect(onlyRoleChanges(planChanges(before, limit), limit, ["coder"])).toBe(false);
    const titled = {
      ...edited,
      units: edited.units.map((unit) =>
        unit.id === "WU-002" ? { ...unit, title: "Other" } : unit,
      ),
    };
    expect(onlyRoleChanges(planChanges(before, titled), titled, ["coder"])).toBe(false);
  });

  it("dcb_wu_009_finds_no_change_in_the_same_plan", () => {
    const plan = record().plan;
    expect(planChanges(plan, structuredClone(plan)).any).toBe(false);
  });
});

describe("the confirmation", () => {
  it("test_dcb_tc_038_the_overrides_hold_only_the_unit_that_the_operator_changed", () => {
    const plan = record().plan;
    expect(
      planOverrides(plan, {
        "WU-003": { model: "model-b", effort: "medium" },
        // Set back to the value of the plan: no override.
        "WU-001": { model: "model-a", effort: "medium" },
      }),
    ).toEqual([{ unit: "WU-003", model: "model-b", effort: "medium" }]);
  });

  it("dcb_wu_009_a_unit_with_no_model_or_effort_takes_the_values_of_its_role", () => {
    const base = record().plan;
    const plan = {
      ...base,
      roles: { ...base.roles, coder: { model: "model-b", effort: "high" } },
    };
    const units = plan.units.map((unit) =>
      unit.id === "WU-001" ? { ...unit, model: null, effort: null } : unit,
    );
    const nulls = { ...plan, units };
    const first = units[0];
    if (first === undefined) throw new Error("no unit");
    expect(plannedParams(nulls, first)).toEqual({ model: "model-b", effort: "high" });
    expect(plannedParams(nulls, { role: null, model: null, effort: null })).toEqual({
      model: null,
      effort: null,
    });
    // The plan model shows the values of the role.
    const shown = selectPlan({ ...record(), plan: nulls }).stacks.flatMap((stack) => stack.units);
    expect(shown.find((unit) => unit.id === "WU-001")).toMatchObject({
      model: "model-b",
      effort: "high",
    });
    // The values of the role are no override; a change of the effort only
    // keeps the model of the role.
    expect(planOverrides(nulls, { "WU-001": { model: "model-b", effort: "high" } })).toEqual([]);
    expect(planOverrides(nulls, { "WU-001": { model: "model-b", effort: "low" } })).toEqual([
      { unit: "WU-001", model: "model-b", effort: "low" },
    ]);
  });

  it("dcb_wu_009_an_edit_keeps_only_the_fields_the_operator_set", () => {
    const base = record().plan;
    // The operator set the effort of WU-001 only, then the role moved to
    // model-b: the override follows the role.
    const moved = {
      ...base,
      roles: { ...base.roles, coder: { model: "model-b", effort: "medium" } },
      units: base.units.map((unit) =>
        unit.role === "coder" ? { ...unit, model: "model-b" } : unit,
      ),
    };
    expect(planOverrides(moved, { "WU-001": { effort: "low" } })).toEqual([
      { unit: "WU-001", model: "model-b", effort: "low" },
    ]);
  });

  it("dcb_wu_009_a_unit_of_no_role_with_no_model_sends_no_model_that_the_operator_did_not_choose", () => {
    const base = record().plan;
    const plan = {
      ...base,
      units: base.units.map((unit) =>
        unit.id === "WU-001" ? { ...unit, role: null, model: null, effort: null } : unit,
      ),
    };
    // The effort alone: no override, and the confirmation waits for the model.
    expect(planOverrides(plan, { "WU-001": { effort: "high" } })).toEqual([]);
    expect(incompleteOverrides(plan, { "WU-001": { effort: "high" } })).toEqual(["WU-001"]);
    // Both fields: the override the operator chose.
    expect(planOverrides(plan, { "WU-001": { model: "model-b", effort: "high" } })).toEqual([
      { unit: "WU-001", model: "model-b", effort: "high" },
    ]);
    expect(incompleteOverrides(plan, { "WU-001": { model: "model-b", effort: "high" } })).toEqual(
      [],
    );
  });

  it("test_dcb_tc_044_no_edit_gives_empty_overrides_and_an_empty_budget_gives_none", () => {
    expect(planOverrides(record().plan, {})).toEqual([]);
    expect(parseSoftBudget("")).toEqual({ ok: true, value: null });
    expect(parseSoftBudget(" 60 ")).toEqual({ ok: true, value: 60 });
    expect(parseSoftBudget("12.5")).toEqual({ ok: true, value: 12.5 });
  });

  it.each(["-5", "abc", "1e3", "5,00"])(
    "test_dcb_tc_044_names_the_error_of_the_budget_%s",
    (text) => {
      expect(parseSoftBudget(text)).toEqual({ ok: false, error: SOFT_BUDGET_ERROR });
    },
  );
});

describe("DCB-TC-042: the refusal of a confirmation of an old plan", () => {
  const refused = (seq: number) => ({
    source: "bench" as const,
    seq,
    kind: "plan.confirm",
    reason: "The plan hash plan-A is not the plan of now",
    at: "2026-12-15T09:10:00Z",
  });

  it("test_dcb_tc_042_shows_the_reason_of_the_last_refused_confirmation", () => {
    const model = selectPlanRefusal(
      { controls: { handled_seq: 3, refused: [refused(1), refused(3)] } },
      [],
    );
    expect(model).toEqual({
      seq: 3,
      reason: "The plan hash plan-A is not the plan of now",
      at: "2026-12-15T09:10:00Z",
    });
  });

  it("test_dcb_tc_042_a_refusal_of_a_confirmation_of_the_session_is_not_the_bench_s", () => {
    const session = { ...refused(7), source: "session" as const };
    expect(selectPlanRefusal({ controls: { handled_seq: 1, refused: [session] } }, [])).toBeNull();
    // The bench refusal stays the one shown beside a session refusal of a higher seq.
    expect(
      selectPlanRefusal({ controls: { handled_seq: 2, refused: [refused(2), session] } }, []),
    ).toMatchObject({ seq: 2 });
  });

  it("dcb_wu_009_hides_the_refusal_once_a_later_confirmation_is_sent", () => {
    const later = control(4, "plan.confirm", {
      plan_hash: "plan-B",
      overrides: [],
      soft_budget_usd: 0,
      mode: "auto",
    });
    expect(
      selectPlanRefusal({ controls: { handled_seq: 3, refused: [refused(3)] } }, [later]),
    ).toBeNull();
    expect(selectPlanRefusal({ controls: { handled_seq: 0, refused: [] } }, [])).toBeNull();
  });

  it("dcb_wu_009_finds_the_edits_and_the_confirmation_that_wait_for_the_kernel", () => {
    const edit = control(1, "plan.edit", { role: "coder", model: "m", effort: "high" });
    const confirm = control(2, "plan.confirm", {
      plan_hash: "h",
      overrides: [],
      soft_budget_usd: 0,
      mode: "auto",
    });
    const handledNone = { controls: { handled_seq: 0, refused: [] } };
    expect(waitingPlanEdits(handledNone, [edit, confirm])).toEqual([edit]);
    expect(waitingPlanConfirm(handledNone, [edit, confirm])).toEqual(confirm);
    const handledAll = { controls: { handled_seq: 2, refused: [] } };
    expect(waitingPlanEdits(handledAll, [edit, confirm])).toEqual([]);
    expect(waitingPlanConfirm(handledAll, [edit, confirm])).toBeUndefined();
  });
});
