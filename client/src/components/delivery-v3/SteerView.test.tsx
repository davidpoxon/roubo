// @vitest-environment jsdom
// The `steer` screen of the v3 Delivery tab (DCB-WU-012, DCB-TC-086): a
// steering note goes to the kernel as a `steering.note` for the chosen units,
// or for each unit with an empty `units`, and each note shows the directive
// that the kernel wrote from it.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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

function chooseUnit(unit: string) {
  const choice = document.querySelector(`[data-testid="steer-unit"][data-unit="${unit}"]`);
  if (choice === null) throw new Error(`no choice for ${unit}`);
  fireEvent.click(within(choice as HTMLElement).getByRole("checkbox"));
}

async function sendNote(note: string, units: string[]) {
  fireEvent.change(screen.getByLabelText("Steering note"), { target: { value: note } });
  for (const unit of units) chooseUnit(unit);
  fireEvent.click(screen.getByRole("button", { name: "Send the note" }));
  await waitFor(() => expect(screen.getByLabelText("Steering note")).toHaveValue(""));
}

describe("the steer view (the demonstration)", () => {
  it("dcb_wu_012_the_steer_view_of_a_running_record_sends_a_note_to_wu_003_and_shows_the_directive_with_its_note", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    const { rerender } = renderWithProviders(tab(viewOf(record())));
    fireEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    const region = document.querySelector('[data-region="steer"]');
    expect(region).not.toBeNull();
    expect(screen.getAllByTestId("steer-unit")).toHaveLength(6);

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
    expect(entry).toHaveTextContent("Note #1 to WU-003");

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
  });
});

describe("DCB-TC-086: send a steering note to chosen units and to each unit", () => {
  it("test_dcb_tc_086_a_note_to_two_units_and_a_note_to_each_unit_each_show_their_directive", async () => {
    vi.mocked(api.sendDeliveryV3Control)
      .mockResolvedValueOnce({ control_seq: 1 })
      .mockResolvedValueOnce({ control_seq: 2 });
    const { rerender } = renderWithProviders(tab(viewOf(record())));
    fireEvent.click(screen.getByRole("button", { name: "Steer and control" }));

    // 1. A note to WU-003 and WU-004.
    await sendNote("Share the layer component", ["WU-003", "WU-004"]);
    // 2. A note to each unit: no unit chosen, so `units` is empty.
    expect(screen.getByTestId("steer-to")).toHaveTextContent("To each unit");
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
    expect(each).toHaveTextContent("Note #2 to each unit");
    expect(within(each).getByTestId("steer-directive")).toHaveTextContent(
      "Directive dir-2 to each unit",
    );
    expect(within(each).getByTestId("steer-directive")).toHaveTextContent(
      "Each test names its case.",
    );
    expect(two).toHaveTextContent("Note #1 to WU-003, WU-004");
    expect(within(two).getByTestId("steer-directive")).toHaveTextContent(
      "WU-003 and WU-004 share the layer component.",
    );
    expect(screen.queryByTestId("steer-directive-only")).toBeNull();
  });

  it("dcb_wu_012_an_empty_note_sends_no_control", async () => {
    renderWithProviders(tab(viewOf(record())));
    fireEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    fireEvent.change(screen.getByLabelText("Steering note"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Send the note" }));
    expect(await screen.findByTestId("steer-error")).toHaveTextContent("Write a note first.");
    expect(api.sendDeliveryV3Control).not.toHaveBeenCalled();
  });

  it("dcb_wu_012_a_refused_note_shows_the_reason_of_the_kernel", () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    const [entry] = screen.getAllByTestId("steer-entry");
    expect(entry).toHaveAttribute("data-status", "refused");
    expect(entry).toHaveTextContent("The kernel refused steering.note to WU-099: no unit WU-099");
    expect(within(entry as HTMLElement).queryByTestId("steer-directive")).toBeNull();
  });

  it("dcb_wu_012_a_directive_of_the_session_shows_on_its_own", () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(screen.getByTestId("steer-directive-only")).toHaveTextContent("Keep each layer small.");
    expect(screen.queryByTestId("steer-entry")).toBeNull();
  });

  it("dcb_wu_012_the_back_button_returns_to_the_board", () => {
    renderWithProviders(tab(viewOf(record())));
    fireEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    fireEvent.click(screen.getByTestId("v3-steer-back"));
    expect(document.querySelector('[data-region="steer"]')).toBeNull();
    expect(document.querySelector('[data-region="stack-board"]')).not.toBeNull();
  });
});
