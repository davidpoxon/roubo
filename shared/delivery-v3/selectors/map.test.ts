// The dependency map selector (DCB-WU-020): the lanes, the columns, the folds
// of planned runs, the path of a selected unit in text and the merge offer,
// all from the record and none from an event.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Layer, type DeliveryV3Record } from "../contract";
import {
  NEEDED_BY_NOTHING_TEXT,
  NEEDS_NOTHING_TEXT,
  NO_STACK_LANE,
  needsText,
  neededByCountText,
  onPath,
  selectDependencyMap,
  selectMapPath,
  selectMapView,
  type DependencyMapModel,
  type MapNode,
} from "./map";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);
const NOW = "2026-12-15T09:40:00Z";

function fixture(): DeliveryV3Record {
  const parsed = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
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

interface Spec {
  id: string;
  stack: string | null;
  needs?: string[];
  state?: DeliveryV3Layer["state"];
  layer?: Partial<DeliveryV3Layer>;
}

/** A record whose plan, stacks and units are the units of `specs`. */
function recordOf(specs: Spec[]): DeliveryV3Record {
  const base = fixture();
  const stacks = new Map<string, DeliveryV3Layer[]>();
  for (const spec of specs) {
    if (spec.stack === null) continue;
    const layers = stacks.get(spec.stack) ?? [];
    layers.push(layer(spec.id, spec.state ?? "planned", spec.layer));
    stacks.set(spec.stack, layers);
  }
  return {
    ...base,
    plan: {
      ...base.plan,
      units: specs.map((spec) => ({
        id: spec.id,
        title: `Title of ${spec.id}`,
        kind: spec.stack === null ? ("gate" as const) : ("code" as const),
        repo: "roubo",
        stack: spec.stack,
        depends_on: spec.needs ?? [],
        role: "coder",
        model: "model-a",
        effort: "medium",
        est_cost_usd: 1,
        est_minutes: 10,
      })),
    },
    stacks: [...stacks].map(([id, layers]) => ({
      id,
      repo: "roubo",
      status: "open" as const,
      layers,
    })),
    units: specs.map((spec) => ({
      id: spec.id,
      status:
        spec.state === "merged"
          ? ("merged" as const)
          : spec.state === undefined || spec.state === "planned"
            ? ("planned" as const)
            : ("done" as const),
      attempt: 1,
      rounds: 0,
      head: null,
      pr: null,
      checks: "none" as const,
      wait: null,
      cost_usd: 0,
      phase_times: { agent: 0, checks: 0, operator_merge: 0, kernel: 0, other_wait: 0 },
    })),
    gates: [],
  };
}

function node(model: DependencyMapModel, unit: string): MapNode {
  const found = model.nodes.find((candidate) => candidate.unit === unit);
  if (found === undefined) throw new Error(`no node ${unit}`);
  return found;
}

const PR = (number: number) => ({ number, url: `https://github.com/demo/roubo/pull/${number}` });

describe("the lanes and the columns of the map", () => {
  it("has one lane for each stack, in the order of the record, and a last lane for the units with no stack", () => {
    const model = selectDependencyMap(fixture(), NOW);
    expect(model.lanes.map((lane) => lane.id)).toEqual(["s1", "s2", NO_STACK_LANE]);
    expect(model.lanes.at(-1)?.label).toBe("no stack");
    // WU-001 is merged and left its stack, but the plan puts it in s1.
    expect(node(model, "WU-001").lane).toBe("s1");
    expect(node(model, "WU-006").lane).toBe(NO_STACK_LANE);
  });

  it("puts each unit one column to the right of each unit it needs, so the work goes from left to right", () => {
    const model = selectDependencyMap(fixture(), NOW);
    for (const edge of model.edges) {
      expect(node(model, edge.to).column).toBeGreaterThan(node(model, edge.from).column);
    }
    expect(node(model, "WU-001").column).toBe(0);
    expect(node(model, "WU-002").column).toBe(1);
    expect(node(model, "WU-004").column).toBe(1);
    expect(node(model, "WU-005").column).toBe(2);
  });

  it("never puts two units of one lane in one column", () => {
    const model = selectDependencyMap(
      recordOf([
        { id: "G-1", stack: null },
        { id: "G-2", stack: null },
        { id: "G-3", stack: null, needs: ["G-1"] },
      ]),
      NOW,
    );
    expect(model.nodes.map((candidate) => candidate.column)).toEqual([0, 1, 2]);
  });

  it("reads a plan with a cycle and breaks it at the unit that closes it", () => {
    const model = selectDependencyMap(
      recordOf([
        { id: "A", stack: "s1", needs: ["B"] },
        { id: "B", stack: "s1", needs: ["A"] },
      ]),
      NOW,
    );
    expect(model.nodes).toHaveLength(2);
    expect(new Set(model.nodes.map((candidate) => candidate.column)).size).toBe(2);
  });

  it("takes the state of the layer, then of the gate, then of the unit", () => {
    const model = selectDependencyMap(fixture(), NOW);
    expect(node(model, "WU-001").state).toBe("merged");
    expect(node(model, "WU-002").state).toBe("ready");
    expect(node(model, "WU-004").state).toBe("published");
    expect(node(model, "WU-006").state).toBe("planned");
  });
});

describe("DCB-TC-034: fold a run of planned units into one node", () => {
  // Stack s2 has four planned units in a row, with no dependency on another
  // stack and none from one. Stack s3 has three planned units, and the second
  // one needs a unit of stack s1.
  function tc034(): DeliveryV3Record {
    return recordOf([
      { id: "WU-001", stack: "s1", state: "ready", layer: { pr: PR(1) } },
      { id: "WU-002", stack: "s1", needs: ["WU-001"], state: "open" },
      { id: "WU-010", stack: "s2" },
      { id: "WU-011", stack: "s2", needs: ["WU-010"] },
      { id: "WU-012", stack: "s2", needs: ["WU-011"] },
      { id: "WU-013", stack: "s2", needs: ["WU-012"] },
      { id: "WU-020", stack: "s3" },
      { id: "WU-021", stack: "s3", needs: ["WU-020", "WU-001"] },
      { id: "WU-022", stack: "s3", needs: ["WU-021"] },
    ]);
  }

  it("test_dcb_tc_034_stack_s2_shows_one_node_for_its_four_planned_units", () => {
    const model = selectDependencyMap(tc034(), NOW);
    const s2 = model.folds.filter((fold) => fold.lane === "s2");
    expect(s2).toHaveLength(1);
    expect(s2[0]?.units).toEqual(["WU-010", "WU-011", "WU-012", "WU-013"]);
    const view = selectMapView(model);
    const s2Items = view.items.filter((item) => model.lanes[item.lane]?.id === "s2");
    expect(s2Items.map((item) => item.kind)).toEqual(["fold"]);
    // The fold covers the columns of its run.
    expect(s2Items[0]).toMatchObject({ from: 0, to: 3 });
  });

  it("test_dcb_tc_034_stack_s3_shows_the_second_unit_as_a_node_of_its_own", () => {
    const model = selectDependencyMap(tc034(), NOW);
    expect(model.folds.filter((fold) => fold.lane === "s3")).toEqual([]);
    const view = selectMapView(model);
    const s3 = view.items
      .filter((item) => model.lanes[item.lane]?.id === "s3")
      .map((item) => (item.kind === "node" ? item.node.unit : item.id));
    expect(s3).toEqual(["WU-020", "WU-021", "WU-022"]);
  });

  it("test_dcb_tc_034_an_open_fold_shows_each_unit_of_its_run", () => {
    const model = selectDependencyMap(tc034(), NOW);
    const fold = model.folds[0];
    if (fold === undefined) throw new Error("no fold");
    const view = selectMapView(model, new Set([fold.id]));
    const s2 = view.items
      .filter((item) => model.lanes[item.lane]?.id === "s2")
      .map((item) => item.id);
    expect(s2).toEqual(["WU-010", "WU-011", "WU-012", "WU-013"]);
    // The edges inside the run show once the fold opens, and not before.
    expect(view.links.filter((link) => link.from === "WU-010")).toHaveLength(1);
    expect(selectMapView(model).links.some((link) => link.from === "WU-010")).toBe(false);
  });

  it("test_dcb_tc_034_a_run_of_one_planned_unit_is_no_fold", () => {
    const model = selectDependencyMap(
      recordOf([
        { id: "A", stack: "s1", state: "open" },
        { id: "B", stack: "s1", needs: ["A"] },
      ]),
      NOW,
    );
    expect(model.folds).toEqual([]);
  });

  it("test_dcb_tc_034_a_planned_unit_that_another_stack_needs_breaks_the_run", () => {
    const model = selectDependencyMap(
      recordOf([
        { id: "A", stack: "s1" },
        { id: "B", stack: "s1", needs: ["A"] },
        { id: "C", stack: "s1", needs: ["B"] },
        { id: "D", stack: "s1", needs: ["C"] },
        { id: "X", stack: "s2", needs: ["B"], state: "open" },
      ]),
      NOW,
    );
    expect(model.folds.map((fold) => fold.units)).toEqual([["C", "D"]]);
  });
});

describe("DCB-TC-035: offer no merge on the map for a layer that cannot merge", () => {
  it("test_dcb_tc_035_wu_003_ready_on_a_layer_that_is_not_merged_has_no_offer_and_says_why", () => {
    // In the running fixture, WU-003 is ready on the layer of WU-002, which
    // is not merged.
    const model = selectDependencyMap(fixture(), NOW);
    const wu003 = node(model, "WU-003");
    expect(wu003.state).toBe("ready");
    expect(wu003.merge).toBeNull();
    expect(wu003.cannot).toBe("WU-003 cannot merge now: WU-002 must merge first.");
  });

  it("test_dcb_tc_035_a_layer_that_can_merge_has_the_offer_and_no_reason", () => {
    const model = selectDependencyMap(fixture(), NOW);
    const wu002 = node(model, "WU-002");
    expect(wu002.merge).toMatchObject({
      unit: "WU-002",
      url: "https://github.com/demo/demo/pull/412",
    });
    expect(wu002.cannot).toBeNull();
  });

  it("test_dcb_tc_035_each_other_unit_says_why_it_cannot_merge", () => {
    const model = selectDependencyMap(fixture(), NOW);
    expect(node(model, "WU-001").cannot).toBe("The record shows WU-001 as merged.");
    expect(node(model, "WU-004").cannot).toBe("WU-004 cannot merge now: waits for the forge.");
    expect(node(model, "WU-005").cannot).toBe("WU-005 cannot merge now: it waits for WU-004.");
    expect(node(model, "WU-006").cannot).toBe("WU-006 cannot merge now: it waits for WU-005.");
    // A gate has no layer, so no pull request.
    const gate = selectDependencyMap(recordOf([{ id: "G-1", stack: null }]), NOW);
    expect(node(gate, "G-1").cannot).toBe("G-1 cannot merge now: it has no layer on the forge.");
  });

  it("test_dcb_tc_035_a_layer_with_no_valid_url_keeps_its_offer_with_no_url", () => {
    const model = selectDependencyMap(
      recordOf([
        {
          id: "WU-002",
          stack: "s1",
          state: "ready",
          layer: { pr: { number: 412, url: "https://example.com/demo/roubo/pull/412" } },
        },
      ]),
      NOW,
    );
    expect(node(model, "WU-002").merge).toMatchObject({ unit: "WU-002", url: null });
  });
});

describe("DCB-TC-036: the path of a selected unit in text", () => {
  // WU-005 needs WU-002 of another stack and WU-004 of its own; WU-002 can
  // merge, and WU-006 needs WU-005.
  function tc036(): DeliveryV3Record {
    return recordOf([
      { id: "WU-001", stack: "s1", state: "merged" },
      { id: "WU-002", stack: "s1", needs: ["WU-001"], state: "ready", layer: { pr: PR(412) } },
      { id: "WU-004", stack: "s2", needs: ["WU-001"], state: "merged" },
      { id: "WU-005", stack: "s2", needs: ["WU-004", "WU-002"], state: "open" },
      { id: "WU-006", stack: "s2", needs: ["WU-005"] },
      { id: "WU-009", stack: "s3", needs: ["WU-006"] },
    ]);
  }

  it("test_dcb_tc_036_names_each_unit_it_needs_that_is_not_merged", () => {
    const model = selectDependencyMap(tc036(), NOW);
    const wu005 = node(model, "WU-005");
    expect(wu005.needs).toEqual(["WU-004", "WU-002"]);
    expect(wu005.openNeeds).toEqual(["WU-002"]);
    expect(needsText(wu005)).toBe("WU-002");
    expect(needsText(node(model, "WU-002"))).toBe(NEEDS_NOTHING_TEXT);
  });

  it("test_dcb_tc_036_names_each_unit_that_needs_it_with_the_count_in_other_stacks", () => {
    const model = selectDependencyMap(tc036(), NOW);
    expect(node(model, "WU-002").downstream).toEqual(["WU-005", "WU-006", "WU-009"]);
    expect(neededByCountText(model, node(model, "WU-002"))).toBe("3 units, 3 in other stacks");
    expect(neededByCountText(model, node(model, "WU-005"))).toBe("2 units, 1 in other stacks");
    expect(neededByCountText(model, node(model, "WU-004"))).toBe("3 units, 1 in other stacks");
    expect(neededByCountText(model, node(model, "WU-009"))).toBe(NEEDED_BY_NOTHING_TEXT);
    const chain = selectDependencyMap(
      recordOf([
        { id: "A", stack: "s1" },
        { id: "B", stack: "s1", needs: ["A"] },
      ]),
      NOW,
    );
    expect(neededByCountText(chain, node(chain, "A"))).toBe("1 unit, all in s1");
  });

  it("test_dcb_tc_036_marks_the_path_of_the_selected_unit_and_no_other_edge", () => {
    const model = selectDependencyMap(tc036(), NOW);
    const view = selectMapView(model);
    const path = selectMapPath(model, "WU-005");
    expect(path).not.toBeNull();
    const hot = view.links
      .filter((link) => onPath(path, link))
      .map((link) => `${link.from}>${link.to}`)
      .sort();
    expect(hot).toEqual(
      [
        "WU-001>WU-002",
        "WU-001>WU-004",
        "WU-002>WU-005",
        "WU-004>WU-005",
        "WU-005>WU-006",
        "WU-006>WU-009",
      ].sort(),
    );
    expect(selectMapPath(model, null)).toBeNull();
    expect(selectMapPath(model, "WU-404")).toBeNull();
  });

  it("test_dcb_tc_036_marks_an_edge_from_a_merged_unit", () => {
    const model = selectDependencyMap(tc036(), NOW);
    const links = selectMapView(model).links;
    expect(links.find((link) => link.from === "WU-001" && link.to === "WU-002")?.merged).toBe(true);
    expect(links.find((link) => link.from === "WU-002" && link.to === "WU-005")?.merged).toBe(
      false,
    );
  });

  it("test_dcb_tc_036_puts_the_items_in_the_order_of_the_work", () => {
    const model = selectDependencyMap(tc036(), NOW);
    const items = selectMapView(model).items;
    const columns = items.map((item) => item.from);
    expect(columns).toEqual([...columns].sort((a, b) => a - b));
  });
});

describe("DCB-TC-033: find on the map why a unit waits", () => {
  it("test_dcb_tc_033_wu_005_waits_for_wu_002_and_wu_002_can_merge", () => {
    const model = selectDependencyMap(
      recordOf([
        { id: "WU-002", stack: "s1", state: "ready", layer: { pr: PR(412) } },
        { id: "WU-004", stack: "s2", state: "merged" },
        { id: "WU-005", stack: "s2", needs: ["WU-004", "WU-002"], state: "open" },
      ]),
      NOW,
    );
    expect(node(model, "WU-005").openNeeds).toEqual(["WU-002"]);
    expect(node(model, "WU-002").neededBy).toEqual(["WU-005"]);
    expect(node(model, "WU-002").merge?.url).toBe("https://github.com/demo/roubo/pull/412");
  });
});
