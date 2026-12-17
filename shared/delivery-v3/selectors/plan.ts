// The plan confirmation of a delivery of contract 3 (DCB-WU-009): the plan in
// full, the settings of the record read-only, the permission mode of the
// agents, the parts of a plan that changed since the bench showed it, and the
// body of a confirmation.
//
// Each fact comes from the record. The operator changes the plan in two ways:
//
//   a unit     the model and the effort of one unit change on the bench only,
//              and go to the kernel as the `overrides` of the confirmation
//   a role     the model and the effort of a role go to the kernel at once as
//              a `plan.edit`. The kernel writes a new plan, with a new hash,
//              and the bench offers the confirmation again for that plan only
//
// A confirmation names the hash of the plan that the operator saw. When the
// record holds another plan, the server refuses it with 409 PLAN_CHANGED, and
// the kernel refuses one that the server let through before the plan changed.

import type {
  DeliveryV3Control,
  DeliveryV3Mode,
  DeliveryV3Plan,
  DeliveryV3PlanUnit,
  DeliveryV3Record,
  DeliveryV3Settings,
} from "../contract";
import { durationText, usdText } from "./cost-time";

// ── The plan ──

export interface PlanUnitModel {
  id: string;
  title: string;
  kind: DeliveryV3PlanUnit["kind"];
  repo: string;
  role: string | null;
  // The model and the effort of `plannedParams`: a null of the unit takes the
  // value of its role.
  model: string | null;
  effort: string | null;
  dependsOn: string[];
  // `USD 2.50 · 30 min`
  estimateText: string;
}

export interface PlanStackModel {
  // The id of the stack, or null for the units of no stack.
  id: string | null;
  // `Stack s1 · roubo`, or `No stack`.
  label: string;
  units: PlanUnitModel[];
}

export interface PlanRoleModel {
  role: string;
  model: string;
  effort: string;
  // The number of planned units of the role.
  units: number;
}

export interface PlanModel {
  hash: string | null;
  stacks: PlanStackModel[];
  roles: PlanRoleModel[];
  unitCount: number;
  parallelLimit: number;
  // `USD 15`
  costText: string;
  // The time of the agents together: `3 h`
  agentTimeText: string;
  // The time of the run from start to end: `2 h`, or `not known`.
  runTimeText: string;
}

function unitModel(plan: DeliveryV3Plan, unit: DeliveryV3PlanUnit): PlanUnitModel {
  const planned = plannedParams(plan, unit);
  return {
    id: unit.id,
    title: unit.title,
    kind: unit.kind,
    repo: unit.repo,
    role: unit.role,
    model: planned.model,
    effort: planned.effort,
    dependsOn: [...unit.depends_on],
    estimateText: `${usdText(unit.est_cost_usd, { cents: true })} · ${durationText(unit.est_minutes)}`,
  };
}

/**
 * The plan of the record in full: its stacks in the order of the record, each
 * with its units in the order of the plan, then the units of no stack; the
 * roles by name; the parallel limit and the estimates.
 */
export function selectPlan(record: Pick<DeliveryV3Record, "plan" | "stacks">): PlanModel {
  const { plan } = record;
  const order: Array<string | null> = record.stacks.map((stack) => stack.id);
  for (const unit of plan.units) {
    if (!order.includes(unit.stack)) order.push(unit.stack);
  }
  // The units of no stack come last.
  order.sort((a, b) => (a === null ? 1 : 0) - (b === null ? 1 : 0));
  const repoOf = new Map(record.stacks.map((stack) => [stack.id, stack.repo]));
  const stacks: PlanStackModel[] = [];
  for (const id of order) {
    const units = plan.units.filter((unit) => unit.stack === id);
    if (units.length === 0) continue;
    const repo = (id === null ? undefined : repoOf.get(id)) ?? units[0]?.repo;
    stacks.push({
      id,
      label: id === null ? "No stack" : `Stack ${id}${repo === undefined ? "" : ` · ${repo}`}`,
      units: units.map((unit) => unitModel(plan, unit)),
    });
  }
  const roles = Object.entries(plan.roles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, params]) => ({
      role,
      model: params.model,
      effort: params.effort,
      units: plan.units.filter((unit) => unit.role === role).length,
    }));
  return {
    hash: plan.hash,
    stacks,
    roles,
    unitCount: plan.units.length,
    parallelLimit: plan.parallel_limit,
    costText: usdText(plan.est_cost_usd),
    agentTimeText: durationText(plan.est_minutes),
    runTimeText: plan.est_run_minutes === null ? "not known" : durationText(plan.est_run_minutes),
  };
}

/**
 * The models and the efforts that the plan names, each once, in name order,
 * with the efforts `low`, `medium` and `high` that each agent knows.
 */
export function planChoices(plan: DeliveryV3Plan): { models: string[]; efforts: string[] } {
  const models = new Set<string>();
  const efforts = new Set<string>(["low", "medium", "high"]);
  for (const params of Object.values(plan.roles)) {
    models.add(params.model);
    efforts.add(params.effort);
  }
  for (const unit of plan.units) {
    if (unit.model !== null) models.add(unit.model);
    if (unit.effort !== null) efforts.add(unit.effort);
  }
  return {
    models: [...models].sort((a, b) => a.localeCompare(b)),
    efforts: [...efforts].sort((a, b) => a.localeCompare(b)),
  };
}

// ── The settings and the permission mode (DCB-TC-132, DCB-TC-133) ──

export interface PlanSettingsModel {
  // `5`, or `no cap` for 0.
  openCapText: string;
  roundLimitText: string;
  branchPrefix: string;
  // `GitHub` for `github`, `Jira` for `jira`, or the id of the tracker.
  trackerText: string;
  // `API key: allowed`, or `API key: not allowed`.
  apiKeyText: string;
}

const TRACKER_NAMES: Readonly<Record<string, string>> = {
  github: "GitHub",
  jira: "Jira",
};

export function selectPlanSettings(settings: DeliveryV3Settings): PlanSettingsModel {
  return {
    openCapText: settings.open_cap === 0 ? "no cap" : String(settings.open_cap),
    roundLimitText: String(settings.round_limit),
    branchPrefix: settings.branch_prefix,
    trackerText: TRACKER_NAMES[settings.tracker] ?? settings.tracker,
    apiKeyText: `API key: ${settings.allow_api_key ? "allowed" : "not allowed"}`,
  };
}

/** The permission modes in which each call that needs an approval is denied. */
export const DENYING_PERMISSION_MODES: readonly string[] = ["manual", "dontAsk"];

export const PERMISSION_DENIAL_TEXT = "Each call that needs an approval is denied";

const PERMISSION_SOURCE_TEXT: Readonly<Record<string, string>> = {
  option: "from the option of init",
};

export interface PermissionModeModel {
  // The mode, or null when the record names none.
  mode: string | null;
  // `from the option of init`, or null when the record names no source.
  sourceText: string | null;
  // The warning of a mode that denies each call that needs an approval.
  warning: string | null;
}

export function selectPermissionMode(host: DeliveryV3Record["host"]): PermissionModeModel {
  const mode = host.permission_mode;
  const source = host.permission_mode_source ?? null;
  return {
    mode,
    sourceText: source === null ? null : (PERMISSION_SOURCE_TEXT[source] ?? `from ${source}`),
    warning:
      mode !== null && DENYING_PERMISSION_MODES.includes(mode)
        ? `${PERMISSION_DENIAL_TEXT} in the mode ${mode}.`
        : null,
  };
}

// ── The changes of a plan (DCB-TC-041) ──

export type PlanUnitField =
  "title" | "kind" | "repo" | "stack" | "depends_on" | "role" | "model" | "effort" | "estimate";

export interface PlanChanges {
  // By unit id: `added`, or the fields that changed.
  units: Record<string, "added" | PlanUnitField[]>;
  // The units that the new plan no longer holds.
  removed: string[];
  // By role: `added`, `removed`, or the fields that changed.
  roles: Record<string, "added" | "removed" | Array<"model" | "effort">>;
  parallelLimit: boolean;
  estimates: boolean;
  // Whether anything changed.
  any: boolean;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function unitFields(before: DeliveryV3PlanUnit, after: DeliveryV3PlanUnit): PlanUnitField[] {
  const fields: PlanUnitField[] = [];
  if (before.title !== after.title) fields.push("title");
  if (before.kind !== after.kind) fields.push("kind");
  if (before.repo !== after.repo) fields.push("repo");
  if (before.stack !== after.stack) fields.push("stack");
  if (!sameIds(before.depends_on, after.depends_on)) fields.push("depends_on");
  if (before.role !== after.role) fields.push("role");
  if (before.model !== after.model) fields.push("model");
  if (before.effort !== after.effort) fields.push("effort");
  if (before.est_cost_usd !== after.est_cost_usd || before.est_minutes !== after.est_minutes) {
    fields.push("estimate");
  }
  return fields;
}

/** The parts of the plan `after` that differ from the plan `before`. */
export function planChanges(before: DeliveryV3Plan, after: DeliveryV3Plan): PlanChanges {
  const old = new Map(before.units.map((unit) => [unit.id, unit]));
  const units: PlanChanges["units"] = {};
  for (const unit of after.units) {
    const was = old.get(unit.id);
    if (was === undefined) {
      units[unit.id] = "added";
      continue;
    }
    const fields = unitFields(was, unit);
    if (fields.length > 0) units[unit.id] = fields;
  }
  const kept = new Set(after.units.map((unit) => unit.id));
  const removed = before.units.map((unit) => unit.id).filter((id) => !kept.has(id));
  const roles: PlanChanges["roles"] = {};
  for (const [role, params] of Object.entries(after.roles)) {
    const was = before.roles[role];
    if (was === undefined) {
      roles[role] = "added";
      continue;
    }
    const fields: Array<"model" | "effort"> = [];
    if (was.model !== params.model) fields.push("model");
    if (was.effort !== params.effort) fields.push("effort");
    if (fields.length > 0) roles[role] = fields;
  }
  for (const role of Object.keys(before.roles)) {
    if (after.roles[role] === undefined) roles[role] = "removed";
  }
  const parallelLimit = before.parallel_limit !== after.parallel_limit;
  const estimates =
    before.est_cost_usd !== after.est_cost_usd ||
    before.est_minutes !== after.est_minutes ||
    before.est_run_minutes !== after.est_run_minutes;
  return {
    units,
    removed,
    roles,
    parallelLimit,
    estimates,
    any:
      Object.keys(units).length > 0 ||
      removed.length > 0 ||
      Object.keys(roles).length > 0 ||
      parallelLimit ||
      estimates ||
      before.hash !== after.hash,
  };
}

/**
 * Whether each change of the plan `after` comes from a change of the roles
 * `roles`: the model or the effort of one of those roles, of a unit of one of
 * them, and the estimates that follow. A plan with any other change is one that
 * the operator has not seen, so the bench marks it (DCB-TC-041).
 */
export function onlyRoleChanges(
  changes: PlanChanges,
  after: DeliveryV3Plan,
  roles: readonly string[],
): boolean {
  if (changes.removed.length > 0 || changes.parallelLimit) return false;
  for (const [role, entry] of Object.entries(changes.roles)) {
    if (typeof entry === "string" || !roles.includes(role)) return false;
  }
  const roleOf = new Map(after.units.map((unit) => [unit.id, unit.role]));
  for (const [unit, entry] of Object.entries(changes.units)) {
    if (entry === "added") return false;
    const role = roleOf.get(unit);
    if (role === null || role === undefined || !roles.includes(role)) return false;
    if (!entry.every((field) => field === "model" || field === "effort" || field === "estimate")) {
      return false;
    }
  }
  return true;
}

/** Whether the unit field changed in `changes`, or the unit is new. */
export function unitChanged(
  changes: PlanChanges | null,
  unit: string,
  field?: PlanUnitField,
): boolean {
  const entry = changes?.units[unit];
  if (entry === undefined) return false;
  if (entry === "added") return true;
  return field === undefined ? entry.length > 0 : entry.includes(field);
}

// ── The confirmation (DCB-TC-038, DCB-TC-044) ──

/** The model and the effort that the operator set for a unit on the bench. */
export interface UnitParams {
  model: string;
  effort: string;
}

/**
 * The model and the effort that the plan gives a unit. A null model or effort
 * of the unit takes the value of its role in `plan.roles`. A value that
 * neither the unit nor its role names stays null.
 */
export function plannedParams(
  plan: DeliveryV3Plan,
  unit: Pick<DeliveryV3PlanUnit, "role" | "model" | "effort">,
): { model: string | null; effort: string | null } {
  const role = unit.role === null ? undefined : plan.roles[unit.role];
  return {
    model: unit.model ?? role?.model ?? null,
    effort: unit.effort ?? role?.effort ?? null,
  };
}

/**
 * The `overrides` of a confirmation: each unit whose model or effort the
 * operator set to another value than the plan's, in the order of the plan.
 * The value of the plan is the one of `plannedParams`, so a unit that takes
 * the value of its role and that the operator set to that value is no
 * override. A unit set back to the value of the plan is no override.
 */
export function planOverrides(
  plan: DeliveryV3Plan,
  edits: Readonly<Record<string, UnitParams>>,
): Array<{ unit: string; model: string; effort: string }> {
  const overrides: Array<{ unit: string; model: string; effort: string }> = [];
  for (const unit of plan.units) {
    const edit = edits[unit.id];
    if (edit === undefined) continue;
    const planned = plannedParams(plan, unit);
    if (edit.model === planned.model && edit.effort === planned.effort) continue;
    overrides.push({ unit: unit.id, model: edit.model, effort: edit.effort });
  }
  return overrides;
}

export type SoftBudgetParse = { ok: true; value: number | null } | { ok: false; error: string };

export const SOFT_BUDGET_ERROR = "The soft budget is an amount in USD of 0 or more";

/**
 * The soft budget that the operator typed: null for an empty field (no
 * budget), or an amount in USD of 0 or more.
 */
export function parseSoftBudget(text: string): SoftBudgetParse {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return { ok: false, error: SOFT_BUDGET_ERROR };
  const value = Number(trimmed);
  return Number.isFinite(value) ? { ok: true, value } : { ok: false, error: SOFT_BUDGET_ERROR };
}

/** The body of POST .../delivery/v3/plan-confirm. */
export interface PlanConfirmRequest {
  plan_hash: string;
  overrides: Array<{ unit: string; model: string; effort: string }>;
  // null: no soft budget. The control then carries 0, which the contract
  // reads as no soft budget.
  soft_budget_usd: number | null;
  mode: DeliveryV3Mode;
}

/** The body of POST .../delivery/v3/controls. */
export interface V3ControlRequest {
  kind: string;
  target: string | null;
  data: Record<string, unknown>;
}

// ── The refusal (DCB-TC-042) ──

export interface PlanRefusalModel {
  seq: number;
  reason: string;
  at: string;
}

/**
 * The refusal of the last confirmation that the kernel refused, while no
 * later confirmation waits for the kernel: the bench shows it over the plan
 * of now. Null when no confirmation was refused, or a later one was sent.
 */
export function selectPlanRefusal(
  record: Pick<DeliveryV3Record, "controls">,
  controls: readonly DeliveryV3Control[],
): PlanRefusalModel | null {
  const refused = record.controls.refused
    .filter((entry) => entry.kind === "plan.confirm")
    .reduce<DeliveryV3Record["controls"]["refused"][number] | undefined>(
      (last, entry) => (last === undefined || entry.seq > last.seq ? entry : last),
      undefined,
    );
  if (refused === undefined) return null;
  const later = controls.some(
    (control) => control.kind === "plan.confirm" && control.control_seq > refused.seq,
  );
  return later ? null : { seq: refused.seq, reason: refused.reason, at: refused.at };
}

/** The `plan.edit` controls that the kernel has not handled yet. */
export function waitingPlanEdits(
  record: Pick<DeliveryV3Record, "controls">,
  controls: readonly DeliveryV3Control[],
): DeliveryV3Control[] {
  return controls.filter(
    (control) => control.kind === "plan.edit" && control.control_seq > record.controls.handled_seq,
  );
}

/** The `plan.confirm` that waits for the kernel, if any. */
export function waitingPlanConfirm(
  record: Pick<DeliveryV3Record, "controls">,
  controls: readonly DeliveryV3Control[],
): DeliveryV3Control | undefined {
  return controls.find(
    (control) =>
      control.kind === "plan.confirm" && control.control_seq > record.controls.handled_seq,
  );
}
