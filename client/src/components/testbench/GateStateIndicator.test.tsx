// #726 (VG-NFR-004): every gate status renders a visible text label (never colour
// alone) plus a decorative dot, across the full GateStatus set.

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { GateStatus } from "../../lib/api";
import GateStateIndicator from "./GateStateIndicator";

const CASES: { status: GateStatus; label: string }[] = [
  { status: "passed", label: "Passed" },
  { status: "failed", label: "Failed" },
  { status: "pending", label: "Pending" },
  { status: "stale", label: "Stale" },
  { status: "no_gating_cases", label: "No gating cases" },
];

describe("GateStateIndicator", () => {
  for (const { status, label } of CASES) {
    it(`renders a text label for the ${status} status`, () => {
      render(<GateStateIndicator status={status} />);
      const dot = screen.getByText(label).previousElementSibling;
      expect(dot).toHaveAttribute("aria-hidden", "true");
    });
  }
});
