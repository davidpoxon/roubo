// The `steer` screen of the v3 Delivery tab (DCB-WU-012, DCB-TC-086): a
// steering note goes to the kernel as a `steering.note` for the chosen units,
// or for each unit with an empty `units`, and each note shows the directive
// that the kernel wrote from it.
import { localClockText } from "@roubo/shared/delivery-v3/selectors/run-time";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  sendDeliveryV3Control: vi.fn(),
  fetchTestbenchPlan: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(api.sendDeliveryV3Control).mockReset();
  vi.mocked(api.fetchTestbenchPlan).mockRejectedValue(new api.ApiError("no plan", 404));
});

const AT = "2026-12-15T09:40:00Z";
// The local hour and minute of a time, as the bench shows it, so the case
// holds in any time zone.
const NOTE_CLOCK = localClockText(AT);

function record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  return { ...v3FixtureRecord(), ...patch };
}

function control(seq: number, note: string, units: string[]): DeliveryV3Control {
  return {
    contract: "3.0.0",
    control_seq: seq,
    at: AT,
    author: "Ada Operator",
    kind: "steering.note",
    target: null,
    data: { note, units },
  };
}

function viewOf(
  rec: DeliveryV3Record,
  history: DeliveryV3Control[] = [],
  controls: DeliveryV3Control[] = [],
): DeliveryV3View {
  return {
    contract: "v3",
    now: rec.updated_at,
    record: rec,
    controls,
    history,
    session: { id: null, state: "none", attention: null },
  };
}

function tab(view: DeliveryV3View) {
  return <V3DeliveryTab view={view} projectId="demo" benchId={4} countOn={false} />;
}

function sentRequests() {
  return vi.mocked(api.sendDeliveryV3Control).mock.calls.map(([, , request]) => request);
}

function boxOf(unit: string): HTMLElement {
  const choice = document.querySelector(`[data-unit="${unit}"]`);
  if (choice === null) throw new Error(`no choice for ${unit}`);
  return within(choice as HTMLElement).getByRole("checkbox");
}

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
      tab(
        viewOf(
          record({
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
              },
            ],
          }),
          [{ ...control(1, "Lay out the stacks in one row", ["WU-003"]), at: sentAt }],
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
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    const { rerender } = renderWithProviders(tab(viewOf(record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    const region = document.querySelector('[data-region="steer"]');
    expect(region).not.toBeNull();
    // The units that a note can reach: WU-001 is merged, so the row has no
    // box for it.
    expect(
      screen.getAllByTestId("steer-unit").map((unit) => unit.getAttribute("data-unit")),
    ).toEqual(["WU-002", "WU-003", "WU-004", "WU-005", "WU-006"]);

    await sendNote("Lay out the stacks in one row", ["WU-003"]);
    expect(sentRequests()).toEqual([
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
    const sent = control(1, "Lay out the stacks in one row", ["WU-003"]);
    rerender(
      tab(
        viewOf(
          record({
            controls: { handled_seq: 1, refused: [] },
            directives: [
              {
                id: "dir-1",
                source: "bench",
                seq: 1,
                text: "WU-003 lays out the stacks in one row.",
                units: ["WU-003"],
                at: AT,
              },
            ],
          }),
          [sent],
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

  it("puts the control that goes back above the panels of the screen, in two columns", async () => {
    renderWithProviders(tab(viewOf(record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    const region = screen.getByRole("region", { name: "Steer and control" });
    expect(region.firstElementChild).toContainElement(
      within(region).getByRole("button", { name: "Back to the board" }),
    );
    expect(
      within(region)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["Steering note", "Delivery control", "Settings", "Controls that you sent"]);
    expect(screen.getByTestId("steer-settings-now")).toHaveTextContent(
      "Now: open cap 5, round limit 3. The other settings stay as init set them.",
    );
  });

  it("has Each unit on with no unit chosen, off with a chosen unit, and a press on it drops the chosen units", async () => {
    renderWithProviders(tab(viewOf(record())));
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
    renderWithProviders(tab(viewOf(record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(screen.getByRole("checkbox", { name: "Each unit" })).toBeChecked();
    const title = record().plan.units.find((unit) => unit.id === "WU-003")?.title;
    expect(title).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: `WU-003, ${title}` })).not.toBeChecked();
  });
});

describe("a chosen unit that a note cannot reach any more", () => {
  it("drops a chosen unit once it merges: Each unit is on again, and the note goes to each unit", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    const before = record();
    const { rerender } = renderWithProviders(tab(viewOf(before)));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await chooseUnit("WU-003");
    await chooseUnit("WU-004");
    expect(boxOf(EACH)).not.toBeChecked();

    // WU-003 merges on the next frame of the record: its box goes, and
    // WU-004 stays chosen.
    const merged = (ids: string[]) =>
      record({
        units: before.units.map((unit) =>
          ids.includes(unit.id) ? { ...unit, status: "merged" as const } : unit,
        ),
      });
    rerender(tab(viewOf(merged(["WU-003"]))));
    expect(document.querySelector('[data-unit="WU-003"]')).toBeNull();
    expect(boxOf("WU-004")).toBeChecked();
    expect(boxOf(EACH)).not.toBeChecked();

    // WU-004 merges too: no chosen unit is left, so Each unit is on, and the
    // note names no unit that the kernel would refuse.
    rerender(tab(viewOf(merged(["WU-003", "WU-004"]))));
    expect(boxOf(EACH)).toBeChecked();
    await userEvent.type(screen.getByLabelText("Note"), "Name each layer");
    await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
    await waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()[0]).toEqual({
      kind: "steering.note",
      target: null,
      data: { note: "Name each layer", units: [] },
    });
  });
});

describe("DCB-TC-086: send a steering note to chosen units and to each unit", () => {
  it("test_dcb_tc_086_a_note_to_two_units_and_a_note_to_each_unit_each_show_their_directive", async () => {
    vi.mocked(api.sendDeliveryV3Control)
      .mockResolvedValueOnce({ control_seq: 1 })
      .mockResolvedValueOnce({ control_seq: 2 });
    const { rerender } = renderWithProviders(tab(viewOf(record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));

    // 1. A note to WU-003 and WU-004.
    await sendNote("Share the layer component", ["WU-003", "WU-004"]);
    // 2. A note to each unit: no unit chosen, so `units` is empty.
    expect(boxOf(EACH)).toBeChecked();
    await sendNote("Name each test after its case", []);
    expect(sentRequests()).toEqual([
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
      tab(
        viewOf(
          record({
            controls: { handled_seq: 2, refused: [] },
            directives: [
              {
                id: "dir-1",
                source: "bench",
                seq: 1,
                text: "WU-003 and WU-004 share the layer component.",
                units: ["WU-003", "WU-004"],
                at: AT,
              },
              {
                id: "dir-2",
                source: "bench",
                seq: 2,
                text: "Each test names its case.",
                units: [],
                at: AT,
              },
            ],
          }),
          [
            control(1, "Share the layer component", ["WU-003", "WU-004"]),
            control(2, "Name each test after its case", []),
          ],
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

  it("dcb_wu_012_an_empty_note_sends_no_control", async () => {
    renderWithProviders(tab(viewOf(record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await userEvent.type(screen.getByLabelText("Note"), "   ");
    await userEvent.click(screen.getByRole("button", { name: "Send the note" }));
    expect(await screen.findByTestId("steer-error")).toHaveTextContent("Write a note first.");
    expect(api.sendDeliveryV3Control).not.toHaveBeenCalled();
  });

  it("dcb_wu_012_a_refused_note_shows_the_reason_of_the_kernel", async () => {
    renderWithProviders(
      tab(
        viewOf(
          record({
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
          [control(1, "Hurry", ["WU-099"])],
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
      tab(
        viewOf(
          record({
            directives: [
              {
                id: "dir-9",
                source: "session",
                seq: 3,
                text: "Keep each layer small.",
                units: [],
                at: AT,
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
    renderWithProviders(tab(viewOf(record())));
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    await userEvent.click(screen.getByTestId("v3-steer-back"));
    expect(document.querySelector('[data-region="steer"]')).toBeNull();
    expect(document.querySelector('[data-region="stack-board"]')).not.toBeNull();
  });
});
