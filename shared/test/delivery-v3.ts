// Parts of a record and of a control of delivery contract 3. The whole record is
// `deliveryV3Record()` of `delivery.ts`.
import fs from "node:fs";
import path from "node:path";
import type {
  DeliveryV3Adjustment,
  DeliveryV3Control,
  DeliveryV3Decision,
  DeliveryV3Layer,
  DeliveryV3Record,
} from "../delivery-v3/contract.js";
import {
  parseScreenFixture,
  screenFixtureView,
  type ScreenFixture,
} from "../delivery-v3/screen-fixture.js";
import type { DeliveryV3View } from "../delivery-v3/view.js";
import { deliveryV3Record } from "./delivery.js";
import { at } from "./items.js";

/** The folder of the screen fixtures. */
export const SCREENS = path.join(import.meta.dirname, "../delivery-v3/fixtures/screens");

/** The screen fixture `name`. */
export function screenFixture(name: string): ScreenFixture {
  const parsed = parseScreenFixture(
    JSON.parse(fs.readFileSync(path.join(SCREENS, `${name}.json`), "utf8")),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.fixture;
}

/** The view of the screen fixture `name`, which is a screen of contract 3. */
export function screenView(name: string): DeliveryV3View {
  const view = screenFixtureView(screenFixture(name));
  if (view.contract !== "v3") throw new Error(`the screen ${name} has no view of contract 3`);
  return view;
}

/** A layer with no pull request, no wait and no obligation. */
export function v3Layer(
  unit: string,
  state: DeliveryV3Layer["state"],
  extra: Partial<DeliveryV3Layer> = {},
): DeliveryV3Layer {
  return {
    unit,
    base: null,
    state,
    pr: null,
    head: null,
    checks: "none",
    wait: null,
    forge: null,
    owed: null,
    ...extra,
  };
}

/** A layer whose pull request passed its checks. The number is 400 and the number of the unit. */
export function v3LayerWithPr(
  unit: string,
  state: DeliveryV3Layer["state"],
  base: string | null = null,
): DeliveryV3Layer {
  const number = 400 + Number(unit.slice(3));
  const pr = { number, url: `https://github.com/demo/demo/pull/${number}` };
  return v3Layer(unit, state, { base, pr, checks: "passed" });
}

/** The running record with these stacks in place of its own. */
export function v3RecordWithStacks(
  stacks: Array<{ id: string; layers: DeliveryV3Layer[] }>,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  return deliveryV3Record({
    stacks: stacks.map((stack) => ({ repo: "roubo", status: "open" as const, ...stack })),
    ...patch,
  });
}

/** One unit of `v3RecordOfUnits`. A unit with no stack is a gate. */
export interface V3UnitSpec {
  id: string;
  stack: string | null;
  needs?: string[];
  /** Planned by default. */
  state?: DeliveryV3Layer["state"];
  layer?: Partial<DeliveryV3Layer>;
}

/** The running record with a plan, stacks and units of `specs`, and with no decision and no gate result. */
export function v3RecordOfUnits(specs: V3UnitSpec[]): DeliveryV3Record {
  const { plan } = deliveryV3Record();
  const layered = specs.map((spec) => ({ state: "planned" as const, ...spec }));
  const stacks = new Map<string, DeliveryV3Layer[]>();
  for (const { id, stack, state, layer } of layered) {
    if (stack === null) continue;
    stacks.set(stack, [...(stacks.get(stack) ?? []), v3Layer(id, state, layer)]);
  }
  const open = layered.filter(
    ({ stack, state }) => stack !== null && state !== "planned" && state !== "merged",
  );
  return v3RecordWithStacks(
    [...stacks].map(([id, layers]) => ({ id, layers })),
    {
      plan: {
        ...plan,
        units: layered.map(({ id, stack, needs = [] }) => ({
          id,
          title: `Title of ${id}`,
          kind: stack === null ? ("gate" as const) : ("code" as const),
          repo: "roubo",
          stack,
          depends_on: needs,
          role: "coder",
          model: "model-a",
          effort: "medium",
          est_cost_usd: 1,
          est_minutes: 10,
        })),
      },
      open: {
        count: open.length,
        cap: 0,
        units: open.map(({ id }) => id),
        ready_units: open.filter(({ state }) => state === "ready").map(({ id }) => id),
      },
      units: layered.map(({ id, state, layer }) => ({
        id,
        status: state === "merged" || state === "planned" ? state : ("done" as const),
        attempt: 1,
        rounds: 0,
        head: null,
        pr: layer?.pr ?? null,
        checks: layer?.checks ?? "none",
        wait: null,
        cost_usd: 0,
        phase_times: { agent: 0, checks: 0, operator_merge: 0, kernel: 0, other_wait: 0 },
      })),
      decisions: [],
      gates: [],
    },
  );
}

/**
 * The record of DCB-TC-014 at 10:00: a stopped host, a changed ledger, two
 * layers that can merge and two open decisions, of which the later one is the
 * first in the record.
 */
export function urgentV3Record(): DeliveryV3Record {
  const record = deliveryV3Record();
  const decision = at(record.decisions, 0);
  const layer = at(at(record.stacks, 0).layers, 0);
  const pr = { number: 420, url: "https://github.com/demo/demo/pull/420" };
  return {
    ...record,
    updated_at: "2026-12-15T10:00:00.000Z",
    host: { ...record.host, run_seen_at: "2026-12-15T09:55:00.000Z" },
    ledger: {
      pending: {
        digest: "sha-ledger-2",
        since: "2026-12-15T09:58:00.000Z",
        error: null,
        changes: [
          { path: "units.WU-004.title", before: "Show the strip", after: "Show the strip first" },
        ],
      },
      repairs: 0,
    },
    stacks: [
      ...record.stacks,
      { id: "s3", repo: "roubo", status: "open", layers: [{ ...layer, unit: "WU-006", pr }] },
    ],
    decisions: [
      {
        ...decision,
        id: "D-2",
        unit: "WU-004",
        question: "Which name does the strip use?",
        raised_at: "2026-12-15T09:50:00.000Z",
      },
      decision,
      { ...decision, id: "D-0", status: "answered", raised_at: "2026-12-15T09:00:00.000Z" },
    ],
  };
}

/** The open choice `D-7` of the unit WU-005, with three options. */
export function v3Decision(patch: Partial<DeliveryV3Decision> = {}): DeliveryV3Decision {
  return {
    id: "D-7",
    kind: "choice",
    unit: "WU-005",
    case: null,
    question: "Which name does the record use for its unit?",
    options: ["unit", "unit_id", "subject"],
    default: "unit",
    evidence: "The other records name it unit.",
    significant: true,
    status: "raised",
    answer: null,
    rationale: "One name in each record.",
    affected_units: ["WU-005", "WU-006"],
    by: null,
    note: null,
    raised_at: "2026-12-15T09:36:00Z",
    resolved_at: null,
    ...patch,
  };
}

/** A hash of a plan in the form of the kernel: `sha256:` and 64 times the hex digit. */
export function planHash(digit: string): string {
  return `sha256:${digit.repeat(64)}`;
}

/** The plan `ADJ-002` that a change of the spec proposes, with the hash of 64 times `b`. */
export function v3Proposal(patch: Partial<DeliveryV3Adjustment> = {}): DeliveryV3Adjustment {
  return {
    id: "ADJ-002",
    kind: "plan",
    source: "spec",
    author: null,
    unit: null,
    gate: null,
    case: null,
    ref: null,
    title: `The spec adds WU-009. Its hash is ${planHash("b")}.`,
    text: null,
    severity: null,
    anchor: null,
    effect: "proposed",
    decision: null,
    reason: null,
    at: "2026-12-15T09:38:00Z",
    ...patch,
  };
}

/** The running record of contract 3.1.0 with these adjustments. */
export function v3RecordOfProposals(
  adjustments: DeliveryV3Adjustment[] = [v3Proposal()],
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  const base = deliveryV3Record();
  return {
    ...base,
    contract: "3.1.0",
    plan: { ...base.plan, hash: planHash("a"), confirmed: true },
    adjustments,
    ...patch,
  };
}

/** A control that the bench sent for the whole delivery. */
export function v3Control(
  seq: number,
  kind: DeliveryV3Control["kind"],
  data: Record<string, unknown> = {},
): DeliveryV3Control {
  return {
    contract: "3.0.0",
    control_seq: seq,
    at: "2026-12-15T09:40:00Z",
    author: "Ada",
    kind,
    target: null,
    data,
  } as DeliveryV3Control;
}

/** The controls that the kernel handled up to `handledSeq`, and those that it refused. */
export function v3ControlsOf(
  handledSeq = 0,
  refused: DeliveryV3Record["controls"]["refused"] = [],
): Pick<DeliveryV3Record, "controls"> {
  return { controls: { handled_seq: handledSeq, refused } };
}

/** The record of the screen `ready-cap` after the merge of WU-002: 4 of 5 layers are open. */
export function afterMergeOfWu002(record: DeliveryV3Record): DeliveryV3Record {
  return {
    ...record,
    stacks: record.stacks.map((stack) => ({
      ...stack,
      layers: stack.layers.map((entry) =>
        entry.unit === "WU-002" ? { ...entry, state: "merged" as const, wait: null } : entry,
      ),
    })),
    units: record.units.map((unit) =>
      unit.id === "WU-002" ? { ...unit, status: "merged" as const } : unit,
    ),
    open: {
      count: 4,
      cap: 5,
      units: ["WU-003", "WU-004", "WU-005", "WU-006"],
      ready_units: ["WU-004"],
    },
  };
}

/**
 * An adjustment of contract 3.1.0 with each fact that can be null at null: a
 * finding of an agent that is a notice. `over` replaces fields.
 */
export function deliveryAdjustment(over: Partial<DeliveryV3Adjustment> = {}): DeliveryV3Adjustment {
  return {
    id: "adj-1",
    kind: "finding",
    source: "agent",
    author: null,
    unit: null,
    gate: null,
    case: null,
    ref: null,
    title: null,
    text: null,
    severity: null,
    anchor: null,
    effect: "notice",
    decision: null,
    reason: null,
    at: "2026-12-15T09:40:00Z",
    ...over,
  };
}
