// The focus of the v3 Delivery tab: it goes into a screen that a layer or a
// decision opens, and once a screen closes, it goes back to the control that
// opened it. DependencyMap.test.tsx has the case of the map. When the kernel
// removes the control that has the focus, it goes to the part around it.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3Decision, v3Layer, v3RecordWithStacks } from "../../../../shared/test/delivery-v3";
import { v3Tab, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { nextFrame } from "../../test/frames";
import { renderWithProviders } from "../../test/renderWithProviders";

const BENCH = "/projects/:projectId/benches/:benchId" as const;

beforeEach(() => {
  server.answer(`GET ${BENCH}/delivery/v3/timeline`, { events: [] });
  server.answer(`GET ${BENCH}/delivery/v3/digest`, {
    lastViewedSeq: null,
    seq: 0,
    complete: true,
    entries: [],
  });
  server.answer(`POST ${BENCH}/delivery/v3/digest/seen`);
  server.answer(`GET ${BENCH}/testbench/plan`, refusal(404, { error: "Not found" }));
});

const button = (name: string | RegExp, within_: HTMLElement = document.body) =>
  within(within_).getByRole("button", { name });

/** Press a control with the keyboard. */
async function press(control: HTMLElement) {
  act(() => control.focus());
  await userEvent.keyboard("{Enter}");
}

const back = () => press(button("Back to the board"));

const withDecision = (patch: Parameters<typeof v3Decision>[0] = {}): DeliveryV3Record => ({
  ...deliveryV3Record(),
  decisions: [v3Decision({ id: "D-3", options: [], default: null, ...patch })],
});

describe("the focus as a screen opens", () => {
  it("goes to the title of the unit that a layer opens", async () => {
    renderWithProviders(v3Tab(v3View()));
    await press(button(/^Open WU-005/));
    expect(screen.getByRole("heading", { name: /^WU-005/ })).toHaveFocus();
  });

  it("goes to the title of the unit in the merge view and again in its timeline", async () => {
    renderWithProviders(v3Tab(v3View()));
    await press(button(/^Open WU-002/));
    expect(screen.getByRole("heading", { name: /^WU-002/ })).toHaveFocus();
    await press(button("Timeline of the unit"));
    expect(screen.getByRole("heading", { name: /^WU-002/ })).toHaveFocus();
  });

  it.each([
    ["Needs you", "Answer decision D-3"],
    ["Rail", "Answer decision D-3"],
    ["Rail", "Open each decision"],
  ])("goes to the card of the decision from %s: %s", async (label, name) => {
    const record = withDecision({ question: "Which name does the field get?" });
    renderWithProviders(v3Tab(v3View(record)));
    await press(button(name, screen.getByLabelText(label)));
    expect(screen.getByRole("article", { name: "Which name does the field get?" })).toHaveFocus();
  });

  it("goes to the decisions when none is open", async () => {
    const record = withDecision({ status: "answered", answer: "unit", by: "operator" });
    renderWithProviders(v3Tab(v3View(record)));
    await press(button("Open each decision"));
    expect(screen.getByRole("region", { name: "Decisions and gate cases" })).toHaveFocus();
  });

  it("stays on a link of the header", async () => {
    renderWithProviders(v3Tab(v3View()));
    await press(button("Steer and control"));
    expect(button("Steer and control")).toHaveFocus();
  });

  it("stays where it is when the tab opens on a screen", () => {
    renderWithProviders(v3Tab(v3View(), { initialView: { name: "unit", unit: "WU-005" } }));
    expect(document.body).toHaveFocus();
  });
});

describe("the focus after Back to the board", () => {
  // The link "Adjustments" has the count of the open ones in its name.
  it.each([/^Cases, time and digest$/, /^Adjustments/, /^Steer and control$/])(
    "goes back to the link %s of the header",
    async (name) => {
      renderWithProviders(v3Tab(v3View(deliveryV3Record({ contract: "3.1.0", adjustments: [] }))));
      await press(button(name));
      await back();
      expect(button(name)).toHaveFocus();
    },
  );

  it("goes back to the link Adjustments from Back to the plan, before the plan is confirmed", async () => {
    const record = deliveryV3Record({
      contract: "3.1.0",
      adjustments: [],
      phase: "awaiting_confirmation",
    });
    renderWithProviders(v3Tab(v3View(record)));
    await press(button(/^Adjustments/));
    await press(button("Back to the plan"));
    expect(button(/^Adjustments/)).toHaveFocus();
  });

  it("goes back to the layer that opened the unit view", async () => {
    renderWithProviders(v3Tab(v3View()));
    await press(button(/^Open WU-005/));
    await back();
    expect(button(/^Open WU-005/)).toHaveFocus();
  });

  it("goes back to the layer that opened the merge view, also from the timeline of the unit", async () => {
    renderWithProviders(v3Tab(v3View()));
    await press(button(/^Open WU-002/));
    await press(button("Timeline of the unit"));
    await back();
    expect(button(/^Open WU-002/)).toHaveFocus();
  });

  it("goes back to a planned layer of a fold, which is open again", async () => {
    const planned = ["WU-021", "WU-022", "WU-023"];
    const record = v3RecordWithStacks([
      {
        id: "s1",
        layers: [
          v3Layer("WU-020", "open"),
          ...planned.map((unit) => v3Layer(unit, "planned", { base: "WU-020" })),
        ],
      },
    ]);
    renderWithProviders(v3Tab(v3View(record)));
    await press(button(/^\+\d planned$/));
    await press(button(/^Open WU-023/));
    await back();
    expect(button(/^Open WU-023/)).toHaveFocus();

    // A fold that the operator closed stays closed after a screen of the header.
    await press(button(/^Fold \d planned$/));
    await press(button("Steer and control"));
    await back();
    expect(button(/^\+\d planned$/)).toHaveAttribute("aria-expanded", "false");
  });

  it.each([
    ["the strip", "Needs you", "Answer decision D-3"],
    ["the rail", "Rail", "Answer decision D-3"],
    ["the rail", "Rail", "Open each decision"],
  ])("goes back to the control of %s (%s: %s)", async (_, label, name) => {
    renderWithProviders(v3Tab(v3View(withDecision())));
    await press(button(name, screen.getByLabelText(label)));
    await back();
    expect(button(name, screen.getByLabelText(label))).toHaveFocus();
  });

  it("goes to the link of the last screen that the header opened", async () => {
    renderWithProviders(v3Tab(v3View()));
    await press(button(/^Open WU-005/));
    await press(button("Steer and control"));
    await back();
    expect(button("Steer and control")).toHaveFocus();
  });

  it("goes to the rail when the decision that opened the screen is answered", async () => {
    const { rerender } = renderWithProviders(v3Tab(v3View(withDecision())));
    await press(button("Answer decision D-3", screen.getByLabelText("Rail")));
    rerender(v3Tab(v3View(withDecision({ status: "answered", answer: "unit", by: "operator" }))));
    await back();
    expect(screen.getByRole("complementary", { name: "Rail" })).toHaveFocus();
  });

  it("goes to the board when the layer that opened the screen left it", async () => {
    const { rerender } = renderWithProviders(v3Tab(v3View()));
    await press(button(/^Open WU-005/));
    rerender(
      v3Tab(v3View(v3RecordWithStacks([{ id: "s1", layers: [v3Layer("WU-004", "open")] }]))),
    );
    await back();
    expect(screen.getByRole("group", { name: "Stacks on the trunk" })).toHaveFocus();
  });

  it("stays where it is as the tab opens on the board", () => {
    renderWithProviders(v3Tab(v3View()));
    expect(document.body).toHaveFocus();
  });
});

describe("the focus once the kernel removes the control that has it", () => {
  const raised = () =>
    v3Tab(v3View(withDecision({ options: ["unit", "unit_id"], default: "unit" })));
  const answered = (props: Parameters<typeof v3Tab>[1] = {}) =>
    v3Tab(v3View(withDecision({ status: "answered", answer: "unit", by: "operator" })), props);
  const decisions = () => screen.getByRole("region", { name: /^Decisions/ });

  it("goes to the panel that held the control", async () => {
    const { rerender } = renderWithProviders(raised());
    act(() => button(/^unit_id: answer/, decisions()).focus());
    rerender(answered());
    await waitFor(() => expect(decisions()).toHaveFocus());
  });

  it("goes to the tab when each part around the control left with it", async () => {
    const plan = deliveryV3Record({ phase: "awaiting_confirmation" });
    const { rerender } = renderWithProviders(v3Tab(v3View(plan)));
    act(() => screen.getByRole("button", { name: /^Confirm/ }).focus());
    rerender(v3Tab(v3View()));
    await waitFor(() => expect(screen.getByRole("region", { name: "Delivery" })).toHaveFocus());
  });

  it("goes to the strip when the item that opened a dialog leaves with it", async () => {
    const pending = { digest: "b81d07c", since: "2026-12-15T08:59:00Z", error: null, changes: [] };
    const changed = deliveryV3Record({ ledger: { pending, repairs: 0 } });
    const { rerender } = renderWithProviders(v3Tab(v3View(changed)));
    await press(button("Review the change"));
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    rerender(v3Tab(v3View()));
    await waitFor(() => expect(screen.getByRole("region", { name: "Needs you" })).toHaveFocus());
  });

  it("goes to the adjustments when Add a bug left before its form closed", async () => {
    const running = deliveryV3Record({ contract: "3.1.0", adjustments: [] });
    const { rerender } = renderWithProviders(v3Tab(v3View(running)));
    await press(button(/^Adjustments/));
    const adjustments = screen.getByRole("region", { name: "Adjustments" });
    await press(button("Add a bug"));
    rerender(v3Tab(v3View({ ...running, phase: "wound_down" })));
    await nextFrame();
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(adjustments).toHaveFocus());
  });

  it("goes on again when the part that took it leaves too", async () => {
    const { rerender } = renderWithProviders(raised());
    act(() => button(/^unit_id: answer/, decisions()).focus());
    rerender(answered());
    await waitFor(() => expect(decisions()).toHaveFocus());
    rerender(v3Tab(v3View(deliveryV3Record({ phase: "awaiting_approval" }))));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "Rail" })).toHaveFocus());
  });

  it("stays on another control that the operator moved to", async () => {
    const { rerender } = renderWithProviders(raised());
    act(() => button(/^unit_id: answer/, decisions()).focus());
    act(() => button("Steer and control").focus());
    rerender(answered());
    await nextFrame();
    expect(button("Steer and control")).toHaveFocus();
  });

  it("stays away after the operator left the control for no other one", async () => {
    const { rerender } = renderWithProviders(raised());
    act(() => button(/^unit_id: answer/, decisions()).focus());
    await userEvent.click(document.body);
    expect(document.body).toHaveFocus();
    rerender(answered());
    await nextFrame();
    expect(document.body).toHaveFocus();
  });

  it("stays away while the operator is on another tab of the bench", async () => {
    const { rerender } = renderWithProviders(raised());
    act(() => button(/^unit_id: answer/, decisions()).focus());
    rerender(answered({ isShown: false }));
    await nextFrame();
    expect(document.body).toHaveFocus();
  });
});
