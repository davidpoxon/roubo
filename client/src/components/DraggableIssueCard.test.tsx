import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import DraggableIssueCard from "./DraggableIssueCard";
import type { NormalizedIssue } from "@roubo/shared";
import { chipKinds, chipOf } from "../test/chips";
import { makeIssue } from "../../../shared/test/issues";

const mockUseDraggable = vi.fn((_args?: unknown) => ({
  attributes: {},
  listeners: {},
  setNodeRef: vi.fn(),
  isDragging: false,
}));

vi.mock("@dnd-kit/core", () => ({
  useDraggable: (args: unknown) => mockUseDraggable(args),
}));

const cardIssue = (overrides: Partial<NormalizedIssue> = {}) =>
  makeIssue({ externalId: "42", title: "Fix the bug", ...overrides });

describe("DraggableIssueCard", () => {
  it("renders externalId and title", () => {
    render(<DraggableIssueCard issue={cardIssue()} />);
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("Fix the bug")).toBeInTheDocument();
  });

  it("renders only the issue reference, stripping the owner/repo prefix", () => {
    render(<DraggableIssueCard issue={cardIssue({ externalId: "davidpoxon/roubo#76" })} />);
    expect(screen.getByText("#76")).toBeInTheDocument();
    expect(screen.queryByText(/davidpoxon\/roubo/)).not.toBeInTheDocument();
  });

  it("renders labels", () => {
    render(<DraggableIssueCard issue={cardIssue({ labels: ["bug", "help wanted"] })} />);
    expect(screen.getByText("bug")).toBeInTheDocument();
    expect(screen.getByText("help wanted")).toBeInTheDocument();
  });

  it("renders the primary assignee's display name", () => {
    render(
      <DraggableIssueCard
        issue={cardIssue({ assignees: [{ externalId: "alice", displayName: "Alice" }] })}
      />,
    );
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });

  it('shows "Bench X" badge when assigned', () => {
    render(<DraggableIssueCard issue={cardIssue()} assignedBenchId={3} />);
    expect(screen.getByText("Bench 3")).toBeInTheDocument();
  });

  it("does not show bench badge when not assigned", () => {
    render(<DraggableIssueCard issue={cardIssue()} />);
    expect(screen.queryByText(/bench/i)).not.toBeInTheDocument();
  });

  it("renders the external link button", () => {
    render(<DraggableIssueCard issue={cardIssue()} />);
    expect(screen.getByRole("button", { name: /open 42/i })).toBeInTheDocument();
  });

  it("renders issueType when present", () => {
    render(<DraggableIssueCard issue={cardIssue({ issueType: "Bug" })} />);
    expect(screen.getByText("Bug")).toBeInTheDocument();
  });

  it("renders currentState", () => {
    render(<DraggableIssueCard issue={cardIssue({ currentState: "in-review" })} />);
    expect(screen.getByText("in-review")).toBeInTheDocument();
  });

  it('renders "Blocked by" label when issue is blocked', () => {
    render(<DraggableIssueCard issue={cardIssue({ blockedBy: ["org/repo#10"] })} />);
    expect(screen.getByText(/blocked by/i)).toBeInTheDocument();
    expect(screen.getByText(/org\/repo#10/)).toBeInTheDocument();
  });

  it("collapses to a danger-toned Status chip labelled 'Blocked' when blocked", () => {
    render(<DraggableIssueCard issue={cardIssue({ blockedBy: ["org/repo#10"] })} />);
    const statusChip = chipOf("Blocked");
    expect(statusChip).toHaveAttribute("data-chip-category", "status");
    expect(statusChip.className).toContain("text-danger-text");
    expect(statusChip.className).toContain("rounded-chip");
  });

  it("renders the issue-type chip in the issue-type tone with leading icon", () => {
    render(<DraggableIssueCard issue={cardIssue({ issueType: "bug" })} />);
    const typeChip = chipOf("bug");
    expect(typeChip).toHaveAttribute("data-chip-category", "issue-type");
    expect(typeChip.className).toContain("bg-issue-type");
    expect(typeChip.querySelector("svg")).not.toBeNull();
  });

  it.each([
    {
      name: "CodeQL",
      issue: {
        externalId: "org/repo#code-scanning-7",
        issueType: "security-code-scanning",
        raw: { rule: { security_severity_level: "high" } },
      },
      tone: "bg-bg-pressed",
    },
    {
      name: "Dependabot",
      issue: {
        externalId: "org/repo#dependabot-3",
        issueType: "security-dependabot",
        raw: { security_advisory: { severity: "critical" } },
      },
      tone: "bg-bg-pressed",
    },
    {
      name: "Secret scanning",
      issue: {
        externalId: "org/repo#secret-scanning-9",
        issueType: "security-secret-scanning",
        raw: { secret_type_display_name: "AWS access key" },
      },
      tone: "bg-accent-muted",
    },
  ])(
    "renders a $name alert row as a security-category chip (IP-WU-033, IP-FR-075)",
    ({ name, issue, tone }) => {
      render(<DraggableIssueCard issue={cardIssue(issue)} />);
      const chip = chipOf(name);
      expect(chip).toHaveAttribute("data-chip-category", "security-category");
      expect(chip.querySelector("svg")).not.toBeNull();
      expect(chip.className).toContain(tone);
      // Tooltip provided => keyboard-focusable Button wrapper.
      expect(chip.tagName).toBe("BUTTON");
      // Duplicate row-level issue-type chip is suppressed for security rows.
      expect(chipKinds()).not.toContain("issue-type");
    },
  );

  it("renders the security-category chip in the chips row, leading the status chip (IP-WU-033)", () => {
    render(
      <DraggableIssueCard
        issue={cardIssue({
          externalId: "org/repo#code-scanning-7",
          issueType: "security-code-scanning",
          title: "SQL injection in handler",
          raw: { rule: { security_severity_level: "high" } },
        })}
      />,
    );
    const chip = chipOf("CodeQL");
    const statusChip = chipOf("open");
    const titleSpan = screen.getByText("SQL injection in handler");
    // The chip lives in the chips row (alongside the status chip), not on the
    // title line, so it no longer overlaps the open-in-browser button.
    expect(chip.parentElement).toBe(statusChip.parentElement);
    expect(chip.parentElement).not.toBe(titleSpan.parentElement);
    // It leads the chips row, before the status chip.
    expect(chip.compareDocumentPosition(statusChip) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("does not render a security-category chip for regular issueTypes (IP-WU-033)", () => {
    render(<DraggableIssueCard issue={cardIssue({ issueType: "bug" })} />);
    expect(chipKinds()).toContain("issue-type");
    expect(chipKinds()).not.toContain("security-category");
  });

  it("renders a milestone-toned chip right after status when facetValues.milestone is set", () => {
    render(<DraggableIssueCard issue={cardIssue({ facetValues: { milestone: "v1.2" } })} />);
    const milestoneChip = chipOf("v1.2");
    const statusChip = chipOf("open");
    expect(milestoneChip).toHaveAttribute("data-chip-category", "milestone");
    expect(milestoneChip.className).toContain("bg-issue-milestone");
    expect(milestoneChip.querySelector("svg")).not.toBeNull();
    // It sits in the chips row immediately after the status chip.
    expect(milestoneChip.parentElement).toBe(statusChip.parentElement);
    expect(
      statusChip.compareDocumentPosition(milestoneChip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("does not render a milestone chip when there is no milestone facet", () => {
    render(<DraggableIssueCard issue={cardIssue()} />);
    expect(chipKinds()).toContain("status");
    expect(chipKinds()).not.toContain("milestone");
  });

  it("renders alert rows with no transition or assign affordance (IP-FR-075)", () => {
    render(
      <DraggableIssueCard
        issue={cardIssue({
          issueType: "security-code-scanning",
          allowedTransitions: [],
          raw: { rule: { security_severity_level: "high" } },
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "CodeQL" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /assign|transition|state|status change/i }),
    ).toBeNull();
  });

  it("keeps the drag handle enabled for alert rows so bench creation still works", () => {
    render(
      <DraggableIssueCard
        issue={cardIssue({
          issueType: "security-code-scanning",
          allowedTransitions: [],
          raw: { rule: { security_severity_level: "high" } },
        })}
      />,
    );
    expect(mockUseDraggable).toHaveBeenCalledWith(expect.objectContaining({ disabled: false }));
  });

  it("renders labels as issue-label border-only chips at the chip radius", () => {
    render(<DraggableIssueCard issue={cardIssue({ labels: ["bug"] })} />);
    const labelChip = chipOf("bug");
    expect(labelChip).toHaveAttribute("data-chip-category", "label");
    expect(labelChip.className).toContain("rounded-chip");
    expect(labelChip.className).toContain("border-issue-label-border");
  });

  it("truncates to <=6 chips and renders a +N more chip when row overflows", () => {
    render(
      <DraggableIssueCard
        issue={cardIssue({
          issueType: "bug",
          labels: ["a", "b", "c", "d", "e", "f", "g", "h"],
        })}
      />,
    );
    expect(chipKinds().length).toBeLessThanOrEqual(6);
    expect(screen.getByText(/^\+\d+ more$/)).toBeInTheDocument();
  });

  it("marks the card as disabled when the issue is blocked", () => {
    const { container } = render(
      <DraggableIssueCard issue={cardIssue({ blockedBy: ["other#99"] })} />,
    );
    expect(container.firstElementChild).toHaveAttribute("aria-disabled", "true");
  });

  it("does not mark the card as disabled when nothing blocks the issue", () => {
    const { container } = render(<DraggableIssueCard issue={cardIssue()} />);
    expect(container.firstElementChild).not.toHaveAttribute("aria-disabled");
  });

  it("does not render blocked label when blockedBy is empty", () => {
    render(<DraggableIssueCard issue={cardIssue({ blockedBy: [] })} />);
    expect(screen.queryByText(/blocked by/i)).not.toBeInTheDocument();
  });

  it("calls useDraggable with disabled:true when issue is blocked", () => {
    render(<DraggableIssueCard issue={cardIssue({ blockedBy: ["other#5"] })} />);
    expect(mockUseDraggable).toHaveBeenCalledWith(expect.objectContaining({ disabled: true }));
  });

  it('uses "issue-{externalId}" as drag id when no dragIdSuffix provided', () => {
    render(<DraggableIssueCard issue={cardIssue()} />);
    expect(mockUseDraggable).toHaveBeenCalledWith(expect.objectContaining({ id: "issue-42" }));
  });

  it("appends dragIdSuffix to drag id when provided", () => {
    render(<DraggableIssueCard issue={cardIssue()} dragIdSuffix="backend" />);
    expect(mockUseDraggable).toHaveBeenCalledWith(
      expect.objectContaining({ id: "issue-42-backend" }),
    );
  });

  it('shows "Blocks N issues" when blocks.length > 1', () => {
    render(<DraggableIssueCard issue={cardIssue({ blocks: ["a", "b", "c"] })} />);
    expect(screen.getByText("Blocks 3 issues")).toBeInTheDocument();
  });

  it('shows "Blocks 1 issue" (singular) when blocks has one entry', () => {
    render(<DraggableIssueCard issue={cardIssue({ blocks: ["a"] })} />);
    expect(screen.getByText("Blocks 1 issue")).toBeInTheDocument();
  });

  it("does not show blocking indicator when blocks is empty", () => {
    render(<DraggableIssueCard issue={cardIssue({ blocks: [] })} />);
    expect(screen.queryByText(/blocks/i)).not.toBeInTheDocument();
  });
});
