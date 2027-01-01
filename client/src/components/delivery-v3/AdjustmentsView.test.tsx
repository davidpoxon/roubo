// The screen "Adjustments" of the v3 Delivery tab (DCB-WU-036): the link of
// the header opens it, one filter selects the state and one the kind, and each
// line opens to the facts of its adjustment (DCB-TC-168, DCB-TC-169,
// DCB-TC-170, DCB-TC-171, DCB-TC-172). The notice has the button "Promote"
// (DCB-WU-037: DCB-TC-174, DCB-TC-175, DCB-TC-176).
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import type {
  DeliveryV3Adjustment,
  DeliveryV3Control,
  DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { localDayClockText } from "@roubo/shared/delivery-v3/selectors/run-time";
import { expectNoAxeFindings } from "../../test/axe";
import { sentV3Controls, v3Tab, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { nextFrame } from "../../test/frames";
import { renderWithProviders } from "../../test/renderWithProviders";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { deliveryAdjustment } from "../../../../shared/test/delivery-v3";
import { writtenControl } from "../../../../shared/delivery-v3/test/written-controls";

const recordOf = (adjustments: DeliveryV3Adjustment[]) =>
  deliveryV3Record({ contract: "3.1.0", adjustments });

const tabOf = (adjustments: DeliveryV3Adjustment[]) => v3Tab(v3View(recordOf(adjustments)));

const link = () => screen.getByRole("button", { name: /^Adjustments/ });
const stateFilter = () => within(screen.getByRole("radiogroup", { name: "State" }));
const kindFilter = () => within(screen.getByRole("radiogroup", { name: "Kind" }));
const chooseState = (name: RegExp) => userEvent.click(stateFilter().getByRole("radio", { name }));
const lines = () => screen.queryAllByTestId("v3-adjustment");
const lineOf = (id: string) => {
  const found = lines().find((line) => line.dataset.adjustment === id);
  if (found === undefined) throw new Error(`no line of ${id}`);
  return found;
};
const toggleOf = (id: string) => within(lineOf(id)).getByRole("button");
const factsOf = (id: string) =>
  within(lineOf(id))
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);

async function openAdjustments(adjustments: DeliveryV3Adjustment[]) {
  const rendered = renderWithProviders(tabOf(adjustments));
  await userEvent.click(link());
  return rendered;
}

const at = (minute: number) => `2026-12-15T09:${String(minute).padStart(2, "0")}:00Z`;

const ONE_OF_EACH = [
  deliveryAdjustment({
    id: "adj-bug",
    kind: "bug",
    effect: "fix_unit",
    author: "operator",
    title: "The strip shows no count",
    at: at(1),
  }),
  deliveryAdjustment({ id: "adj-unit", kind: "unit", effect: "asked", title: "A unit", at: at(2) }),
  deliveryAdjustment({ id: "adj-case", kind: "case", effect: "kept", title: "A case", at: at(3) }),
  deliveryAdjustment({
    id: "adj-plan",
    kind: "plan",
    effect: "proposed",
    title: "A plan",
    at: at(4),
  }),
  deliveryAdjustment({
    id: "adj-finding",
    author: "agent",
    source: "session",
    unit: "WU-003",
    severity: "medium",
    anchor: "src/parser.ts:12",
    title: "A stale name",
    text: "The parser keeps a stale name.",
    decision: "D-1",
    at: at(5),
  }),
];

// Five open adjustments, 125 notices and 23 closed ones.
function manyAdjustments(): DeliveryV3Adjustment[] {
  const many = (count: number, over: Partial<DeliveryV3Adjustment>, name: string) =>
    Array.from({ length: count }, (_, index) =>
      deliveryAdjustment({ ...over, id: `${name}-${index}` }),
    );
  return [
    deliveryAdjustment({ id: "open-1", kind: "plan", effect: "proposed" }),
    deliveryAdjustment({
      id: "open-2",
      kind: "plan",
      effect: "refused",
      title: "Move WU-004",
      reason: "WU-004 is merged.",
    }),
    deliveryAdjustment({ id: "open-3", kind: "unit", effect: "asked" }),
    deliveryAdjustment({ id: "open-4", kind: "bug", effect: "fix_unit" }),
    deliveryAdjustment({ id: "open-5", effect: "issue" }),
    ...many(125, { effect: "notice" }, "notice"),
    ...many(22, { kind: "bug", effect: "met" }, "met"),
    deliveryAdjustment({ id: "issued", effect: "issue", ref: "demo#12" }),
  ];
}

describe("the screen Adjustments", () => {
  it("dcb_tc_169_lists_each_adjustment_with_its_kind_effect_author_time_and_title", async () => {
    await openAdjustments(ONE_OF_EACH);
    await chooseState(/^All/);
    expect(lines().map((line) => line.dataset.adjustment)).toEqual([
      "adj-finding",
      "adj-plan",
      "adj-case",
      "adj-unit",
      "adj-bug",
    ]);
    const time = localDayClockText(at(1), deliveryV3Record().updated_at);
    for (const text of ["bug", "fix unit", "operator", time, "The strip shows no count"]) {
      expect(lineOf("adj-bug")).toHaveTextContent(text);
    }
    expect(lineOf("adj-plan")).toHaveTextContent("no author");

    await userEvent.click(toggleOf("adj-finding"));
    expect(factsOf("adj-finding")).toEqual([
      ["ID", "adj-finding"],
      ["Source", "session"],
      ["Unit", "WU-003"],
      ["Severity", "medium"],
      ["Place", "src/parser.ts:12"],
      ["Text", "The parser keeps a stale name."],
      ["Decision", "D-1"],
    ]);
  });

  it("dcb_tc_170_filters_by_state_and_by_kind_and_keeps_an_opened_entry_open", async () => {
    const adjustments = manyAdjustments();
    renderWithProviders(tabOf(adjustments));
    expect(link()).toHaveTextContent("Adjustments 130");
    expect(link()).toHaveAccessibleName("Adjustments 130: 5 open, 125 findings to review");

    await userEvent.click(link());
    expect(stateFilter().getByRole("radio", { name: "Open 5" })).toBeChecked();
    expect(lines()).toHaveLength(5);
    for (const name of ["Notices 125", "Closed 23", "All 153"]) {
      expect(stateFilter().getByRole("radio", { name })).toBeInTheDocument();
    }

    await userEvent.click(toggleOf("open-2"));
    expect(lineOf("open-2")).toHaveTextContent("Move WU-004");
    expect(factsOf("open-2")).toContainEqual(["Reason", "WU-004 is merged."]);
    expect(within(screen.getByTestId("v3-adjustment-facts")).queryByRole("button")).toBeNull();

    await chooseState(/^All/);
    expect(toggleOf("open-2")).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(kindFilter().getByRole("radio", { name: "finding" }));
    expect(lines()).toHaveLength(127);
  });

  it("dcb_tc_170_an_opened_entry_stays_open_and_keeps_the_focus_when_a_new_record_comes", async () => {
    const adjustments = manyAdjustments();
    const { rerender } = renderWithProviders(tabOf(adjustments));
    await userEvent.click(link());
    await userEvent.click(toggleOf("open-1"));
    const toggle = toggleOf("open-1");
    expect(toggle).toHaveFocus();

    // One more notice, and the kernel confirms the opened plan: it is closed
    // now, and it stays in the list.
    rerender(
      tabOf([
        ...adjustments.map((entry) =>
          entry.id === "open-1" ? { ...entry, effect: "confirmed" } : entry,
        ),
        deliveryAdjustment({ id: "new", at: at(59) }),
      ]),
    );

    expect(toggleOf("open-1")).toBe(toggle);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(stateFilter().getByRole("radio", { name: "Notices 126" })).toBeInTheDocument();
    expect(stateFilter().getByRole("radio", { name: "Open 4" })).toBeInTheDocument();

    // Closed by the operator, its line stays and keeps the focus.
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();

    // A change of the filter drops the entry that the filter does not hold.
    await chooseState(/^Notices/);
    expect(lines().map((line) => line.dataset.adjustment)).not.toContain("open-1");
  });

  it("dcb_tc_171_says_that_no_adjustment_is_open", async () => {
    await openAdjustments(
      Array.from({ length: 182 }, (_, index) => deliveryAdjustment({ id: `adj-${index}` })),
    );
    expect(stateFilter().getByRole("radio", { name: "Open 0" })).toBeChecked();
    expect(
      screen.getByText("No adjustment is open. 182 are under the filter Notices."),
    ).toBeInTheDocument();
    expect(stateFilter().getByRole("radio", { name: "All 182" })).toBeInTheDocument();
  });

  it("dcb_wu_036_drops_a_line_that_was_closed_before_it_left_the_filter", async () => {
    const plan = deliveryAdjustment({ kind: "plan", effect: "proposed" });
    const { rerender } = await openAdjustments([plan]);
    await userEvent.click(toggleOf("adj-1"));
    await userEvent.click(toggleOf("adj-1"));

    rerender(tabOf([{ ...plan, effect: "confirmed" }]));

    expect(lines()).toHaveLength(0);
    expect(screen.getByText("No adjustment is open")).toBeInTheDocument();
  });

  it("dcb_wu_036_puts_the_text_and_the_later_lines_of_a_title_in_the_page_on_opening", async () => {
    await openAdjustments([
      deliveryAdjustment({ effect: "asked", title: "First line\nSecond line", text: "The text." }),
    ]);
    expect(lineOf("adj-1")).not.toHaveTextContent("Second line");
    expect(screen.queryByText("The text.")).toBeNull();
    await userEvent.click(toggleOf("adj-1"));
    expect(lineOf("adj-1")).toHaveTextContent("Second line");
    expect(screen.getByText("The text.")).toBeInTheDocument();
  });

  it("shows the severity of a finding in its closed line", async () => {
    await openAdjustments(ONE_OF_EACH);
    await chooseState(/^All/);
    expect(toggleOf("adj-finding")).toHaveAttribute("aria-expanded", "false");
    expect(toggleOf("adj-finding")).toHaveTextContent("medium");
  });

  it("dcb_wu_036_says_that_no_adjustment_matches_the_filters", async () => {
    await openAdjustments(ONE_OF_EACH);
    await chooseState(/^Notices/);
    await userEvent.click(kindFilter().getByRole("radio", { name: "bug" }));
    expect(screen.getByText("No adjustment matches the filters")).toBeInTheDocument();
  });

  it("dcb_tc_172_shows_a_title_a_text_and_a_place_as_text_only", async () => {
    const markup = "<img src=x onerror=alert(1)> [a link](https://example.com) javascript:alert(1)";
    await openAdjustments([
      deliveryAdjustment({ effect: "asked", title: markup, text: markup, anchor: markup }),
    ]);
    await userEvent.click(toggleOf("adj-1"));
    const line = lineOf("adj-1");
    expect(toggleOf("adj-1")).toHaveTextContent(markup);
    expect(factsOf("adj-1")).toContainEqual(["Text", markup]);
    expect(factsOf("adj-1")).toContainEqual(["Place", markup]);
    expect(within(line).queryByRole("img")).toBeNull();
    expect(within(line).queryByRole("link")).toBeNull();
    expect(line.querySelector("img, a")).toBeNull();
  });

  it("dcb_tc_168_shows_a_kind_and_an_effect_of_a_later_minor_version_by_their_names", async () => {
    renderWithProviders(
      v3Tab(
        v3View(
          deliveryV3Record({
            contract: "3.4.0",
            adjustments: [deliveryAdjustment({ kind: "audit", effect: "queued" })],
          }),
        ),
      ),
    );
    await userEvent.click(link());
    await chooseState(/^All/);
    expect(lineOf("adj-1")).toHaveTextContent("audit");
    expect(lineOf("adj-1")).toHaveTextContent("queued");
    await chooseState(/^Closed/);
    expect(lines()).toHaveLength(1);
  });

  it("dcb_wu_036_has_no_axe_violation_with_an_opened_entry", async () => {
    const { container } = await openAdjustments(ONE_OF_EACH);
    await userEvent.click(toggleOf("adj-plan"));
    expectNoAxeFindings(await axe(container));
  });

  it("dcb_wu_036_the_back_button_returns_to_the_board", async () => {
    await openAdjustments(ONE_OF_EACH);
    expect(link()).toHaveAttribute("aria-current", "page");
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(lines()).toHaveLength(0);
    expect(link()).not.toHaveAttribute("aria-current");
  });

  it("dcb_wu_036_opens_before_the_plan_is_confirmed_and_goes_back_to_the_plan", async () => {
    renderWithProviders(
      v3Tab(v3View({ ...recordOf(ONE_OF_EACH), phase: "awaiting_confirmation" })),
    );
    await userEvent.click(link());
    await userEvent.click(screen.getByRole("button", { name: "Back to the plan" }));
    expect(screen.queryByRole("radiogroup", { name: "State" })).toBeNull();
  });
});

// DCB-WU-037: the button "Promote" of a notice.
describe("the button Promote", () => {
  const NOTICE = deliveryAdjustment({ id: "ADJ-004", effect: "notice", title: "A notice" });
  const DISMISSED = deliveryAdjustment({ id: "ADJ-005", effect: "dismissed", title: "Gone" });

  const promote = (id: string) => within(lineOf(id)).queryByRole("button", { name: "Promote" });
  const stateOfControl = (id: string) => within(lineOf(id)).getByTestId("control-state");

  beforeEach(() => {
    server.answer("POST /projects/:projectId/benches/:benchId/delivery/v3/controls", {
      control_seq: 7,
    });
  });

  async function openNotice() {
    const rendered = await openAdjustments([NOTICE, DISMISSED]);
    await chooseState(/^All/);
    await userEvent.click(toggleOf("ADJ-004"));
    return rendered;
  }

  it("dcb_tc_175_stands_on_a_finding_that_is_a_notice_only", async () => {
    await openAdjustments([
      NOTICE,
      DISMISSED,
      deliveryAdjustment({ id: "bug", kind: "bug", effect: "notice" }),
    ]);
    await chooseState(/^All/);
    for (const id of ["ADJ-004", "ADJ-005", "bug"]) await userEvent.click(toggleOf(id));
    expect(promote("ADJ-004")).toBeInTheDocument();
    expect(promote("ADJ-005")).toBeNull();
    expect(promote("bug")).toBeNull();
  });

  it("dcb_tc_175_sends_one_finding_promote_and_then_takes_no_press", async () => {
    const { rerender } = await openNotice();
    await userEvent.click(promote("ADJ-004") as HTMLElement);

    expect(sentV3Controls()).toEqual([
      { kind: "finding.promote", target: null, data: { adjustment: "ADJ-004" } },
    ]);
    expect(stateOfControl("ADJ-004")).toHaveAttribute("data-control-status", "sent");
    expect(promote("ADJ-004")).toHaveAttribute("aria-disabled", "true");
    expect(promote("ADJ-004")).toHaveFocus();
    await userEvent.click(promote("ADJ-004") as HTMLElement);
    expect(sentV3Controls()).toHaveLength(1);

    // The kernel asks about the finding: the button goes, and its focus goes
    // to the line.
    rerender(tabOf([{ ...NOTICE, effect: "asked", decision: "D-012" }, DISMISSED]));
    expect(promote("ADJ-004")).toBeNull();
    await nextFrame();
    expect(toggleOf("ADJ-004")).toHaveFocus();
    await chooseState(/^Open/);
    expect(factsOf("ADJ-004")).toContainEqual(["Decision", "D-012"]);
  });

  it("dcb_tc_176_shows_a_refused_promotion_with_its_reason_after_a_reload", async () => {
    // A new page: the control comes from the history of the view.
    renderWithProviders(
      v3Tab(
        v3View(
          deliveryV3Record({
            contract: "3.1.0",
            adjustments: [NOTICE],
            controls: {
              handled_seq: 7,
              refused: [{ source: "bench", seq: 7, reason: "finding_decided" }],
            } as DeliveryV3Record["controls"],
          }),
          {
            history: [
              {
                ...writtenControl("finding.promote"),
                control_seq: 7,
                data: { adjustment: "ADJ-004" },
              } as DeliveryV3Control,
            ],
          },
        ),
      ),
    );
    await userEvent.click(link());
    await chooseState(/^Notices/);
    await userEvent.click(toggleOf("ADJ-004"));
    expect(stateOfControl("ADJ-004")).toHaveAttribute("data-control-status", "refused");
    expect(stateOfControl("ADJ-004")).toHaveTextContent("finding_decided");
  });

  it("has Leave it from contract 3.4.0 on, and a finding that was left has Promote only", async () => {
    const adjustments = [NOTICE, { ...DISMISSED, effect: "left" }];
    const { rerender } = renderWithProviders(tabOf(adjustments));
    await userEvent.click(link());
    await chooseState(/^All/);
    for (const id of ["ADJ-004", "ADJ-005"]) await userEvent.click(toggleOf(id));
    const leave = (id: string) => within(lineOf(id)).queryByRole("button", { name: "Leave it" });
    expect(leave("ADJ-004")).toBeNull();

    rerender(v3Tab(v3View(deliveryV3Record({ contract: "3.4.0", adjustments }))));
    expect(leave("ADJ-005")).toBeNull();
    expect(promote("ADJ-005")).toBeInTheDocument();
    await userEvent.click(leave("ADJ-004") as HTMLElement);
    expect(sentV3Controls()).toEqual([
      { kind: "finding.leave", target: null, data: { adjustment: "ADJ-004" } },
    ]);
  });

  it.each(["wound_down", "complete"] as const)(
    "dcb_tc_175_is_not_there_in_the_phase_%s",
    async (phase) => {
      const { rerender } = await openNotice();
      rerender(v3Tab(v3View({ ...recordOf([NOTICE, DISMISSED]), phase })));
      expect(promote("ADJ-004")).toBeNull();
    },
  );

  it("dcb_wu_037_shows_why_the_bench_refused_a_send", async () => {
    server.answer(
      "POST /projects/:projectId/benches/:benchId/delivery/v3/controls",
      refusal(409, { error: "The phase does not permit it", code: "PHASE_REFUSES" }),
    );
    const { rerender } = await openNotice();
    await userEvent.click(promote("ADJ-004") as HTMLElement);
    await within(lineOf("ADJ-004")).findByRole("alert");
    rerender(v3Tab(v3View({ ...recordOf([NOTICE, DISMISSED]), phase: "wound_down" })));
    expect(within(lineOf("ADJ-004")).getByRole("alert")).toHaveTextContent(
      "The phase does not permit it",
    );
  });

  it("dcb_tc_174_promotes_with_the_keyboard", async () => {
    const { container } = await openNotice();
    await userEvent.tab();
    expect(promote("ADJ-004")).toHaveFocus();
    expectNoAxeFindings(await axe(container));
    await userEvent.keyboard("{Enter}");
    expect(sentV3Controls()).toHaveLength(1);
  });
});
