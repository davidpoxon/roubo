// The panel "Findings to review" of the rail (#2326): its lines, its two controls
// and what a new record of the kernel takes away. The order and the count are in
// shared/delivery-v3/selectors/adjustments.test.ts.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import type { DeliveryV3Adjustment, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { expectNoAxeFindings } from "../../test/axe";
import { sentV3Controls, v3Tab, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { nextFrame } from "../../test/frames";
import { renderWithProviders } from "../../test/renderWithProviders";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { deliveryAdjustment } from "../../../../shared/test/delivery-v3";

const CONTROLS = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

const STATE = deliveryAdjustment({
  id: "ADJ-001",
  severity: "medium",
  title: "The reader refuses the new state file",
  text: "The unit above corrects it.",
  anchor: "src/state.ts:88",
  needs_person: { action: "Make no release without the unit above it.", reason: "Data is lost." },
});
const NAME = deliveryAdjustment({ id: "ADJ-002", severity: "low", title: "A stale name" });

const tabOf = (adjustments: DeliveryV3Adjustment[], patch: Partial<DeliveryV3Record> = {}) =>
  v3Tab(v3View(deliveryV3Record({ contract: "3.4.0", adjustments, ...patch })));
const panel = () => screen.queryByRole("region", { name: /^Findings to review/ });
const lines = () => within(screen.getByRole("list", { name: "Findings to review" }));
const button = (name: string) => screen.queryByRole("button", { name });

beforeEach(() => {
  server.answer(CONTROLS, { control_seq: 7 });
});

describe("the panel Findings to review", () => {
  it("shows the severity, the place, the title and the mark of each finding, and its text on a press", async () => {
    const { container } = renderWithProviders(tabOf([NAME, STATE]));
    const [first, second] = lines().getAllByRole("listitem");
    for (const text of [
      "medium",
      "src/state.ts:88",
      "The reader refuses the new state file",
      "Needs a person: Make no release without the unit above it.",
      "Data is lost.",
    ]) {
      expect(first).toHaveTextContent(text);
    }
    expect(second).toHaveTextContent("A stale name");
    expect(second).not.toHaveTextContent("Needs a person");

    expect(screen.queryByText("The unit above corrects it.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^medium src\/state.ts:88/ }));
    expect(screen.getByText("The unit above corrects it.")).toBeInTheDocument();
    expectNoAxeFindings(await axe(container));
  });

  it("is not there when no finding waits", () => {
    renderWithProviders(tabOf([{ ...NAME, effect: "asked" }]));
    expect(panel()).toBeNull();
  });

  it("shows three lines, and the rest on a press", async () => {
    const many = Array.from({ length: 5 }, (_, index) => ({ ...NAME, id: `ADJ-${index}` }));
    renderWithProviders(tabOf(many));
    expect(lines().getAllByRole("listitem")).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    expect(lines().getAllByRole("listitem")).toHaveLength(5);
    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(lines().getAllByRole("listitem")).toHaveLength(3);
  });

  it("leaves a finding with one control, and the kernel takes its line out of the list", async () => {
    const { rerender } = renderWithProviders(tabOf([STATE, NAME]));
    await userEvent.click(button("Leave it: A stale name") as HTMLElement);
    expect(sentV3Controls()).toEqual([
      { kind: "finding.leave", target: null, data: { adjustment: "ADJ-002" } },
    ]);
    expect(lines().getByTestId("control-state")).toHaveAttribute("data-control-status", "sent");
    // Neither button of the finding sends a second control.
    await userEvent.click(button("Promote: A stale name") as HTMLElement);
    expect(sentV3Controls()).toHaveLength(1);

    rerender(tabOf([STATE, { ...NAME, effect: "left" }]));
    expect(screen.queryByText("A stale name")).toBeNull();
    expect(lines().getAllByRole("listitem")).toHaveLength(1);
    await nextFrame();
    expect(document.body).not.toHaveFocus();
  });

  it("holds both buttons while a send runs, also after the line left the short list", async () => {
    server.hold(CONTROLS);
    const many = ["a", "b", "c", "d"].map((id) => ({ ...NAME, id, title: `Note ${id}` }));
    renderWithProviders(tabOf(many));
    await userEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    await userEvent.click(button("Leave it: Note d") as HTMLElement);
    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(button("Promote: Note d")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    await userEvent.click(button("Promote: Note d") as HTMLElement);
    expect(sentV3Controls()).toHaveLength(1);
  });

  it("promotes a finding of a record of contract 3.1.0, which has no Leave it", async () => {
    renderWithProviders(tabOf([NAME], { contract: "3.1.0" }));
    expect(button("Leave it: A stale name")).toBeNull();
    await userEvent.click(button("Promote: A stale name") as HTMLElement);
    expect(sentV3Controls()).toEqual([
      { kind: "finding.promote", target: null, data: { adjustment: "ADJ-002" } },
    ]);
  });

  it("shows why the bench refused a send", async () => {
    server.answer(CONTROLS, refusal(409, { error: "Not now", code: "PHASE_REFUSES" }));
    renderWithProviders(tabOf([NAME]));
    await userEvent.click(button("Promote: A stale name") as HTMLElement);
    expect(await lines().findByRole("alert")).toHaveTextContent("Not now");
  });

  it("keeps why a send failed while a newer finding takes the line out of the short list", async () => {
    server.answer(CONTROLS, refusal(409, { error: "Not now", code: "PHASE_REFUSES" }));
    const at = "2026-12-15T09:50:00Z";
    const newer = ["ADJ-003", "ADJ-004"].map((id) => ({ ...NAME, id, at, title: `Note ${id}` }));
    const { rerender } = renderWithProviders(tabOf([NAME, ...newer]));
    await userEvent.click(button("Leave it: A stale name") as HTMLElement);
    expect(await lines().findByRole("alert")).toHaveTextContent("Not now");

    rerender(tabOf([NAME, ...newer, STATE]));
    expect(screen.queryByText("A stale name")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    expect(lines().getByRole("alert")).toHaveTextContent("Not now");
    expect(lines().getByText("A stale name")).toBeInTheDocument();
  });

  it("has no button in a wound-down delivery", () => {
    renderWithProviders(tabOf([NAME], { phase: "wound_down" }));
    expect(lines().getAllByRole("listitem")).toHaveLength(1);
    expect(button("Promote: A stale name")).toBeNull();
    expect(button("Leave it: A stale name")).toBeNull();
  });
});
