import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Bug, KeyRound, Shield, Tag } from "lucide-react";
import IssueChip from "./IssueChip";
import { axe } from "vitest-axe";
import type { SecurityCategory, StatusTone } from "../lib/chip-mapping";
import { expectNoAxeFindings } from "../test/axe";

describe("IssueChip", () => {
  it("renders status variant as a 4px chip in the issue-open tone", () => {
    const { container } = render(
      <IssueChip variant="status" tone="open">
        Open
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="status"]') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.className).toContain("rounded-chip");
    expect(chip.className).toContain("bg-issue-open");
    expect(chip.className).toContain("text-issue-open-text");
    expect(chip.textContent).toBe("Open");
  });

  it("uses the danger pair for blocked tone and renders the provided icon", () => {
    const { container } = render(
      <IssueChip variant="status" tone="blocked" icon={Tag}>
        Blocked
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="status"]') as HTMLElement;
    expect(chip.className).toContain("bg-danger-surface");
    expect(chip.className).toContain("text-danger-text");
    expect(chip.querySelector("svg")).not.toBeNull();
  });

  it("renders label variant as an outlined chip in the issue-label tone, no icon", () => {
    const { container } = render(
      <IssueChip variant="label" icon={Tag}>
        bug
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="label"]') as HTMLElement;
    expect(chip.className).toContain("rounded-chip");
    expect(chip.className).toContain("border-issue-label-border");
    expect(chip.className).toContain("text-issue-label-text");
    expect(chip.querySelector("svg")).toBeNull();
  });

  it("renders issue-type variant in the issue-type tone with required icon", () => {
    const { container } = render(
      <IssueChip variant="issue-type" icon={Bug}>
        Bug
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="issue-type"]') as HTMLElement;
    expect(chip.className).toContain("rounded-chip");
    expect(chip.className).toContain("bg-issue-type");
    expect(chip.querySelector("svg")).not.toBeNull();
  });

  it("renders metadata variant as a neutral chip with optional icon", () => {
    const { container } = render(
      <IssueChip variant="metadata" icon={KeyRound}>
        Critical
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="metadata"]') as HTMLElement;
    expect(chip.className).toContain("rounded-chip");
    expect(chip.className).toContain("bg-bg-pressed");
    expect(chip.querySelector("svg")).not.toBeNull();
  });

  it("renders metadata variant without an icon (e.g. +N more overflow)", () => {
    const { container } = render(<IssueChip variant="metadata">+3 more</IssueChip>);
    const chip = container.querySelector('[data-chip-category="metadata"]') as HTMLElement;
    expect(chip.querySelector("svg")).toBeNull();
    expect(chip.textContent).toBe("+3 more");
  });

  it("attaches an aria-described description for the blocked chip's blocker list", () => {
    const { container, getByText } = render(
      <IssueChip variant="status" tone="blocked" ariaDescription="Blocked by org/repo#10">
        Blocked
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="status"]') as HTMLElement;
    const describedBy = chip.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    const desc = getByText("Blocked by org/repo#10");
    expect(desc.id).toBe(describedBy);
    expect(desc.className).toContain("sr-only");
  });

  it("bounds a long-label chip to its container and truncates the text span", () => {
    const longLabel = "Adaptive flow scoping: Phase 2 (per-stage mode/depth contract)";
    const { container } = render(
      <IssueChip variant="milestone" tooltip={longLabel}>
        {longLabel}
      </IssueChip>,
    );
    const chip = container.querySelector('[data-chip-category="milestone"]') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.className).toContain("max-w-full");
    expect(chip.className).toContain("min-w-0");
    const textSpan = chip.querySelector("span.truncate") as HTMLElement;
    expect(textSpan).not.toBeNull();
    expect(textSpan.className).toContain("truncate");
    expect(textSpan.className).toContain("min-w-0");
    expect(textSpan.textContent).toBe(longLabel);
  });

  describe("interactive mode (IP-WU-031)", () => {
    it("renders as a non-interactive span when onPress is omitted", () => {
      const { container } = render(
        <IssueChip variant="status" tone="warning">
          Unavailable
        </IssueChip>,
      );
      const chip = container.querySelector('[data-chip-category="status"]') as HTMLElement;
      expect(chip.tagName).toBe("SPAN");
      expect(chip.getAttribute("role")).toBeNull();
    });

    it("renders as an accessible button when onPress is provided", () => {
      const onPress = vi.fn();
      render(
        <IssueChip variant="status" tone="warning" onPress={onPress}>
          Unavailable
        </IssueChip>,
      );
      const chip = screen.getByRole("button", { name: /unavailable/i });
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.className).toContain("bg-accent-muted");
      expect(chip.className).toContain("rounded-chip");
      // Hover draws a hairline in the tone's own text hue, never dims.
      expect(chip.className).toContain("data-[hovered]:border-accent-text");
      expect(chip.className).not.toMatch(/brightness|hover:opacity/);
    });

    it("invokes onPress when the button chip is clicked", async () => {
      const onPress = vi.fn();
      const user = userEvent.setup();
      render(
        <IssueChip variant="status" tone="warning" onPress={onPress}>
          Unavailable
        </IssueChip>,
      );
      await user.click(screen.getByRole("button", { name: /unavailable/i }));
      expect(onPress).toHaveBeenCalledTimes(1);
    });

    it("renders actionSuffix content inside the chip after children", () => {
      render(
        <IssueChip
          variant="status"
          tone="warning"
          onPress={vi.fn()}
          actionSuffix={<span data-testid="retry-link">Retry</span>}
        >
          Unavailable
        </IssueChip>,
      );
      const chip = screen.getByRole("button");
      expect(chip).toContainElement(screen.getByTestId("retry-link"));
      expect(chip.textContent).toContain("Unavailable");
      expect(chip.textContent).toContain("Retry");
    });

    it("preserves ariaDescription wiring in interactive mode", () => {
      render(
        <IssueChip
          variant="status"
          tone="warning"
          ariaDescription="Token lacks security_events scope"
          onPress={vi.fn()}
        >
          Unavailable
        </IssueChip>,
      );
      const chip = screen.getByRole("button");
      const describedBy = chip.getAttribute("aria-describedby");
      expect(describedBy).not.toBeNull();
      const desc = screen.getByText("Token lacks security_events scope");
      expect(desc.id).toBe(describedBy);
      expect(desc.className).toContain("sr-only");
    });
  });

  describe("security-category variant (IP-WU-033)", () => {
    it("uses the neutral tone for codeql", () => {
      const { container } = render(
        <IssueChip variant="security-category" securityCategory="codeql" icon={Shield}>
          CodeQL
        </IssueChip>,
      );
      const chip = container.querySelector(
        '[data-chip-category="security-category"]',
      ) as HTMLElement;
      expect(chip).not.toBeNull();
      expect(chip.className).toContain("rounded-chip");
      expect(chip.className).toContain("bg-bg-pressed");
      expect(chip.querySelector("svg")).not.toBeNull();
    });

    it("wraps in a focusable Button when tooltip is provided", () => {
      const { container } = render(
        <IssueChip
          variant="security-category"
          securityCategory="codeql"
          icon={Shield}
          tooltip="org/repo#code-scanning-7"
        >
          CodeQL
        </IssueChip>,
      );
      const chip = container.querySelector(
        '[data-chip-category="security-category"]',
      ) as HTMLElement;
      expect(chip.tagName).toBe("BUTTON");
    });
  });

  describe("tooltip mode (IP-WU-042)", () => {
    it("renders a keyboard-focusable Button when a tooltip is provided", () => {
      const { container } = render(
        <IssueChip variant="issue-type" icon={Bug} tooltip="Severity: High">
          CodeQL
        </IssueChip>,
      );
      const chip = container.querySelector('[data-chip-category="issue-type"]') as HTMLElement;
      expect(chip).not.toBeNull();
      expect(chip.tagName).toBe("BUTTON");
      expect(chip.className).toContain("focus-visible:ring-focus-ring");
      expect(chip.textContent).toContain("CodeQL");
    });

    it("renders a plain span when no tooltip is provided", () => {
      const { container } = render(
        <IssueChip variant="issue-type" icon={Bug}>
          Bug
        </IssueChip>,
      );
      const chip = container.querySelector('[data-chip-category="issue-type"]') as HTMLElement;
      expect(chip.tagName).toBe("SPAN");
    });
  });
});

// IP-WU-036 / IP-TC-099: zero serious axe violations on the issues-list
// `security-category` chip variant across all three SecurityCategory values.
// #1296: every chip tone, static and pressable.
describe("IssueChip: accessibility", () => {
  const CATEGORIES: { value: SecurityCategory; label: string }[] = [
    { value: "codeql", label: "CodeQL" },
    { value: "secret-scanning", label: "Secret scanning" },
    { value: "dependabot", label: "Dependabot" },
  ];

  const STATUS_TONES: StatusTone[] = [
    "open",
    "in-progress",
    "blocked",
    "done",
    "neutral",
    "warning",
  ];

  afterEach(() => {
    cleanup();
  });

  describe("IssueChip security-category: axe-core (IP-WU-036)", () => {
    for (const { value, label } of CATEGORIES) {
      it(`has no axe violations on the ${value} variant`, async () => {
        const { container } = render(
          <IssueChip variant="security-category" securityCategory={value}>
            {label}
          </IssueChip>,
        );
        const results = await axe(container);
        expectNoAxeFindings(results);
      });

      it(`has no axe violations on the ${value} variant with a tooltip`, async () => {
        const { container } = render(
          <IssueChip
            variant="security-category"
            securityCategory={value}
            tooltip="High severity"
            ariaDescription={`${label} alert: high severity`}
          >
            {label}
          </IssueChip>,
        );
        const results = await axe(container);
        expectNoAxeFindings(results);
      });
    }
  });

  describe("IssueChip: axe-core (#1296)", () => {
    it("has no axe findings on every tone", async () => {
      const { container } = render(
        <div>
          {STATUS_TONES.map((tone) => (
            <IssueChip key={tone} variant="status" tone={tone}>
              {tone}
            </IssueChip>
          ))}
          <IssueChip variant="milestone">v1.2</IssueChip>
          <IssueChip variant="label">bug</IssueChip>
          <IssueChip variant="issue-type" icon={Bug}>
            Bug
          </IssueChip>
          <IssueChip variant="metadata">+3 more</IssueChip>
          <IssueChip variant="status" tone="warning" onPress={() => {}}>
            Unavailable
          </IssueChip>
          <IssueChip variant="milestone" tooltip="Due in 3 days">
            v1.3
          </IssueChip>
        </div>,
      );
      expectNoAxeFindings(await axe(container));
    });
  });
});
