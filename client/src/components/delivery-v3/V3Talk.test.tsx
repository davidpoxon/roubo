// The talk with the host session of the v3 Delivery tab (DCB-WU-010, DCB-TC-095): a
// message goes to the kernel as a thread.message, shows as sent until the
// kernel handles it, and the reply of the record shows under it, with the
// name of the decision that the talk is about.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";
import V3Talk from "./V3Talk";
import { pasteInto } from "../../test/fields";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { sentV3Controls, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

const SEND_DELIVERY_V3_CONTROL = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

const QUESTION = "Why is WU-005 above WU-004?";

const entries = () => screen.getAllByTestId("talk-entry");

function talk(rec: DeliveryV3Record, target: string | null = null) {
  return <V3Talk record={rec} controls={[]} projectId="demo" benchId={4} target={target} />;
}

describe("DCB-TC-095: talk with the agent about the delivery and read its reply", () => {
  it("test_dcb_tc_095_a_message_sends_thread_message_with_a_target_of_null_and_shows_that_it_arrives_at_the_next_yield", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    renderWithProviders(talk(deliveryV3Record({ thread: [] })));
    await pasteInto(userEvent, screen.getByLabelText("Message"), QUESTION);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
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
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const { rerender } = renderWithProviders(talk(deliveryV3Record({ thread: [] })));
    await pasteInto(userEvent, screen.getByLabelText("Message"), QUESTION);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("talk-entry-pending");
    rerender(
      talk(
        deliveryV3Record({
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
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    const rec = deliveryV3Record({ thread: [] });
    const { rerender } = renderWithProviders(
      <V3DeliveryTab view={v3View(rec)} projectId="demo" benchId={4} countOn={false} />,
    );
    // Open the decision from the rail, and ask about it.
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    await userEvent.click(screen.getByRole("button", { name: "Ask about this decision" }));
    const field = screen.getByLabelText(/^Message about D-1 · /);
    // The talk names the decision above the field.
    expect(screen.getByTestId("talk-target")).toHaveTextContent(
      "About D-1 · Where does the bench show the reason of a refused control?",
    );
    await pasteInto(userEvent, field, "Why not in the talk?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([
        { kind: "thread.message", target: "D-1", data: { text: "Why not in the talk?" } },
      ]),
    );
    rerender(
      <V3DeliveryTab
        view={v3View(
          deliveryV3Record({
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
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 3 });
    const base = deliveryV3Record({ thread: [] });
    const { rerender } = renderWithProviders(
      <V3DeliveryTab view={v3View(base)} projectId="demo" benchId={4} countOn={false} />,
    );
    await pasteInto(userEvent, screen.getByLabelText("Message"), QUESTION);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("talk-entry-pending");
    await userEvent.click(screen.getByTestId("v3-open-decisions"));
    // The kernel refuses the message while the decisions screen is open.
    rerender(
      <V3DeliveryTab
        view={v3View({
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

  it("sends one message for two presses of Send", async () => {
    server.hold(SEND_DELIVERY_V3_CONTROL);
    renderWithProviders(talk(deliveryV3Record({ thread: [] })));
    await pasteInto(userEvent, screen.getByLabelText("Message"), QUESTION);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(sentV3Controls()).toHaveLength(1);
  });

  it("sends no control for an empty message", async () => {
    renderWithProviders(talk(deliveryV3Record({ thread: [] })));
    await userEvent.type(screen.getByLabelText("Message"), "   ");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("talk-error")).toHaveTextContent("Write a message first.");
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([]);
  });

  it("shows the talk in the rail with the decisions and the cost and time", () => {
    renderWithProviders(
      <V3DeliveryTab
        view={v3View(deliveryV3Record())}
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
    renderWithProviders(talk(deliveryV3Record({ thread: [], phase: "wound_down" })));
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
