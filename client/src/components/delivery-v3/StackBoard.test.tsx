// The stack board of the v3 Delivery tab: the demonstration of DCB-WU-002
// over the record fixture of contract 3.0.0, and the cases of the
// board that a component can show (DCB-TC-006, DCB-TC-009, DCB-TC-026,
// DCB-TC-027, DCB-TC-028, DCB-TC-029, DCB-TC-030, DCB-TC-120). The layout at
// 1440 by 900 pixels is checked in the built app by
// e2e/e2e-flow/delivery-v3-board.spec.ts.
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import StackBoard from "./StackBoard";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3Layer, v3RecordWithStacks } from "../../../../shared/test/delivery-v3";
import { secondsAfter } from "../../../../shared/test/time";
import { unitElement } from "../../test/delivery-v3";

const NOW = "2026-12-15T09:40:00Z";

function board(record: DeliveryV3Record, onSelect = vi.fn()) {
  return render(<StackBoard record={record} now={NOW} onSelect={onSelect} />);
}

function column(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-stack="${id}"]`);
  if (found === null) throw new Error(`no column ${id}`);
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
    board(deliveryV3Record());
    expect(columnIds()).toEqual(["s1", "s2"]);
    // The list is reversed on screen (flex-col-reverse): the first layer of the
    // record stands lowest, on the trunk.
    expect(unitsOf("s1")).toEqual(["WU-002", "WU-003"]);
    expect(unitsOf("s2")).toEqual(["WU-004", "WU-005"]);
    expect(column("s1").querySelector("ol")?.className).toContain("flex-col-reverse");
    expect(within(unitElement("WU-002")).getByTestId("layer-state")).toHaveTextContent("ready");
    expect(within(unitElement("WU-004")).getByTestId("layer-state")).toHaveTextContent("published");
    expect(within(unitElement("WU-005")).getByTestId("layer-state")).toHaveTextContent("open");
    // One trunk closes the board, with each merged unit of the record.
    expect(screen.getAllByTestId("board-trunk")).toHaveLength(1);
    expect(screen.getByTestId("board-trunk")).toHaveTextContent("trunk");
    expect(screen.getByTestId("board-trunk")).toHaveAttribute("data-merged", "WU-001");
    expect(screen.getByRole("region", { name: "Stacks" })).toHaveTextContent(
      "the lowest layer stands on the trunk",
    );
    expect(unitElement("WU-002")).toHaveAttribute("data-can-merge", "true");
    expect(unitElement("WU-003")).toHaveAttribute("data-can-merge", "false");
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
    const wait = within(unitElement("WU-002")).getByTestId("layer-wait");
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
    expect(within(unitElement("WU-002")).getByTestId("layer-wait")).toHaveTextContent(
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
    expect(within(unitElement("WU-003")).getByTestId("layer-merge-first")).toHaveTextContent(
      "WU-002 must merge first",
    );
    expect(within(unitElement("WU-008")).getByTestId("layer-merge-first")).toHaveTextContent(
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
    expect(within(unitElement("WU-003")).getByTestId("layer-merge-first")).toHaveTextContent(
      "the kernel must still move it onto the trunk",
    );
  });

  it("test_dcb_tc_028_opens_at_the_trunk_once_keeps_the_scroll_position_and_keeps_the_stack_names_on_top", () => {
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(2400);
    const { rerender } = board(deliveryV3Record());
    const scroller = screen.getByTestId("stack-board-scroll");
    expect(scroller.scrollTop).toBe(2400);
    expect(scroller.className).toContain("overflow-auto");

    // The operator scrolls up, and the kernel writes a new record.
    scroller.scrollTop = 300;
    const next = { ...deliveryV3Record(), seq: 99 };
    rerender(<StackBoard record={next} now={NOW} onSelect={vi.fn()} />);
    expect(screen.getByTestId("stack-board-scroll")).toBe(scroller);
    expect(scroller.scrollTop).toBe(300);

    for (const name of screen.getAllByTestId("stack-name")) {
      expect(name.className).toContain("sticky");
      expect(name.className).toContain("top-0");
    }
    scrollHeight.mockRestore();
  });

  it("opens at the trunk once it has a height, after a mount behind another tab", () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(0);
    const { rerender } = board(deliveryV3Record());
    scrollHeight.mockReturnValue(2400);
    rerender(<StackBoard record={deliveryV3Record()} now={NOW} onSelect={vi.fn()} />);
    expect(screen.getByRole("group", { name: "Stacks on the trunk" }).scrollTop).toBe(2400);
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
    const fold = within(column("s2")).getByRole("button", { name: "+5 planned" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(within(column("s1")).queryByTestId("stack-fold")).toBeNull();

    await user.click(fold);
    expect(unitsOf("s2")).toEqual(["WU-020", ...planned]);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(fold).toHaveTextContent("Fold 5 planned");

    rerender(<StackBoard record={record(11)} now={NOW} onSelect={vi.fn()} />);
    expect(unitsOf("s2")).toEqual(["WU-020", ...planned]);
  });

  it("names the last eight merged units in the order of the record, and counts the rest", () => {
    const units = Array.from({ length: 10 }, (_, i) => `WU-${String(i + 1).padStart(3, "0")}`);
    board(v3RecordWithStacks([{ id: "s1", layers: units.map((unit) => v3Layer(unit, "merged")) }]));
    const trunk = screen.getByTestId("board-trunk");
    expect(trunk).toHaveTextContent("10 merged");
    expect(
      [...trunk.querySelectorAll(".font-mono")].map((unit) => unit.textContent).slice(-8),
    ).toEqual(units.slice(2));
    expect(trunk).toHaveTextContent("and 2 more");
    // The full list is in the title of the line.
    expect(trunk).toHaveAttribute("title", units.join(", "));
  });

  it("test_dcb_tc_030_shows_a_stack_with_no_open_layer_and_a_delivery_with_one_layer", () => {
    const { rerender } = board(
      v3RecordWithStacks([
        { id: "s1", layers: [v3Layer("WU-001", "merged"), v3Layer("WU-002", "merged")] },
      ]),
    );
    expect(within(column("s1")).getByTestId("stack-no-open")).toHaveTextContent("No open layer");
    expect(column("s1")).toHaveAttribute("data-merged", "WU-001 WU-002");
    expect(screen.getByTestId("board-trunk")).toHaveTextContent("2 merged");
    // The trunk names the merged units in the order of the record: the
    // record holds no time of a merge.
    expect(
      [...screen.getByTestId("board-trunk").querySelectorAll(".font-mono")]
        .map((unit) => unit.textContent)
        .slice(-2),
    ).toEqual(["WU-001", "WU-002"]);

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
    const base = deliveryV3Record();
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
    expect(within(unitElement("WU-003")).getByTestId("layer-state")).toHaveTextContent("ready");
    expect(screen.getByTestId("board-trunk")).toHaveAttribute(
      "data-merged",
      expect.stringContaining("WU-002"),
    );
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
    const owed = (unit: string) => within(unitElement(unit)).queryByTestId("layer-owed");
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
    const record = deliveryV3Record();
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
    const title = within(unitElement("WU-005")).getByTestId("layer-title");
    expect(title).toHaveAttribute("title", long);
    expect(title.className).toContain("line-clamp-2");
    // The title is the control of the layer; the card is none.
    await user.click(
      within(unitElement("WU-005")).getByRole("button", { name: `Open WU-005: ${long}` }),
    );
    expect(onSelect).toHaveBeenCalledWith("WU-005");
  });

  it("shows the model and the effort of a layer with no pull request, and the pull request with its checks otherwise", () => {
    const { rerender } = board(deliveryV3Record());
    // The layer whose agent runs is the live one.
    expect(unitElement("WU-005")).toHaveAttribute("data-live", "true");
    expect(unitElement("WU-005").querySelector(".animate-status-pulse")).not.toBeNull();
    expect(unitElement("WU-004")).toHaveAttribute("data-live", "false");

    const record = deliveryV3Record();
    record.host.agents = [];
    rerender(<StackBoard record={record} now={NOW} onSelect={vi.fn()} />);
    // WU-005 has no pull request and no agent: the layer names the setting of the plan.
    expect(within(unitElement("WU-005")).getByTestId("layer-agent")).toHaveTextContent(
      "model-a, medium",
    );
    expect(within(unitElement("WU-005")).queryByTestId("layer-checks")).toBeNull();
    // WU-004 is published: the layer shows its pull request and its checks.
    expect(within(unitElement("WU-004")).getByTestId("layer-checks")).toHaveTextContent(/^#\d+/);
    expect(within(unitElement("WU-004")).queryByTestId("layer-agent")).toBeNull();
  });

  it("dcb_fr_080_shows_each_agent_of_a_unit_with_the_wait_that_no_agent_ends", () => {
    const record = v3RecordWithStacks([
      {
        id: "s1",
        layers: ["paused", "conflict"].map((reason, index) =>
          v3Layer(`WU-00${index + 1}`, "open", {
            owed: { kind: "resolve", by: "coder", round: 1, limit: 3 },
            wait: { reason, since: NOW, on: [] },
          }),
        ),
      },
    ]);
    const agent = { role: "coder", kind: "running" as const, since: NOW, resumed: false };
    record.host.agents = [
      { ...agent, dispatch: "d-1", unit: "WU-001" },
      { ...agent, dispatch: "d-2", unit: "WU-001", role: "helper" },
      { ...agent, dispatch: "d-3", unit: "WU-002" },
    ];
    board(record);
    const paused = within(unitElement("WU-001"));
    expect(paused.getAllByTestId("agent-does").map((one) => one.textContent)).toEqual([
      "Resolves a conflict, round 1 of 3",
      "Helps another agent",
    ]);
    expect(paused.getByText(/^waits while the delivery is paused/)).toBeInTheDocument();
    // The agent of WU-002 resolves the conflict, so the layer says it once.
    const conflict = within(unitElement("WU-002"));
    expect(conflict.getByText("Resolves a conflict, round 1 of 3")).toBeInTheDocument();
    expect(conflict.queryByText(/^waits for a conflict/)).toBeNull();
  });

  it("dcb_fr_080_marks_no_layer_live_once_the_host_stopped", () => {
    render(
      <StackBoard record={deliveryV3Record()} now={secondsAfter(NOW, 600)} onSelect={vi.fn()} />,
    );
    const layer = unitElement("WU-005");
    expect(layer).toHaveAttribute("data-live", "false");
    expect(within(layer).getByText(/^Host stopped\. Last known: /)).toBeInTheDocument();
    expect(layer.querySelector(".animate-status-pulse")).toBeNull();
  });

  it.each([
    ["pending", "checks pending"],
    ["failed", "checks failed"],
    ["none", "no checks"],
  ] as const)("says in words that the checks of a pull request are %s", (checks, text) => {
    const pr = { number: 412, url: "https://github.com/demo/roubo/pull/412" };
    board(
      v3RecordWithStacks([{ id: "s1", layers: [v3Layer("WU-002", "published", { pr, checks })] }]),
    );
    const shown = within(unitElement("WU-002")).getByTestId("layer-checks");
    expect(within(shown).getByText(text)).toBeVisible();
    expect(within(shown).getByText("#412")).toBeVisible();
  });

  it("dcb_fr_056_says_that_the_operator_can_merge_while_no_host_runs_or_the_ledger_is_held", () => {
    const record = deliveryV3Record();
    const live = { ...record, host: { ...record.host, run_seen_at: NOW } };
    const { rerender } = board(live);
    expect(screen.queryByTestId("layer-merge-held")).toBeNull();

    // A stopped host: the layer that can merge keeps its button, and says so.
    rerender(
      <StackBoard
        record={{ ...record, host: { ...record.host, run_seen_at: "2026-12-15T09:30:00Z" } }}
        now={NOW}
        onSelect={vi.fn()}
      />,
    );
    const stopped = within(unitElement("WU-002"));
    expect(stopped.getByTestId("layer-merge-held")).toHaveTextContent(
      "You can merge now. The kernel moves the layers above when a host runs again.",
    );
    expect(stopped.getByTestId("merge-button")).toBeInTheDocument();
    // A layer that cannot merge says nothing of it.
    expect(within(unitElement("WU-003")).queryByTestId("layer-merge-held")).toBeNull();

    // A wound-down delivery has no host either.
    rerender(<StackBoard record={{ ...live, phase: "wound_down" }} now={NOW} onSelect={vi.fn()} />);
    expect(within(unitElement("WU-002")).getByTestId("layer-merge-held")).toHaveTextContent(
      "when a host runs again",
    );

    // A changed ledger with a live host: the layers move at the accept.
    rerender(
      <StackBoard
        record={{
          ...live,
          ledger: {
            pending: { digest: "b81d07c", since: NOW, error: null, changes: [] },
            repairs: 0,
          },
        }}
        now={NOW}
        onSelect={vi.fn()}
      />,
    );
    expect(within(unitElement("WU-002")).getByTestId("layer-merge-held")).toHaveTextContent(
      "You can merge now. The kernel moves the layers above when you accept the ledger.",
    );
    expect(within(unitElement("WU-002")).getByTestId("merge-button")).toBeInTheDocument();
  });

  it("dcb_fr_056_counts_on_from_the_time_of_the_view_and_names_the_stop_with_no_new_read", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    try {
      const record = deliveryV3Record();
      // The last beat is 100 seconds before the time of the view.
      const seen = new Date(Date.parse(NOW) - 100_000).toISOString();
      board({ ...record, host: { ...record.host, run_seen_at: seen } });
      expect(screen.queryByTestId("layer-merge-held")).toBeNull();
      act(() => vi.advanceTimersByTime(21_000));
      expect(within(unitElement("WU-002")).getByTestId("layer-merge-held")).toHaveTextContent(
        "when a host runs again",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
