// The stack board selector (DCB-WU-002): the order of the stacks and layers,
// the folds, the wait texts, the layers that must merge first and the
// obligations, all from the record and none from an event.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  V3_WAIT_REASONS,
  parseDeliveryV3Record,
  type DeliveryV3Layer,
  type DeliveryV3Record,
} from "../contract";
import { MOVE_TEXT, WAIT_REASON_TEXT, selectBoard, waitLine, type BoardModel } from "./board";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);
const NOW = "2026-12-15T09:40:00Z";

// The item at `index`, which the test knows is there.
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

function rawFixture(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(RECORD, "utf8")) as Record<string, unknown>;
}

function read(raw: unknown): DeliveryV3Record {
  const parsed = parseDeliveryV3Record(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.data;
}

function layer(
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

function recordWith(
  stacks: Array<{ id: string; layers: DeliveryV3Layer[] }>,
  patch: Partial<DeliveryV3Record> = {},
): DeliveryV3Record {
  return {
    ...read(rawFixture()),
    stacks: stacks.map((stack) => ({ repo: "roubo", status: "open", ...stack })),
    ...patch,
  };
}

function stackOf(board: BoardModel, id: string) {
  const stack = board.stacks.find((candidate) => candidate.id === id);
  if (stack === undefined) throw new Error(`no stack ${id}`);
  return stack;
}

function layerOf(board: BoardModel, unit: string) {
  const found = board.stacks.flatMap((stack) => stack.layers).find((each) => each.unit === unit);
  if (found === undefined) throw new Error(`no layer ${unit}`);
  return found;
}

describe("selectBoard", () => {
  it("shows each stack of the record fixture as a column, its layers up from the trunk in the order of the record", () => {
    const board = selectBoard(read(rawFixture()), NOW);
    expect(board.stacks.map((stack) => stack.id)).toEqual(["s1", "s2"]);
    expect(stackOf(board, "s1").layers.map((each) => [each.unit, each.state])).toEqual([
      ["WU-002", "ready"],
      ["WU-003", "ready"],
    ]);
    expect(stackOf(board, "s2").layers.map((each) => [each.unit, each.state])).toEqual([
      ["WU-004", "published"],
      ["WU-005", "open"],
    ]);
    expect(layerOf(board, "WU-002").title).toBe("Show the header");
  });

  it("test_dcb_tc_026_shows_each_wait_reason_of_the_closed_list_as_text_with_its_age_and_what_it_waits_on", () => {
    expect(V3_WAIT_REASONS).toHaveLength(13);
    expect(V3_WAIT_REASONS).toContain("ledger_change");
    for (const reason of V3_WAIT_REASONS) {
      const record = recordWith([
        {
          id: "s1",
          layers: [
            layer("WU-002", "published", {
              wait: { reason, since: "2026-12-15T09:34:00Z", on: ["WU-001", "test", "operator"] },
            }),
          ],
        },
      ]);
      const wait = layerOf(selectBoard(record, NOW), "WU-002").wait;
      expect(wait, reason).not.toBeNull();
      if (wait === null) continue;
      expect(wait.known, reason).toBe(true);
      expect(wait.text, reason).toBe(WAIT_REASON_TEXT[reason]);
      expect(wait.text, reason).not.toBe(reason);
      expect(wait.text, reason).not.toContain("_");
      expect(wait.age, reason).toBe("6 min ago");
      expect(wait.on, reason).toEqual(["WU-001", "test", "operator"]);
      expect(waitLine(wait), reason).toBe(
        `${WAIT_REASON_TEXT[reason]} · 6 min ago · on WU-001, test, operator`,
      );
    }
  });

  it("test_dcb_tc_006_reads_a_record_of_3_4_0_and_shows_an_unknown_wait_reason_by_its_name", () => {
    const raw = rawFixture() as Record<string, unknown> & {
      host: Record<string, unknown>;
      plan: Record<string, unknown>;
      stacks: Array<Record<string, unknown> & { layers: Array<Record<string, unknown>> }>;
      units: Array<Record<string, unknown>>;
      settings: Record<string, unknown>;
    };
    raw.contract = "3.4.0";
    raw.later_field = { any: "value" };
    raw.host.later_field = 1;
    raw.plan.later_field = true;
    raw.settings.later_field = "x";
    const first = at(raw.stacks, 0);
    first.later_field = [];
    at(raw.units, 0).later_field = null;
    const lowest = at(first.layers, 0);
    lowest.later_field = "y";
    lowest.wait = {
      reason: "reviewer_queue",
      since: "2026-12-15T09:39:00Z",
      on: ["review-bot"],
      later_field: 2,
    };
    const record = read(raw);
    const board = selectBoard(record, NOW);
    const wait = layerOf(board, "WU-002").wait;
    expect(wait?.known).toBe(false);
    expect(wait?.text).toBe("waits: reviewer_queue");
    expect(wait?.age).toBe("1 min ago");
    expect(wait?.on).toEqual(["review-bot"]);
    expect(board.stacks.map((stack) => stack.id)).toEqual(["s1", "s2"]);
  });

  it("test_dcb_tc_027_names_the_layers_that_must_merge_first_and_the_move_the_kernel_owes", () => {
    const record = recordWith([
      {
        id: "s1",
        layers: [
          layer("WU-002", "ready"),
          layer("WU-003", "ready", {
            base: "WU-002",
            wait: { reason: "dependency", since: NOW, on: ["WU-002"] },
          }),
        ],
      },
      {
        id: "s2",
        layers: [layer("WU-004", "open"), layer("WU-005", "published", { base: "WU-004" })],
      },
      { id: "s3", layers: [layer("WU-008", "ready", { base: "WU-005" })] },
    ]);
    const board = selectBoard(record, NOW);
    expect(layerOf(board, "WU-002").mergeFirst).toBeNull();
    expect(layerOf(board, "WU-003").mergeFirst).toEqual({
      kind: "layers",
      layers: [{ unit: "WU-002", stack: null }],
      text: "WU-002 must merge first",
    });
    // A layer of another stack, with the layer under it.
    expect(layerOf(board, "WU-008").mergeFirst).toEqual({
      kind: "layers",
      layers: [
        { unit: "WU-004", stack: "s2" },
        { unit: "WU-005", stack: "s2" },
      ],
      text: "WU-004 of s2, WU-005 of s2 must merge first",
    });
    // A layer that is not ready names nothing.
    expect(layerOf(board, "WU-005").mergeFirst).toBeNull();

    // WU-002 merged; WU-003 still has its base and an empty `on`.
    const moved = recordWith([
      {
        id: "s1",
        layers: [
          layer("WU-002", "merged"),
          layer("WU-003", "ready", { base: "WU-002", wait: null }),
        ],
      },
    ]);
    const after = layerOf(selectBoard(moved, NOW), "WU-003");
    expect(after.mergeFirst).toEqual({ kind: "move", text: MOVE_TEXT });
    expect(after.mergeFirst?.text).toContain("the kernel must still move it");
    expect(after.canMerge).toBe(false);
  });

  it("test_dcb_tc_029_puts_the_stacks_that_can_merge_first_and_folds_the_planned_layers_above_the_first", () => {
    const planned = ["WU-021", "WU-022", "WU-023", "WU-024", "WU-025", "WU-026"];
    const record = recordWith([
      {
        id: "s1",
        layers: [layer("WU-010", "open"), layer("WU-011", "ready", { base: "WU-010" })],
      },
      {
        id: "s2",
        layers: [
          layer("WU-020", "ready"),
          ...planned.map((unit, index) =>
            layer(unit, "planned", { base: index === 0 ? "WU-020" : at(planned, index - 1) }),
          ),
        ],
      },
    ]);
    const board = selectBoard(record, NOW);
    expect(board.stacks.map((stack) => [stack.id, stack.canMerge])).toEqual([
      ["s2", true],
      ["s1", false],
    ]);
    const s2 = stackOf(board, "s2");
    expect(s2.layers.map((each) => each.unit)).toEqual(["WU-020", ...planned]);
    expect(s2.folded).toEqual(planned.slice(1));
    expect(stackOf(board, "s1").folded).toEqual([]);
  });

  it("test_dcb_tc_030_shows_a_stack_with_no_open_layer_and_a_delivery_with_one_layer", () => {
    const merged = recordWith([
      {
        id: "s1",
        layers: [layer("WU-001", "merged"), layer("WU-002", "merged", { base: null })],
      },
    ]);
    const s1 = stackOf(selectBoard(merged, NOW), "s1");
    expect(s1.layers).toEqual([]);
    expect(s1.merged).toEqual(["WU-001", "WU-002"]);
    expect(s1.canMerge).toBe(false);

    const one = recordWith([{ id: "s1", layers: [layer("WU-001", "planned")] }]);
    const board = selectBoard(one, NOW);
    expect(board.stacks).toHaveLength(1);
    expect(stackOf(board, "s1").layers.map((each) => each.unit)).toEqual(["WU-001"]);
    expect(stackOf(board, "s1").folded).toEqual([]);
  });

  it("test_dcb_tc_009_reads_each_fact_from_the_record_so_missing_events_change_nothing", () => {
    // Three records with a higher seq each time, and no event between them.
    const base = read(rawFixture());
    const first = { ...base, seq: 3 };
    const second: DeliveryV3Record = {
      ...base,
      seq: 5,
      stacks: base.stacks.map((stack) =>
        stack.id === "s2"
          ? {
              ...stack,
              layers: stack.layers.map((each) => ({ ...each, state: "published" as const })),
            }
          : stack,
      ),
    };
    const third: DeliveryV3Record = {
      ...second,
      seq: 11,
      stacks: second.stacks.map((stack) =>
        stack.id === "s1"
          ? {
              ...stack,
              layers: stack.layers.map((each) =>
                each.unit === "WU-002" ? { ...each, state: "merged" as const } : each,
              ),
            }
          : stack,
      ),
    };
    selectBoard(first, NOW);
    selectBoard(second, NOW);
    const board = selectBoard(third, NOW);
    // The board of the last record is the board of that record read alone.
    expect(board).toEqual(selectBoard(structuredClone(third), NOW));
    expect(stackOf(board, "s1").merged).toEqual(["WU-002"]);
    expect(stackOf(board, "s1").layers.map((each) => each.unit)).toEqual(["WU-003"]);
    expect(stackOf(board, "s2").layers.map((each) => each.state)).toEqual([
      "published",
      "published",
    ]);
  });

  it("test_dcb_tc_120_shows_the_obligation_of_each_open_layer_with_its_round_against_the_limit", () => {
    const stacks = [
      {
        id: "s1",
        layers: [
          layer("WU-001", "open", { owed: { kind: "code", by: "coder", round: 2, limit: 3 } }),
          layer("WU-002", "published", {
            base: "WU-001",
            owed: { kind: "rework", by: "coder", round: 1, limit: 3 },
          }),
          layer("WU-006", "planned", { base: "WU-002" }),
        ],
      },
      {
        id: "s2",
        layers: [
          layer("WU-003", "published", {
            owed: { kind: "forge", by: "forge", round: 0, limit: 3 },
          }),
          layer("WU-004", "ready", {
            base: "WU-003",
            owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
          }),
          layer("WU-005", "conflict", {
            base: "WU-004",
            owed: { kind: "decide", by: "operator", round: 3, limit: 3 },
          }),
        ],
      },
    ];
    const base = read(rawFixture());
    const board = selectBoard(
      recordWith(stacks, { settings: { ...base.settings, round_limit: 3 } }),
      NOW,
    );
    expect(layerOf(board, "WU-001").owed).toBe("owes code · coder, round 2 of 3");
    expect(layerOf(board, "WU-002").owed).toBe("owes rework · coder, round 1 of 3");
    expect(layerOf(board, "WU-003").owed).toBe("owes forge");
    expect(layerOf(board, "WU-004").owed).toBe("owes merge · you");
    expect(layerOf(board, "WU-005").owed).toBe("owes decide · you, round 3 of 3");
    expect(layerOf(board, "WU-006").owed).toBeNull();

    const four = selectBoard(
      recordWith(stacks, { settings: { ...base.settings, round_limit: 4 } }),
      NOW,
    );
    expect(layerOf(four, "WU-001").owed).toBe("owes code · coder, round 2 of 4");
  });
});

describe("the live layer, the agent of a layer and the trunk of the board", () => {
  it("marks the layer whose agent runs, and names the model and the effort of each unit of the plan", () => {
    const board = selectBoard(read(rawFixture()), NOW);
    // The one agent of the fixture runs for WU-005.
    expect(layerOf(board, "WU-005").live).toBe(true);
    expect(layerOf(board, "WU-004").live).toBe(false);
    expect(layerOf(board, "WU-005").agent).toBe("model-a, medium");
  });

  it("marks no layer live for an agent that was lost, and gives no agent for a unit that the plan leaves open", () => {
    const record = read(rawFixture());
    const board = selectBoard(
      {
        ...record,
        host: {
          ...record.host,
          agents: record.host.agents.map((agent) => ({ ...agent, kind: "lost" as const })),
        },
        plan: {
          ...record.plan,
          units: record.plan.units.map((unit) =>
            unit.id === "WU-005" ? { ...unit, model: null, effort: null } : unit,
          ),
        },
      },
      NOW,
    );
    expect(layerOf(board, "WU-005").live).toBe(false);
    expect(layerOf(board, "WU-005").agent).toBeNull();
  });

  it("gives each merged unit of the record for the one trunk of the board", () => {
    const record = read(rawFixture());
    expect(selectBoard(record, NOW).merged).toEqual(["WU-001"]);
    // A merged layer that the units of the record do not name yet counts too.
    const merged = selectBoard(
      {
        ...record,
        stacks: record.stacks.map((stack) => ({
          ...stack,
          layers: stack.layers.map((each) =>
            each.unit === "WU-002" ? { ...each, state: "merged" as const, wait: null } : each,
          ),
        })),
      },
      NOW,
    );
    expect(merged.merged).toEqual(["WU-001", "WU-002"]);
  });
});
