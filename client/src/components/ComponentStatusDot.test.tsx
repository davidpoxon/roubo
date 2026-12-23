import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import ComponentStatusDot from "./ComponentStatusDot";

describe("ComponentStatusDot", () => {
  it("sets title to status when no label provided", () => {
    render(<ComponentStatusDot status="running" />);
    expect(screen.getByTitle("running")).toBeInTheDocument();
  });

  it("sets title to label: status when label provided", () => {
    render(<ComponentStatusDot status="running" label="Web Server" />);
    expect(screen.getByTitle("Web Server: running")).toBeInTheDocument();
  });

  it("names the component and status to assistive technology when labelled", () => {
    render(<ComponentStatusDot status="error" label="api" />);
    expect(screen.getByRole("img", { name: "api: error" })).toBeInTheDocument();
  });

  it("is decorative when the caller shows the status as text beside it", () => {
    render(<ComponentStatusDot status="running" />);
    expect(screen.getByTitle("running")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("img", { hidden: true })).toBeNull();
  });
});
