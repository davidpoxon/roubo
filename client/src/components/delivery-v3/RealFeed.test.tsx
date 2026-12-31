// DCB-TC-002, step 3: the Delivery tab of the record of the feed of a real
// delivery of the new core (DCB-WU-010). Each stack, layer state, wait reason,
// decision and cost equals the record. The feed is the recorded feed of the
// delivery 20261215-8e1f (DCB-WU-020). The reader and the endpoint half of the
// case runs in server/routes/delivery-v3-real-feed.int.test.ts, which also says
// how the feed was recorded.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { usdText } from "@roubo/shared/delivery-v3/selectors/cost-time";
import { selectDecisionCards } from "@roubo/shared/delivery-v3/selectors/decisions";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";
import { v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

const here = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.resolve(here, "../../../../shared/delivery-v3/fixtures/real-feed/record.json");

function feedRecord(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

describe("DCB-TC-002: read the feed of a real delivery of the new core", () => {
  it("test_dcb_tc_002_each_stack_layer_state_and_wait_reason_equals_the_record", () => {
    const record = feedRecord();
    renderWithProviders(
      <V3DeliveryTab view={v3View(record)} projectId="demo" benchId={4} countOn={false} />,
    );

    // Each stack is a column; each layer that is not merged shows its state
    // and its wait, and each merged one is counted on the trunk.
    const columns = screen.getAllByTestId("stack-column");
    expect(columns.map((column) => column.getAttribute("data-stack"))).toEqual(
      record.stacks.map((stack) => stack.id),
    );
    for (const stack of record.stacks) {
      const column = columns.find((element) => element.getAttribute("data-stack") === stack.id);
      if (column === undefined) throw new Error(`no column ${stack.id}`);
      for (const layer of stack.layers.filter((each) => each.state === "merged")) {
        expect(column.getAttribute("data-merged")).toContain(layer.unit);
        expect(screen.getByTestId("board-trunk").getAttribute("data-merged")).toContain(layer.unit);
      }
      for (const layer of stack.layers.filter((each) => each.state !== "merged")) {
        const shown = within(column)
          .getAllByTestId("stack-layer")
          .find((element) => element.getAttribute("data-unit") === layer.unit);
        if (shown === undefined) throw new Error(`no layer ${layer.unit}`);
        expect(shown).toHaveAttribute("data-state", layer.state);
        // A layer that can merge shows the wait for the merge in place of a
        // wait for the operator's merge (DCB-WU-029), and a layer with an agent
        // shows what the agent does in place of a wait for it.
        const merges = layer.state === "ready" && layer.base === null;
        const mergeWait = within(shown).queryByTestId("layer-merge-wait")?.textContent ?? "";
        expect(mergeWait.includes("Waits for the merge")).toBe(merges);
        const wait = within(shown).queryByTestId("layer-wait");
        const reason =
          layer.wait === null ||
          (merges && layer.wait.reason === "operator_merge") ||
          (within(shown).queryByTestId("agent-work") !== null && layer.wait.reason === "agent")
            ? null
            : layer.wait.reason;
        expect(wait === null).toBe(reason === null);
        expect(wait?.getAttribute("data-reason") ?? null).toBe(reason);
      }
    }
  });

  it("test_dcb_tc_002_the_cost_and_each_open_decision_of_the_tab_equals_the_record", async () => {
    const record = feedRecord();
    renderWithProviders(
      <V3DeliveryTab view={v3View(record)} projectId="demo" benchId={4} countOn={false} />,
    );

    // The cost of the rail is the cost of the record.
    expect(screen.getByTestId("v3-cost-spent")).toHaveTextContent(usdText(record.cost.spent_usd));

    // The strip counts the decisions that wait for the operator, and the rail
    // lists the ones that an agent or the judge took.
    const { waiting, decided } = selectDecisionCards(record);
    const open = record.decisions.filter(({ status }) => status === "raised" || status === "taken");
    expect(waiting.length + decided.length).toBe(open.length);
    const shown = (testId: string) =>
      screen.queryAllByTestId(testId).map((element) => element.getAttribute("data-decision"));
    expect(shown("decision-card")).toEqual(waiting.slice(0, 1).map((card) => card.id));
    await userEvent.click(screen.getByRole("button", { name: `Show all ${decided.length}` }));
    expect(shown("v3-rail-decision")).toEqual(decided.map((card) => card.id));
  });

  it("test_dcb_tc_002_each_decision_of_the_decisions_screen_equals_the_record", async () => {
    const record = feedRecord();
    renderWithProviders(
      <V3DeliveryTab view={v3View(record)} projectId="demo" benchId={4} countOn={false} />,
    );
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    const cards = screen.getAllByTestId("decision-card");
    expect(
      cards
        .map((card) => [card.getAttribute("data-decision"), card.getAttribute("data-status")])
        .sort(),
    ).toEqual(record.decisions.map((decision) => [decision.id, decision.status]).sort());
  });

  it("test_dcb_tc_002_the_map_has_a_lane_for_each_stack_and_a_node_for_each_unit_of_the_plan", async () => {
    const record = feedRecord();
    renderWithProviders(
      <V3DeliveryTab view={v3View(record)} projectId="demo" benchId={4} countOn={false} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    const lanes = screen.getAllByTestId("map-lane").map((lane) => lane.getAttribute("data-lane"));
    for (const stack of record.stacks) expect(lanes).toContain(stack.id);
    // Each unit of the plan is a node, or a unit of a fold.
    const shown = new Set([
      ...screen.getAllByTestId("map-node").map((node) => node.getAttribute("data-unit")),
      ...screen
        .queryAllByTestId("map-fold")
        .flatMap((fold) => (fold.getAttribute("data-units") ?? "").split(" ")),
    ]);
    for (const unit of record.plan.units) expect(shown).toContain(unit.id);
  });
});
