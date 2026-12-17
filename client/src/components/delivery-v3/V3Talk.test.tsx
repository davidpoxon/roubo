// @vitest-environment jsdom
// The talk with the host session of the v3 Delivery tab (DCB-WU-010, DCB-TC-095): a
// message goes to the kernel as a thread.message, shows as sent until the
// kernel handles it, and the reply of the record shows under it, with the
// name of the decision that the talk is about.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";
import V3Talk from "./V3Talk";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  sendDeliveryV3Control: vi.fn(),
  fetchTestbenchPlan: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(api.sendDeliveryV3Control).mockReset();
  vi.mocked(api.fetchTestbenchPlan).mockRejectedValue(new api.ApiError("no plan", 404));
});

const QUESTION = "Why is WU-005 above WU-004?";

function record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  return { ...v3FixtureRecord(), thread: [], ...patch };
}

function viewOf(rec: DeliveryV3Record, controls: DeliveryV3Control[] = []): DeliveryV3View {
  return {
    contract: "v3",
    now: rec.updated_at,
    record: rec,
    controls,
    history: controls,
    session: { id: null, state: "none", attention: null },
  };
}

function talk(rec: DeliveryV3Record, target: string | null = null) {
  return <V3Talk record={rec} controls={[]} projectId="demo" benchId={4} target={target} />;
}

function entries() {
  return screen.getAllByTestId("talk-entry");
}

describe("DCB-TC-095: talk with the agent about the delivery and read its reply", () => {
  it("test_dcb_tc_095_a_message_sends_thread_message_with_a_target_of_null_and_shows_that_it_arrives_at_the_next_yield", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    renderWithProviders(talk(record()));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: QUESTION },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(vi.mocked(api.sendDeliveryV3Control).mock.calls.map(([, , c]) => c)).toEqual([
        { kind: "thread.message", target: null, data: { text: QUESTION } },
      ]),
    );
    const [message] = await screen.findAllByTestId("talk-entry");
    expect(message).toHaveTextContent(QUESTION);
    expect(message).toHaveAttribute("data-state", "sent");
    expect(within(message as HTMLElement).getByTestId("talk-entry-pending")).toHaveTextContent(
      "Sent. It arrives at the next yield.",
    );
    expect(screen.getByLabelText("Message")).toHaveValue("");
    // The field says when a message arrives, before one is sent.
    expect(screen.getByLabelText("Message")).toHaveAccessibleDescription(
      "Arrives at the next yield",
    );
  });

  it("test_dcb_tc_095_the_reply_of_the_record_shows_under_the_message", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 1 });
    const { rerender } = renderWithProviders(talk(record()));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: QUESTION },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("talk-entry-pending");
    rerender(
      talk(
        record({
          controls: { handled_seq: 1, refused: [] },
          thread: [
            {
              id: "t-1",
              decision: null,
              from: "operator",
              text: QUESTION,
              at: "2026-12-15T09:41:00Z",
            },
            {
              id: "t-2",
              decision: null,
              from: "agent",
              text: "WU-005 builds on WU-004.",
              at: "2026-12-15T09:42:00Z",
            },
          ],
        }),
      ),
    );
    expect(entries().map((entry) => entry.getAttribute("data-from"))).toEqual([
      "operator",
      "agent",
    ]);
    expect(entries()[1]).toHaveTextContent("WU-005 builds on WU-004.");
    expect(screen.queryByTestId("talk-entry-pending")).toBeNull();
  });

  it("test_dcb_tc_095_a_question_about_an_open_decision_carries_its_id_and_the_reply_names_it", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 2 });
    const rec = record();
    const { rerender } = renderWithProviders(
      <V3DeliveryTab view={viewOf(rec)} projectId="demo" benchId={4} countOn={false} />,
    );
    // Open the decision from the rail, and ask about it.
    fireEvent.click(screen.getByTestId("v3-open-decisions"));
    fireEvent.click(screen.getByRole("button", { name: "Ask about this decision" }));
    const field = screen.getByLabelText(/^Message about D-1 · /);
    // The talk names the decision above the field.
    expect(screen.getByTestId("talk-target")).toHaveTextContent(
      "About D-1 · Where does the bench show the reason of a refused control?",
    );
    fireEvent.change(field, { target: { value: "Why not in the talk?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(vi.mocked(api.sendDeliveryV3Control).mock.calls.map(([, , c]) => c)).toEqual([
        { kind: "thread.message", target: "D-1", data: { text: "Why not in the talk?" } },
      ]),
    );
    rerender(
      <V3DeliveryTab
        view={viewOf(
          record({
            controls: { handled_seq: 2, refused: [] },
            thread: [
              {
                id: "t-3",
                decision: "D-1",
                from: "operator",
                text: "Why not in the talk?",
                at: "2026-12-15T09:41:00Z",
              },
              {
                id: "t-4",
                decision: "D-1",
                from: "agent",
                text: "The talk scrolls away; the control stays.",
                at: "2026-12-15T09:42:00Z",
              },
            ],
          }),
        )}
        projectId="demo"
        benchId={4}
        countOn={false}
      />,
    );
    const reply = entries().find((entry) => entry.getAttribute("data-from") === "agent");
    expect(reply).toHaveAttribute("data-decision", "D-1");
    expect(within(reply as HTMLElement).getByTestId("talk-entry-decision")).toHaveTextContent(
      "about D-1 · Where does the bench show the reason of a refused control?",
    );
  });

  it("shows the refusal of a message sent from the rail in the talk of the decisions screen", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 3 });
    const base = record();
    const { rerender } = renderWithProviders(
      <V3DeliveryTab view={viewOf(base)} projectId="demo" benchId={4} countOn={false} />,
    );
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: QUESTION },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("talk-entry-pending");
    fireEvent.click(screen.getByTestId("v3-open-decisions"));
    // The kernel refuses the message while the decisions screen is open.
    rerender(
      <V3DeliveryTab
        view={viewOf({
          ...base,
          controls: {
            handled_seq: 3,
            refused: [
              {
                source: "bench",
                seq: 3,
                kind: "thread.message",
                reason: "The talk is closed",
                at: "2026-12-15T09:42:00Z",
              },
            ],
          },
        })}
        projectId="demo"
        benchId={4}
        countOn={false}
      />,
    );
    const [message] = entries();
    expect(message).toHaveTextContent(QUESTION);
    expect(message).toHaveAttribute("data-state", "refused");
    expect(within(message as HTMLElement).getByTestId("talk-entry-refused")).toHaveTextContent(
      "The talk is closed",
    );
  });

  it("sends no control for an empty message", async () => {
    renderWithProviders(talk(record()));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("talk-error")).toHaveTextContent("Write a message first.");
    expect(api.sendDeliveryV3Control).not.toHaveBeenCalled();
  });

  it("shows the talk in the rail with the decisions and the cost and time", () => {
    renderWithProviders(
      <V3DeliveryTab
        view={viewOf(v3FixtureRecord())}
        projectId="demo"
        benchId={4}
        countOn={false}
      />,
    );
    const rail = screen.getByRole("complementary", { name: "Rail" });
    expect(within(rail).getByTestId("v3-rail-decisions")).toBeInTheDocument();
    expect(
      within(rail).getByRole("heading", { name: "Talk with the host session" }),
    ).toBeInTheDocument();
    expect(within(rail).getByTestId("v3-cost-time")).toBeInTheDocument();
    expect(within(rail).getByTestId("talk-entry")).toHaveTextContent(QUESTION);
  });

  it("dims the composer in a phase that permits no message, and says why in plain words", () => {
    renderWithProviders(talk(record({ phase: "wound_down" })));
    expect(screen.getByLabelText("Message")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByTestId("talk-note")).toHaveTextContent(
      "The delivery is wound down. It takes no message.",
    );
    // The name of the control and the list of its phases are not for the
    // operator.
    expect(screen.queryByText(/thread\.message/)).toBeNull();
    expect(screen.queryByText("Arrives at the next yield")).toBeNull();
  });
});
