// The plan confirmation selectors (DCB-WU-009; DCB-TC-038, DCB-TC-041,
// DCB-TC-042, DCB-TC-044, DCB-TC-132, DCB-TC-133).
import { describe, expect, it } from "vitest";
import {
  PERMISSION_DENIAL_TEXT,
  SOFT_BUDGET_ERROR,
  incompleteOverrides,
  onlyRoleChanges,
  parseSoftBudget,
  planChangeNote,
  planChangeText,
  planChanges,
  planChoices,
  planJoinLines,
  planOverrides,
  planOverridesText,
  plannedParams,
  permissionModeChoices,
  selectPermissionMode,
  selectPlan,
  selectPlanRefusal,
  selectPlanSettings,
  unitChanged,
  unitMarked,
  waitingPlanConfirm,
  waitingPlanEdits,
} from "./plan";
import { deliveryV3Record as record } from "../../test/delivery.js";
import { v3Control as control, screenView } from "../../test/delivery-v3.js";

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
      costText: "USD 2.50",
      timeText: "30 min",
    });
    expect(plan.roles).toEqual([
      { role: "coder", model: "model-a", effort: "medium", units: 6, text: "Writes each unit" },
      {
        role: "verifier",
        model: "model-b",
        effort: "high",
        units: 0,
        text: "Verifies each gate",
      },
    ]);
    expect(plan.parallelLimit).toBe(3);
    expect(plan.parallelText).toBe("3 units");
    expect(plan.summaryText).toBe("6 units, 2 stacks, 3 at a time");
    expect(plan.gates).toEqual([]);
    expect(plan.estimates.costText).toBe("USD 15");
    expect(plan.estimates.agentTimeText).toBe("3 h");
    expect(plan.estimates.runTimeText).toBe("about 2 h");
  });

  it.each([
    ["plan", "3 units, chosen from the plan"],
    ["option", "3 units, fixed when the delivery started"],
    [null, "3 units"],
  ] as const)("says who chose the limit of the units at a time: %s", (source, text) => {
    const { plan, stacks } = record();
    const found = selectPlan({ plan: { ...plan, parallel_from: source }, stacks });
    expect(found.parallelText).toBe(text);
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
    expect(plan.estimates.runTimeText).toBe("not known");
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
      openCapText: "5 layers",
      roundLimitText: "3 rounds",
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
    ).toEqual({
      mode: "acceptEdits",
      sourceText: "from the option of init",
      warning: null,
      warningNote: null,
    });
    expect(selectPermissionMode({ ...host, permission_mode: "acceptEdits" })).toEqual({
      mode: "acceptEdits",
      sourceText: null,
      warning: null,
      warningNote: null,
    });
    expect(
      selectPermissionMode({
        ...host,
        permission_mode: "acceptEdits",
        permission_mode_source: "transcript",
      }).sourceText,
    ).toBe("from the transcript of the session");
  });
});

describe("DCB-TC-133: the warning of the modes manual and dontAsk", () => {
  it.each(["manual", "dontAsk"])("test_dcb_tc_133_warns_for_the_mode_%s", (mode) => {
    const model = selectPermissionMode({ ...record().host, permission_mode: mode });
    expect(model.warning).toBe(PERMISSION_DENIAL_TEXT);
    // The mode shows as text in the warning.
    expect(model.warningNote).toContain(`In ${mode} mode no one can approve a call`);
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
    // The plan marks both, and no unit whose only change is what it waits for.
    expect(unitMarked(changes, "WU-002")).toBe(true);
    expect(unitMarked(changes, "WU-007")).toBe(true);
    expect(unitMarked(changes, "WU-001")).toBe(false);
    const waits = planChanges(before, {
      ...after,
      units: after.units.map((unit) =>
        unit.id === "WU-001" ? { ...unit, depends_on: ["WU-007"] } : unit,
      ),
    });
    expect(unitChanged(waits, "WU-001", "depends_on")).toBe(true);
    expect(unitMarked(waits, "WU-001")).toBe(false);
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
      est_cost_usd: 16,
      roles: { ...before.roles, coder: { model: "model-a", effort: "high" } },
      units: before.units.map((unit) =>
        unit.role === "coder" ? { ...unit, effort: "high", est_cost_usd: 3.5 } : unit,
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

describe("DCB-TC-041: the changes of a plan in words", () => {
  function plans() {
    const before = record().plan;
    const [first, second] = before.units;
    if (first === undefined || second === undefined) throw new Error("no unit");
    const after = {
      ...before,
      hash: "plan-B",
      units: [
        ...before.units
          .filter((unit) => unit.id !== "WU-006")
          .map((unit) =>
            unit.id === "WU-002"
              ? {
                  ...unit,
                  title: "Another title",
                  stack: "s2",
                  depends_on: ["WU-001", "WU-003"],
                  model: "model-b",
                  effort: "high",
                  est_cost_usd: 3.5,
                  est_minutes: 35,
                }
              : unit.id === "WU-003"
                ? { ...unit, depends_on: [] }
                : unit,
          ),
        { ...second, id: "WU-007", title: "One more unit" },
      ],
    };
    return { before, after, second };
  }

  it("test_dcb_tc_041_says_what_each_changed_unit_was_before_and_names_a_new_unit", () => {
    const { before, after, second } = plans();
    const text = planChangeText(before, after);
    // WU-003 changed only what it waits for: it comes after the changed and
    // the new units, and it has no line of its own.
    expect(text.summary).toEqual([
      "WU-002 changed",
      "WU-007 is new",
      "WU-003 now waits for no unit",
      "WU-006 left the plan",
    ]);
    expect(text.units["WU-002"]).toBe(
      `Its title was "${second.title}". It was in stack ${String(second.stack)}. ` +
        "It now waits for WU-001 and WU-003. Its model was model-a. Its effort was medium. " +
        "Its cost was USD 2.50. Its time was 30 min.",
    );
    expect(text.units["WU-003"]).toBeUndefined();
    expect(text.units["WU-007"]).toBe("This unit was not in plan plan-7f3a.");
    expect(text.units["WU-001"]).toBeUndefined();
  });

  it("test_dcb_tc_041_a_plan_with_no_hash_before_names_no_plan_for_a_new_unit", () => {
    const { before, after } = plans();
    expect(planChangeText({ ...before, hash: null }, after).units["WU-007"]).toBe(
      "This unit was not in the plan before.",
    );
  });

  it("test_dcb_tc_042_the_note_says_that_the_delivery_did_not_start_and_lists_the_changes", () => {
    const { before, after } = plans();
    const text = planChangeText(before, after);
    expect(planChangeNote(after, text, true)).toBe(
      "The delivery did not start. Plan plan-B has 4 changes: WU-002 changed, WU-007 is new, WU-003 now waits for no unit, and WU-006 left the plan.",
    );
    // A plan that changed with no refusal: the changes only.
    const one = planChangeText(before, {
      ...before,
      hash: "plan-C",
      units: before.units.map((unit) =>
        unit.id === "WU-001" ? { ...unit, effort: "high" } : unit,
      ),
    });
    expect(planChangeNote({ ...before, hash: "plan-C" }, one, false)).toBe(
      "Plan plan-C has 1 change: WU-001 changed.",
    );
    // A unit that waits for one more unit, and for fewer units.
    const [first, other, third] = before.units;
    if (first === undefined || other === undefined || third === undefined) {
      throw new Error("the plan has fewer than three units");
    }
    const waits = planChangeText(
      {
        ...before,
        units: [first, { ...other, depends_on: [first.id, third.id] }, third],
      },
      {
        ...before,
        hash: "plan-E",
        units: [
          first,
          { ...other, depends_on: [first.id] },
          { ...third, depends_on: [first.id, other.id] },
        ],
      },
    );
    const more = [first.id, other.id].filter((id) => !third.depends_on.includes(id));
    expect(waits.summary).toEqual([
      `${other.id} now waits for ${first.id} only`,
      `${third.id} now needs ${more.join(" and ")}`,
    ]);
    expect(waits.units).toEqual({});
    // More units and fewer units at once: each unit that it needs now. The
    // same units in another order are no change.
    const both = planChangeText(
      { ...before, units: [first, other, { ...third, depends_on: [first.id] }] },
      {
        ...before,
        hash: "plan-F",
        units: [first, other, { ...third, depends_on: [other.id] }],
      },
    );
    expect(both.summary).toEqual([`${third.id} now waits for ${other.id}`]);
    const order = { ...third, depends_on: [first.id, other.id] };
    expect(
      planChanges(
        { ...before, units: [first, other, order] },
        { ...before, units: [first, other, { ...order, depends_on: [other.id, first.id] }] },
      ).any,
    ).toBe(false);
    // A refusal with no plan that the bench saw before: no list.
    expect(planChangeNote(after, null, true)).toBe("The delivery did not start.");
    // A change of the roles, the limit or the estimates only.
    const limit = { ...before, hash: "plan-D", parallel_limit: before.parallel_limit + 1 };
    expect(planChangeNote(limit, planChangeText(before, limit), false)).toBe(
      "Plan plan-D changes its roles, its limit or its estimates.",
    );
  });
});

describe("the stacks that auto mode puts on each other", () => {
  const unit = (id: string, dependsOn: string[], more = {}) => {
    const [first] = record().plan.units;
    if (first === undefined) throw new Error("no unit");
    return { ...first, id, depends_on: dependsOn, repo: "roubo", stack: id, ...more };
  };
  const planned = [
    unit("WU-1", []),
    unit("WU-2", []),
    unit("WU-3", ["WU-2"]),
    unit("WU-5", [], { repo: "roubo-plugins" }),
    unit("G1", ["WU-1", "WU-3"], { kind: "gate", stack: null }),
    unit("WU-4", ["G1", "WU-5"]),
  ];
  const view = (units = planned, merged: string[] = [], contract = "3.4.0") => {
    const base = record();
    const [first] = base.units;
    if (first === undefined) throw new Error("no unit");
    return {
      contract,
      plan: { ...base.plan, units },
      units: merged.map((id) => ({ ...first, id, status: "merged" as const })),
    };
  };

  it("names the unit above a gate of two stacks and the top unit of each stack", () => {
    expect(planJoinLines(view(), "auto")).toEqual([
      "Auto mode puts the stacks of WU-1 and WU-3 on each other before WU-4 starts, when the units below it are done.",
    ]);
  });

  it("has one line for the units that need the same stacks", () => {
    expect(planJoinLines(view([...planned, unit("WU-6", ["WU-1", "WU-3"])]), "auto")).toEqual([
      "Auto mode puts the stacks of WU-1 and WU-3 on each other before the first of WU-4 and WU-6 starts, when the units below it are done.",
    ]);
  });

  it("has no line when the unit waits for a merge, or has one stack left", () => {
    expect(planJoinLines(view(), "attended")).toEqual([]);
    expect(planJoinLines(view(planned, [], "3.3.0"), "auto")).toEqual([]);
    expect(planJoinLines(view(planned, ["WU-1"]), "auto")).toEqual([]);
  });

  it("has a line only when a stack with no pointer unit can move", () => {
    const join = unit("WU-9", ["WU-7", "WU-8"]);
    const stays = (id: string) => unit(id, [], { kind: "pointer" });
    const lines = (units: typeof planned) => planJoinLines(view(units), "auto");
    expect(lines([stays("WU-7"), stays("WU-8"), join])).toEqual([]);
    expect(lines([stays("WU-7"), unit("WU-8", []), join])).toHaveLength(1);
    const fix = (id: string) => unit(id, [], { kind: "fix" });
    expect(lines([fix("WU-7"), fix("WU-8"), join])).toHaveLength(1);
  });
});

describe("the gates of a plan", () => {
  it("dcb_wu_009_puts_the_gates_in_a_group_of_their_own_and_counts_them_apart", () => {
    const base = record();
    const first = base.plan.units[0];
    if (first === undefined) throw new Error("no unit");
    const gate = {
      ...first,
      id: "WU-090",
      title: "Gate: the reader",
      kind: "gate" as const,
      stack: null,
      role: "verifier",
    };
    const plan = selectPlan({
      stacks: base.stacks,
      plan: { ...base.plan, units: [...base.plan.units, gate] },
    });
    expect(plan.gates.map((unit) => unit.id)).toEqual(["WU-090"]);
    expect(plan.stacks.flatMap((stack) => stack.units.map((unit) => unit.id))).not.toContain(
      "WU-090",
    );
    expect(plan.summaryText).toBe("6 units, 1 gate, 2 stacks, 3 at a time");
    // A role that the bench does not know shows its count of units.
    const odd = selectPlan({
      stacks: base.stacks,
      plan: {
        ...base.plan,
        roles: { ...base.plan.roles, scribe: { model: "opus", effort: "high" } },
      },
    });
    expect(odd.roles.find((role) => role.role === "scribe")?.text).toBe("0 units");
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

  it("test_dcb_tc_038_the_changes_of_the_operator_show_as_text", () => {
    const plan = record().plan;
    expect(planOverridesText(plan, {})).toBe("none");
    expect(
      planOverridesText(plan, {
        "WU-003": { model: "model-b", effort: "high" },
        // Set back to the value of the plan: no change.
        "WU-001": { model: "model-a" },
      }),
    ).toBe("WU-003 model-a to model-b, WU-003 medium to high");
    // A field that the plan does not name has no value before.
    const first = plan.units[0];
    if (first === undefined) throw new Error("no unit");
    const bare = {
      ...plan,
      units: [{ ...first, role: null, model: null }, ...plan.units.slice(1)],
    };
    expect(planOverridesText(bare, { [first.id]: { model: "model-b" } })).toBe(
      `${first.id} model model-b`,
    );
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

describe("the estimates of a plan of contract 3.2.0", () => {
  const estimated = () => screenView("plan-unpriced").record;

  it("marks a unit whose range changed at one end, and says what the range was", () => {
    const before = estimated().plan;
    const after = {
      ...before,
      units: before.units.map((unit) =>
        unit.id === "WU-002" ? { ...unit, est_cost_usd_high: 20 } : unit,
      ),
    };
    expect(planChanges(before, after).units).toEqual({ "WU-002": ["estimate"] });
    expect(planChangeText(before, after).units["WU-002"]).toBe("Its cost was USD 5 to 14.");
  });

  it("marks a unit whose size changed, also when no range is known", () => {
    const before = screenView("plan-first").record.plan;
    const after = {
      ...before,
      hash: "plan-B",
      units: before.units.map((unit) => (unit.id === "WU-001" ? { ...unit, size: "large" } : unit)),
    };
    expect(planChangeText(before, after)).toEqual({
      summary: ["WU-001 changed"],
      units: { "WU-001": "Its size was medium." },
    });
    expect(onlyRoleChanges(planChanges(before, after), after, ["coder"])).toBe(false);
  });

  it("speaks of no cost range for a model with no price while there is no past delivery", () => {
    const { plan, stacks } = screenView("plan-first").record;
    const model = selectPlan({ stacks, plan: { ...plan, unpriced_models: ["model-a"] } });
    expect(model.estimates.unpriced?.text).toContain("A later cost range leaves out the 9 units");
  });

  it("names no zero as the cost that a unit had on a model with no price", () => {
    const { plan } = estimated();
    const cost = (low: number, mid: number, high: number) => ({
      ...plan,
      units: plan.units.map((unit) =>
        unit.id === "WU-001"
          ? { ...unit, est_cost_usd_low: low, est_cost_usd: mid, est_cost_usd_high: high }
          : unit,
      ),
    });
    expect(planChangeText(cost(0, 0, 0), cost(3, 5, 9)).units["WU-001"]).toBe(
      "Its cost was not known.",
    );
  });

  it("shows no cost for a unit whose model has no price, also when the kernel sends a zero", () => {
    const { plan, stacks } = estimated();
    const zero = { est_cost_usd: 0, est_cost_usd_low: 0, est_cost_usd_high: 0 };
    const model = selectPlan({
      stacks,
      plan: {
        ...plan,
        ...zero,
        units: plan.units.map((unit) => (unit.model === "model-c" ? { ...unit, ...zero } : unit)),
      },
    });
    expect(model.stacks[0]?.units[0]).toMatchObject({
      costText: "not known",
      timeText: "25 to 70 min",
    });
    expect(model.estimates.costText).toBe("not known");
  });

  it("counts the units that are not in the ranges, and names each model with no price", () => {
    const { plan, stacks } = estimated();
    const none = { est_minutes: 0, est_minutes_low: null, est_minutes_high: null };
    const model = selectPlan({
      stacks,
      plan: {
        ...plan,
        unpriced_models: ["model-c", "model-d"],
        units: plan.units.map((unit) => (unit.stack === null ? unit : { ...unit, ...none })),
      },
    });
    expect(model.noteText).toContain(
      "9 units have no past unit of their kind, so their ranges are not known.",
    );
    expect(model.estimates.noteText).toContain("9 units are not in the ranges.");
    expect(model.estimates.unpriced).toEqual({
      title: "2 models have no price",
      text: "The price file has no entry for model-c and model-d. The cost range leaves out the 2 units of those models. It does not count this work as USD 0.",
    });
  });
});

describe("the choice of the permission mode (#2198)", () => {
  const withMode = (mode: string | null, contract = "3.3.0") => {
    const base = record();
    return { ...base, contract, host: { ...base.host, permission_mode: mode } };
  };

  it("offers each mode but the one that checks no call", () => {
    expect(permissionModeChoices(withMode("auto"))).toEqual([
      "acceptEdits",
      "auto",
      "dontAsk",
      "manual",
    ]);
  });

  it("offers bypassPermissions only while the record has it", () => {
    expect(permissionModeChoices(withMode("bypassPermissions"))).toContain("bypassPermissions");
  });

  it.each([
    ["a record before contract 3.3.0", withMode("auto", "3.2.0")],
    ["a record that names no mode", withMode(null)],
    ["a mode that Roubo does not know", withMode("later")],
  ])("gives no choice for %s", (_name, found) => {
    expect(permissionModeChoices(found)).toBeNull();
  });

  it("shows the mode that the operator chose as their change, with its warning", () => {
    const { host } = withMode("auto");
    expect(selectPermissionMode(host, "manual", true)).toMatchObject({
      mode: "manual",
      sourceText: "your change",
      warningNote:
        "In manual mode no one can approve a call, so an agent that needs one stops. Choose another mode if the agents need approvals.",
    });
    expect(selectPermissionMode(host, "auto", true).sourceText).toBeNull();
  });
});
