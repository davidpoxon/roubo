// The v3 control store (DCB-WU-009, DCB-TC-094): the number of each delivery,
// the write before the wake, the read above a cursor, the removal at
// `controls.handled_seq`, and the copied control schema of each control it
// writes. The state file write and the wake of a held read are stand-ins, so
// the test sees their order.
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, PersistedBench } from "@roubo/shared";
import {
  V3_CONTROL_KINDS,
  V3_CONTROL_KINDS_3_0,
  V3_CONTROL_KINDS_3_1,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";

const order: string[] = [];
const persisted: PersistedBench[] = [];

vi.mock("../state.js", async (importOriginal) => ({
  updateBench: vi.fn((bench: PersistedBench) => {
    order.push("write");
    persisted.push(structuredClone(bench));
  }),
  toPersistedBench: (await importOriginal<typeof import("../state.js")>()).toPersistedBench,
}));

vi.mock("../delivery-control-wait.js", () => ({
  releaseDeliveryControlWaiter: vi.fn(() => {
    order.push("wake");
  }),
}));

import { makeBench } from "../../test/fixtures.js";
import {
  forgetV3Controls,
  hasServableV3Control,
  issueV3Control,
  pendingV3Controls,
  readV3Controls,
  v3ControlHistory,
  v3ControlLatestSeq,
  type V3StoreRecord,
} from "./control-store.js";
import { DELIVERY_V3_HISTORY_MAX } from "@roubo/shared/delivery-v3/view";
import { WRITTEN_CONTROL_DATA } from "../../../shared/delivery-v3/test/written-controls.js";
import { copiedControlSchema } from "../../../shared/test/delivery-schemas.js";

function recordOf(
  deliveryId: string,
  handledSeq = 0,
  refused: DeliveryV3Record["controls"]["refused"] = [],
  contract = "3.0.0",
): V3StoreRecord {
  return { contract, delivery_id: deliveryId, controls: { handled_seq: handledSeq, refused } };
}

const PAUSE = { kind: "pause", target: null, data: {} };

function seqs(controls: Array<Record<string, unknown>>): unknown[] {
  return controls.map((control) => control.control_seq);
}

// A bench as the server reads it back from state.json after a restart.
function restarted(bench: Bench): Bench {
  const last = persisted.at(-1);
  return makeBench({
    id: bench.id,
    projectId: bench.projectId,
    variant: "specbench",
    ...(last?.deliveryV3Controls !== undefined && {
      deliveryV3Controls: structuredClone(last.deliveryV3Controls),
    }),
  });
}

let bench: Bench;

beforeEach(() => {
  order.length = 0;
  persisted.length = 0;
  bench = makeBench({ id: 1, projectId: "demo", variant: "specbench" });
});

describe("the number of a control", () => {
  it("dcb_wu_009_starts_at_1_for_each_delivery_id_and_goes_up_by_one", () => {
    const a = recordOf("delivery-a");
    const b = recordOf("delivery-b");
    const first = issueV3Control(bench, a, PAUSE, "Ada");
    const second = issueV3Control(bench, a, PAUSE, "Ada");
    const other = issueV3Control(bench, b, PAUSE, "Ada");
    expect(first.ok && first.control.control_seq).toBe(1);
    expect(second.ok && second.control.control_seq).toBe(2);
    expect(other.ok && other.control.control_seq).toBe(1);
    expect(v3ControlLatestSeq(bench, a)).toBe(2);
    expect(v3ControlLatestSeq(bench, b)).toBe(1);
  });

  it("dcb_wu_009_goes_on_above_the_handled_seq_and_the_refused_controls_of_the_record", () => {
    const refused = [
      { source: "bench" as const, seq: 7, kind: "pause", reason: "no", at: "2026-12-15T09:00:00Z" },
    ];
    const issued = issueV3Control(bench, recordOf("delivery-a", 4, refused), PAUSE, "Ada");
    expect(issued.ok && issued.control.control_seq).toBe(8);
  });

  it("dcb_wu_009_writes_the_control_before_it_wakes_a_read", () => {
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    expect(order).toEqual(["write", "wake"]);
    expect(persisted.at(-1)?.deliveryV3Controls?.controls).toHaveLength(1);
  });
});

describe("the check of a control", () => {
  const KINDS_3_1 = [...V3_CONTROL_KINDS_3_0, ...V3_CONTROL_KINDS_3_1];

  it.each([
    { record: "3.0.0", written: "3.0.0", kinds: V3_CONTROL_KINDS_3_0 },
    { record: "3.1.0", written: "3.1.0", kinds: KINDS_3_1 },
    { record: "3.2.0", written: "3.1.0", kinds: KINDS_3_1 },
    { record: "3.3.0", written: "3.3.0", kinds: KINDS_3_1 },
    { record: "3.4.0", written: "3.4.0", kinds: V3_CONTROL_KINDS },
  ] as const)(
    "test_dcb_tc_165_each_control_for_a_record_of_$record_passes_the_copied_schema_of_$written",
    ({ record, written, kinds }) => {
      const validate = copiedControlSchema(written);
      for (const kind of kinds) {
        const input = { kind, ...WRITTEN_CONTROL_DATA[kind] };
        const issued = issueV3Control(bench, recordOf("delivery-a", 0, [], record), input, "Ada");
        assert(issued.ok, kind);
        expect(issued.control.contract).toBe(written);
        expect(validate(issued.control), `${kind}: ${JSON.stringify(validate.errors)}`).toBe(true);
      }
    },
  );

  it.each([...V3_CONTROL_KINDS_3_1])(
    "dcb_wu_035_refuses_%s_for_a_record_of_3_0_0_and_takes_no_number",
    (kind) => {
      const input = { kind, ...WRITTEN_CONTROL_DATA[kind] };
      expect(issueV3Control(bench, recordOf("delivery-a"), input, "Ada").ok).toBe(false);
      expect(bench.deliveryV3Controls).toBeUndefined();
      expect(order).toEqual([]);
    },
  );

  it("dcb_wu_009_refuses_a_control_that_fails_the_schema_and_takes_no_number", () => {
    const record = recordOf("delivery-a");
    const wrong = issueV3Control(
      bench,
      record,
      { kind: "pause", target: null, data: { reason: "x", extra: 1 } },
      "Ada",
    );
    expect(wrong.ok).toBe(false);
    const merge = issueV3Control(
      bench,
      record,
      { kind: "merge.request", target: null, data: {} },
      "Ada",
    );
    expect(merge.ok).toBe(false);
    expect(bench.deliveryV3Controls).toBeUndefined();
    expect(order).toEqual([]);
    const next = issueV3Control(bench, record, PAUSE, "Ada");
    expect(next.ok && next.control.control_seq).toBe(1);
  });
});

describe("the read of the controls", () => {
  it("dcb_wu_009_serves_each_control_above_after_in_order_for_the_delivery_of_the_record_only", () => {
    const a = recordOf("delivery-a");
    issueV3Control(bench, a, PAUSE, "Ada");
    issueV3Control(bench, recordOf("delivery-b"), PAUSE, "Ada");
    issueV3Control(bench, a, { kind: "resume", target: null, data: {} }, "Ada");
    const read = readV3Controls(bench, a, 0);
    expect(seqs(read.controls)).toEqual([1, 2]);
    expect(read.controls.map((control) => control.kind)).toEqual(["pause", "resume"]);
    expect(read.latestSeq).toBe(2);
    expect(seqs(readV3Controls(bench, a, 1).controls)).toEqual([2]);
    expect(hasServableV3Control(bench, a, 2)).toBe(false);
    expect(hasServableV3Control(bench, a, 1)).toBe(true);
  });

  it("dcb_wu_009_removes_a_control_only_when_the_handled_seq_has_reached_it", () => {
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    // A read removes nothing.
    readV3Controls(bench, recordOf("delivery-a"), 0);
    readV3Controls(bench, recordOf("delivery-a"), 2);
    expect(bench.deliveryV3Controls?.controls).toHaveLength(2);
    readV3Controls(bench, recordOf("delivery-a", 1), 0);
    expect(bench.deliveryV3Controls?.controls.map((entry) => entry.control.control_seq)).toEqual([
      2,
    ]);
    expect(pendingV3Controls(bench, recordOf("delivery-a", 1)).map((c) => c.control_seq)).toEqual([
      2,
    ]);
  });

  it("dcb_wu_012_keeps_a_handled_control_in_the_history_and_never_serves_it_again", () => {
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    issueV3Control(bench, recordOf("delivery-b"), PAUSE, "Ada");
    const handled = recordOf("delivery-a", 1);
    expect(seqs(readV3Controls(bench, handled, 0).controls)).toEqual([2]);
    expect(bench.deliveryV3Controls?.handled?.map((entry) => entry.control.control_seq)).toEqual([
      1,
    ]);
    expect(seqs(v3ControlHistory(bench, handled))).toEqual([1, 2]);
    expect(seqs(v3ControlHistory(bench, recordOf("delivery-b")))).toEqual([1]);
    // The kernel reads the handled control no more, also with a cursor below it.
    expect(hasServableV3Control(bench, handled, 0)).toBe(true);
    expect(seqs(readV3Controls(bench, handled, 0).controls)).toEqual([2]);
  });

  it("dcb_wu_012_the_history_keeps_the_last_controls_of_a_delivery_only", () => {
    const total = DELIVERY_V3_HISTORY_MAX + 5;
    for (let index = 0; index < total; index += 1) {
      issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    }
    issueV3Control(bench, recordOf("delivery-b"), PAUSE, "Ada");
    const handled = recordOf("delivery-a", total);
    readV3Controls(bench, handled, total);
    expect(bench.deliveryV3Controls?.controls).toHaveLength(1);
    const history = seqs(v3ControlHistory(bench, handled));
    expect(history).toHaveLength(DELIVERY_V3_HISTORY_MAX);
    expect(history[0]).toBe(6);
    expect(history.at(-1)).toBe(total);
    expect(seqs(v3ControlHistory(bench, recordOf("delivery-b")))).toEqual([1]);
  });

  it("dcb_wu_012_the_history_of_a_new_delivery_drops_the_handled_controls_of_the_last", () => {
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    readV3Controls(bench, recordOf("delivery-a", 1), 1);
    expect(bench.deliveryV3Controls?.handled).toHaveLength(1);
    issueV3Control(bench, recordOf("delivery-b"), PAUSE, "Ada");
    readV3Controls(bench, recordOf("delivery-b", 1), 1);
    expect(
      bench.deliveryV3Controls?.handled?.map((entry) => [
        entry.delivery_id,
        entry.control.control_seq,
      ]),
    ).toEqual([["delivery-b", 1]]);
  });

  it("dcb_wu_009_forgets_the_store_with_the_bench", () => {
    issueV3Control(bench, recordOf("delivery-a"), PAUSE, "Ada");
    forgetV3Controls(bench);
    expect(bench.deliveryV3Controls).toBeUndefined();
  });
});

describe("DCB-TC-094: each control one time and in order over a restart", () => {
  it("test_dcb_tc_094_the_kernel_reads_no_lost_skipped_or_repeated_number", () => {
    const record = recordOf("delivery-a");
    // 1. Write three controls, and stop the server before the kernel reads them.
    for (let index = 0; index < 3; index += 1) issueV3Control(bench, record, PAUSE, "Ada");
    // 2. Start the server, and read the controls above 0.
    const after = restarted(bench);
    expect(seqs(readV3Controls(after, record, 0).controls)).toEqual([1, 2, 3]);
    // 3. Read again above 1.
    expect(seqs(readV3Controls(after, record, 1).controls)).toEqual([2, 3]);
    // 4. Write handled_seq 3 and send one more control.
    const handled = recordOf("delivery-a", 3);
    const next = issueV3Control(after, handled, PAUSE, "Ada");
    expect(next.ok && next.control.control_seq).toBe(4);
    expect(seqs(readV3Controls(after, handled, 0).controls)).toEqual([4]);
    expect(seqs(readV3Controls(after, handled, 3).controls)).toEqual([4]);
  });
});
