// The `canMerge` selector (DCB-WU-002): true only for a ready layer on the
// trunk. A stopped host and the phase `wound_down` do not change it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  V3_LAYER_STATES,
  V3_PHASES,
  parseDeliveryV3Record,
  type DeliveryV3Record,
} from "../contract";
import { selectBoard } from "./board";
import { canMerge } from "./can-merge";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);

function fixture(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

describe("canMerge", () => {
  it("is true only for a layer whose state is ready and whose base is null", () => {
    for (const state of V3_LAYER_STATES) {
      expect(canMerge({ state, base: null }), state).toBe(state === "ready");
      expect(canMerge({ state, base: "WU-001" }), `${state} on a base`).toBe(false);
    }
  });

  it("does not change with a stopped host or the phase wound_down", () => {
    const record = fixture();
    const before = selectBoard(record, record.updated_at)
      .stacks.flatMap((stack) => stack.layers)
      .map((layer) => [layer.unit, layer.canMerge]);
    expect(before).toContainEqual(["WU-002", true]);
    for (const phase of V3_PHASES) {
      const stopped: DeliveryV3Record = {
        ...record,
        phase,
        // The host stopped long ago and runs no agent.
        host: { ...record.host, run_seen_at: "2026-12-01T00:00:00Z", agents: [] },
      };
      const after = selectBoard(stopped, "2026-12-15T12:00:00Z")
        .stacks.flatMap((stack) => stack.layers)
        .map((layer) => [layer.unit, layer.canMerge]);
      expect(after, phase).toEqual(before);
    }
  });
});
