// The record fixture of contract 3.0.0, for the tests of the v3 Delivery tab.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseDeliveryV3Record,
  type DeliveryV3Layer,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";

// The jsdom URL global is not the one fileURLToPath takes, so the path is
// joined from this file's own path.
const RECORD = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../shared/delivery-v3/fixtures/delivery-record.running.valid.json",
);

/** The running record of contract 3.0.0: 4 of 5 open, 2 ready, one decision raised. */
export function v3FixtureRecord(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

/** A layer of contract 3.0.0 with no PR, no wait and no obligation. */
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
    ...v3FixtureRecord(),
    stacks: stacks.map((stack) => ({ repo: "roubo", status: "open" as const, ...stack })),
    ...patch,
  };
}

/**
 * The running record with `stacks` stacks of `perStack` units each (DCB-TC-031,
 * DCB-TC-036): 50 units in 10 stacks by default. In each stack the first unit
 * is merged or ready on the trunk, the second is published and each other
 * unit is planned; each third stack starts on the second unit of the stack
 * before it.
 */
export function v3RecordOfSize(stacks = 10, perStack = 5): DeliveryV3Record {
  const base = v3FixtureRecord();
  const id = (stack: number, index: number) =>
    `WU-${String(stack * perStack + index + 1).padStart(3, "0")}`;
  const layers: Array<{ stack: string; layer: DeliveryV3Layer; needs: string[] }> = [];
  for (let stack = 0; stack < stacks; stack += 1) {
    for (let index = 0; index < perStack; index += 1) {
      const unit = id(stack, index);
      const state: DeliveryV3Layer["state"] =
        index === 0
          ? stack % 2 === 0
            ? "merged"
            : "ready"
          : index === 1
            ? "published"
            : "planned";
      const number = 400 + stack * perStack + index;
      const below = index === 0 ? null : id(stack, index - 1);
      const needs = below === null ? [] : [below];
      if (index === 0 && stack > 0 && stack % 3 === 0) needs.push(id(stack - 1, 1));
      layers.push({
        stack: `s${stack + 1}`,
        needs,
        layer: v3Layer(unit, state, {
          base: index <= 1 ? null : below,
          pr:
            state === "planned"
              ? null
              : { number, url: `https://github.com/demo/demo/pull/${number}` },
          checks: state === "planned" ? "none" : "passed",
        }),
      });
    }
  }
  const open = layers.filter(({ layer }) => layer.state !== "planned" && layer.state !== "merged");
  return {
    ...base,
    plan: {
      ...base.plan,
      units: layers.map(({ stack, layer, needs }) => ({
        id: layer.unit,
        title: `Unit ${layer.unit} of ${stack}`,
        kind: "code" as const,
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
    stacks: Array.from({ length: stacks }, (_, stack) => ({
      id: `s${stack + 1}`,
      repo: "roubo",
      status: "open" as const,
      layers: layers.filter((entry) => entry.stack === `s${stack + 1}`).map(({ layer }) => layer),
    })),
    open: {
      count: open.length,
      cap: 0,
      units: open.map(({ layer }) => layer.unit),
      ready_units: open
        .filter(({ layer }) => layer.state === "ready")
        .map(({ layer }) => layer.unit),
    },
    units: layers.map(({ layer }) => ({
      id: layer.unit,
      status:
        layer.state === "merged"
          ? ("merged" as const)
          : layer.state === "planned"
            ? ("planned" as const)
            : ("done" as const),
      attempt: 1,
      rounds: 0,
      head: null,
      pr: layer.pr,
      checks: layer.checks,
      wait: null,
      cost_usd: 0,
      phase_times: { agent: 0, checks: 0, operator_merge: 0, kernel: 0, other_wait: 0 },
    })),
    decisions: [],
    gates: [],
  };
}
