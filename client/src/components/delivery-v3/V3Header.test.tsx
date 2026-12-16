// @vitest-environment jsdom
// The header of the v3 Delivery tab (DCB-FR-007): the demonstration of
// DCB-WU-001 over the record fixture of contract 3.0.0.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import V3Header from "./V3Header";

describe("V3Header", () => {
  it("shows the slug, the phase, the open and ready layers and the mode of the record fixture of contract 3.0.0", () => {
    render(<V3Header record={v3FixtureRecord()} />);
    expect(screen.getByRole("heading", { name: "demo-spec" })).toBeInTheDocument();
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
    expect(screen.getByTestId("v3-header-phase")).toHaveAttribute("data-status", "active");
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("4 of 5 open · 2 ready");
    expect(screen.getByTestId("v3-header-mode")).toHaveTextContent("attended mode");
    const segments = screen.getByTestId("v3-header-meter").children;
    expect(segments).toHaveLength(5);
    expect([...segments].filter((s) => s.getAttribute("data-filled") === "true")).toHaveLength(4);
  });

  it("names a phase in words, and shows no meter while the record sets no open cap", () => {
    const base = v3FixtureRecord();
    render(
      <V3Header
        record={{
          ...base,
          phase: "awaiting_confirmation",
          open: { count: 0, cap: 0, units: [], ready_units: [] },
        }}
      />,
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("awaiting confirmation");
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("0 open · 0 ready");
    expect(screen.queryByTestId("v3-header-meter")).toBeNull();
  });
});
