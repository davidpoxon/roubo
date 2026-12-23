/**
 * The fold of a large delivery: a record of 50 units and 1,000 events of every
 * kind. Its budget is 100 ms at p95. The first test checks the result of the fold
 * in the default run, and the budget is behind RUN_PERF_HARNESS=1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
  validateDeliveryRecord,
  type DeliveryEvent,
  type DeliveryRecord,
} from "./delivery-observation-contract.js";
import { foldDelivery, type DeliveryFoldInputs } from "./delivery-reducer.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const UNITS = 50;
const STACKS = 5;
const EVENTS = 1000;
const WARMUP = 5;
const ITERATIONS = 50;
const BUDGET_MS = 100;

const unitIds = Array.from({ length: UNITS }, (_, index) => `U${String(index).padStart(2, "0")}`);
const caseIds = ["DEMO-TC-001", "DEMO-TC-002", "DEMO-TC-003"];

function largeRecord(): DeliveryRecord {
  const parsed = validateDeliveryRecord(
    JSON.parse(
      readFileSync(new URL("./__fixtures__/delivery-record.json", import.meta.url), "utf8"),
    ),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  return {
    ...parsed.data,
    units: unitIds.map((id, index) => ({
      id,
      title: `Unit ${id}`,
      status: "pending",
      stack: `S${index % STACKS}`,
      layer: Math.floor(index / STACKS),
      depends_on: index >= STACKS ? [unitIds[index - STACKS]] : [],
    })),
    stack: {
      stacks: Object.fromEntries(
        Array.from({ length: STACKS }, (_, stack) => [
          `S${stack}`,
          unitIds.filter((_, index) => index % STACKS === stack),
        ]),
      ),
      gates: Array.from({ length: STACKS }, (_, stack) => ({
        id: `gate-${stack}`,
        after: [unitIds[UNITS - STACKS + stack]],
        status: "pending",
        cases: caseIds,
      })),
    },
    last_event_seq: 0,
  };
}

/** One event of each kind in turn. The last kind is one that the fold does not know. */
function eventOf(seq: number): DeliveryEvent {
  const kinds: Array<[string, Record<string, unknown>, string?]> = [
    ["unit.changed", { status: seq % 3 === 0 ? "done" : "running" }, unitIds[seq % UNITS]],
    ["budget.changed", { spent_usd: seq / 100 }],
    ["seam.ran", { seam: "plan", status: "ok" }],
    [
      "decision.raised",
      { decision_id: `d-${seq}`, question: "Q?", options: ["a", "b"], default: "a" },
      unitIds[seq % UNITS],
    ],
    ["drift.detected", { kind: "spec", detail: `change ${seq}` }],
    ["gate.changed", { gate_id: `gate-${seq % STACKS}`, status: "provisional" }],
    ["unknown.event", { any: seq }],
  ];
  const [type, payload, unit_id] = kinds[(seq - 1) % kinds.length];
  return {
    $schema: DELIVERY_EVENT_SCHEMA_ID,
    schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
    delivery_id: "demo-delivery-1",
    type,
    seq,
    ts: "2026-10-16T10:00:00Z",
    payload,
    ...(unit_id !== undefined ? { unit_id } : {}),
  };
}

function largeDelivery(): DeliveryFoldInputs {
  const record = largeRecord();
  return {
    record,
    events: Array.from({ length: EVENTS }, (_, index) => eventOf(index + 1)),
    plan: {
      $schema: "https://roubo.dev/schema/testbench/test-cases/v1.2.0.json",
      schemaVersion: "1.2.0",
      specSlug: "demo",
      cases: caseIds.map((id) => ({
        id,
        title: id,
        area: "demo",
        level: 1,
        type: "functional",
        steps: [],
        tags: [],
        linked_requirement_ids: ["DEMO-FR-001"],
        linked_user_story_ids: [],
      })),
    },
    results: { planHash: record.plan_hash, caseResults: {}, updatedAt: "2026-10-16T09:30:00Z" },
  };
}

describe("the fold of a record with 50 units and 1,000 events", () => {
  it("applies every event with no gap, and keeps every unit", () => {
    const snapshot = foldDelivery(largeDelivery());
    expect(snapshot.seq).toBe(EVENTS);
    expect(snapshot.gap).toBeUndefined();
    expect(Object.keys(snapshot.unitsById)).toHaveLength(UNITS);
  });

  it.runIf(RUN)("takes less than 100 ms at p95", () => {
    const inputs = largeDelivery();
    const samples: number[] = [];
    for (let run = 0; run < WARMUP + ITERATIONS; run += 1) {
      const started = performance.now();
      foldDelivery(inputs);
      if (run >= WARMUP) samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(ITERATIONS * 0.95) - 1];
    process.stdout.write(
      `${JSON.stringify({ kind: "perf-evidence", tc: "delivery-reducer-fold", budgetMs: BUDGET_MS, medianMs: samples[ITERATIONS / 2], p95Ms: p95 }, null, 2)}\n`,
    );
    expect(p95).toBeLessThan(BUDGET_MS);
  });
});
