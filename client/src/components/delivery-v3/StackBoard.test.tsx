// @vitest-environment jsdom
// The stack board of the v3 Delivery tab: the demonstration of DCB-WU-002
// over the record fixture of contract 3.0.0, and the cases of the
// board that a component can show (DCB-TC-006, DCB-TC-009, DCB-TC-026,
// DCB-TC-027, DCB-TC-028, DCB-TC-029, DCB-TC-030, DCB-TC-120). The layout at
// 1440 by 900 pixels is checked in the built app by
// e2e/e2e-flow/delivery-v3-board.spec.ts.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { v3FixtureRecord, v3Layer, v3RecordWithStacks } from "../../test/delivery-v3-fixture";
import StackBoard from "./StackBoard";

const NOW = "2026-12-15T09:40:00Z";

function board(record: DeliveryV3Record, onSelect = vi.fn()) {
  return render(<StackBoard record={record} now={NOW} onSelect={onSelect} />);
}

function column(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-stack="${id}"]`);
  if (found === null) throw new Error(`no column ${id}`);
  return found;
}

function layerItem(unit: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-unit="${unit}"]`);
  if (found === null) throw new Error(`no layer ${unit}`);
  return found;
}

function unitsOf(id: string): string[] {
  return [...column(id).querySelectorAll("[data-unit]")].map(
    (element) => element.getAttribute("data-unit") ?? "",
  );
}

function columnIds(): string[] {
  return [...document.querySelectorAll("[data-stack]")].map(
    (element) => element.getAttribute("data-stack") ?? "",
  );
}

describe("StackBoard", () => {
  it("shows each stack of the record fixture as a column on the trunk, with the layers up from the trunk in record order and each state", () => {
    board(v3FixtureRecord());
    expect(columnIds()).toEqual(["s1", "s2"]);
    // The list is reversed on screen (flex-col-reverse): the first layer of the
    // record stands lowest, on the trunk.
    expect(unitsOf("s1")).toEqual(["WU-002", "WU-003"]);
    expect(unitsOf("s2")).toEqual(["WU-004", "WU-005"]);
    expect(column("s1").querySelector("ol")?.className).toContain("flex-col-reverse");
    expect(within(layerItem("WU-002")).getByTestId("layer-state")).toHaveTextContent("ready");
    expect(within(layerItem("WU-004")).getByTestId("layer-state")).toHaveTextContent("published");
    expect(within(layerItem("WU-005")).getByTestId("layer-state")).toHaveTextContent("open");
    expect(within(column("s1")).getByTestId("stack-trunk")).toHaveTextContent("trunk");
    expect(layerItem("WU-002")).toHaveAttribute("data-can-merge", "true");
    expect(layerItem("WU-003")).toHaveAttribute("data-can-merge", "false");
  });

  it("test_dcb_tc_026_shows_the_wait_as_text_with_its_age_and_what_it_waits_on", () => {
    board(
      v3RecordWithStacks([
        {
          id: "s1",
          layers: [
            v3Layer("WU-002", "published", {
              wait: {
                reason: "ledger_change",
                since: "2026-12-15T09:34:00Z",
                on: ["WU-001", "test"],
              },
            }),
          ],
        },
      ]),
    );
    const wait = within(layerItem("WU-002")).getByTestId("layer-wait");
    expect(wait).toHaveTextContent(
      "waits for you to accept a change of the ledger · 6 min ago · on WU-001, test",
    );
    expect(wait).not.toHaveTextContent("ledger_change");
    expect(within(wait).getByTestId("layer-wait-age")).toHaveAttribute(
      "dateTime",
      "2026-12-15T09:34:00Z",
    );
  });

  it("test_dcb_tc_006_shows_an_unknown_wait_reason_by_its_name", () => {
    board(
      v3RecordWithStacks(
        [
          {
            id: "s1",
            layers: [
              v3Layer("WU-002", "published", {
                wait: { reason: "reviewer_queue", since: NOW, on: [] },
              }),
            ],
          },
        ],
        { contract: "3.4.0" },
      ),
    );
    expect(within(layerItem("WU-002")).getByTestId("layer-wait")).toHaveTextContent(
      "waits: reviewer_queue",
    );
  });

  it("test_dcb_tc_027_names_the_layers_that_must_merge_first_and_the_move_the_kernel_owes", () => {
    const { rerender } = board(
      v3RecordWithStacks([
        {
          id: "s1",
          layers: [v3Layer("WU-002", "ready"), v3Layer("WU-003", "ready", { base: "WU-002" })],
        },
        { id: "s2", layers: [v3Layer("WU-007", "published")] },
        { id: "s3", layers: [v3Layer("WU-008", "ready", { base: "WU-007" })] },
      ]),
    );
    expect(within(layerItem("WU-003")).getByTestId("layer-merge-first")).toHaveTextContent(
      "WU-002 must merge first",
    );
    expect(within(layerItem("WU-008")).getByTestId("layer-merge-first")).toHaveTextContent(
      "WU-007 of s2 must merge first",
    );
    rerender(
      <StackBoard
        record={v3RecordWithStacks([
          {
            id: "s1",
            layers: [v3Layer("WU-002", "merged"), v3Layer("WU-003", "ready", { base: "WU-002" })],
          },
        ])}
        now={NOW}
        onSelect={vi.fn()}
      />,
    );
    expect(within(layerItem("WU-003")).getByTestId("layer-merge-first")).toHaveTextContent(
      "the kernel must still move it onto the trunk",
    );
  });

  it("test_dcb_tc_028_opens_at_the_trunk_once_keeps_the_scroll_position_and_keeps_the_stack_names_on_top", () => {
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(2400);
    const { rerender } = board(v3FixtureRecord());
    const scroller = screen.getByTestId("stack-board-scroll");
    expect(scroller.scrollTop).toBe(2400);
    expect(scroller.className).toContain("overflow-auto");

    // The operator scrolls up, and the kernel writes a new record.
    scroller.scrollTop = 300;
    const next = { ...v3FixtureRecord(), seq: 99 };
    rerender(<StackBoard record={next} now={NOW} onSelect={vi.fn()} />);
    expect(screen.getByTestId("stack-board-scroll")).toBe(scroller);
    expect(scroller.scrollTop).toBe(300);

    for (const name of screen.getAllByTestId("stack-name")) {
      expect(name.className).toContain("sticky");
      expect(name.className).toContain("top-0");
    }
    scrollHeight.mockRestore();
  });

  it("test_dcb_tc_029_puts_the_stacks_that_can_merge_first_and_keeps_the_fold_open_across_records", async () => {
    const user = userEvent.setup();
    const planned = ["WU-021", "WU-022", "WU-023", "WU-024", "WU-025", "WU-026"];
    const record = (seq: number) =>
      v3RecordWithStacks(
        [
          {
            id: "s1",
            layers: [v3Layer("WU-010", "open"), v3Layer("WU-011", "ready", { base: "WU-010" })],
          },
          {
            id: "s2",
            layers: [
              v3Layer("WU-020", "ready"),
              ...planned.map((unit) => v3Layer(unit, "planned", { base: "WU-020" })),
            ],
          },
        ],
        { seq },
      );
    const { rerender } = board(record(10));
    expect(columnIds()).toEqual(["s2", "s1"]);
    expect(unitsOf("s2")).toEqual(["WU-020", "WU-021"]);
    const fold = within(column("s2")).getByRole("button", { name: "5 more planned" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(within(column("s1")).queryByTestId("stack-fold")).toBeNull();

    await user.click(fold);
    expect(unitsOf("s2")).toEqual(["WU-020", ...planned]);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(fold).toHaveTextContent("Fold 5 planned");

    rerender(<StackBoard record={record(11)} now={NOW} onSelect={vi.fn()} />);
    expect(unitsOf("s2")).toEqual(["WU-020", ...planned]);
  });

  it("test_dcb_tc_030_shows_a_stack_with_no_open_layer_and_a_delivery_with_one_layer", () => {
    const { rerender } = board(
      v3RecordWithStacks([
        { id: "s1", layers: [v3Layer("WU-001", "merged"), v3Layer("WU-002", "merged")] },
      ]),
    );
    expect(within(column("s1")).getByTestId("stack-no-open")).toHaveTextContent("No open layer");
    expect(within(column("s1")).getByTestId("stack-trunk")).toHaveTextContent("2 merged");
    expect(within(column("s1")).getByTestId("stack-trunk")).toHaveTextContent("WU-002, WU-001");

    rerender(
      <StackBoard
        record={v3RecordWithStacks([{ id: "s1", layers: [v3Layer("WU-001", "planned")] }])}
        now={NOW}
        onSelect={vi.fn()}
      />,
    );
    expect(columnIds()).toEqual(["s1"]);
    expect(unitsOf("s1")).toEqual(["WU-001"]);
    expect(screen.queryByTestId("stack-fold")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("test_dcb_tc_009_shows_the_facts_of_the_last_record_with_no_event", () => {
    const base = v3FixtureRecord();
    const { rerender } = board({ ...base, seq: 3 });
    const second = v3RecordWithStacks(
      [
        {
          id: "s1",
          layers: [v3Layer("WU-002", "ready"), v3Layer("WU-003", "published", { base: "WU-002" })],
        },
      ],
      { seq: 5 },
    );
    rerender(<StackBoard record={second} now={NOW} onSelect={vi.fn()} />);
    const third = v3RecordWithStacks(
      [
        {
          id: "s1",
          layers: [v3Layer("WU-002", "merged"), v3Layer("WU-003", "ready", { base: null })],
        },
      ],
      { seq: 11 },
    );
    rerender(<StackBoard record={third} now={NOW} onSelect={vi.fn()} />);
    expect(columnIds()).toEqual(["s1"]);
    expect(unitsOf("s1")).toEqual(["WU-003"]);
    expect(within(layerItem("WU-003")).getByTestId("layer-state")).toHaveTextContent("ready");
    expect(within(column("s1")).getByTestId("stack-trunk")).toHaveTextContent("1 merged");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("test_dcb_tc_120_shows_the_obligation_of_each_open_layer_and_none_on_a_planned_layer", () => {
    const record = v3RecordWithStacks([
      {
        id: "s1",
        layers: [
          v3Layer("WU-001", "open", { owed: { kind: "code", by: "coder", round: 2, limit: 3 } }),
          v3Layer("WU-002", "published", {
            base: "WU-001",
            owed: { kind: "rework", by: "coder", round: 1, limit: 3 },
          }),
          v3Layer("WU-006", "planned", { base: "WU-002" }),
        ],
      },
      {
        id: "s2",
        layers: [
          v3Layer("WU-003", "published", {
            owed: { kind: "forge", by: "forge", round: 0, limit: 3 },
          }),
          v3Layer("WU-004", "ready", {
            base: "WU-003",
            owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
          }),
          v3Layer("WU-005", "conflict", {
            base: "WU-004",
            owed: { kind: "decide", by: "operator", round: 3, limit: 3 },
          }),
        ],
      },
    ]);
    const owed = (unit: string) => within(layerItem(unit)).queryByTestId("layer-owed");
    const { rerender } = board(record);
    expect(owed("WU-001")).toHaveTextContent("owes code · coder, round 2 of 3");
    expect(owed("WU-002")).toHaveTextContent("owes rework · coder, round 1 of 3");
    expect(owed("WU-003")).toHaveTextContent(/^owes forge$/);
    expect(owed("WU-004")).toHaveTextContent(/^owes merge · you$/);
    expect(owed("WU-005")).toHaveTextContent("owes decide · you, round 3 of 3");
    expect(owed("WU-006")).toBeNull();

    rerender(
      <StackBoard
        record={{ ...record, settings: { ...record.settings, round_limit: 4 } }}
        now={NOW}
        onSelect={vi.fn()}
      />,
    );
    expect(owed("WU-001")).toHaveTextContent("owes code · coder, round 2 of 4");
  });

  it("opens the unit view of a pressed layer, and keeps a long title whole in its title", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const long = "Show the stack board with each layer and its wait reason!!";
    const record = v3FixtureRecord();
    board(
      {
        ...record,
        plan: {
          ...record.plan,
          units: record.plan.units.map((unit) =>
            unit.id === "WU-005" ? { ...unit, title: long } : unit,
          ),
        },
      },
      onSelect,
    );
    const title = within(layerItem("WU-005")).getByTestId("layer-title");
    expect(title).toHaveAttribute("title", long);
    expect(title.className).toContain("truncate");
    await user.click(within(layerItem("WU-005")).getByRole("button"));
    expect(onSelect).toHaveBeenCalledWith("WU-005");
  });
});
