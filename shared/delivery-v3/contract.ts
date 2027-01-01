// Observation contract 3: the zod types of the record, the events and the
// controls of a delivery on the new delivery core (DCB-FR-001, DCB-NFR-012).
// Roubo reads its versions 3.0.0, 3.1.0 (DCB-WU-035), 3.2.0 (DCP-WU-002),
// 3.3.0 (#2196) and 3.4.0 (#2326), and writes a control in each one but 3.2.0,
// which adds nothing to a control.
//
// The delivery core writes this contract. `selectDeliveryReader` in
// ../delivery-bench.ts reads the major version of a document.
//
// The JSON Schemas in ./schemas are byte-identical copies of contract 3.4.0 as
// the delivery core publishes it, and those in ./schemas/3.3.0, ./schemas/3.2.0,
// ./schemas/3.1.0 and ./schemas/3.0.0 of the older contracts. The contract test gives each
// fixture in ./fixtures to the zod types here, and `npm run lint:schema-agreement`
// gives the same fixtures to the copied schemas. The name of a fixture says the
// verdict that both must give.
//
// Reader posture. A record or an event of a later minor of major 3 reads: the
// `contract` field takes any 3.x.y, and an object drops a key it does not know.
// The closed lists of the contract stay closed, with two exceptions: a wait
// reason, and the kind, the source and the effect of an adjustment, are open
// names, so the view can show an unknown one by its name.
//
// Contract 3.1.0 adds the `adjustments` of the record and the `withdrawn_at` of
// a directive, and requires both. A document of contract 3.0.0 has neither: the
// reader gives it an empty `adjustments` and a `withdrawn_at` of null, so the
// code behind the reader sees one shape.
//
// Contract 3.2.0 adds keys and changes none: the low and the high value of each
// estimate of the plan, what the estimates leave out, the forecasts, the size and
// the source of the model of a planned unit, the measured wait for the operator,
// the changed paths of a unit, and the class and the images of a decision. The
// type has each one as optional, so a record of 3.1.0 reads with none of them. A
// record of 3.2.0 or later without one that the contract requires does not read.
// An estimate that is not known has a low and a high value of null. The key of
// 3.1.0 beside them is a number all the same, so it is no value to show alone.
//
// Contract 3.3.0 adds what the operator reads beside a question: the title, the
// context, the recommended option with its reason and the consequence of each
// option. It also adds the source of the parallel limit, who a decision waits
// for, and the pause of an agent. It requires none of these keys, so a record
// without them reads. The control `plan.confirm` can also name
// the permission mode of the agents, which a kernel of an older contract refuses.
//
// Contract 3.4.0 adds the mark of a finding that a person must act on, with the
// action that the agent recommends and the reason, and requires it nowhere. It
// also adds the control `finding.leave`, which a kernel of an older contract
// refuses. A finding that the operator left has the effect `left`.
//
// A control is the other way round. Roubo writes it, so its type is strict: a
// control that passes the type passes the copied control schema too.
//
// Agent-agnostic by construction: a model, an effort or a role is a value the
// kernel writes, never a key Roubo knows.

import { z } from "zod";

// ── Versions ──

/** The versions of the contract that Roubo reads, the oldest first. */
export const DELIVERY_V3_READ_CONTRACTS = ["3.0.0", "3.1.0", "3.2.0", "3.3.0", "3.4.0"] as const;
export type DeliveryV3ReadContract = (typeof DELIVERY_V3_READ_CONTRACTS)[number];
/** The newest version of the contract that Roubo reads. */
export const DELIVERY_V3_READ_CONTRACT = "3.4.0" satisfies DeliveryV3ReadContract;
/** The versions of the contract that Roubo writes a control in, the oldest first. */
export const DELIVERY_V3_CONTRACTS = ["3.0.0", "3.1.0", "3.3.0", "3.4.0"] as const;
export type DeliveryV3Contract = (typeof DELIVERY_V3_CONTRACTS)[number];
/** The newest version of the contract that Roubo writes a control in. */
export const DELIVERY_V3_CONTRACT = "3.4.0" satisfies DeliveryV3Contract;
export const DELIVERY_V3_MAJOR = 3;

export const DELIVERY_V3_RECORD_SCHEMA_ID = "https://roubo.dev/schema/delivery-record/v3.4.0.json";
export const DELIVERY_V3_EVENT_SCHEMA_ID = "https://roubo.dev/schema/delivery-event/v3.4.0.json";
export const DELIVERY_V3_CONTROL_SCHEMA_ID =
  "https://roubo.dev/schema/delivery-control/v3.4.0.json";

// The ids of Roubo's own renders of the types below (schema/delivery-v3-*).
// They describe the reader, which takes a later minor and drops an unknown
// key, so they do not reuse the ids of the contract's schemas above.
export const DELIVERY_V3_RECORD_READER_SCHEMA_ID =
  "https://roubo.dev/schema/delivery-v3-record/v3.4.0.json";
export const DELIVERY_V3_EVENT_READER_SCHEMA_ID =
  "https://roubo.dev/schema/delivery-v3-event/v3.4.0.json";
export const DELIVERY_V3_CONTROL_WRITER_SCHEMA_ID =
  "https://roubo.dev/schema/delivery-v3-control/v3.4.0.json";

/** The major version of a contract version string, or undefined. */
export function contractMajorOf(version: unknown): number | undefined {
  if (typeof version !== "string") return undefined;
  const match = /^(\d+)\.\d+\.\d+$/.exec(version);
  return match ? Number(match[1]) : undefined;
}

/** Whether a version of major 3 is of the minor 3.0, which 3.1.0 adds to. */
function isMinor30(version: unknown): boolean {
  return typeof version === "string" && /^3\.0\.\d+$/.test(version);
}

/** Whether a version of major 3 is of the minor `minor` or later. */
export function isFromMinor(version: string, minor: number): boolean {
  return Number(version.split(".")[1]) >= minor;
}

/**
 * The contract of a control for a delivery whose record is of `version`: the
 * newest one that Roubo writes and that the kernel of the record knows.
 */
export function controlContractOf(version: string): DeliveryV3Contract {
  if (isMinor30(version)) return "3.0.0";
  if (isFromMinor(version, 4)) return DELIVERY_V3_CONTRACT;
  return isFromMinor(version, 3) ? "3.3.0" : "3.1.0";
}

/** Whether the kernel of a record of `version` takes the permission mode of the agents with the plan. */
export function takesPermissionMode(version: string): boolean {
  return isFromMinor(version, 3);
}

// Any version of major 3, so a record of a later minor reads.
const ReadContractSchema = z
  .string()
  .regex(/^3\.\d+\.\d+$/, { message: `must be a version of major ${DELIVERY_V3_MAJOR}` });

// ── Scalars ──

const IdSchema = z.string().min(1);
const IdOrNullSchema = IdSchema.nullable();
const IdsSchema = z.array(IdSchema);
const TextOrNullSchema = z.string().nullable();
const CountSchema = z.number().int().min(0);
const AmountSchema = z.number().min(0);
const AmountOrNullSchema = AmountSchema.nullable();
const TimeSchema = z.iso.datetime({ offset: true });
const TimeOrNullSchema = TimeSchema.nullable();

// ── Closed lists ──

export const V3_SOURCES = ["bench", "session"] as const;
export const V3_MODES = ["attended", "auto"] as const;
export const V3_PARALLEL_SOURCES = ["plan", "option"] as const;
/** The permission modes that an agent of a delivery can have. */
export const V3_PERMISSION_MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "dontAsk",
  "manual",
] as const;
export type DeliveryV3PermissionMode = (typeof V3_PERMISSION_MODES)[number];
export const V3_PHASES = [
  "planning",
  "awaiting_confirmation",
  "running",
  "paused",
  "winding_down",
  "wound_down",
  "verifying",
  "awaiting_approval",
  "complete",
] as const;
export const V3_UNIT_KINDS = ["code", "gate", "pointer", "docs", "fix", "spec"] as const;
export const V3_UNIT_STATUSES = [
  "planned",
  "started",
  "done",
  "merged",
  "skipped",
  "retired",
] as const;
export const V3_CHECK_RESULTS = ["none", "pending", "passed", "failed"] as const;
// The wait reasons of contract 3.0.0. The reader takes any name (see WaitSchema).
export const V3_WAIT_REASONS = [
  "ledger_change",
  "paused",
  "fault",
  "operator_confirmation",
  "dependency",
  "cap",
  "slot",
  "agent",
  "conflict",
  "forge",
  "approval",
  "operator_merge",
  "operator_decision",
] as const;
export const V3_OWED_KINDS = [
  "ledger_change",
  "paused",
  "fault",
  "confirm",
  "dependency",
  "cap",
  "slot",
  "open",
  "code",
  "clean_state",
  "resolve",
  "move",
  "publish",
  "republish",
  "rework",
  "helper",
  "forge",
  "approval",
  "stacked",
  "merge",
  "decide",
] as const;
export const V3_OWED_BY = [
  "kernel",
  "coder",
  "helper",
  "verifier",
  "operator",
  "forge",
  "none",
] as const;
export const V3_DISPATCH_STATES = ["issued", "running", "returned", "failed", "stopped"] as const;
export const V3_AGENT_KINDS = ["running", "returned", "lost"] as const;
export const V3_PAUSE_KINDS = ["limit", "login", "outage"] as const;
export const V3_WAITERS = ["operator", "judge"] as const;
export const V3_MERGE_STATES = [
  "clean",
  "blocked",
  "behind",
  "dirty",
  "unstable",
  "has_hooks",
  "unknown",
] as const;
export const V3_CONTEXT_SOURCES = ["check_run", "status"] as const;
export const V3_LAYER_STATES = [
  "planned",
  "open",
  "published",
  "ready",
  "merged",
  "conflict",
] as const;
export const V3_GATE_STATUSES = [
  "pending",
  "running",
  "passed",
  "provisional",
  "failed",
  "stale",
] as const;
export const V3_STACK_STATUSES = ["open", "conflict", "faulted", "merged"] as const;
export const V3_DECISION_KINDS = ["choice", "fix_rounds", "fault", "gate_case"] as const;
export const V3_DECISION_STATUSES = [
  "raised",
  "answered",
  "taken",
  "overturned",
  "withdrawn",
] as const;
export const V3_AUTHORS = ["operator", "agent", "judge"] as const;
export const V3_SPEAKERS = ["operator", "agent"] as const;
export const V3_STAFFED_BY = ["table", "operator"] as const;

export type DeliveryV3Phase = (typeof V3_PHASES)[number];
export type DeliveryV3Mode = (typeof V3_MODES)[number];
export type DeliveryV3LayerState = (typeof V3_LAYER_STATES)[number];
export type DeliveryV3UnitStatus = (typeof V3_UNIT_STATUSES)[number];

// ── The entries of the record ──
//
// Each entry is also the data of an event (see DeliveryV3EventSchema).

const PrSchema = z.object({ number: z.number().int().min(1), url: z.url() });
const PrOrNullSchema = PrSchema.nullable();

const WaitSchema = z.object({
  // An open name: a wait reason of a later minor shows by its name.
  reason: IdSchema,
  since: TimeSchema,
  on: IdsSchema,
});
const WaitOrNullSchema = WaitSchema.nullable();

export const V3YieldSchema = z.object({ id: IdSchema, issued_at: TimeSchema, items: CountSchema });

// The low, the middle and the high value of an estimate of contract 3.2.0.
const RangeSchema = z.object({
  low: AmountOrNullSchema,
  mid: AmountOrNullSchema,
  high: AmountOrNullSchema,
});
// A key that contract 3.2.0 adds: absent before it, and null when the kernel
// has no value for it. PLAN_KEYS_3_2 and PLAN_UNIT_KEYS_3_2 name the ones that a
// record of 3.2.0 must have.
const AddedAmountSchema = AmountOrNullSchema.optional();
const AddedRangeSchema = RangeSchema.nullable().optional();

const PlanUnitSchema = z.object({
  id: IdSchema,
  title: z.string(),
  kind: z.enum(V3_UNIT_KINDS),
  repo: IdSchema,
  stack: IdOrNullSchema,
  depends_on: IdsSchema,
  role: IdOrNullSchema,
  model: IdOrNullSchema,
  effort: IdOrNullSchema,
  // The class of the size, an open name such as `medium`, and where the model and
  // the effort come from.
  size: IdOrNullSchema.optional(),
  staffed_by: z.enum(V3_STAFFED_BY).nullable().optional(),
  est_cost_usd: AmountSchema,
  est_cost_usd_low: AddedAmountSchema,
  est_cost_usd_high: AddedAmountSchema,
  est_minutes: AmountSchema,
  est_minutes_low: AddedAmountSchema,
  est_minutes_high: AddedAmountSchema,
});

const ForgeSchema = z.object({
  merge_state: z.enum(V3_MERGE_STATES),
  draft: z.boolean().nullable(),
  required: z.array(
    z.object({
      name: IdSchema,
      source: z.enum(V3_CONTEXT_SOURCES),
      result: z.enum(V3_CHECK_RESULTS),
    }),
  ),
});

export const V3OwedSchema = z.object({
  kind: z.enum(V3_OWED_KINDS),
  by: z.enum(V3_OWED_BY),
  round: CountSchema,
  limit: z.number().int().min(1),
});

export const V3LayerSchema = z.object({
  unit: IdSchema,
  base: IdOrNullSchema,
  state: z.enum(V3_LAYER_STATES),
  pr: PrOrNullSchema,
  head: IdOrNullSchema,
  checks: z.enum(V3_CHECK_RESULTS),
  wait: WaitOrNullSchema,
  forge: ForgeSchema.nullable(),
  owed: V3OwedSchema.nullable(),
});

// The pause of an agent whose session ended at a usage limit, with an expired
// login or in an outage (contract 3.3.0). The kernel tries again at `until`.
const PauseSchema = z.object({
  kind: z.enum(V3_PAUSE_KINDS),
  text: z.string(),
  since: TimeSchema,
  until: TimeSchema,
});

const AgentSchema = z.object({
  dispatch: IdSchema,
  unit: IdOrNullSchema,
  role: IdOrNullSchema,
  kind: z.enum(V3_AGENT_KINDS),
  since: TimeOrNullSchema,
  resumed: z.boolean(),
  paused: PauseSchema.nullable().optional(),
});

// The settings that the operator changes in a running delivery with a
// `settings.set` (DCB-WU-031), and the least value of each. An open cap of 0
// is no cap.
export const V3_SETTABLE_SETTINGS = ["open_cap", "round_limit"] as const;
export type DeliveryV3SettableSetting = (typeof V3_SETTABLE_SETTINGS)[number];
export const V3_SETTING_MIN: Readonly<Record<DeliveryV3SettableSetting, number>> = {
  open_cap: 0,
  round_limit: 1,
};

export const V3SettingsSchema = z.object({
  open_cap: z.number().int().min(V3_SETTING_MIN.open_cap),
  round_limit: z.number().int().min(V3_SETTING_MIN.round_limit),
  branch_prefix: IdSchema,
  tracker: IdSchema,
  tracker_key_field: z.string(),
  allow_api_key: z.boolean(),
});

export const V3OpenSchema = z.object({
  count: CountSchema,
  cap: CountSchema,
  units: IdsSchema,
  ready_units: IdsSchema,
  // Whether the kernel asks the operator to merge a ready layer at the open
  // cap. Contract 3.0.0 has no such key: a later minor adds it, and the
  // reader takes an `open` with it or without it. Without it, the bench
  // derives the prompt from the count and the cap (see selectors/open-cap).
  prompt: z.boolean().optional(),
});

export const V3LedgerSchema = z.object({
  pending: z
    .object({
      digest: IdSchema,
      since: TimeSchema,
      error: TextOrNullSchema,
      changes: z.array(z.object({ path: IdSchema, before: z.unknown(), after: z.unknown() })),
    })
    .nullable(),
  repairs: CountSchema,
});

export const V3StackSchema = z.object({
  id: IdSchema,
  repo: IdSchema,
  status: z.enum(V3_STACK_STATUSES),
  layers: z.array(V3LayerSchema),
});

export const V3UnitSchema = z.object({
  id: IdSchema,
  status: z.enum(V3_UNIT_STATUSES),
  attempt: z.number().int().min(1),
  rounds: CountSchema,
  head: IdOrNullSchema,
  pr: PrOrNullSchema,
  checks: z.enum(V3_CHECK_RESULTS),
  wait: WaitOrNullSchema,
  cost_usd: AmountSchema,
  phase_times: z.object({
    agent: AmountSchema,
    checks: AmountSchema,
    operator_merge: AmountSchema,
    kernel: AmountSchema,
    other_wait: AmountSchema,
  }),
  // The paths that the layer of the unit changed (contract 3.2.0).
  changed_paths: IdsSchema.optional(),
});

export const V3GateSchema = z.object({
  unit: IdSchema,
  status: z.enum(V3_GATE_STATUSES),
  passed: CountSchema,
  failed: CountSchema,
  undecided: CountSchema,
});

export const V3DecisionSchema = z.object({
  id: IdSchema,
  kind: z.enum(V3_DECISION_KINDS),
  unit: IdOrNullSchema,
  case: IdOrNullSchema,
  question: z.string(),
  options: z.array(z.string()),
  default: TextOrNullSchema,
  evidence: TextOrNullSchema,
  significant: z.boolean(),
  // The class of the choice, an open name, and the two images of a visual case
  // or the reason for their absence (contract 3.2.0). The path of an image starts
  // at the folder of the delivery, `delivery/<delivery id>` below the spec folder.
  class: IdOrNullSchema.optional(),
  images: z
    .object({ built: IdOrNullSchema, prototype: IdOrNullSchema, reason: TextOrNullSchema })
    .nullable()
    .optional(),
  status: z.enum(V3_DECISION_STATUSES),
  answer: TextOrNullSchema,
  rationale: TextOrNullSchema,
  affected_units: IdsSchema,
  by: z.enum(V3_AUTHORS).nullable(),
  note: TextOrNullSchema,
  raised_at: TimeSchema,
  resolved_at: TimeOrNullSchema,
  // What the operator reads beside the question (contract 3.3.0). `reason` says
  // why `recommended` is the recommended option.
  title: z.string().optional(),
  context: TextOrNullSchema.optional(),
  recommended: TextOrNullSchema.optional(),
  reason: TextOrNullSchema.optional(),
  consequences: z.array(z.object({ option: z.string(), text: z.string() })).optional(),
  // Who the decision waits for, or null for one that holds nothing. In auto mode
  // the kernel or a judge answers a raised one, and both read `judge`.
  waits_for: z.enum(V3_WAITERS).nullable().optional(),
});

export const V3RefusedSchema = z.object({
  source: z.enum(V3_SOURCES),
  seq: CountSchema,
  kind: z.string(),
  reason: z.string(),
  at: TimeSchema,
});

export const V3DirectiveSchema = z.object({
  id: IdSchema,
  source: z.enum(V3_SOURCES),
  seq: CountSchema,
  text: z.string(),
  units: IdsSchema,
  at: TimeSchema,
  // When the operator withdrew the directive, or null.
  withdrawn_at: TimeOrNullSchema,
});

// A change of the delivery that did not come from the plan: a bug, a unit, a
// case, an edit of the plan or a finding, and what the kernel did with it.
export const V3AdjustmentSchema = z.object({
  id: IdSchema,
  // Open names: a kind, a source or an effect of a later minor shows by its name.
  kind: IdSchema,
  source: IdSchema,
  author: z.enum(V3_AUTHORS).nullable(),
  unit: IdOrNullSchema,
  gate: IdOrNullSchema,
  case: IdOrNullSchema,
  ref: IdOrNullSchema,
  title: TextOrNullSchema,
  text: TextOrNullSchema,
  severity: IdOrNullSchema,
  anchor: IdOrNullSchema,
  // The mark of a finding that a person must act on (contract 3.4.0).
  needs_person: z
    .object({ action: TextOrNullSchema, reason: TextOrNullSchema })
    .nullable()
    .optional(),
  effect: IdSchema,
  decision: IdOrNullSchema,
  reason: TextOrNullSchema,
  at: TimeSchema,
});

export const V3DriftSchema = z.object({
  id: IdSchema,
  kind: IdSchema,
  unit: IdOrNullSchema,
  file: IdSchema,
  summary: z.string(),
  ids: IdsSchema,
  pr_url: z.url().nullable(),
  at: TimeSchema,
});

export const V3ThreadSchema = z.object({
  id: IdSchema,
  decision: IdOrNullSchema,
  from: z.enum(V3_SPEAKERS),
  text: z.string(),
  at: TimeSchema,
});

export const V3CostSchema = z.object({
  spent_usd: AmountSchema,
  soft_budget_usd: AmountSchema,
  by_role: z.record(z.string(), z.unknown()),
});

// ── The record ──

/** The plan of a record. */
export const DeliveryV3PlanSchema = z.object({
  hash: IdOrNullSchema,
  confirmed: z.boolean(),
  parallel_limit: z.number().int().min(1),
  // Whether the plan or an option of the operator gave the limit (contract 3.3.0).
  parallel_from: z.enum(V3_PARALLEL_SOURCES).nullable().optional(),
  est_cost_usd: AmountSchema,
  est_cost_usd_low: AddedAmountSchema,
  est_cost_usd_high: AddedAmountSchema,
  est_minutes: AmountSchema,
  est_minutes_low: AddedAmountSchema,
  est_minutes_high: AddedAmountSchema,
  est_run_minutes: AmountOrNullSchema,
  est_run_minutes_low: AddedAmountSchema,
  est_run_minutes_high: AddedAmountSchema,
  // The cost of the fix units in USD and the wait for the operator in minutes,
  // from the past deliveries. The estimates above hold neither.
  fix_cost: AddedRangeSchema,
  operator_wait: AddedRangeSchema,
  // What is left of the delivery, corrected when a unit ends.
  forecast: z
    .object({
      cost_left: RangeSchema.nullable(),
      active_minutes_left: RangeSchema.nullable(),
      units_ended: CountSchema,
      at: TimeSchema,
    })
    .nullable()
    .optional(),
  // The forecast in total as it was when two thirds of the units had ended:
  // what the delivery had used then plus what was left. The complete delivery
  // shows it beside the actual values. A record of 3.2.0 can leave it out.
  forecast_two_thirds: z
    .object({
      cost: RangeSchema.nullable(),
      active_minutes: RangeSchema.nullable(),
      units_ended: CountSchema,
      at: TimeSchema,
    })
    .nullable()
    .optional(),
  // The number of past deliveries that the ranges come from.
  ledgers_used: CountSchema.optional(),
  // The models that the price file of the kernel does not name.
  unpriced_models: IdsSchema.optional(),
  roles: z.record(z.string(), z.object({ model: IdSchema, effort: IdSchema })),
  units: z.array(PlanUnitSchema),
});

// The keys that a record of contract 3.2.0 must have, and an older one cannot.
const PLAN_KEYS_3_2 = [
  "est_cost_usd_low",
  "est_cost_usd_high",
  "est_minutes_low",
  "est_minutes_high",
  "est_run_minutes_low",
  "est_run_minutes_high",
  "fix_cost",
  "operator_wait",
  "forecast",
  "ledgers_used",
  "unpriced_models",
] as const satisfies readonly (keyof z.infer<typeof DeliveryV3PlanSchema>)[];
const PLAN_UNIT_KEYS_3_2 = [
  "size",
  "staffed_by",
  "est_cost_usd_low",
  "est_cost_usd_high",
  "est_minutes_low",
  "est_minutes_high",
] as const satisfies readonly (keyof z.infer<typeof PlanUnitSchema>)[];

/** The paths of the keys that contract 3.2.0 requires and that the plan does not have. */
function missingKeysOf32(plan: z.infer<typeof DeliveryV3PlanSchema>): PropertyKey[][] {
  return [
    ...PLAN_KEYS_3_2.filter((key) => plan[key] === undefined).map((key) => ["plan", key]),
    ...plan.units.flatMap((unit, index) =>
      PLAN_UNIT_KEYS_3_2.filter((key) => unit[key] === undefined).map((key) => [
        "plan",
        "units",
        index,
        key,
      ]),
    ),
  ];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A directive of contract 3.0.0 with the `withdrawn_at` that it cannot have. */
function directiveOf30(directive: unknown): unknown {
  return isObject(directive) ? { withdrawn_at: null, ...directive } : directive;
}

/** A record of contract 3.0.0 in the shape of 3.1.0. Any other value is unchanged. */
function recordOf30(raw: unknown): unknown {
  if (!isObject(raw) || !isMinor30(raw.contract)) return raw;
  return {
    adjustments: [],
    ...raw,
    ...(Array.isArray(raw.directives) && { directives: raw.directives.map(directiveOf30) }),
  };
}

const RecordShape = z.object({
  contract: ReadContractSchema,
  delivery_id: IdSchema,
  spec_slug: IdSchema,
  // The number of the last event that the record covers.
  seq: CountSchema,
  updated_at: TimeSchema,
  mode: z.enum(V3_MODES),
  phase: z.enum(V3_PHASES),
  host: z.object({
    // The last sign of life of the host session. A beat changes it and
    // sends no event.
    run_seen_at: TimeSchema,
    yield: V3YieldSchema.nullable(),
    agents: z.array(AgentSchema),
    permission_mode: IdOrNullSchema,
    // Where the permission mode comes from, such as `option` for the option
    // of init. Contract 3.0.0 has no such key: a later minor adds it, and
    // the reader takes a record with it or without it (DCB-TC-132).
    permission_mode_source: IdOrNullSchema.optional(),
  }),
  kernel: z.object({ version: IdOrNullSchema, pinned: z.boolean() }),
  plan: DeliveryV3PlanSchema,
  settings: V3SettingsSchema,
  stacks: z.array(V3StackSchema),
  open: V3OpenSchema,
  units: z.array(V3UnitSchema),
  gates: z.array(V3GateSchema),
  decisions: z.array(V3DecisionSchema),
  controls: z.object({ handled_seq: CountSchema, refused: z.array(V3RefusedSchema) }),
  directives: z.array(V3DirectiveSchema),
  adjustments: z.array(V3AdjustmentSchema),
  drift: z.array(V3DriftSchema),
  thread: z.array(V3ThreadSchema),
  cost: V3CostSchema,
  ledger: V3LedgerSchema,
  timings: z.object({
    idle_share: z.number().min(0).max(1).nullable(),
    median_minutes_to_merged: AmountOrNullSchema,
    run_started_at: TimeOrNullSchema,
    run_ended_at: TimeOrNullSchema,
    est_remaining_run_minutes: AmountOrNullSchema,
    // The time in which the delivery waited for the operator and no agent
    // worked, for a merge, a decision or an approval. Waits at the same time
    // count one time.
    operator_wait_minutes: AddedAmountSchema,
  }),
});

const RecordOfItsMinor = RecordShape.superRefine((record, ctx) => {
  if (!isFromMinor(record.contract, 2)) return;
  for (const path of missingKeysOf32(record.plan)) {
    ctx.addIssue({ code: "custom", path, message: "is required from contract 3.2.0" });
  }
});

export const DeliveryV3RecordSchema = z.preprocess(recordOf30, RecordOfItsMinor).meta({
  $id: DELIVERY_V3_RECORD_READER_SCHEMA_ID,
  title: "The record of a delivery, contract 3.4.0, as Roubo reads it",
  description:
    "The reader of <spec>/delivery-observation.json. It takes a record of any minor of major 3 and drops a key it does not know. A record of 3.0.0 has no adjustments and no withdrawn_at of a directive: the reader adds them, empty and null. The keys that 3.2.0 adds are optional here, and the reader refuses a record of 3.2.0 or later without one that the contract requires.",
});
export type DeliveryV3Record = z.infer<typeof DeliveryV3RecordSchema>;
export type DeliveryV3Stack = z.infer<typeof V3StackSchema>;
export type DeliveryV3Layer = z.infer<typeof V3LayerSchema>;
export type DeliveryV3Unit = z.infer<typeof V3UnitSchema>;
export type DeliveryV3Decision = z.infer<typeof V3DecisionSchema>;
export type DeliveryV3Plan = DeliveryV3Record["plan"];
export type DeliveryV3PlanUnit = DeliveryV3Plan["units"][number];
export type DeliveryV3Adjustment = z.infer<typeof V3AdjustmentSchema>;
export type DeliveryV3Settings = z.infer<typeof V3SettingsSchema>;

// ── The events ──
//
// An outbox line of the kernel and the body of a POST to the bench. The record
// holds each fact; an event is kept for the timeline and the digest only.

export const V3_EVENT_KINDS = [
  "plan.proposed",
  "plan.confirmed",
  "unit.status",
  "layer.state",
  "owed.changed",
  "gate.status",
  "stack.dry_run",
  "stack.moved",
  "trunk.merged",
  "decision.raised",
  "decision.resolved",
  "directive.added",
  "cap.reached",
  "cap.cleared",
  "yield.issued",
  "agent.started",
  "agent.returned",
  "thread.reply",
  "drift.added",
  "cost.changed",
  "budget.crossed",
  "mode.changed",
  "phase.changed",
  "settings.changed",
  "ledger.changed",
  "ledger.accepted",
  "control.refused",
  "fault",
  "completed",
] as const;
export type DeliveryV3EventKind = (typeof V3_EVENT_KINDS)[number];

const EventBase = {
  contract: ReadContractSchema,
  delivery_id: IdSchema,
  seq: z.number().int().min(1),
  at: TimeSchema,
};

function eventOf<
  const K extends readonly [DeliveryV3EventKind, ...DeliveryV3EventKind[]],
  S extends z.ZodType,
  D extends z.ZodType,
>(kinds: K, subject: S, data: D) {
  return z.object({ ...EventBase, kind: z.literal(kinds), subject, data });
}

const NullSubject = z.null();

/** An event of contract 3.0.0 in the shape of 3.1.0. Any other value is unchanged. */
function eventOf30(raw: unknown): unknown {
  if (!isObject(raw) || !isMinor30(raw.contract) || raw.kind !== "directive.added") return raw;
  return { ...raw, data: directiveOf30(raw.data) };
}

const EventShape = z.discriminatedUnion("kind", [
  eventOf(["plan.proposed", "plan.confirmed"], NullSubject, z.object({ plan_hash: IdSchema })),
  eventOf(["unit.status"], IdSchema, V3UnitSchema),
  eventOf(["layer.state"], IdSchema, z.object({ stack: IdSchema, layer: V3LayerSchema })),
  eventOf(["owed.changed"], IdSchema, z.object({ owed: V3OwedSchema.nullable() })),
  eventOf(["gate.status"], IdSchema, V3GateSchema),
  eventOf(
    ["stack.dry_run"],
    IdSchema,
    z.object({
      trunk: IdOrNullSchema,
      result: z.enum(["clean", "conflict"]),
      unit: IdOrNullSchema,
    }),
  ),
  eventOf(["stack.moved"], IdSchema, z.object({ unit: IdSchema, head: IdSchema })),
  eventOf(
    ["trunk.merged"],
    NullSubject,
    z.object({ repo: IdSchema, head: IdOrNullSchema, unit: IdOrNullSchema }),
  ),
  eventOf(["decision.raised", "decision.resolved"], IdSchema, V3DecisionSchema),
  eventOf(["directive.added"], IdSchema, V3DirectiveSchema),
  eventOf(["cap.reached", "cap.cleared"], NullSubject, V3OpenSchema),
  eventOf(["yield.issued"], IdSchema, V3YieldSchema),
  eventOf(
    ["agent.started", "agent.returned"],
    IdSchema,
    z.object({ unit: IdOrNullSchema, role: IdOrNullSchema, state: z.enum(V3_DISPATCH_STATES) }),
  ),
  eventOf(["thread.reply"], IdSchema, V3ThreadSchema),
  eventOf(["drift.added"], IdSchema, V3DriftSchema),
  eventOf(["cost.changed", "budget.crossed"], NullSubject, V3CostSchema),
  eventOf(["mode.changed"], NullSubject, z.object({ mode: z.enum(V3_MODES) })),
  eventOf(["phase.changed"], NullSubject, z.object({ phase: z.enum(V3_PHASES) })),
  eventOf(["settings.changed"], NullSubject, V3SettingsSchema),
  eventOf(["ledger.changed", "ledger.accepted"], NullSubject, V3LedgerSchema),
  eventOf(["control.refused"], NullSubject, V3RefusedSchema),
  eventOf(["fault"], IdOrNullSchema, z.object({ reason: z.string().min(1) })),
  eventOf(["completed"], NullSubject, z.object({})),
]);

export const DeliveryV3EventSchema = z.preprocess(eventOf30, EventShape).meta({
  $id: DELIVERY_V3_EVENT_READER_SCHEMA_ID,
  title: "An event of a delivery, contract 3.4.0, as Roubo reads it",
  description:
    "An outbox line of the kernel and the body of a POST to the bench. The record holds each fact. A directive of an event of 3.0.0 has no withdrawn_at: the reader adds it as null.",
});
export type DeliveryV3Event = z.infer<typeof DeliveryV3EventSchema>;

// ── The controls ──
//
// The bench and the session send the same data. Each object is strict, so a
// control that passes the type passes the copied control schema.

/** The kinds of control of contract 3.0.0. */
export const V3_CONTROL_KINDS_3_0 = [
  "plan.confirm",
  "plan.edit",
  "decision.answer",
  "decision.overturn",
  "review.accept",
  "thread.message",
  "steering.note",
  "mode.switch",
  "ledger.accept",
  "settings.set",
  "pause",
  "resume",
  "wind_down",
  "approval",
] as const;
/** The kinds of control that contract 3.1.0 adds. */
export const V3_CONTROL_KINDS_3_1 = ["fix.add", "finding.promote", "steering.withdraw"] as const;
/** The kinds of control that contract 3.4.0 adds. */
export const V3_CONTROL_KINDS_3_4 = ["finding.leave"] as const;
export const V3_CONTROL_KINDS = [
  ...V3_CONTROL_KINDS_3_0,
  ...V3_CONTROL_KINDS_3_1,
  ...V3_CONTROL_KINDS_3_4,
] as const;
export type DeliveryV3ControlKind = (typeof V3_CONTROL_KINDS)[number];

export const DELIVERY_V3_TEXT_MAX = 4000;
const ControlTextSchema = z.string().max(DELIVERY_V3_TEXT_MAX);
const FilledTextSchema = z.string().min(1).max(DELIVERY_V3_TEXT_MAX);
const OptionDataSchema = z.strictObject({ option: IdSchema, reason: ControlTextSchema.optional() });
const UnitParamsSchema = z.strictObject({ unit: IdSchema, model: IdSchema, effort: IdSchema });
const RoleParamsSchema = z.strictObject({ role: IdSchema, model: IdSchema, effort: IdSchema });

// A kind of 3.0.0 goes to a delivery of each contract. A kind that 3.1.0 adds
// goes to one of 3.1.0 or later: a kernel of 3.0.0 does not know it. The same
// holds for a kind that 3.4.0 adds.
const EachContractSchema = z.enum(DELIVERY_V3_CONTRACTS);
const Since31Schema = z.enum(["3.1.0", "3.3.0", "3.4.0"]);
const Since34Schema = z.enum(["3.4.0"]);

const ControlBase = {
  control_seq: z.number().int().min(1),
  at: TimeSchema,
  author: z.string(),
};

function controlOf<
  const K extends readonly [DeliveryV3ControlKind, ...DeliveryV3ControlKind[]],
  T extends z.ZodType,
  D extends z.ZodType,
>(
  kinds: K,
  target: T,
  data: D,
  contract:
    typeof EachContractSchema | typeof Since31Schema | typeof Since34Schema = EachContractSchema,
) {
  return z.strictObject({ contract, ...ControlBase, kind: z.literal(kinds), target, data });
}

export const DeliveryV3ControlSchema = z
  .discriminatedUnion("kind", [
    controlOf(
      ["plan.confirm"],
      z.null(),
      z.strictObject({
        plan_hash: IdSchema,
        overrides: z.array(UnitParamsSchema),
        soft_budget_usd: z.number().min(0),
        mode: z.enum(V3_MODES),
        // The permission mode of each agent that starts from now on. A kernel of
        // an older contract refuses the key, so a control has it from 3.3.0 only.
        permission_mode: z.enum(V3_PERMISSION_MODES).optional(),
      }),
    ),
    controlOf(["plan.edit"], z.null(), z.union([UnitParamsSchema, RoleParamsSchema])),
    controlOf(
      ["decision.answer"],
      IdSchema,
      z.union([OptionDataSchema, z.strictObject({ text: FilledTextSchema })]),
    ),
    controlOf(
      ["decision.overturn"],
      IdSchema,
      z.union([
        OptionDataSchema,
        z.strictObject({ text: FilledTextSchema, reason: ControlTextSchema.optional() }),
      ]),
    ),
    controlOf(
      ["review.accept"],
      IdSchema,
      z.strictObject({ summary: ControlTextSchema.optional() }),
    ),
    controlOf(["thread.message"], IdOrNullSchema, z.strictObject({ text: FilledTextSchema })),
    controlOf(
      ["steering.note"],
      z.null(),
      z.strictObject({ note: FilledTextSchema, units: IdsSchema }),
    ),
    controlOf(["mode.switch"], z.null(), z.strictObject({ mode: z.enum(V3_MODES) })),
    controlOf(["ledger.accept"], z.null(), z.strictObject({ digest: IdSchema })),
    controlOf(
      ["settings.set"],
      z.null(),
      z
        .strictObject({
          open_cap: z.number().int().min(V3_SETTING_MIN.open_cap).optional(),
          round_limit: z.number().int().min(V3_SETTING_MIN.round_limit).optional(),
        })
        .refine((data) => Object.keys(data).length > 0, {
          message: "names at least one setting",
        }),
    ),
    controlOf(
      ["pause", "resume", "wind_down", "approval"],
      z.null(),
      z.strictObject({ reason: ControlTextSchema.optional() }),
    ),
    controlOf(
      ["fix.add"],
      z.null(),
      z.strictObject({
        gate: IdSchema,
        ref: IdSchema,
        title: FilledTextSchema,
        text: ControlTextSchema,
      }),
      Since31Schema,
    ),
    controlOf(
      ["finding.promote"],
      z.null(),
      z.strictObject({ adjustment: IdSchema }),
      Since31Schema,
    ),
    controlOf(
      ["steering.withdraw"],
      z.null(),
      z.strictObject({ directive: IdSchema }),
      Since31Schema,
    ),
    controlOf(
      ["finding.leave"],
      z.null(),
      z.strictObject({ adjustment: IdSchema, reason: ControlTextSchema.optional() }),
      Since34Schema,
    ),
  ])
  .refine(
    (control) =>
      control.kind !== "plan.confirm" ||
      control.data.permission_mode === undefined ||
      takesPermissionMode(control.contract),
    { path: ["data", "permission_mode"], message: "is a key of contract 3.3.0 or later" },
  )
  .meta({
    $id: DELIVERY_V3_CONTROL_WRITER_SCHEMA_ID,
    title: "A control of the operator, contract 3.4.0",
    description:
      "A control that Roubo writes for the kernel. target holds the id of a decision for decision.answer, decision.overturn and review.accept, the id of a decision or null for thread.message, and null for each other kind. fix.add, finding.promote and steering.withdraw have the contract 3.1.0 or later, and finding.leave has the contract 3.4.0. The permission_mode of plan.confirm has the contract 3.3.0 or later.",
  });
export type DeliveryV3Control = z.infer<typeof DeliveryV3ControlSchema>;

// ── The control read response ──
//
// The answer to the kernel's read of the controls above its cursor. Each
// control is checked on its own against DeliveryV3ControlSchema, so the list
// holds plain objects here.

export const DELIVERY_V3_CONTROL_READ_RESPONSE_SCHEMA_ID =
  "https://roubo.dev/schema/delivery-control-read-response/v3.4.0.json";

export const DeliveryV3ControlReadResponseSchema = z
  .strictObject({
    controls: z.array(z.record(z.string(), z.unknown())),
    latestSeq: CountSchema,
  })
  .meta({
    $id: DELIVERY_V3_CONTROL_READ_RESPONSE_SCHEMA_ID,
    title: "The response of a control read, contract 3.4.0",
  });
export type DeliveryV3ControlReadResponse = z.infer<typeof DeliveryV3ControlReadResponseSchema>;

// ── Validators ──

export type V3Validation<T> = { ok: true; data: T } | { ok: false; errors: string[] };

// One `path: message` line per zod issue.
function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.map(String).join(".");
    return where === "" ? issue.message : `${where}: ${issue.message}`;
  });
}

function validate<T>(schema: z.ZodType<T>, raw: unknown): V3Validation<T> {
  const parsed = schema.safeParse(raw);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: issuesOf(parsed.error) };
}

/** Reads a record of major 3. A key the type does not know is dropped. */
export function parseDeliveryV3Record(raw: unknown): V3Validation<DeliveryV3Record> {
  return validate(DeliveryV3RecordSchema, raw);
}

/** Reads an event of major 3. A key the type does not know is dropped. */
export function parseDeliveryV3Event(raw: unknown): V3Validation<DeliveryV3Event> {
  return validate(DeliveryV3EventSchema, raw);
}

/** Checks a control that Roubo writes. A key the type does not know fails. */
export function validateDeliveryV3Control(raw: unknown): V3Validation<DeliveryV3Control> {
  return validate(DeliveryV3ControlSchema, raw);
}
