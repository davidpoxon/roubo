import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { renderWithProviders } from "../../test/renderWithProviders";
import ModeSwitch from "./ModeSwitch";

// The keyboard and screen-reader path of the mode switch in the Spec Bench
// set-up (SB-NFR-004, SB-US-013), under the shared axe check.

function expectVisibleRing(element: Element) {
  expect(element).toHaveFocus();
  expect(element.className).toContain("focus-visible:ring-2");
  expect(element.className).toContain("focus-visible:ring-focus-ring");
}

describe("the mode switch: keyboard and screen reader", () => {
  it("SB-TC-102 the mode switch is a radio group whose arrow keys move between the segments with a visible ring", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = renderWithProviders(<ModeSwitch value="auto" onChange={onChange} />);

    const group = screen.getByRole("radiogroup", { name: "Decisions" });
    expect(within(group).getByRole("radio", { name: "Auto" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Attended" })).not.toBeChecked();

    await user.tab();
    const first = document.activeElement;
    expect(first).toHaveAttribute("role", "radio");
    expectVisibleRing(first as Element);

    await user.keyboard(first?.textContent === "Attended" ? "{ArrowRight}" : "{ArrowLeft}");
    const second = document.activeElement;
    expect(second).not.toBe(first);
    expect(second).toHaveAttribute("role", "radio");
    expectVisibleRing(second as Element);
    expect(second).toHaveAttribute("data-focus-visible", "true");

    expectNoAxeFindings(await axe(container));
  });
});
