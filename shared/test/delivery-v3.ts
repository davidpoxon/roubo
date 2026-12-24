// Parts of a record and of a control of delivery contract 3. The whole record is
// `deliveryV3Record()` of `delivery.ts`.
import type {
  DeliveryV3Control,
  DeliveryV3Decision,
  DeliveryV3Layer,
  DeliveryV3Record,
} from "../delivery-v3/contract.js";
import { deliveryV3Record } from "./delivery.js";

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

/** The running record with these stacks in place of its own. */
export function v3RecordWithStacks(
  stacks: Array<{ id: string; layers: DeliveryV3Layer[] }>,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  return {
    ...deliveryV3Record(),
    stacks: stacks.map((stack) => ({ repo: "roubo", status: "open" as const, ...stack })),
    ...patch,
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
  handledSeq: number,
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
