// The header of the v3 Delivery tab (DCB-FR-007): the demonstration of
// DCB-WU-001 over the record fixture of contract 3.0.0.
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import V3Header from "./V3Header";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { deliveryAdjustment } from "../../../../shared/test/delivery-v3";

afterEach(() => {
  vi.useRealTimers();
});

describe("V3Header", () => {
  it("shows the slug, the phase, the open and ready layers and the mode of the record fixture of contract 3.0.0", () => {
    render(<V3Header record={deliveryV3Record()} />);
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
    const base = deliveryV3Record();
    render(
      <V3Header
        record={{
          ...base,
          phase: "winding_down",
          open: { count: 8, cap: 0, units: [], ready_units: [] },
        }}
      />,
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("winding down");
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("8 open · 0 ready");
    expect(screen.queryByTestId("v3-header-meter")).toBeNull();
  });

  it("shows no count of open layers before the plan is confirmed and after the delivery is complete", () => {
    const base = deliveryV3Record();
    for (const phase of ["awaiting_confirmation", "complete"] as const) {
      const { unmount } = render(<V3Header record={{ ...base, phase }} />);
      expect(screen.queryByTestId("v3-header-open"), phase).toBeNull();
      expect(screen.queryByTestId("v3-header-meter"), phase).toBeNull();
      unmount();
    }
  });

  it("gives a complete delivery the dot of a delivery that works", () => {
    render(<V3Header record={{ ...deliveryV3Record(), phase: "complete" }} />);
    expect(screen.getByTestId("v3-header-phase")).toHaveAttribute("data-status", "active");
  });

  it("DCB-FR-056 shows a stopped host in place of the phase, with the error dot", () => {
    const record = deliveryV3Record();
    // The last beat of the host is 121 seconds before the time of the view.
    const now = new Date(Date.parse(record.host.run_seen_at) + 121_000).toISOString();
    const { rerender } = render(<V3Header record={record} now={now} />);
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("host stopped");
    expect(screen.getByTestId("v3-header-phase")).toHaveAttribute("data-status", "error");
    expect(screen.getByTestId("v3-header")).toHaveAttribute("data-phase", "running");

    // 120 seconds is not yet a stop.
    const before = new Date(Date.parse(record.host.run_seen_at) + 120_000).toISOString();
    rerender(<V3Header record={record} now={before} />);
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
  });

  it("DCB-FR-056 counts on from the time of the view, and names the stop with no new read", () => {
    const record = deliveryV3Record();
    const seen = Date.parse(record.host.run_seen_at);
    vi.useFakeTimers({ now: seen });
    const now = new Date(seen + 100_000).toISOString();
    const { rerender } = render(<V3Header record={record} now={now} />);
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
    // 121 seconds after the last beat, with the same view.
    act(() => vi.advanceTimersByTime(21_000));
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("host stopped");

    // A screen fixture keeps the time of its view.
    rerender(<V3Header record={record} now={now} countOn={false} />);
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
  });

  it.each([
    ["map", "Dependencies"],
    ["digest", "Cases, time and digest"],
    ["steer", "Steer and control"],
  ] as const)("marks the link of the open view %s, and no other", (current, name) => {
    const open = vi.fn();
    render(
      <V3Header
        record={deliveryV3Record()}
        current={current}
        onOpenMap={open}
        onOpenDigest={open}
        onOpenSteer={open}
      />,
    );
    const marked = screen
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "page");
    expect(marked.map((button) => button.textContent)).toEqual([name]);
  });

  it("links to each view that the tab gives a handler for", async () => {
    const opened: string[] = [];
    const { rerender } = render(
      <V3Header
        record={deliveryV3Record()}
        onOpenMap={() => opened.push("map")}
        onOpenDigest={() => opened.push("digest")}
        onOpenSteer={() => opened.push("steer")}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Views of the delivery" });
    const names = ["Dependencies", "Cases, time and digest", "Steer and control"];
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(names);
    for (const name of names) await userEvent.click(within(nav).getByRole("button", { name }));
    expect(opened).toEqual(["map", "digest", "steer"]);
    // A header with no handler has no link, and no navigation.
    rerender(<V3Header record={deliveryV3Record()} onOpenMap={() => undefined} />);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Dependencies",
    ]);
    rerender(<V3Header record={deliveryV3Record()} />);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("dcb_tc_170_counts_the_open_adjustments_in_the_link", () => {
    const record = deliveryV3Record({
      adjustments: [
        deliveryAdjustment({ id: "adj-1", effect: "asked" }),
        deliveryAdjustment({ id: "adj-2" }),
      ],
    });
    render(<V3Header record={record} onOpenAdjustments={() => {}} />);
    expect(screen.getByRole("button", { name: "Adjustments 1" })).toBeInTheDocument();
  });
});
