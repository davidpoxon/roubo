// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import NavItem from "./NavItem";
import { expectNoAxeFindings } from "../../test/axe";

afterEach(() => {
  cleanup();
});

describe("NavItem: axe-core", () => {
  it("has no axe findings", async () => {
    const { container } = render(
      <nav>
        <NavItem isSelected>roubo</NavItem>
        <NavItem>roubo-plugins</NavItem>
        <NavItem isDisabled>archived</NavItem>
      </nav>,
    );
    expectNoAxeFindings(await axe(container));
  });
});

describe("NavItem: token contract", () => {
  it("sets the selected row on accent-muted in accent-text and marks it current", () => {
    render(
      <nav>
        <NavItem isSelected className="w-full">
          roubo
        </NavItem>
        <NavItem>roubo-plugins</NavItem>
      </nav>,
    );
    const selected = screen.getByRole("button", { name: "roubo" });
    expect(selected).toHaveAttribute("aria-current", "page");
    expect(selected.className).toContain("bg-accent-muted");
    expect(selected.className).toContain("text-accent-text");
    expect(selected.className).toContain("w-full");
    const resting = screen.getByRole("button", { name: "roubo-plugins" });
    expect(resting).not.toHaveAttribute("aria-current");
    expect(resting.className).toContain("data-[hovered]:bg-bg-hover");
  });
});
