import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConnectionState } from "@roubo/shared";
import ConnectionStatusPill from "./ConnectionStatusPill";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../../test/axe";

// Tuesday, 2026-05-19T09:07:00 local: yields "as of 09:07" regardless of timezone
// because we format with the *local* hours/minutes of the Date instance.
const FIXED_CHECKED_AT = new Date(2026, 4, 19, 9, 7, 0).toISOString();

interface VariantCase {
  state: ConnectionState;
  label: string;
  /** Token in the wrap classes that distinguishes this variant from the others. */
  wrapToken: string;
}

const VARIANTS: VariantCase[] = [
  { state: "connected", label: "Connected", wrapToken: "bg-success-surface" },
  { state: "disconnected", label: "Not connected", wrapToken: "bg-bg-pressed" },
  { state: "auth-problem", label: "Sign in again", wrapToken: "bg-accent-muted" },
  { state: "errored", label: "Error", wrapToken: "bg-danger-surface" },
  { state: "disabled", label: "Disabled", wrapToken: "bg-bg-hover" },
];

describe("ConnectionStatusPill: five-variant taxonomy (IP-TC-108)", () => {
  for (const variant of VARIANTS) {
    it(`renders the ${variant.state} variant with label "${variant.label}" and its colour token`, () => {
      render(
        <ConnectionStatusPill status={{ state: variant.state, checkedAt: FIXED_CHECKED_AT }} />,
      );
      const pill = screen.getByTestId("connection-status-pill");
      expect(pill.dataset.state).toBe(variant.state);
      expect(pill).toHaveTextContent(variant.label);
      expect(pill.className).toContain(variant.wrapToken);
    });
  }

  it("renders a distinct icon per variant so greyscale / colour-blind users can still distinguish them", () => {
    const seenIconShapes = new Set<string>();
    for (const variant of VARIANTS) {
      const { unmount } = render(
        <ConnectionStatusPill status={{ state: variant.state, checkedAt: FIXED_CHECKED_AT }} />,
      );
      const pill = screen.getByTestId("connection-status-pill");
      const svg = pill.querySelector("svg");
      if (!svg) throw new Error(`no <svg> rendered for ${variant.state}`);
      // lucide-react renders each icon with a unique `class` token "lucide-<name>"
      const lucideClass = Array.from(svg.classList).find((c) => c.startsWith("lucide-"));
      if (!lucideClass) throw new Error(`no lucide- class on <svg> for ${variant.state}`);
      seenIconShapes.add(lucideClass);
      unmount();
    }
    // Five variants must yield five distinct icon shapes.
    expect(seenIconShapes.size).toBe(VARIANTS.length);
  });
});

describe("ConnectionStatusPill: timestamp behaviour", () => {
  it("renders the checkedAt timestamp as 'as of HH:MM' on non-disabled variants", () => {
    render(<ConnectionStatusPill status={{ state: "connected", checkedAt: FIXED_CHECKED_AT }} />);
    expect(screen.getByTestId("connection-status-pill-timestamp")).toHaveTextContent("as of 09:07");
  });

  it("omits the timestamp entirely on the disabled variant (mockups §21)", () => {
    render(<ConnectionStatusPill status={{ state: "disabled", checkedAt: FIXED_CHECKED_AT }} />);
    expect(screen.queryByTestId("connection-status-pill-timestamp")).toBeNull();
  });

  it("omits the timestamp when checkedAt is not provided", () => {
    render(<ConnectionStatusPill status={{ state: "connected" }} />);
    expect(screen.queryByTestId("connection-status-pill-timestamp")).toBeNull();
  });
});

describe("ConnectionStatusPill: rechecking state (IP-TC-111)", () => {
  it("replaces the timestamp with a pulsing 'rechecking...' when rechecking is true", () => {
    render(
      <ConnectionStatusPill
        status={{ state: "connected", checkedAt: FIXED_CHECKED_AT }}
        rechecking
      />,
    );
    const ts = screen.getByTestId("connection-status-pill-timestamp");
    expect(ts).toHaveTextContent("rechecking...");
    expect(ts.className).toContain("animate-status-pulse");
  });

  it("never enters the rechecking state on the disabled variant", () => {
    render(<ConnectionStatusPill status={{ state: "disabled" }} rechecking />);
    // disabled never carries a timestamp, and that holds even with rechecking=true
    expect(screen.queryByTestId("connection-status-pill-timestamp")).toBeNull();
  });
});

describe("ConnectionStatusPill: tooltip surfaces detail (IP-TC-193)", () => {
  it("attaches an accessible name combining label + detail on auth-problem", async () => {
    render(
      <ConnectionStatusPill
        status={{
          state: "auth-problem",
          detail: "Token expired 2 hours ago. Click Configure to sign in again.",
          checkedAt: FIXED_CHECKED_AT,
        }}
      />,
    );
    const trigger = screen.getByTestId("connection-status-pill");
    expect(trigger.getAttribute("aria-label")).toContain("Sign in again");
    expect(trigger.getAttribute("aria-label")).toContain("Token expired 2 hours ago");
  });

  it("attaches an accessible name combining label + detail on errored", () => {
    render(
      <ConnectionStatusPill
        status={{
          state: "errored",
          detail: "Rate-limited until 14:42 UTC. Cut list shows last-known data.",
          checkedAt: FIXED_CHECKED_AT,
        }}
      />,
    );
    const trigger = screen.getByTestId("connection-status-pill");
    expect(trigger.getAttribute("aria-label")).toContain("Rate-limited until 14:42 UTC");
  });

  it("renders the tooltip content when the trigger receives keyboard focus", async () => {
    const user = userEvent.setup();
    render(
      <ConnectionStatusPill
        status={{
          state: "errored",
          detail: "Rate-limited until 14:42 UTC.",
          checkedAt: FIXED_CHECKED_AT,
        }}
      />,
    );
    await user.tab();
    const tooltip = await screen.findByTestId("connection-status-pill-tooltip");
    expect(tooltip).toHaveTextContent("Rate-limited until 14:42 UTC.");
  });

  it("does NOT render the tooltip wrapper on connected / disconnected / disabled", () => {
    for (const state of ["connected", "disconnected", "disabled"] as const) {
      const { unmount } = render(
        <ConnectionStatusPill status={{ state, detail: "ignored", checkedAt: FIXED_CHECKED_AT }} />,
      );
      const pill = screen.getByTestId("connection-status-pill");
      // The non-tooltip path renders a plain <span>, not a <button>.
      expect(pill.tagName.toLowerCase()).toBe("span");
      unmount();
    }
  });

  it("does NOT render the tooltip wrapper when detail is missing on auth-problem / errored", () => {
    for (const state of ["auth-problem", "errored"] as const) {
      const { unmount } = render(
        <ConnectionStatusPill status={{ state, checkedAt: FIXED_CHECKED_AT }} />,
      );
      const pill = screen.getByTestId("connection-status-pill");
      expect(pill.tagName.toLowerCase()).toBe("span");
      unmount();
    }
  });
});

describe("ConnectionStatusPill: axe-core a11y (TC-134 intent: zero contrast violations)", () => {
  const VARIANTS_WITH_DETAIL: { state: ConnectionState; detail?: string }[] = [
    { state: "connected" },
    { state: "disconnected" },
    {
      state: "auth-problem",
      detail: "Token expired 2 hours ago. Click Configure to sign in again.",
    },
    { state: "errored", detail: "Rate-limited until 14:42 UTC. Cut list shows last-known data." },
    { state: "disabled" },
  ];

  for (const variant of VARIANTS_WITH_DETAIL) {
    it(`has no axe violations on the ${variant.state} variant`, async () => {
      const { container } = render(
        <ConnectionStatusPill
          status={{
            state: variant.state,
            detail: variant.detail,
            checkedAt: variant.state === "disabled" ? undefined : FIXED_CHECKED_AT,
          }}
        />,
      );
      const results = await axe(container);
      expectNoAxeFindings(results);
    });
  }

  it("has no axe violations in the rechecking state", async () => {
    const { container } = render(
      <ConnectionStatusPill
        status={{ state: "connected", checkedAt: FIXED_CHECKED_AT }}
        rechecking
      />,
    );
    const results = await axe(container);
    expectNoAxeFindings(results);
  });
});
