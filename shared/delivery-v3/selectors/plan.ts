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
//
// Each estimate of a plan of contract 3.2.0 shows as a rough range (DCP-TC-022),
// or as `not known` (DCP-TC-023). A plan before it shows its one value.
//
// A plan that a change of the spec proposes during the run is in ./proposal.

import {
  V3_PERMISSION_MODES,
  isFromMinor,
  takesPermissionMode,
  type DeliveryV3Control,
  type DeliveryV3Mode,
  type DeliveryV3PermissionMode,
  type DeliveryV3Plan,
  type DeliveryV3PlanUnit,
  type DeliveryV3Record,
  type DeliveryV3Settings,
} from "../contract";
import { usdText } from "./cost-time";
import { planCostRange, planRunTimeRange } from "./forecast";
import {
  NOT_KNOWN,
  isKnown,
  timeRangeText,
  usdRangeText,
  waitText,
  type EstimateValues,
} from "./range";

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
  // `code · medium`, `code · no size`, or the kind alone for a gate and for a
  // plan before contract 3.2.0.
  kindText: string;
  // Where the model and the effort come from: `table`, `you`, or `not known`
  // when the plan does not say.
  sourceText: string;
  // `USD 3 to 9`, `not known`, or `USD 2.50` before contract 3.2.0.
  costText: string;
  // `25 to 70 min`, `not known`, or `30 min` before contract 3.2.0.
  timeText: string;
}

export interface PlanStackModel {
  // The id of the stack, or null for the units of no stack.
  id: string | null;
  // The repository of the stack, or null when the record names none.
  repo: string | null;
  // `Stack s1 · roubo`, or `No stack`.
  label: string;
  // The units of the stack that are no gate.
  units: PlanUnitModel[];
}

export interface PlanRoleModel {
  role: string;
  model: string;
  effort: string;
  // The number of planned units of the role.
  units: number;
  // What the role does, such as `Writes each unit`, or `2 units` for a role
  // that the bench does not know.
  text: string;
}

export interface PlanModel {
  hash: string | null;
  // The stacks, each with its units that are no gate. A stack of gates only
  // is not here.
  stacks: PlanStackModel[];
  // The gates of the plan, in the order of the plan: the group after the
  // stacks.
  gates: PlanUnitModel[];
  roles: PlanRoleModel[];
  unitCount: number;
  // `9 units, 1 gate, 5 stacks, 2 at a time`
  summaryText: string;
  parallelLimit: number;
  // `2 units, chosen from the plan`. A record that does not say where the limit comes
  // from gives `2 units`.
  parallelText: string;
  // The text above the table: where each pair and each range comes from. Null
  // for a plan before contract 3.2.0.
  noteText: string | null;
  estimates: PlanEstimatesModel;
}

/** The figures of the panel `Estimates`. */
export interface PlanEstimatesModel {
  // `5 past deliveries`, `no past delivery`, or null for a plan before contract
  // 3.2.0, whose figures are no ranges.
  sourceText: string | null;
  // `USD 31 to 68`, `not known`, or `USD 15` before contract 3.2.0.
  costText: string;
  // The time of the agents together: `3 h 30 min to 9 h 50 min`.
  agentTimeText: string;
  // `Active run time`, or `Run time` before contract 3.2.0.
  runTimeLabel: string;
  runTimeText: string;
  // What the figures cover, or why there is none.
  noteText: string | null;
  // The models with no price, or null when each model has one.
  unpriced: { title: string; text: string } | null;
  // What the figures leave out, or null before contract 3.2.0.
  apart: { fixText: string; waitText: string } | null;
}

/** The source of a model and an effort that the operator set. */
export const PLAN_SOURCE_YOU = "you";

const SOURCE_TEXT: Readonly<Record<NonNullable<DeliveryV3PlanUnit["staffed_by"]>, string>> = {
  table: "table",
  operator: PLAN_SOURCE_YOU,
};

function kindText(unit: DeliveryV3PlanUnit): string {
  if (unit.kind === "gate" || unit.size === undefined) return unit.kind;
  return `${unit.kind} · ${unit.size ?? "no size"}`;
}

type Estimated = Pick<
  DeliveryV3PlanUnit,
  | "est_cost_usd"
  | "est_cost_usd_low"
  | "est_cost_usd_high"
  | "est_minutes"
  | "est_minutes_low"
  | "est_minutes_high"
>;

function costOf(from: Estimated): EstimateValues {
  return { low: from.est_cost_usd_low, mid: from.est_cost_usd, high: from.est_cost_usd_high };
}

function timeOf(from: Estimated): EstimateValues {
  return { low: from.est_minutes_low, mid: from.est_minutes, high: from.est_minutes_high };
}

// The cost of a unit: with cents for the one value of an older plan, so the
// amounts of the column line up.
// A model with no price has no cost, whatever the plan says.
function unitCostText(plan: DeliveryV3Plan, unit: DeliveryV3PlanUnit): string {
  if (isUnpriced(plan, unit)) return NOT_KNOWN;
  return usdRangeText(costOf(unit), (amount) => usdText(amount, { cents: true }));
}

/** Whether the price file does not name the model that the unit runs on. */
function isUnpriced(plan: DeliveryV3Plan, unit: DeliveryV3PlanUnit): boolean {
  const { model } = plannedParams(plan, unit);
  return model !== null && (plan.unpriced_models ?? []).includes(model);
}

/**
 * The estimate of the cost of a unit, as the plan confirmation writes it: the
 * rough range of contract 3.2.0 (`USD 5 to 14`), or the one value of an older
 * plan with no currency (`2.50`), because it stands behind the cost so far. Null
 * when the plan does not know it, or the model of the unit has no price.
 */
export function unitCostEstimate(plan: DeliveryV3Plan, unit: DeliveryV3PlanUnit): string | null {
  const cost = costOf(unit);
  if (isUnpriced(plan, unit) || !isKnown(cost)) return null;
  return usdRangeText(cost, (amount) => amount.toFixed(2));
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
    kindText: kindText(unit),
    sourceText: unit.staffed_by ? SOURCE_TEXT[unit.staffed_by] : NOT_KNOWN,
    costText: unitCostText(plan, unit),
    timeText: timeRangeText(timeOf(unit)),
  };
}

/** What each role of the delivery does. */
const ROLE_TEXT: Readonly<Record<string, string>> = {
  coder: "Writes each unit",
  reviewer: "Reviews each layer",
  verifier: "Verifies each gate",
  judge: "Decides in auto mode",
};

function countText(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

const NO_PAST_DELIVERY = "This project has no past delivery of the new core";

// The most units that the note of the estimates names by their ids.
const NAMED_UNITS_MAX = 3;

// The units with no past unit of their kind. A unit whose model has no price
// has its time, so it is not one of them.
function unknownUnits(plan: DeliveryV3Plan): string[] {
  return plan.units.filter((unit) => !isKnown(timeOf(unit))).map((unit) => unit.id);
}

// The most units at a time, with who chose it when the record says so.
function parallelText(plan: DeliveryV3Plan): string {
  const text = countText(plan.parallel_limit, "unit", "units");
  if (plan.parallel_from === "plan") return `${text}, chosen from the plan`;
  if (plan.parallel_from === "option") return `${text}, fixed when the delivery started`;
  return text;
}

function planNote(plan: DeliveryV3Plan): string | null {
  if (plan.ledgers_used === undefined) return null;
  const unknown = unknownUnits(plan).length;
  return [
    "The staffing table gives each unit a model and an effort from its kind and its size.",
    `A pair that you change reads ${PLAN_SOURCE_YOU}, and it stays through each later plan.`,
    ...(plan.ledgers_used === 0
      ? [`${NO_PAST_DELIVERY}, so no range is known.`]
      : [
          `Ranges from ${countText(plan.ledgers_used, "past delivery", "past deliveries")}.`,
          ...(unknown === 0
            ? []
            : unknown === 1
              ? ["1 unit has no past unit of its kind, so its range is not known."]
              : [
                  `${String(unknown)} units have no past unit of their kind, so their ranges are not known.`,
                ]),
        ]),
    "A unit with no size counts as medium.",
  ].join(" ");
}

function estimatesNote(plan: DeliveryV3Plan): string | null {
  if (plan.ledgers_used === undefined) return null;
  if (plan.ledgers_used === 0) {
    return `${NO_PAST_DELIVERY}. The plan shows a range after the first one.`;
  }
  const unknown = unknownUnits(plan);
  const left =
    unknown.length > NAMED_UNITS_MAX ? `${String(unknown.length)} units` : listText(unknown);
  return [
    `The active run time is the time in which one agent or more works, with ${countText(plan.parallel_limit, "unit", "units")} at a time.`,
    "The cost includes the main session.",
    ...(unknown.length === 0
      ? []
      : [`${left} ${unknown.length === 1 ? "is" : "are"} not in the ranges.`]),
  ].join(" ");
}

function unpricedNote(plan: DeliveryV3Plan): PlanEstimatesModel["unpriced"] {
  const models = plan.unpriced_models ?? [];
  if (models.length === 0) return null;
  const one = models.length === 1;
  const units = plan.units.filter((unit) => isUnpriced(plan, unit)).length;
  const those = one ? "that model" : "those models";
  // With no past delivery there is no cost range to leave a unit out of.
  const leaves =
    plan.ledgers_used === 0 ? "A later cost range leaves out" : "The cost range leaves out";
  return {
    title: one ? "A model has no price" : `${String(models.length)} models have no price`,
    text: [
      `The price file has no entry for ${listText(models)}.`,
      units === 0
        ? `${leaves} the work of ${those}.`
        : `${leaves} the ${countText(units, "unit", "units")} of ${those}.`,
      "It does not count this work as USD 0.",
    ].join(" "),
  };
}

function selectEstimates(plan: DeliveryV3Plan): PlanEstimatesModel {
  const { ledgers_used: ledgers } = plan;
  const one = plan.est_run_minutes_low === undefined && plan.est_run_minutes !== null;
  return {
    sourceText:
      ledgers === undefined
        ? null
        : ledgers === 0
          ? "no past delivery"
          : countText(ledgers, "past delivery", "past deliveries"),
    costText: usdRangeText(planCostRange(plan)),
    agentTimeText: timeRangeText(timeOf(plan)),
    runTimeLabel: ledgers === undefined ? "Run time" : "Active run time",
    runTimeText: `${one ? "about " : ""}${timeRangeText(planRunTimeRange(plan))}`,
    noteText: estimatesNote(plan),
    unpriced: unpricedNote(plan),
    apart:
      plan.fix_cost === undefined && plan.operator_wait === undefined
        ? null
        : {
            fixText: usdRangeText(plan.fix_cost),
            waitText: timeRangeText(plan.operator_wait, waitText),
          },
  };
}

/**
 * The plan of the record in full: its stacks in the order of the record, each
 * with its units in the order of the plan, then the units of no stack; the
 * gates as a group of their own; the roles by name; the parallel limit and
 * the estimates.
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
  let stackCount = 0;
  for (const id of order) {
    const all = plan.units.filter((unit) => unit.stack === id);
    if (all.length === 0) continue;
    if (id !== null) stackCount += 1;
    const units = all.filter((unit) => unit.kind !== "gate");
    if (units.length === 0) continue;
    const repo = (id === null ? undefined : repoOf.get(id)) ?? units[0]?.repo;
    stacks.push({
      id,
      repo: id === null ? null : (repo ?? null),
      label: id === null ? "No stack" : `Stack ${id}${repo === undefined ? "" : ` · ${repo}`}`,
      units: units.map((unit) => unitModel(plan, unit)),
    });
  }
  const gates = plan.units
    .filter((unit) => unit.kind === "gate")
    .map((unit) => unitModel(plan, unit));
  const roles = Object.entries(plan.roles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, params]) => {
      const units = plan.units.filter((unit) => unit.role === role).length;
      return {
        role,
        model: params.model,
        effort: params.effort,
        units,
        text: ROLE_TEXT[role] ?? countText(units, "unit", "units"),
      };
    });
  const unitCount = plan.units.length - gates.length;
  return {
    hash: plan.hash,
    stacks,
    gates,
    roles,
    unitCount: plan.units.length,
    summaryText: [
      countText(unitCount, "unit", "units"),
      ...(gates.length > 0 ? [countText(gates.length, "gate", "gates")] : []),
      countText(stackCount, "stack", "stacks"),
      `${plan.parallel_limit} at a time`,
    ].join(", "),
    parallelLimit: plan.parallel_limit,
    parallelText: parallelText(plan),
    noteText: planNote(plan),
    estimates: selectEstimates(plan),
  };
}

// The units whose code a unit stands on: each dependency of its repository,
// with each gate read as the units that it covers.
function codeBelow(byId: ReadonlyMap<string, DeliveryV3PlanUnit>, unit: DeliveryV3PlanUnit) {
  const found = new Set<string>();
  const seen = new Set<string>();
  const work = [...unit.depends_on];
  for (let id = work.pop(); id !== undefined; id = work.pop()) {
    const below = byId.get(id);
    if (below === undefined || seen.has(id)) continue;
    seen.add(id);
    if (below.kind === "gate") work.push(...below.depends_on);
    else if (below.repo === unit.repo) found.add(id);
  }
  return found;
}

// Each unit below a unit in the plan.
function allBelow(byId: ReadonlyMap<string, DeliveryV3PlanUnit>, unit: DeliveryV3PlanUnit) {
  const found = new Set<string>();
  const work = [...unit.depends_on];
  for (let id = work.pop(); id !== undefined; id = work.pop()) {
    if (found.has(id)) continue;
    found.add(id);
    work.push(...(byId.get(id)?.depends_on ?? []));
  }
  return found;
}

// Whether the kernel can put the stack of `top` onto the one of `below`. It
// moves no pointer unit, and no stack whose lowest unit is a fix unit.
function canMoveOnto(
  byId: ReadonlyMap<string, DeliveryV3PlanUnit>,
  closed: ReadonlySet<string>,
  top: DeliveryV3PlanUnit,
  below: DeliveryV3PlanUnit,
): boolean {
  const stays = allBelow(byId, below);
  const moved = [top.id, ...allBelow(byId, top)].flatMap((id) => {
    const unit = byId.get(id);
    const isLayer = unit !== undefined && unit.kind !== "gate" && unit.repo === top.repo;
    return isLayer && id !== below.id && !stays.has(id) && !closed.has(id) ? [unit] : [];
  });
  const ids = new Set(moved.map((unit) => unit.id));
  return moved.every(
    (unit) =>
      unit.kind !== "pointer" &&
      (unit.kind !== "fix" || [...allBelow(byId, unit)].some((id) => ids.has(id))),
  );
}

/**
 * The stacks that auto mode puts on each other, one line for each set of them
 * with the units that need their code. `mode` is the one that the operator
 * chose. Attended mode and a kernel before contract 3.4.0 join no stacks this
 * way, so they have no line. A unit whose stacks cannot move has none either:
 * it waits for a merge.
 */
export function planJoinLines(
  record: Pick<DeliveryV3Record, "contract" | "plan" | "units">,
  mode: DeliveryV3Mode,
): string[] {
  if (mode !== "auto" || !isFromMinor(record.contract, 4)) return [];
  const byId = new Map(record.plan.units.map((unit) => [unit.id, unit]));
  const closed = new Set(
    record.units
      .filter((unit) => ["merged", "skipped", "retired"].includes(unit.status))
      .map((unit) => unit.id),
  );
  const joins = new Map<string, { tops: string[]; units: string[] }>();
  for (const unit of record.plan.units) {
    if (unit.kind === "gate" || unit.kind === "fix" || closed.has(unit.id)) continue;
    const open = [...codeBelow(byId, unit)].flatMap((id) => {
      const below = byId.get(id);
      return below === undefined || closed.has(id) ? [] : [below];
    });
    const covered = new Set(open.flatMap((below) => [...allBelow(byId, below)]));
    const heads = open.filter((below) => !covered.has(below.id));
    const joined = heads.some((below) =>
      heads.every((top) => top === below || canMoveOnto(byId, closed, top, below)),
    );
    if (heads.length < 2 || !joined) continue;
    const tops = heads.map((head) => head.id).sort((a, b) => a.localeCompare(b));
    const join = joins.get(tops.join(" ")) ?? { tops, units: [] };
    join.units.push(unit.id);
    joins.set(tops.join(" "), join);
  }
  return [...joins.values()].map(({ tops, units }) => {
    const before = units.length === 1 ? units[0] : `the first of ${listText(units)}`;
    return `Auto mode puts the stacks of ${listText(tops)} on each other before ${before} starts, when the units below it are done.`;
  });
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
  // `5 layers`, `no cap` for 0, or `none in auto mode`.
  openCapText: string;
  // `3 rounds`
  roundLimitText: string;
  branchPrefix: string;
  // `GitHub` for `github`, `Jira` for `jira`, or the id of the tracker.
  trackerText: string;
  // `API key: allowed`, or `API key: not allowed`.
  apiKeyText: string;
}

/** Where the settings of a plan that waits for its confirmation come from. */
export const PLAN_SETTINGS_SOURCE_TEXT = "from the options of init";

export const PLAN_SETTINGS_NOTE =
  "After the start, Steer changes the open cap and the round limit. The other settings stay as init set them.";

const TRACKER_NAMES: Readonly<Record<string, string>> = {
  github: "GitHub",
  jira: "Jira",
};

/** The settings of the plan. `unusedCap` is for auto mode, which has no open cap (see ./unattended). */
export function selectPlanSettings(
  settings: DeliveryV3Settings,
  unusedCap = false,
): PlanSettingsModel {
  return {
    openCapText: unusedCap
      ? `none in auto mode (${countText(settings.open_cap, "layer", "layers")} in attended mode)`
      : settings.open_cap === 0
        ? "no cap"
        : countText(settings.open_cap, "layer", "layers"),
    roundLimitText: countText(settings.round_limit, "round", "rounds"),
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
  transcript: "from the transcript of the session",
  confirmation: "from the confirmation of a plan",
};

/** The source of a mode that the operator chose and has not confirmed yet. */
export const PERMISSION_SOURCE_YOU = "your change";

/** What each permission mode does, as the choice of the mode names it. */
export const PERMISSION_MODE_TEXT: Readonly<Record<DeliveryV3PermissionMode, string>> = {
  acceptEdits: "acceptEdits: file edits need no approval",
  auto: "auto: a safety check judges each call",
  bypassPermissions: "bypassPermissions: no call is checked",
  dontAsk: "dontAsk: only allowed tools run",
  manual: "manual: only allowed tools run",
};

function isPermissionMode(mode: string | null): mode is DeliveryV3PermissionMode {
  return V3_PERMISSION_MODES.some((known) => known === mode);
}

/**
 * The permission modes that the operator can confirm with the plan, or null when
 * the mode is read-only: the kernel of a record before contract 3.3.0 takes no
 * mode with the plan, and a record that names no mode has no agent that needs
 * one. The kernel takes `bypassPermissions` from no control, so it is a choice
 * only while the record has it.
 */
export function permissionModeChoices(
  record: Pick<DeliveryV3Record, "contract" | "host">,
): DeliveryV3PermissionMode[] | null {
  const mode = record.host.permission_mode;
  if (!takesPermissionMode(record.contract) || !isPermissionMode(mode)) return null;
  return V3_PERMISSION_MODES.filter((known) => known !== "bypassPermissions" || mode === known);
}

/** What the warning of a denying mode says under its title. */
export function permissionDenialNote(mode: string, canChange = false): string {
  const remedy = canChange ? "Choose another mode" : "Start the delivery again with another mode";
  return `In ${mode} mode no one can approve a call, so an agent that needs one stops. ${remedy} if the agents need approvals.`;
}

/** The modes of a delivery, as the confirmation names them. */
export const PLAN_MODE_TEXT: Readonly<Record<DeliveryV3Mode, string>> = {
  attended: "Attended: you decide",
  auto: "Auto: the agent decides",
};

export interface PermissionModeModel {
  // The mode, or null when the record names none.
  mode: string | null;
  // `from the option of init`, or null when the record names no source.
  sourceText: string | null;
  // The warning of a mode that denies each call that needs an approval.
  warning: string | null;
  // What the warning says under its title, or null with no warning.
  warningNote: string | null;
}

/**
 * The permission mode of the record, or the one that the operator chose in its
 * place. `canChange` says whether the operator can choose another one.
 */
export function selectPermissionMode(
  host: DeliveryV3Record["host"],
  chosen: DeliveryV3PermissionMode | null = null,
  canChange = false,
): PermissionModeModel {
  const mode = chosen ?? host.permission_mode;
  const source = host.permission_mode_source ?? null;
  const own = mode !== host.permission_mode;
  const denies = mode !== null && DENYING_PERMISSION_MODES.includes(mode);
  return {
    mode,
    sourceText: own
      ? PERMISSION_SOURCE_YOU
      : source === null
        ? null
        : (PERMISSION_SOURCE_TEXT[source] ?? `from ${source}`),
    warning: denies ? PERMISSION_DENIAL_TEXT : null,
    warningNote: denies ? permissionDenialNote(mode, canChange) : null,
  };
}

// ── The changes of a plan (DCB-TC-041) ──

export type PlanUnitField =
  | "title"
  | "kind"
  | "size"
  | "repo"
  | "stack"
  | "depends_on"
  | "role"
  | "model"
  | "effort"
  | "estimate";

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

// The same units, in any order: the order of the units that a unit waits for
// says nothing.
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

function sameEstimate(a: EstimateValues, b: EstimateValues): boolean {
  return a.low === b.low && a.mid === b.mid && a.high === b.high;
}

function unitFields(before: DeliveryV3PlanUnit, after: DeliveryV3PlanUnit): PlanUnitField[] {
  const fields: PlanUnitField[] = [];
  if (before.title !== after.title) fields.push("title");
  if (before.kind !== after.kind) fields.push("kind");
  if (before.size !== after.size) fields.push("size");
  if (before.repo !== after.repo) fields.push("repo");
  if (before.stack !== after.stack) fields.push("stack");
  if (!sameIds(before.depends_on, after.depends_on)) fields.push("depends_on");
  if (before.role !== after.role) fields.push("role");
  if (before.model !== after.model) fields.push("model");
  if (before.effort !== after.effort) fields.push("effort");
  if (
    !sameEstimate(costOf(before), costOf(after)) ||
    !sameEstimate(timeOf(before), timeOf(after))
  ) {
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
    !sameEstimate(costOf(before), costOf(after)) ||
    !sameEstimate(timeOf(before), timeOf(after)) ||
    before.est_run_minutes !== after.est_run_minutes ||
    before.est_run_minutes_low !== after.est_run_minutes_low ||
    before.est_run_minutes_high !== after.est_run_minutes_high;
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

/**
 * Whether the plan marks the unit: it is new, or a field of its own changed.
 * A unit whose only change is the units that it waits for has no mark: the
 * notice of the changed plan names it (`WU-004 now needs WU-009`).
 */
export function unitMarked(changes: PlanChanges | null, unit: string): boolean {
  const entry = changes?.units[unit];
  if (entry === undefined) return false;
  return entry === "added" || entry.some((field) => field !== "depends_on");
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

function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// The changes of a plan as one list, each a clause of its own: `WU-005
// changed, WU-009 is new, and WU-004 now needs WU-009`.
function clauseListText(items: readonly string[]): string {
  if (items.length <= 2) return listText(items);
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

// What one field of a unit was in the plan before, as a sentence.
function fieldText(
  field: PlanUnitField,
  planBefore: DeliveryV3Plan,
  before: DeliveryV3PlanUnit,
  after: DeliveryV3PlanUnit,
): string[] {
  switch (field) {
    case "title":
      return [`Its title was "${before.title}".`];
    case "kind":
      return [`Its kind was ${before.kind}.`];
    case "size":
      return [before.size == null ? "It had no size." : `Its size was ${before.size}.`];
    case "repo":
      return [`Its repository was ${before.repo}.`];
    case "stack":
      return [before.stack === null ? "It was in no stack." : `It was in stack ${before.stack}.`];
    case "depends_on":
      return [
        after.depends_on.length === 0
          ? "It now waits for no unit."
          : `It now waits for ${listText(after.depends_on)}.`,
      ];
    case "role":
      return [before.role === null ? "It had no role." : `Its role was ${before.role}.`];
    case "model":
      return [before.model === null ? "It named no model." : `Its model was ${before.model}.`];
    case "effort":
      return [before.effort === null ? "It named no effort." : `Its effort was ${before.effort}.`];
    case "estimate":
      return [
        ...(sameEstimate(costOf(before), costOf(after))
          ? []
          : [`Its cost was ${unitCostText(planBefore, before)}.`]),
        ...(sameEstimate(timeOf(before), timeOf(after))
          ? []
          : [`Its time was ${timeRangeText(timeOf(before))}.`]),
      ];
  }
}

export interface PlanChangeText {
  // What changed, one entry for each unit: `WU-005 changed`, `WU-009 is new`,
  // `WU-004 now needs WU-009`, `WU-003 left the plan`. The changed and the new
  // units come first, in the order of the new plan, then the units whose only
  // change is what they wait for, then the units that left the plan.
  summary: string[];
  // By marked unit of the new plan (see unitMarked): what changed, as
  // sentences. `It now waits for WU-004. Its cost was USD 6.10.`, or `This
  // unit was not in plan a1.`
  units: Record<string, string>;
}

/** The changes of the plan `after` against the plan `before`, in words. */
export function planChangeText(before: DeliveryV3Plan, after: DeliveryV3Plan): PlanChangeText {
  const changes = planChanges(before, after);
  const old = new Map(before.units.map((unit) => [unit.id, unit]));
  const summary: string[] = [];
  const waits: string[] = [];
  const units: Record<string, string> = {};
  for (const unit of after.units) {
    const entry = changes.units[unit.id];
    if (entry === undefined) continue;
    const was = old.get(unit.id);
    if (entry === "added" || was === undefined) {
      summary.push(`${unit.id} is new`);
      units[unit.id] =
        before.hash === null
          ? "This unit was not in the plan before."
          : `This unit was not in plan ${before.hash}.`;
      continue;
    }
    if (!unitMarked(changes, unit.id)) {
      // Only what the unit waits for changed. With more units and none
      // fewer, the units that it did not need before. With fewer and none
      // more, the units that stay. With both, each unit that it needs now.
      const more = unit.depends_on.filter((id) => !was.depends_on.includes(id));
      const fewer = was.depends_on.some((id) => !unit.depends_on.includes(id));
      waits.push(
        unit.depends_on.length === 0
          ? `${unit.id} now waits for no unit`
          : !fewer
            ? `${unit.id} now needs ${listText(more)}`
            : more.length === 0
              ? `${unit.id} now waits for ${listText(unit.depends_on)} only`
              : `${unit.id} now waits for ${listText(unit.depends_on)}`,
      );
      continue;
    }
    summary.push(`${unit.id} changed`);
    units[unit.id] = entry.flatMap((field) => fieldText(field, before, was, unit)).join(" ");
  }
  summary.push(...waits);
  for (const unit of changes.removed) summary.push(`${unit} left the plan`);
  return { summary, units };
}

/**
 * What a plan that changed means for the operator: after a refusal of the
 * kernel (`refused`), that the delivery did not start; and what the plan of
 * now changes, when the bench saw the plan before (`text`).
 */
export function planChangeNote(
  after: DeliveryV3Plan,
  text: PlanChangeText | null,
  refused: boolean,
): string {
  const parts: string[] = refused ? ["The delivery did not start."] : [];
  if (text !== null) {
    const name = after.hash === null ? "The plan of now" : `Plan ${after.hash}`;
    const count = text.summary.length;
    parts.push(
      count === 0
        ? `${name} changes its roles, its limit or its estimates.`
        : `${name} has ${count} ${count === 1 ? "change" : "changes"}: ${clauseListText(text.summary)}.`,
    );
  }
  return parts.join(" ");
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
 * The fields of a unit that the operator set on the bench. A field that the
 * operator did not set follows the plan of now, so a later change of the role
 * moves it too.
 */
export type UnitEdit = Partial<UnitParams>;

type Override = { unit: string; model: string; effort: string };

/**
 * The override of one unit: null when the edit leaves the unit at the value of
 * the plan, or "incomplete" when the plan names no model or no effort for the
 * unit and the operator set only the other field, since an override sets both.
 */
export function unitOverride(
  plan: DeliveryV3Plan,
  unit: Pick<DeliveryV3PlanUnit, "id" | "role" | "model" | "effort">,
  edit: UnitEdit | undefined,
): Override | "incomplete" | null {
  if (edit === undefined) return null;
  const planned = plannedParams(plan, unit);
  const model = edit.model ?? planned.model;
  const effort = edit.effort ?? planned.effort;
  if (model === planned.model && effort === planned.effort) return null;
  if (model === null || effort === null) return "incomplete";
  return { unit: unit.id, model, effort };
}

/**
 * The `overrides` of a confirmation: each unit whose model or effort the
 * operator set to another value than the plan's, in the order of the plan.
 * The value of the plan is the one of `plannedParams`, and a field that the
 * operator did not set takes it. A unit set back to the value of the plan is
 * no override, and an incomplete one (see `incompleteOverrides`) is left out.
 */
export function planOverrides(
  plan: DeliveryV3Plan,
  edits: Readonly<Record<string, UnitEdit>>,
): Override[] {
  const overrides: Override[] = [];
  for (const unit of plan.units) {
    const override = unitOverride(plan, unit, edits[unit.id]);
    if (override !== null && override !== "incomplete") overrides.push(override);
  }
  return overrides;
}

/**
 * The changes of the operator, as the confirmation lists them: `WU-003 opus
 * to sonnet`, one entry for each field that the operator set to another value
 * than the plan's, in the order of the plan. `none` with no change.
 */
export function planOverridesText(
  plan: DeliveryV3Plan,
  edits: Readonly<Record<string, UnitEdit>>,
): string {
  const entries: string[] = [];
  for (const unit of plan.units) {
    const edit = edits[unit.id];
    if (edit === undefined) continue;
    const planned = plannedParams(plan, unit);
    for (const field of ["model", "effort"] as const) {
      const value = edit[field];
      if (value === undefined || value === planned[field]) continue;
      entries.push(
        planned[field] === null
          ? `${unit.id} ${field} ${value}`
          : `${unit.id} ${planned[field]} to ${value}`,
      );
    }
  }
  return entries.length === 0 ? "none" : entries.join(", ");
}

/**
 * The units whose override is incomplete: the plan names no model or no
 * effort for the unit, and the operator set only the other field. The bench
 * sends no confirmation while one is.
 */
export function incompleteOverrides(
  plan: DeliveryV3Plan,
  edits: Readonly<Record<string, UnitEdit>>,
): string[] {
  return plan.units
    .filter((unit) => unitOverride(plan, unit, edits[unit.id]) === "incomplete")
    .map((unit) => unit.id);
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
  // The permission mode of the agents, for a record that takes it with the plan
  // (see permissionModeChoices).
  permission_mode?: DeliveryV3PermissionMode;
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
  // Only a refusal of a control of the bench: the controls of the session
  // have their own numbers, which the bench cannot compare.
  const refused = record.controls.refused
    .filter((entry) => entry.source === "bench" && entry.kind === "plan.confirm")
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
