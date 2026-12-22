// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import TitleBar from "./TitleBar";

afterEach(() => {
  // Clean up window.roubo between tests
  Object.defineProperty(window, "roubo", {
    value: undefined,
    configurable: true,
  });
});

describe("TitleBar", () => {
  it("renders the ROUBO title when no projectName is given", () => {
    render(<TitleBar />);
    expect(screen.getByText("ROUBO")).toBeDefined();
  });

  it("renders project name instead of ROUBO when projectName is provided", () => {
    render(<TitleBar projectName="responda" />);
    expect(screen.getByText("responda")).toBeDefined();
    expect(screen.queryByText("ROUBO")).toBeNull();
  });

  // roubo#1307: the title heading must sit inside a landmark (the banner),
  // otherwise axe's `region` rule flags it on every route.
  it("renders the ROUBO heading inside the banner landmark", () => {
    render(<TitleBar />);
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("heading", { level: 1, name: "ROUBO" })).toBeDefined();
  });

  it("renders the project name heading inside the banner landmark", () => {
    render(<TitleBar projectName="responda" />);
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("heading", { level: 1, name: "responda" })).toBeDefined();
  });
});
