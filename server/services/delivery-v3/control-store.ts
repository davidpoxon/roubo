// The control store of a delivery of contract 3 on a Spec Bench (DCB-WU-009).
//
// Each control of the operator for the kernel goes through `issueV3Control`:
// the store gives it the next `control_seq` of the delivery of the record,
// checks it against the control type of the contract (the zod mirror of the
// copied control schema, which `npm run lint:schema-agreement` holds to one
// verdict with it), and refuses a control that fails it. A refused control
// takes no number.
//
// The contract. A control has the contract of the record: 3.0.0 for a record of
// 3.0.0, and 3.1.0 for a record of 3.1.0 or of a later minor. The store refuses
// fix.add, finding.promote and steering.withdraw for a record of 3.0.0, whose
// kernel does not know them (DCB-TC-167).
//
// The numbers. The number starts at 1 for each `delivery_id` and goes up by
// one. The store keeps the last number of each delivery apart from the
// controls, so a number is never used two times, also after its control left
// the store. A number never goes below what the record shows the kernel had:
// its `controls.handled_seq` and the bench controls it refused.
//
// The order of a write. The store writes the control to state.json (the
// bench's `deliveryV3Controls`) and only then wakes a held read of the
// controls. So a server that stops between the write and the read loses no
// control: the next read serves it (DCB-TC-094).
//
// The read. The kernel reads the controls above its cursor (`after`) through
// GET /api/hooks/delivery-controls, which selects this store by the version of
// the record. The read serves each control of the delivery of the record above
// `after`, in the order of the numbers, and a control of another delivery
// never. A read removes nothing: a control leaves the store only when the
// `controls.handled_seq` of the record of its delivery has reached it.
//
// The held read is the one of the old outbox (see delivery-control-outbox.ts):
// one per bench, ended by a write here, by a new token, or at shutdown.
import type { Bench, DeliveryV3ControlStore } from "@roubo/shared";
import {
  controlContractOf,
  validateDeliveryV3Control,
  type DeliveryV3Control,
  type DeliveryV3ControlReadResponse,
  type DeliveryV3Record,
  type V3Validation,
} from "@roubo/shared/delivery-v3/contract";
import { DELIVERY_V3_HISTORY_MAX } from "@roubo/shared/delivery-v3/view";
import { releaseDeliveryControlWaiter } from "../delivery-control-outbox.js";
import * as stateService from "../state.js";

/** What the store reads of a record: its contract, its delivery and the controls it handled. */
export type V3StoreRecord = Pick<DeliveryV3Record, "contract" | "delivery_id" | "controls">;

function storeOf(bench: Pick<Bench, "deliveryV3Controls">): DeliveryV3ControlStore {
  return bench.deliveryV3Controls ?? { seqs: {}, controls: [] };
}

function persist(bench: Bench): void {
  stateService.updateBench(stateService.toPersistedBench(bench));
}

// The controls of the store for one delivery, in the order of their numbers.
function controlsOf(store: DeliveryV3ControlStore, deliveryId: string): DeliveryV3Control[] {
  return store.controls
    .filter((entry) => entry.delivery_id === deliveryId)
    .map((entry) => entry.control)
    .sort((a, b) => a.control_seq - b.control_seq);
}

/**
 * The last control_seq of the delivery of the record, 0 before any: the
 * highest of the number the store keeps, the controls it holds, the
 * `handled_seq` of the record and the bench controls the record refused.
 */
export function v3ControlLatestSeq(
  bench: Pick<Bench, "deliveryV3Controls">,
  record: V3StoreRecord,
): number {
  const store = storeOf(bench);
  const held = controlsOf(store, record.delivery_id).reduce(
    (max, control) => Math.max(max, control.control_seq),
    0,
  );
  const refused = record.controls.refused
    .filter((entry) => entry.source === "bench")
    .reduce((max, entry) => Math.max(max, entry.seq), 0);
  return Math.max(store.seqs[record.delivery_id] ?? 0, held, record.controls.handled_seq, refused);
}

type StoreEntry = DeliveryV3ControlStore["controls"][number];

// The handled list with the entries that left: the last
// DELIVERY_V3_HISTORY_MAX of the delivery. The view shows the history of the
// delivery of the record only, so the entries of another delivery go, and the
// list never grows past one delivery.
function handledWith(
  handled: readonly StoreEntry[],
  left: readonly StoreEntry[],
  deliveryId: string,
): StoreEntry[] {
  return [...handled, ...left]
    .filter((entry) => entry.delivery_id === deliveryId)
    .sort((a, b) => a.control.control_seq - b.control.control_seq)
    .slice(-DELIVERY_V3_HISTORY_MAX);
}

/**
 * Moves each control of the delivery of the record that its
 * `controls.handled_seq` has reached to the handled list, and writes the store
 * when one left.
 */
export function pruneV3Controls(bench: Bench, record: V3StoreRecord): void {
  const store = bench.deliveryV3Controls;
  if (store === undefined) return;
  const reached = (entry: StoreEntry) =>
    entry.delivery_id === record.delivery_id &&
    entry.control.control_seq <= record.controls.handled_seq;
  const left = store.controls.filter(reached);
  if (left.length === 0) return;
  bench.deliveryV3Controls = {
    seqs: { ...store.seqs },
    controls: store.controls.filter((entry) => !reached(entry)),
    handled: handledWith(store.handled ?? [], left, record.delivery_id),
  };
  persist(bench);
}

/** A control as the operator sends it: the store adds the rest. */
export interface V3ControlInput {
  kind: string;
  target: string | null;
  data: unknown;
}

export type IssueV3ControlResult =
  { ok: true; control: DeliveryV3Control } | { ok: false; errors: string[] };

// The control of the input in the contract of the record, checked against the
// control type, which has the kinds of each contract.
function checkedControl(
  record: Pick<DeliveryV3Record, "contract">,
  input: V3ControlInput,
  author: string,
  controlSeq: number,
  at: string,
): V3Validation<DeliveryV3Control> {
  return validateDeliveryV3Control({
    contract: controlContractOf(record.contract),
    control_seq: controlSeq,
    at,
    kind: input.kind,
    target: input.target,
    data: input.data,
    author,
  });
}

/**
 * The errors of the control against the contract of the record, with a
 * provisional number, or an empty list. A route checks a control with it
 * before work that must not happen for a control the store then refuses.
 */
export function v3ControlErrors(
  record: Pick<DeliveryV3Record, "contract">,
  input: V3ControlInput,
  author: string,
): string[] {
  const checked = checkedControl(record, input, author, 1, new Date().toISOString());
  return checked.ok ? [] : checked.errors;
}

/**
 * Writes a control for the delivery of the record with the next control_seq,
 * then wakes a held read. A control that fails the contract of the
 * record takes no number and is kept nowhere.
 */
export function issueV3Control(
  bench: Bench,
  record: V3StoreRecord,
  input: V3ControlInput,
  author: string,
  at: string = new Date().toISOString(),
): IssueV3ControlResult {
  pruneV3Controls(bench, record);
  const controlSeq = v3ControlLatestSeq(bench, record) + 1;
  const checked = checkedControl(record, input, author, controlSeq, at);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const store = storeOf(bench);
  bench.deliveryV3Controls = {
    ...store,
    seqs: { ...store.seqs, [record.delivery_id]: controlSeq },
    controls: [...store.controls, { delivery_id: record.delivery_id, control: checked.data }],
  };
  // The write comes before the wake, so a read never misses the control.
  persist(bench);
  releaseDeliveryControlWaiter(bench, "control");
  return { ok: true, control: checked.data };
}

/** The controls of the delivery of the record that the kernel has not handled yet. */
export function pendingV3Controls(
  bench: Pick<Bench, "deliveryV3Controls">,
  record: V3StoreRecord,
): DeliveryV3Control[] {
  return controlsOf(storeOf(bench), record.delivery_id).filter(
    (control) => control.control_seq > record.controls.handled_seq,
  );
}

/**
 * The history of the view: the last DELIVERY_V3_HISTORY_MAX controls that the
 * bench wrote for the delivery of the record, handled or not, in the order of
 * their numbers. It reads the store and writes nothing.
 */
export function v3ControlHistory(
  bench: Pick<Bench, "deliveryV3Controls">,
  record: Pick<DeliveryV3Record, "delivery_id">,
): DeliveryV3Control[] {
  const store = storeOf(bench);
  const bySeq = new Map<number, DeliveryV3Control>();
  for (const entry of [...(store.handled ?? []), ...store.controls]) {
    if (entry.delivery_id === record.delivery_id)
      bySeq.set(entry.control.control_seq, entry.control);
  }
  return [...bySeq.values()]
    .sort((a, b) => a.control_seq - b.control_seq)
    .slice(-DELIVERY_V3_HISTORY_MAX);
}

/** Whether a read with the cursor `after` serves any control of the delivery of the record. */
export function hasServableV3Control(
  bench: Pick<Bench, "deliveryV3Controls">,
  record: V3StoreRecord,
  after: number,
): boolean {
  return controlsOf(storeOf(bench), record.delivery_id).some(
    (control) => control.control_seq > after,
  );
}

/**
 * The read of the kernel: each control of the delivery of the record above
 * `after`, in order, and the last control_seq of that delivery.
 */
export function readV3Controls(
  bench: Bench,
  record: V3StoreRecord,
  after: number,
): DeliveryV3ControlReadResponse {
  pruneV3Controls(bench, record);
  const controls = controlsOf(storeOf(bench), record.delivery_id).filter(
    (control) => control.control_seq > after,
  );
  return { controls, latestSeq: v3ControlLatestSeq(bench, record) };
}

/**
 * Drops the bench's v3 control store. The caller persists the bench, as Clear
 * bench does once the teardown of the variant is done.
 */
export function forgetV3Controls(bench: Bench): void {
  bench.deliveryV3Controls = undefined;
}
