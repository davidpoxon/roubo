// Delivery record fixtures for the Delivery tab suites (SB-FR-010). Each is a
// conformant record at the contract version the shared module names.
import {
  DELIVERY_RECORD_SCHEMA_ID,
  DELIVERY_RECORD_SCHEMA_VERSION,
  type DeliveryEvent,
  type DeliveryRecord,
} from "@roubo/shared/delivery-observation-contract";
import {
  DELIVERY_CONTROL_SCHEMA_ID,
  DELIVERY_CONTROL_SCHEMA_VERSION,
  type DeliveryControl,
  type DeliveryControlKind,
  type DeliveryControlStatus,
} from "@roubo/shared/delivery-control-contract";
import type { DeliveryOutboxControl } from "@roubo/shared";
import {
  checkDeliveryRecord,
  DELIVERY_RECORD_FILE,
  type DeliveryReadError,
} from "@roubo/shared/delivery-bench";
import type {
  DeliveryCrossCheckResponse,
  DeliveryEventsResponse,
  DeliveryUnitDiffResponse,
  DeliverySnapshotResponse,
  DeliveryTimeResponse,
} from "@roubo/shared/delivery-bench";
import type { DeliveryDigest } from "@roubo/shared/delivery-digest";
import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { deliveryEvent } from "../../../shared/test/delivery";

type Units = DeliveryRecord["units"];
type Gates = DeliveryRecord["stack"]["gates"];

function baseRecord(units: Units, stacks: Record<string, string[]>, gates: Gates): DeliveryRecord {
  return {
    $schema: DELIVERY_RECORD_SCHEMA_ID,
    schemaVersion: DELIVERY_RECORD_SCHEMA_VERSION,
    delivery_id: "demo-delivery-1",
    spec_slug: "fixture-spec",
    plan_hash: "hash",
    mode: { value: "attended", pending: null },
    review: { status: "none", unreviewed: [] },
    stack: { stacks, gates },
    units,
    decisions: [],
    steering: [],
    budget: { estimate_usd: 3.2, soft_budget_usd: 5, spent_usd: 0.42 },
    roles: { main: { tier: "balanced" } },
    health: { status: "ok", checked_at: "2026-10-16T09:30:00Z" },
    drift: [],
    seams: {},
    lifecycle: { state: "running", armed: true, started_at: "2026-10-16T09:00:00Z" },
    last_event_seq: 7,
    updated_at: "2026-10-16T09:30:00Z",
  };
}

/** The refusal of each delivery read while the workspace holds no record. */
export const NO_DELIVERY_RECORD = {
  code: "DELIVERY_RECORD_MISSING",
  error: `No delivery record yet: ${DELIVERY_RECORD_FILE} is not in the spec folder of the bench workspace`,
} satisfies DeliveryReadError;

/**
 * The refusal of each delivery read when the record file holds `document`. The
 * check that the server runs writes it.
 */
export function deliveryReadError(document: object) {
  const read = checkDeliveryRecord(JSON.parse(JSON.stringify(document)));
  if (read.ok) throw new Error("The bench can read this record");
  return { ...read.error };
}

/** Four units A, B, C and D; a stack of A, B and C; gates after B and after C. */
export function fourUnitRecord(): DeliveryRecord {
  return baseRecord(
    [
      {
        id: "A",
        title: "Base",
        status: "running",
        stack: "A",
        layer: 0,
        depends_on: [],
        cost_usd: 0.42,
      },
      { id: "B", title: "Second", status: "pending", stack: "A", layer: 1, depends_on: ["A"] },
      { id: "C", title: "Third", status: "pending", stack: "A", layer: 2, depends_on: ["B"] },
      { id: "D", title: "Own", status: "done", stack: "D", layer: 0, depends_on: [] },
    ],
    { A: ["A", "B", "C"], D: ["D"] },
    [
      { id: "gate-after-b", after: ["B"], status: "pending", cases: ["FX-TC-001"] },
      { id: "gate-after-c", after: ["C"], status: "passed", cases: ["FX-TC-002"] },
    ],
  );
}

/** The four units in auto mode. */
export function autoModeRecord(): DeliveryRecord {
  return { ...fourUnitRecord(), mode: { value: "auto", pending: null } };
}

/** The four units with A done and B running, and two pending gates with no case. */
export function secondUnitRecord(patch: Partial<DeliveryRecord> = {}): DeliveryRecord {
  const { units, stack, ...record } = fourUnitRecord();
  const status = (id: string) => (id === "A" ? "done" : id === "B" ? "running" : "pending");
  return {
    ...record,
    units: units.map((unit) => ({ ...unit, status: status(unit.id) })),
    stack: {
      ...stack,
      gates: stack.gates.map((gate) => ({ ...gate, status: "pending", cases: [] })),
    },
    ...patch,
  };
}

/** A record where A depends on C and C depends on A. */
export function cycleRecord(): DeliveryRecord {
  return baseRecord(
    [
      { id: "A", title: "Base", status: "pending", stack: "A", layer: 0, depends_on: ["C"] },
      { id: "C", title: "Third", status: "pending", stack: "A", layer: 1, depends_on: ["A"] },
    ],
    { A: ["A", "C"] },
    [],
  );
}

export const FIFTY_UNIT_STACKS = 10;
export const FIFTY_UNIT_LAYERS = 5;

/**
 * Fifty units: ten stacks of five layers, each unit on its layer below, the
 * base of every stack after the second depending on the top of the stack two
 * before it, and a gate after each stack's top.
 */
export function fiftyUnitRecord(): DeliveryRecord {
  const units: Units = [];
  const stacks: Record<string, string[]> = {};
  const gates: Gates = [];
  for (let s = 0; s < FIFTY_UNIT_STACKS; s += 1) {
    const stack = `S${s}`;
    stacks[stack] = [];
    for (let layer = 0; layer < FIFTY_UNIT_LAYERS; layer += 1) {
      const id = `${stack}-U${layer}`;
      const depends_on =
        layer > 0
          ? [`${stack}-U${layer - 1}`]
          : s >= 2
            ? [`S${s - 2}-U${FIFTY_UNIT_LAYERS - 1}`]
            : [];
      units.push({
        id,
        title: `Unit ${layer} of stack ${s}`,
        status: "pending",
        stack,
        layer,
        depends_on,
        cost_usd: 0.1 * layer,
      });
      stacks[stack].push(id);
    }
    gates.push({
      id: `gate-${stack}`,
      after: [`${stack}-U${FIFTY_UNIT_LAYERS - 1}`],
      status: "pending",
      cases: [],
    });
  }
  return baseRecord(units, stacks, gates);
}

/** An event of one unit, of any type, at a given time. */
export const unitEvent = (
  seq: number,
  unitId: string,
  type: string,
  payload: Record<string, unknown>,
  ts: string,
): DeliveryEvent => deliveryEvent(seq, type, payload, unitId, { ts });

/** An event of the unit B, half an hour after 10:00. */
export const secondUnitEvent = (
  seq: number,
  type: string,
  payload: Record<string, unknown>,
): DeliveryEvent => unitEvent(seq, "B", type, payload, "2026-10-16T10:30:00Z");

/** A `unit.changed` event that sets a unit's status. */
export const unitChanged = (seq: number, unitId: string, status: string): DeliveryEvent =>
  deliveryEvent(seq, "unit.changed", { status }, unitId);

/**
 * The payload of the decision `id`, which the session took on its own `second`
 * seconds after 10:00: the second of its options, where the first is the default.
 */
export function decidedPayload(id: string, second: number, over: Record<string, unknown> = {}) {
  const options = ["one file per unit", "one file per stack"];
  return {
    decision_id: id,
    question: `Which layout for ${id}?`,
    options,
    default: options[0],
    chosen: options[1],
    rationale: `Rationale of ${id}.`,
    affected_units: ["B", "C"],
    decided_at: new Date(Date.UTC(2026, 9, 16, 10, 0, second)).toISOString(),
    ...over,
  };
}

/** The event of `decidedPayload` for the unit B. */
export const decided = (...[seq, ...decision]: [number, ...Parameters<typeof decidedPayload>]) =>
  secondUnitEvent(seq, "decision.decided", decidedPayload(...decision));

type ControlOf<K extends DeliveryControlKind> = Extract<DeliveryControl, { kind: K }>;

/** The first control of the operator in the outbox of the bench, of `kind` with its `body`. */
export function deliveryControl<K extends DeliveryControlKind>(
  kind: K,
  targetId: string,
  body: ControlOf<K>["body"],
  status: DeliveryControlStatus = "pending",
): ControlOf<K> & Pick<DeliveryOutboxControl, "author"> {
  const envelope = {
    $schema: DELIVERY_CONTROL_SCHEMA_ID,
    schemaVersion: DELIVERY_CONTROL_SCHEMA_VERSION,
    delivery_id: "demo-delivery-1",
    control_seq: 1,
    target_id: targetId,
    durability: "durable",
    issued_at: "2026-10-16T10:20:00Z",
    status,
    author: { name: "Ada", email: "ada@example.test" },
  } satisfies Omit<DeliveryOutboxControl, "kind" | "body">;
  // The compiler cannot pair an open `kind` with its `body`; the parameters do.
  return { ...envelope, kind, body } as ControlOf<K> & Pick<DeliveryOutboxControl, "author">;
}

// ── Reads that a suite does not look at (#1840) ──
//
// A suite that renders the Delivery tab answers each read of the tab with
// `server.answer()`. For a read that the suite does not look at, these are the
// answers of the server for a delivery where that read has nothing to show.

/** What `GET /delivery` answers for the four units, at `seq`. */
export function deliverySnapshot(
  seq: number,
  patch: Partial<DeliverySnapshotResponse> = {},
): DeliverySnapshotResponse {
  return { ...foldDelivery({ record: fourUnitRecord(), events: [] }), seq, ...patch };
}

/** A time split with no time in it. */
export function noDeliveryTime(): DeliveryTimeResponse {
  const at = "2026-10-16T09:00:00.000Z";
  return {
    from: at,
    to: at,
    totalMs: 0,
    parts: { agent: 0, operator: 0, gate: 0, no_session: 0 },
    asOf: at,
    open: true,
    units: [],
    notes: { historyTruncated: false, reviewCloseInferred: false, sessionTimesUnknown: false },
  };
}

/** A digest with nothing above the last view, which was at the fixture records' seq. */
export function noDeliveryDigest(): DeliveryDigest {
  return { lastViewedSeq: 7, seq: 7, source: "events", entries: [] };
}

/** A cross-check that has not run. */
export function noDeliveryCrossCheck(): DeliveryCrossCheckResponse {
  return { disagreements: [], refreshedAt: null, sourceError: null };
}

/** No event above the record. */
export function noDeliveryEvents(): DeliveryEventsResponse {
  return { events: [], acceptedSeq: 7 };
}

/** The diff of `unit`, which changed nothing. */
export function noDeliveryUnitDiff(unit: string): DeliveryUnitDiffResponse {
  return { unit, base: null, head: null, diff: "", truncated: false };
}
