// #525: useElementWidth observes a ref'd element and returns its content-box
// width in px. jsdom has no layout (clientWidth is 0), so these tests stub
// clientWidth to assert the hook reads it on mount and re-reads on resize.

import { describe, it, expect, afterEach, vi } from "vitest";
import { useRef } from "react";
import { render, screen } from "@testing-library/react";
import { useResizes } from "../../test/resize-observer";
import { useElementWidth } from "./useElementWidth";

function Probe() {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref);
  return (
    <div ref={ref} data-testid="probe">
      {width}
    </div>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useElementWidth", () => {
  const resize = useResizes();

  it("reads the element width on mount", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(512);
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("512");
  });

  it("re-reads the width when the observer fires", () => {
    const spy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("300");

    spy.mockReturnValue(700);
    resize();
    expect(screen.getByTestId("probe")).toHaveTextContent("700");
  });
});
