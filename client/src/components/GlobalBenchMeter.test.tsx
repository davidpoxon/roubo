import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("../hooks/useGlobalCap", () => ({
  useGlobalCap: vi.fn(),
}));

import GlobalBenchMeter from "./GlobalBenchMeter";
import { useGlobalCap } from "../hooks/useGlobalCap";
import type { GlobalCapState } from "../hooks/useGlobalCap";

const mockUseGlobalCap = vi.mocked(useGlobalCap);

function capState(current: number, max: number | null): GlobalCapState {
  const isCapped = max !== null;
  return {
    current,
    max,
    isCapped,
    isAtCap: isCapped && current >= max,
    isOverCap: isCapped && current > max,
  };
}

beforeEach(() => {
  mockUseGlobalCap.mockReset();
});

/** The fill bar of the meter: the element that carries the width. */
function fillBar(meter: HTMLElement): HTMLElement {
  const bar = meter.querySelector<HTMLElement>('[style*="width"]');
  if (!bar) throw new Error("fill bar not found");
  return bar;
}

describe("GlobalBenchMeter", () => {
  it("renders nothing when no global cap is set", () => {
    mockUseGlobalCap.mockReturnValue(capState(0, null));
    const { container } = render(<GlobalBenchMeter />);
    expect(container.firstChild).toBeNull();
  });

  it("exposes the exact aria-label and visible count when capped", () => {
    mockUseGlobalCap.mockReturnValue(capState(3, 5));
    render(<GlobalBenchMeter />);
    expect(screen.getByLabelText("Global benches: 3 of 5")).toBeInTheDocument();
    expect(screen.getByText("3 / 5")).toBeInTheDocument();
  });

  it("stays status-error and clamps fill width at 100% when over the cap", () => {
    mockUseGlobalCap.mockReturnValue(capState(12, 10));
    render(<GlobalBenchMeter />);
    const bar = fillBar(screen.getByLabelText("Global benches: 12 of 10"));
    expect(bar.className).toContain("bg-status-error");
    expect(bar.style.width).toBe("100%");
    expect(screen.getByText("12 / 10")).toBeInTheDocument();
  });
});
