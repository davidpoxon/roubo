// The `steer` screen of the v3 Delivery tab (DCB-WU-012, DCB-TC-086): a
// steering note goes to the kernel as a `steering.note` for the chosen units,
// or for each unit with an empty `units`, and each note shows the directive
// that the kernel wrote from it. It withdraws a live directive with a
// `steering.withdraw` (DCB-TC-180, DCB-TC-181, DCB-TC-191).
import { localClockText } from "@roubo/shared/delivery-v3/selectors/run-time";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { expectNoAxeFindings } from "../../test/axe";
import { renderWithProviders } from "../../test/renderWithProviders";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3View, v3Tab, sentV3Controls, unitElement } from "../../test/delivery-v3";
import { v3Control } from "../../../../shared/test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

const SEND_DELIVERY_V3_CONTROL = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

const AT = "2026-12-15T09:40:00Z";
// The local hour and minute of a time, as the bench shows it, so the case
// holds in any time zone.
const NOTE_CLOCK = localClockText(AT);

const boxOf = (unit: string) => within(unitElement(unit)).getByRole("checkbox");

async function chooseUnit(unit: string) {
  await userEvent.click(boxOf(unit));
}

// The checkbox "Each unit" has the value `*` in the group of the units.
const EACH = "*";

async function sendNote(note: string, units: string[]) {
  await userEvent.click(screen.getByLabelText("Note"));
  await userEvent.paste(note);
  for (const unit of units) await chooseUnit(unit);
  await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
  await waitFor(() => expect(screen.getByLabelText("Note")).toHaveValue(""));
}

describe("the directive of a note of another day", () => {
  it("names the day of the note, from the time of the view", async () => {
    // Built from local calendar parts, so the case holds in any time zone.
    const sentAt = new Date(2026, 11, 16, 9, 20).toISOString();
    const viewAt = new Date(2026, 11, 18, 8, 0).toISOString();
    renderWithProviders(
      v3Tab(
        v3View(
          deliveryV3Record({
            updated_at: viewAt,
            controls: { handled_seq: 1, refused: [] },
            directives: [
              {
                id: "dir-1",
                source: "bench",
                seq: 1,
                text: "WU-003 lays out the stacks in one row.",
                units: ["WU-003"],
                at: sentAt,
                withdrawn_at: null,
              },
            ],
          }),
          {
            history: [
              {
                ...v3Control(1, "steering.note", {
                  note: "Lay out the stacks in one row",
                  units: ["WU-003"],
                }),
                at: sentAt,
              },
            ],
            controls: [],
          },
        ),
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(screen.getByTestId("steer-directive-from")).toHaveTextContent(
      "from your note of 16 Dec, 09:20, WU-003",
    );
  });
});

describe("the steer view (the demonstration)", () => {
  it("dcb_wu_012_the_steer_view_of_a_running_record_sends_a_note_to_wu_003_and_shows_the_directive_with_its_note", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const { rerender } = renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    const region = document.querySelector('[data-region="steer"]');
    expect(region).not.toBeNull();
    // The units that a note can reach: WU-001 is merged, so the row has no
    // box for it.
    expect(
      screen.getAllByTestId("steer-unit").map((unit) => unit.getAttribute("data-unit")),
    ).toEqual(["WU-002", "WU-003", "WU-004", "WU-005", "WU-006"]);

    await sendNote("Lay out the stacks in one row", ["WU-003"]);
    expect(sentV3Controls()).toEqual([
      {
        kind: "steering.note",
        target: null,
        data: { note: "Lay out the stacks in one row", units: ["WU-003"] },
      },
    ]);
    const [entry] = screen.getAllByTestId("steer-entry");
    expect(entry).toHaveAttribute("data-status", "sent");
    expect(within(entry as HTMLElement).getByTestId("steer-entry-state")).toHaveTextContent("sent");
    expect(entry).toHaveTextContent("your note to WU-003");

    // The kernel applies the note and writes its directive.
    const sent = v3Control(1, "steering.note", {
      note: "Lay out the stacks in one row",
      units: ["WU-003"],
    });
    rerender(
      v3Tab(
        v3View(
          deliveryV3Record({
            controls: { handled_seq: 1, refused: [] },
            directives: [
              {
                id: "dir-1",
                source: "bench",
                seq: 1,
                text: "WU-003 lays out the stacks in one row.",
                units: ["WU-003"],
                at: AT,
                withdrawn_at: null,
              },
            ],
          }),
          { history: [sent], controls: [] },
        ),
      ),
    );
    const [applied] = screen.getAllByTestId("steer-entry");
    expect(applied).toHaveAttribute("data-status", "applied");
    expect(within(applied as HTMLElement).getByTestId("steer-entry-note")).toHaveTextContent(
      "Lay out the stacks in one row",
    );
    expect(within(applied as HTMLElement).getByTestId("steer-directive")).toHaveTextContent(
      "WU-003 lays out the stacks in one row.",
    );
    expect(within(applied as HTMLElement).getByTestId("steer-directive-from")).toHaveTextContent(
      `from your note of ${NOTE_CLOCK}, WU-003`,
    );
    // The panel of the controls names the note in words, with its state.
    const [sentControl] = screen.getAllByTestId("v3-control-entry");
    expect(sentControl).toHaveTextContent("Steering note to WU-003");
    expect(sentControl).toHaveAttribute("data-control-status", "applied");
  });

  it("says which settings the delivery has now", async () => {
    renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(screen.getByTestId("steer-settings-now")).toHaveTextContent(
      "Now: open cap 5, round limit 3. The other settings stay as init set them.",
    );
  });

  it("has Each unit on with no unit chosen, off with a chosen unit, and a press on it drops the chosen units", async () => {
    renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(boxOf(EACH)).toBeChecked();
    await chooseUnit("WU-003");
    expect(boxOf(EACH)).not.toBeChecked();
    expect(boxOf("WU-003")).toBeChecked();
    await chooseUnit(EACH);
    expect(boxOf(EACH)).toBeChecked();
    expect(boxOf("WU-003")).not.toBeChecked();
    // With no unit chosen, a press on Each unit leaves it on.
    await chooseUnit(EACH);
    expect(boxOf(EACH)).toBeChecked();
  });
});

describe("the names of the units of a note", () => {
  it("gives each unit its id and its title, for a reader who does not see the board", async () => {
    renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(screen.getByRole("checkbox", { name: "Each unit" })).toBeChecked();
    const title = deliveryV3Record().plan.units.find((unit) => unit.id === "WU-003")?.title;
    expect(title).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: `WU-003, ${title}` })).not.toBeChecked();
  });
});

describe("a chosen unit that a note cannot reach any more", () => {
  it("drops a chosen unit once it merges: Each unit is on again, and the note goes to each unit", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const before = deliveryV3Record();
    const { rerender } = renderWithProviders(v3Tab(v3View(before)));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await chooseUnit("WU-003");
    await chooseUnit("WU-004");
    expect(boxOf(EACH)).not.toBeChecked();

    // WU-003 merges on the next frame of the record: its box goes, and
    // WU-004 stays chosen.
    const merged = (ids: string[]) =>
      deliveryV3Record({
        units: before.units.map((unit) =>
          ids.includes(unit.id) ? { ...unit, status: "merged" as const } : unit,
        ),
      });
    rerender(v3Tab(v3View(merged(["WU-003"]))));
    expect(document.querySelector('[data-unit="WU-003"]')).toBeNull();
    expect(boxOf("WU-004")).toBeChecked();
    expect(boxOf(EACH)).not.toBeChecked();

    // WU-004 merges too: no chosen unit is left, so Each unit is on, and the
    // note names no unit that the kernel would refuse.
    rerender(v3Tab(v3View(merged(["WU-003", "WU-004"]))));
    expect(boxOf(EACH)).toBeChecked();
    await userEvent.type(screen.getByLabelText("Note"), "Name each layer");
    await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
    await waitFor(() => expect(sentV3Controls()).toHaveLength(1));
    expect(sentV3Controls()[0]).toEqual({
      kind: "steering.note",
      target: null,
      data: { note: "Name each layer", units: [] },
    });
  });
});

describe("DCB-TC-086: send a steering note to chosen units and to each unit", () => {
  it("test_dcb_tc_086_a_note_to_two_units_and_a_note_to_each_unit_each_show_their_directive", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 }, { control_seq: 2 });
    const { rerender } = renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));

    // 1. A note to WU-003 and WU-004.
    await sendNote("Share the layer component", ["WU-003", "WU-004"]);
    // 2. A note to each unit: no unit chosen, so `units` is empty.
    expect(boxOf(EACH)).toBeChecked();
    await sendNote("Name each test after its case", []);
    expect(sentV3Controls()).toEqual([
      {
        kind: "steering.note",
        target: null,
        data: { note: "Share the layer component", units: ["WU-003", "WU-004"] },
      },
      {
        kind: "steering.note",
        target: null,
        data: { note: "Name each test after its case", units: [] },
      },
    ]);

    // 3. The kernel writes both directives.
    rerender(
      v3Tab(
        v3View(
          deliveryV3Record({
            controls: { handled_seq: 2, refused: [] },
            directives: [
              {
                id: "dir-1",
                source: "bench",
                seq: 1,
                text: "WU-003 and WU-004 share the layer component.",
                units: ["WU-003", "WU-004"],
                at: AT,
                withdrawn_at: null,
              },
              {
                id: "dir-2",
                source: "bench",
                seq: 2,
                text: "Each test names its case.",
                units: [],
                at: AT,
                withdrawn_at: null,
              },
            ],
          }),
          {
            history: [
              v3Control(1, "steering.note", {
                note: "Share the layer component",
                units: ["WU-003", "WU-004"],
              }),
              v3Control(2, "steering.note", { note: "Name each test after its case", units: [] }),
            ],
            controls: [],
          },
        ),
      ),
    );
    const entries = screen.getAllByTestId("steer-entry");
    // The newest note first.
    expect(entries.map((entry) => entry.getAttribute("data-seq"))).toEqual(["2", "1"]);
    const [each, two] = entries as [HTMLElement, HTMLElement];
    expect(within(each).getByTestId("steer-entry-note")).toHaveTextContent(
      "Name each test after its case",
    );
    expect(within(each).getByTestId("steer-directive-from")).toHaveTextContent(
      `from your note of ${NOTE_CLOCK}, each unit`,
    );
    expect(within(each).getByTestId("steer-directive")).toHaveTextContent(
      "Each test names its case.",
    );
    expect(within(two).getByTestId("steer-directive-from")).toHaveTextContent(
      `from your note of ${NOTE_CLOCK}, WU-003, WU-004`,
    );
    expect(within(two).getByTestId("steer-directive")).toHaveTextContent(
      "WU-003 and WU-004 share the layer component.",
    );
    expect(screen.queryByTestId("steer-directive-only")).toBeNull();
  });

  it("sends one note for two presses of Send the note", async () => {
    server.hold(SEND_DELIVERY_V3_CONTROL);
    renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await userEvent.type(screen.getByLabelText("Note"), "Small layers");
    await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
    await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
    expect(sentV3Controls()).toHaveLength(1);
  });

  it("dcb_wu_012_an_empty_note_sends_no_control", async () => {
    renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await userEvent.type(screen.getByLabelText("Note"), "   ");
    await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
    expect(await screen.findByTestId("steer-error")).toHaveTextContent("Write a note first.");
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
  });

  it("dcb_wu_012_a_refused_note_shows_the_reason_of_the_kernel", async () => {
    renderWithProviders(
      v3Tab(
        v3View(
          deliveryV3Record({
            controls: {
              handled_seq: 1,
              refused: [
                {
                  source: "bench",
                  seq: 1,
                  kind: "steering.note",
                  reason: "no unit WU-099",
                  at: AT,
                },
              ],
            },
          }),
          {
            history: [v3Control(1, "steering.note", { note: "Hurry", units: ["WU-099"] })],
            controls: [],
          },
        ),
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    const [entry] = screen.getAllByTestId("steer-entry");
    expect(entry).toHaveAttribute("data-status", "refused");
    expect(within(entry as HTMLElement).getByTestId("steer-entry-state")).toHaveTextContent(
      "refused",
    );
    expect(within(entry as HTMLElement).getByTestId("steer-entry-reason")).toHaveTextContent(
      "no unit WU-099",
    );
    // The panel of the controls shows the same reason under the title.
    const [refused] = screen.getAllByTestId("v3-control-entry");
    expect(refused).toHaveTextContent("Steering note to WU-099");
    expect(within(refused as HTMLElement).getByTestId("v3-control-reason")).toHaveTextContent(
      "no unit WU-099",
    );
    expect(within(entry as HTMLElement).queryByTestId("steer-directive")).toBeNull();
  });

  it("dcb_wu_012_a_directive_of_the_session_shows_on_its_own", async () => {
    renderWithProviders(
      v3Tab(
        v3View(
          deliveryV3Record({
            directives: [
              {
                id: "dir-9",
                source: "session",
                seq: 3,
                text: "Keep each layer small.",
                units: [],
                at: AT,
                withdrawn_at: null,
              },
            ],
          }),
        ),
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(screen.getByTestId("steer-directive-only")).toHaveTextContent("Keep each layer small.");
    expect(screen.getByTestId("steer-directive-only")).toHaveTextContent(
      "from the session, each unit",
    );
    expect(screen.queryByTestId("steer-entry")).toBeNull();
  });

  it("dcb_wu_012_the_back_button_returns_to_the_board", async () => {
    renderWithProviders(v3Tab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await userEvent.click(screen.getByTestId("v3-steer-back"));
    expect(document.querySelector('[data-region="steer"]')).toBeNull();
    expect(document.querySelector('[data-region="stack-board"]')).not.toBeNull();
  });
});

const WITHDRAWN_AT = "2026-12-15T09:45:00Z";

type Directive = DeliveryV3Record["directives"][number];

function directive(id: string, patch: Partial<Directive> = {}): Directive {
  return {
    id,
    source: "session",
    seq: 9,
    text: `The words of ${id}.`,
    units: [],
    at: AT,
    withdrawn_at: null,
    ...patch,
  };
}

/** The view of a running delivery of contract 3.1.0 with `directives`. */
function directivesView(
  directives: Directive[],
  patch: Partial<DeliveryV3Record> = {},
  history: Parameters<typeof v3View>[1] = {},
) {
  return v3View(deliveryV3Record({ contract: "3.1.0", directives, ...patch }), history);
}

async function openSteer() {
  await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
}

const withdrawButton = (id: string) =>
  screen.getByRole("button", { name: `Withdraw: The words of ${id}.` });

const liveIds = () =>
  screen.queryAllByTestId("steer-directive").map((each) => each.getAttribute("data-directive"));

/** The item of the directive `id` among the live ones. */
function liveItem(id: string): HTMLElement {
  const found = screen
    .getAllByTestId("steer-directive")
    .find((each) => each.getAttribute("data-directive") === id);
  if (found === undefined) throw new Error(`no live directive ${id}`);
  return found;
}

const withdrawnList = () => screen.getByRole("list", { name: "Withdrawn" });

describe("DCB-TC-180: show a withdrawn directive apart from the live ones", () => {
  it("test_dcb_tc_180_the_withdrawn_list_has_each_withdrawn_directive_with_its_time_and_no_button", async () => {
    renderWithProviders(
      v3Tab(
        directivesView(
          [
            directive("N-001", { source: "bench", seq: 1, withdrawn_at: WITHDRAWN_AT }),
            directive("N-002", { withdrawn_at: WITHDRAWN_AT }),
            directive("N-003"),
          ],
          { controls: { handled_seq: 1, refused: [] } },
          { history: [v3Control(1, "steering.note", { note: "Keep it small", units: [] })] },
        ),
      ),
    );
    await openSteer();
    expect(liveIds()).toEqual(["N-003"]);
    expect(withdrawButton("N-003")).not.toHaveAttribute("aria-disabled");
    const items = within(withdrawnList()).getAllByTestId("steer-withdrawn");
    expect(items.map((item) => item.getAttribute("data-directive"))).toEqual(["N-001", "N-002"]);
    for (const item of items) {
      expect(item).toHaveTextContent(`Withdrawn at ${localClockText(WITHDRAWN_AT)}`);
      expect(within(item).queryByRole("button")).toBeNull();
    }
    expect(items[0]).toHaveTextContent("Note: Keep it small");
    // The note is with its directive, and not among the live ones too.
    expect(screen.queryByTestId("steer-entry")).toBeNull();
  });

  it("gives a record of contract 3.0.0 no button and no list", async () => {
    renderWithProviders(v3Tab(directivesView([directive("N-003")], { contract: "3.0.0" })));
    await openSteer();
    expect(liveIds()).toEqual(["N-003"]);
    expect(screen.queryByRole("button", { name: /^Withdraw/ })).toBeNull();
    expect(screen.queryByRole("list", { name: "Withdrawn" })).toBeNull();
  });
});

describe("DCB-TC-181: withdraw a live directive", () => {
  const both = [directive("N-003"), directive("N-004")];

  it("test_dcb_tc_181_withdraw_sends_one_control_that_only_its_directive_shows_then_applied_or_refused", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 }, { control_seq: 2 });
    const { rerender } = renderWithProviders(v3Tab(directivesView(both)));
    await openSteer();
    await userEvent.click(withdrawButton("N-003"));
    const sent = await within(liveItem("N-003")).findByTestId("steer-withdraw-control");
    expect(sent).toHaveAttribute("data-control-status", "sent");
    expect(sentV3Controls()).toEqual([
      { kind: "steering.withdraw", target: null, data: { directive: "N-003" } },
    ]);
    expect(withdrawButton("N-003")).toHaveAttribute("aria-disabled", "true");
    expect(within(liveItem("N-004")).queryByTestId("steer-withdraw-control")).toBeNull();
    expect(withdrawButton("N-004")).not.toHaveAttribute("aria-disabled");

    // The kernel writes N-003 with the time of its withdrawal.
    const withdrawn = [directive("N-003", { withdrawn_at: WITHDRAWN_AT }), directive("N-004")];
    const first = v3Control(1, "steering.withdraw", { directive: "N-003" });
    rerender(
      v3Tab(
        directivesView(
          withdrawn,
          { controls: { handled_seq: 1, refused: [] } },
          { history: [first] },
        ),
      ),
    );
    expect(liveIds()).toEqual(["N-004"]);
    expect(within(withdrawnList()).getByTestId("steer-withdrawn")).toHaveTextContent(
      "The words of N-003.",
    );

    // The kernel refuses the control of N-004.
    await userEvent.click(withdrawButton("N-004"));
    await within(liveItem("N-004")).findByTestId("steer-withdraw-control");
    rerender(
      v3Tab(
        directivesView(
          withdrawn,
          {
            controls: {
              handled_seq: 2,
              refused: [
                {
                  source: "bench",
                  seq: 2,
                  kind: "steering.withdraw",
                  reason: "directive_withdrawn",
                  at: AT,
                },
              ],
            },
          },
          { history: [first, v3Control(2, "steering.withdraw", { directive: "N-004" })] },
        ),
      ),
    );
    const refused = within(liveItem("N-004")).getByTestId("steer-withdraw-control");
    expect(refused).toHaveAttribute("data-control-status", "refused");
    expect(refused).toHaveTextContent("directive_withdrawn");
  });

  it("shows a refused control on a directive that is withdrawn already", async () => {
    renderWithProviders(
      v3Tab(
        directivesView(
          [directive("N-004", { withdrawn_at: WITHDRAWN_AT })],
          {
            controls: {
              handled_seq: 1,
              refused: [
                {
                  source: "bench",
                  seq: 1,
                  kind: "steering.withdraw",
                  reason: "directive_withdrawn",
                  at: AT,
                },
              ],
            },
          },
          { history: [v3Control(1, "steering.withdraw", { directive: "N-004" })] },
        ),
      ),
    );
    await openSteer();
    expect(within(withdrawnList()).getByTestId("steer-withdraw-control")).toHaveTextContent(
      "directive_withdrawn",
    );
  });

  it("says why the bench did not take the control", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, refusal(409, { error: "The phase changed." }));
    renderWithProviders(v3Tab(directivesView(both)));
    await openSteer();
    await userEvent.click(withdrawButton("N-003"));
    expect(await screen.findByRole("alert")).toHaveTextContent("The phase changed.");
    expect(withdrawButton("N-003")).not.toHaveAttribute("aria-disabled");
  });

  it("is off in a phase that takes no control, and says why", async () => {
    renderWithProviders(v3Tab(directivesView(both, { phase: "wound_down" })));
    await openSteer();
    expect(withdrawButton("N-003")).toBeDisabled();
    expect(withdrawButton("N-003")).toHaveAccessibleDescription(
      /The phase wound down does not permit steering\.withdraw/,
    );
  });
});

describe("DCB-TC-191: withdraw a directive with the keyboard only", () => {
  it("test_dcb_tc_191_tab_reaches_withdraw_named_with_the_directive_and_enter_sends_one_control", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    renderWithProviders(
      v3Tab(
        directivesView([directive("N-001", { withdrawn_at: WITHDRAWN_AT }), directive("N-003")]),
      ),
    );
    await openSteer();
    expectNoAxeFindings(await axe(document.body));
    const button = withdrawButton("N-003");
    for (let step = 0; step < 40 && document.activeElement !== button; step += 1) {
      await userEvent.tab();
    }
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("data-focus-visible");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(sentV3Controls()).toHaveLength(1));
    expect(sentV3Controls()[0]).toEqual({
      kind: "steering.withdraw",
      target: null,
      data: { directive: "N-003" },
    });
  });
});
