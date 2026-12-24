// #471 TC-019/TC-021/TC-022/TC-023/TC-024/TC-031/TC-036: the case detail pane
// renders the case in full (metadata, preconditions, ordered steps, expected
// observations), each observation carries a keyboard-operable segmented pass/fail
// mark control, the per-case status reflects the marks and an override is shown
// distinctly from the derived value, and the pane has zero axe violations.
//
// #523: the pass/fail mark control is a toggle (re-pressing the selected segment
// clears it, no eraser); selecting a new case scrolls the left column back to
// the top; and when the pane is narrow the notes are a bottom drawer rather than
// a side rail.
//
// #525: the rail-vs-drawer choice is now driven by the pane's measured container
// width (NOTES_RAIL_MIN_WIDTH), not a viewport breakpoint. jsdom reports a width
// of 0 (no layout), so the default here is the bottom-drawer layout; the
// width-gated tests stub clientWidth to exercise the inline-rail branch.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import type { Case, CaseResult } from "@roubo/shared/testbench-contracts";
import CaseDetail from "./CaseDetail";
import { expectNoAxeFindings } from "../../test/axe";

vi.mock("../../hooks/useTestbenchMarks");
import { useMarkObservation, useSetStatusOverride } from "../../hooks/useTestbenchMarks";

// CaseDetail now mounts the NotesRail (#487 integration), which calls
// useAppendNote; mock it so the pane renders without a QueryClientProvider.
vi.mock("../../hooks/useTestbenchNotes");
import { useAppendNote } from "../../hooks/useTestbenchNotes";

// #1167: the pane now offers the lifecycle write path, which mounts the
// useSetCaseLifecycle mutation; mock it for the same reason as the notes hook.
vi.mock("../../hooks/useTestbenchPlan", () => ({
  useSetCaseLifecycle: vi.fn(),
  caseLifecycleErrorMessage: (error: unknown) => (error ? (error as Error).message : null),
}));
import { useSetCaseLifecycle } from "../../hooks/useTestbenchPlan";

// #1169: the supersede form no longer takes a typed pointer; it opens the
// ReplacementPicker, which loads its candidate closure through this hook. The
// picker itself is real here, so the pointer these tests record is the one the
// picker actually hands back.
vi.mock("../../hooks/useReplacementCandidates", () => ({
  useReplacementCandidates: vi.fn(),
}));
import { useReplacementCandidates } from "../../hooks/useReplacementCandidates";
import type { ReplacementCandidatesResponse } from "../../lib/api";
import { pasteInto } from "../../test/fields";

const mockMark = vi.mocked(useMarkObservation);
const mockOverride = vi.mocked(useSetStatusOverride);
const mockAppendNote = vi.mocked(useAppendNote);
const mockSetLifecycle = vi.mocked(useSetCaseLifecycle);
const mockCandidates = vi.mocked(useReplacementCandidates);

const OWN_SPEC_PLAN = {
  specSlug: "testbench",
  cases: [
    { id: "TC-001", title: "Mark each observation pass or fail", area: "testbench", level: 3 },
    { id: "TC-009", title: "A live replacement case", area: "testbench", level: 2 },
  ],
};
const OTHER_SPEC_PLAN = {
  specSlug: "other-spec",
  cases: [{ id: "TC-009", title: "A live case elsewhere", area: "gate", level: 1 }],
};

function candidatePayload(slug: string): ReplacementCandidatesResponse {
  return {
    originSlug: "testbench",
    slug,
    specs: [
      { slug: "testbench", caseCount: 2, archived: false },
      { slug: "other-spec", caseCount: 1, archived: false },
    ],
    plans:
      slug === "testbench"
        ? { testbench: OWN_SPEC_PLAN }
        : { testbench: OWN_SPEC_PLAN, "other-spec": OTHER_SPEC_PLAN },
    specLifecycles: {},
  };
}

function makeMutationMock(mutate = vi.fn()) {
  return { mutate, isPending: false } as never;
}

const CASE: Case = {
  id: "TC-001",
  title: "Mark each observation pass or fail",
  area: "testbench",
  level: 3,
  type: "integration",
  priority: "P0",
  tags: ["smoke"],
  linked_requirement_ids: ["FR-001"],
  linked_user_story_ids: [],
  preconditions: ["A bench is open", "TestBench is enabled"],
  steps: [
    {
      id: "s1",
      instruction: "Open the case detail",
      observations: [
        { id: "o1", expected: "The detail shows steps and observations" },
        { id: "o2", expected: "Each mark is timestamped" },
      ],
    },
    {
      id: "s2",
      instruction: "Mark an observation",
      observations: [{ id: "o3", expected: "The status updates from the marks" }],
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  mockMark.mockReturnValue(makeMutationMock());
  mockOverride.mockReturnValue(makeMutationMock());
  mockAppendNote.mockReturnValue(makeMutationMock());
  mockSetLifecycle.mockReturnValue(makeMutationMock());
  mockCandidates.mockImplementation(
    (_projectId: string, _benchId: number, slug: string | undefined) =>
      ({
        data: candidatePayload(slug ?? "testbench"),
        isLoading: false,
        isError: false,
        error: null,
      }) as never,
  );
});

describe("CaseDetail full render (TC-019)", () => {
  it("shows title, id/level/priority, preconditions, ordered steps, and every observation", () => {
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={undefined} />);

    expect(screen.getByRole("heading", { name: CASE.title })).toBeInTheDocument();
    expect(screen.getByText("TC-001")).toBeInTheDocument();
    expect(screen.getByText("integration")).toBeInTheDocument();
    expect(screen.getByText("L3")).toBeInTheDocument();
    expect(screen.getByText("P0")).toBeInTheDocument();
    expect(screen.getByText("A bench is open")).toBeInTheDocument();
    expect(screen.getByText("Open the case detail")).toBeInTheDocument();
    expect(screen.getByText("Mark an observation")).toBeInTheDocument();
    expect(screen.getByText("The detail shows steps and observations")).toBeInTheDocument();
    expect(screen.getByText("Each mark is timestamped")).toBeInTheDocument();
    expect(screen.getByText("The status updates from the marks")).toBeInTheDocument();
    // One mark control per observation. The single-select ToggleButtonGroup
    // exposes radiogroup/radio semantics (one tab stop, arrow-key navigation).
    expect(screen.getAllByRole("radiogroup")).toHaveLength(3);
  });
});

describe("CaseDetail observation mark control (TC-021/TC-031)", () => {
  it("marks an observation pass via the mutation hook", async () => {
    const user = userEvent.setup();
    const mutate = vi.fn();
    mockMark.mockReturnValue(makeMutationMock(mutate));

    render(<CaseDetail projectId="p1" benchId={3} testCase={CASE} result={undefined} />);

    const firstGroup = screen.getAllByRole("radiogroup")[0];
    await user.click(within(firstGroup).getByRole("radio", { name: "Pass" }));

    expect(mutate).toHaveBeenCalledWith(
      {
        projectId: "p1",
        benchId: 3,
        caseId: "TC-001",
        observationId: "o1",
        result: "pass",
      },
      expect.objectContaining({ onSettled: expect.any(Function) }),
    );
  });

  it("clears the mark when the already-selected segment is re-pressed (toggle-to-unset, #523)", async () => {
    const user = userEvent.setup();
    const mutate = vi.fn();
    mockMark.mockReturnValue(makeMutationMock(mutate));
    const result: CaseResult = {
      observationMarks: {
        o1: { result: "pass", author: { name: "Ada", email: "a@e.com" }, timestamp: "t" },
      },
      derivedStatus: "in_progress",
      notes: [],
    };
    render(<CaseDetail projectId="p1" benchId={3} testCase={CASE} result={result} />);

    const firstGroup = screen.getAllByRole("radiogroup")[0];
    // The Pass segment is already selected; pressing it again clears the mark.
    await user.click(within(firstGroup).getByRole("radio", { name: "Pass" }));

    expect(mutate).toHaveBeenCalledWith(
      {
        projectId: "p1",
        benchId: 3,
        caseId: "TC-001",
        observationId: "o1",
        result: null,
      },
      expect.objectContaining({ onSettled: expect.any(Function) }),
    );
  });

  it("reflects a recorded mark as the selected segment", () => {
    const result: CaseResult = {
      observationMarks: {
        o1: {
          result: "fail",
          author: { name: "Ada", email: "a@e.com" },
          timestamp: "2026-06-08T10:00:00.000Z",
        },
      },
      derivedStatus: "in_progress",
      notes: [],
    };
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);

    const firstGroup = screen.getAllByRole("radiogroup")[0];
    expect(within(firstGroup).getByRole("radio", { name: "Fail" })).toBeChecked();
  });

  it("is keyboard operable: the mark control is a single tab stop and selectable by keyboard", async () => {
    const user = userEvent.setup();
    const mutate = vi.fn();
    mockMark.mockReturnValue(makeMutationMock(mutate));
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={undefined} />);

    // Tab through the header status control to the first mark control's Pass
    // segment (the toggle group is one tab stop), then activate it by keyboard;
    // a selection fires the mutation. This exercises real keyboard reachability.
    const firstGroup = screen.getAllByRole("radiogroup")[0];
    const passRadio = within(firstGroup).getByRole("radio", { name: "Pass" });
    await user.tab(); // status override Select trigger
    await user.tab(); // first observation's Pass segment
    expect(passRadio).toHaveFocus();
    await user.keyboard("{ }");
    expect(mutate).toHaveBeenCalled();
  });
});

describe("CaseDetail status override (TC-022/TC-024)", () => {
  it("shows the effective (override) status and a distinct Override marker", () => {
    const result: CaseResult = {
      observationMarks: {},
      derivedStatus: "not_started",
      statusOverride: {
        status: "blocked",
        author: { name: "Ada", email: "a@e.com" },
        timestamp: "2026-06-08T10:00:00.000Z",
      },
      notes: [],
    };
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);

    // The override marker is present and distinct from the derived value.
    expect(screen.getByTestId("override-marker")).toBeInTheDocument();
    expect(screen.getByText("Override")).toBeInTheDocument();
    // The effective (overridden) status is surfaced (status indicator + the
    // override control's selected value both read "Blocked").
    expect(screen.getAllByText("Blocked").length).toBeGreaterThanOrEqual(1);
  });

  it("does not show an override marker when the status is purely derived", () => {
    const result: CaseResult = {
      observationMarks: {},
      derivedStatus: "in_progress",
      notes: [],
    };
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);
    expect(screen.queryByTestId("override-marker")).not.toBeInTheDocument();
  });
});

describe("CaseDetail close / next / progress (#510)", () => {
  it("renders a Close button (not a back-link) that calls onBack", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    render(
      <CaseDetail projectId="p1" benchId={1} testCase={CASE} result={undefined} onBack={onBack} />,
    );
    // The old "All cases" back-link is gone; a labelled Close control replaces it.
    expect(screen.queryByText("All cases")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close case detail" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("offers a Next button only when the case is passed", async () => {
    const user = userEvent.setup();
    const onNext = vi.fn();
    // Not passed: no Next button.
    const { rerender } = render(
      <CaseDetail
        projectId="p1"
        benchId={1}
        testCase={CASE}
        result={{ observationMarks: {}, derivedStatus: "in_progress", notes: [] }}
        onNext={onNext}
      />,
    );
    expect(screen.queryByRole("button", { name: /next case/i })).not.toBeInTheDocument();

    // Passed: Next appears and advances.
    rerender(
      <CaseDetail
        projectId="p1"
        benchId={1}
        testCase={CASE}
        result={{ observationMarks: {}, derivedStatus: "passed", notes: [] }}
        onNext={onNext}
      />,
    );
    await user.click(screen.getByRole("button", { name: /next case/i }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("does not offer Next on a passed case when there is no next case", () => {
    render(
      <CaseDetail
        projectId="p1"
        benchId={1}
        testCase={CASE}
        result={{ observationMarks: {}, derivedStatus: "passed", notes: [] }}
      />,
    );
    expect(screen.queryByRole("button", { name: /next case/i })).not.toBeInTheDocument();
  });

  it("shows a per-case observation progress indicator", () => {
    const result: CaseResult = {
      observationMarks: {
        o1: { result: "pass", author: { name: "Ada", email: "a@e.com" }, timestamp: "t" },
      },
      derivedStatus: "in_progress",
      notes: [],
    };
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);
    // The CASE fixture has 3 observations; 1 is marked.
    expect(
      screen.getByLabelText("1 of 3 observations marked", { exact: false }),
    ).toBeInTheDocument();
  });

  it("offers no separate Clear / eraser control (the mark is a toggle, #523)", () => {
    const result: CaseResult = {
      observationMarks: {
        o1: { result: "pass", author: { name: "Ada", email: "a@e.com" }, timestamp: "t" },
      },
      derivedStatus: "in_progress",
      notes: [],
    };
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);
    expect(screen.queryByRole("button", { name: /^Clear mark:/ })).not.toBeInTheDocument();
  });
});

describe("CaseDetail scroll reset on case change (#523)", () => {
  it("resets the left column scroll position to the top when a different case is selected", () => {
    const { rerender } = render(
      <CaseDetail projectId="p1" benchId={1} testCase={CASE} result={undefined} />,
    );
    // The scrollable left column is the overflow-auto element in the pane.
    const scroller = screen
      .getByRole("heading", { name: CASE.title })
      .closest(".overflow-auto") as HTMLDivElement;
    scroller.scrollTop = 240;
    expect(scroller.scrollTop).toBe(240);

    const otherCase: Case = { ...CASE, id: "TC-002", title: "A different case" };
    rerender(<CaseDetail projectId="p1" benchId={1} testCase={otherCase} result={undefined} />);
    expect(scroller.scrollTop).toBe(0);
  });
});

describe("CaseDetail notes drawer (#523)", () => {
  it("renders a Notes toggle with the note count and reveals the notes panel when opened", async () => {
    const user = userEvent.setup();
    const result: CaseResult = {
      observationMarks: {},
      derivedStatus: "not_started",
      notes: [
        {
          id: "n1",
          text: "First note",
          author: { name: "Ada", email: "a@e.com" },
          timestamp: "2026-06-08T10:00:00.000Z",
          statusAtWrite: "not_started",
        },
      ],
    };
    // jsdom width is 0, so the pane is in bottom-drawer mode by default.
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);

    const toggle = screen.getByRole("button", { name: /Notes \(1\)/ });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    // Closed by default: the drawer's notes content is not mounted, and no inline
    // rail renders in narrow mode, so there is no NotesRail at all yet.
    expect(screen.queryByRole("complementary", { name: "Notes" })).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    // Opening reveals exactly one NotesRail (the bottom drawer) for the case.
    expect(screen.getAllByRole("complementary", { name: "Notes" })).toHaveLength(1);
  });
});

describe("CaseDetail notes layout gated on container width (#525)", () => {
  // Stub clientWidth so useElementWidth reports a measured pane width; jsdom has
  // no layout and otherwise reports 0. Restored after each test.
  function withClientWidth(px: number, run: () => void) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => px,
    });
    try {
      run();
    } finally {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", descriptor);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    }
  }

  const result: CaseResult = {
    observationMarks: {},
    derivedStatus: "not_started",
    notes: [],
  };

  it("shows the inline notes rail (no drawer toggle) when the pane is wide", () => {
    withClientWidth(900, () => {
      render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);
      // Inline rail present: a Notes complementary region renders without opening
      // any toggle, and there is no bottom-drawer Notes toggle.
      expect(screen.getByRole("complementary", { name: "Notes" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Notes \(\d+\)/ })).not.toBeInTheDocument();
    });
  });

  it("shows the bottom-drawer toggle (no inline rail) when the pane is narrow", () => {
    withClientWidth(400, () => {
      render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} />);
      // Narrow: the drawer toggle is present and no rail renders until it opens.
      expect(screen.getByRole("button", { name: /Notes \(0\)/ })).toBeInTheDocument();
      expect(screen.queryByRole("complementary", { name: "Notes" })).not.toBeInTheDocument();
    });
  });

  it("keeps the inline-rail notes list scrollable and the add-note form pinned on a short pane (#808)", () => {
    // jsdom has no layout, so assert the flex sizing structure rather than
    // rendered geometry: the notes list is the internal scroll container and
    // the add-note form stays rendered and pinned even when vertical space is
    // constrained but the pane is wide enough for the inline rail.
    const withNotes: CaseResult = {
      observationMarks: {},
      derivedStatus: "not_started",
      notes: [
        {
          id: "n1",
          text: "First note",
          author: { name: "Ada", email: "a@e.com" },
          timestamp: "2026-06-08T10:00:00.000Z",
          statusAtWrite: "not_started",
        },
      ],
    };
    withClientWidth(900, () => {
      render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={withNotes} />);
      const rail = screen.getByRole("complementary", { name: "Notes" });
      // The rail fills the remaining height and is allowed to shrink (flex-1 +
      // min-h-0), instead of overflowing its container with h-full.
      expect(rail.className).toContain("flex-1");
      expect(rail.className).toContain("min-h-0");
      expect(rail.className).not.toContain("h-full");
      // The notes list is the scroll container: overflow-y-auto plus min-h-0 so
      // it actually shrinks and scrolls rather than clipping the form below it.
      const list = within(rail).getByRole("list");
      expect(list.className).toContain("overflow-y-auto");
      expect(list.className).toContain("min-h-0");
      // The add-note form stays rendered and pinned (shrink-0), so the textarea
      // and Add note button remain reachable on a short pane.
      expect(within(rail).getByPlaceholderText("Append an immutable note")).toBeInTheDocument();
      expect(within(rail).getByRole("button", { name: /Add note/ })).toBeInTheDocument();
      const form = rail.querySelector("form");
      expect(form?.className).toContain("shrink-0");
    });
  });
});

describe("CaseDetail a11y (TC-036)", () => {
  it("has no axe violations", async () => {
    const result: CaseResult = {
      observationMarks: {
        o1: {
          result: "pass",
          author: { name: "Ada", email: "a@e.com" },
          timestamp: "2026-06-08T10:00:00.000Z",
        },
      },
      derivedStatus: "in_progress",
      statusOverride: {
        status: "blocked",
        author: { name: "Ada", email: "a@e.com" },
        timestamp: "2026-06-08T10:00:00.000Z",
      },
      notes: [],
    };
    const { container } = render(
      <CaseDetail projectId="p1" benchId={1} testCase={CASE} result={result} onBack={() => {}} />,
    );
    const results = await axe(container);
    expectNoAxeFindings(results);
  });
});

describe("CaseDetail machine verification provenance", () => {
  const VERIFIED: CaseResult = {
    observationMarks: {
      o1: {
        result: "pass",
        author: { name: "David", email: "david@poxon.au" },
        timestamp: "2026-07-04T00:00:00.000Z",
      },
      o2: {
        result: "pass",
        author: { name: "David", email: "david@poxon.au" },
        timestamp: "2026-07-04T00:00:00.000Z",
      },
      o3: {
        result: "pass",
        author: { name: "David", email: "david@poxon.au" },
        timestamp: "2026-07-04T00:00:00.000Z",
      },
    },
    derivedStatus: "passed",
    notes: [],
    verification: {
      tier: "a",
      confidence: "high",
      evidence: [
        "work_units.py merge --spec-dir <fixture> -> written [TC-001]",
        "verification-report.md#tc-001",
      ],
      author: { name: "David", email: "david@poxon.au" },
      timestamp: "2026-07-04T00:00:00.000Z",
    },
  };

  it("renders the tier/confidence badge and the evidence section when verification is present", () => {
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={VERIFIED} />);

    expect(screen.getByText("tier a · high")).toBeInTheDocument();
    expect(screen.getByText("Machine verification")).toBeInTheDocument();
    expect(screen.getByText(/drove the running system/)).toBeInTheDocument();
    expect(
      screen.getByText("work_units.py merge --spec-dir <fixture> -> written [TC-001]"),
    ).toBeInTheDocument();
    expect(screen.getByText("verification-report.md#tc-001")).toBeInTheDocument();
  });

  it("renders no machine-verification surface when the block is absent", () => {
    render(<CaseDetail projectId="p1" benchId={1} testCase={CASE} result={undefined} />);

    expect(screen.queryByText("Machine verification")).not.toBeInTheDocument();
    expect(screen.queryByText(/tier a ·/)).not.toBeInTheDocument();
  });
});

// #1167 (SATCA-TC-046, SATCA-FR-019, SATCA-US-006): retiring and superseding are
// applied from the panel. The reversal is deliberately NOT here: a retired case
// leaves the live list, so Restore sits on the archived entry instead.
describe("CaseDetail lifecycle actions (#1167)", () => {
  it("retires a case with a reason", async () => {
    const mutate = vi.fn();
    mockSetLifecycle.mockReturnValue(makeMutationMock(mutate));
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    await user.click(screen.getByTestId("case-retire-open"));
    await pasteInto(user, screen.getByTestId("case-retire-reason"), "  covered by TC-009  ");
    await user.click(screen.getByTestId("case-retire-submit"));

    expect(mutate).toHaveBeenCalledWith(
      {
        projectId: "p1",
        benchId: 4,
        caseId: "TC-001",
        lifecycle: { state: "retired", reason: "covered by TC-009" },
      },
      expect.anything(),
    );
  });

  it("will not retire without a reason", async () => {
    const mutate = vi.fn();
    mockSetLifecycle.mockReturnValue(makeMutationMock(mutate));
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    await user.click(screen.getByTestId("case-retire-open"));
    await user.type(screen.getByTestId("case-retire-reason"), "   ");
    expect(screen.getByTestId("case-retire-submit")).toBeDisabled();

    await user.click(screen.getByTestId("case-retire-submit"));
    expect(mutate).not.toHaveBeenCalled();
  });

  // #1169: the pointer is chosen in the picker, never typed. A cross-spec choice
  // is recorded slug-qualified (SATCA-TC-074 S002).
  it("supersedes a case with a pointer chosen in the picker, reason optional", async () => {
    const mutate = vi.fn();
    mockSetLifecycle.mockReturnValue(makeMutationMock(mutate));
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    await user.click(screen.getByTestId("case-supersede-open"));
    expect(screen.getByTestId("case-supersede-submit")).toBeDisabled();
    // There is no free-text pointer field left to type into.
    expect(screen.getByTestId("case-supersede-replacement")).toHaveTextContent("None chosen yet");

    await user.click(screen.getByTestId("case-supersede-choose"));
    await user.click(screen.getByRole("button", { name: /testbench \(this spec\)/ }));
    await user.click(screen.getByRole("option", { name: "other-spec" }));
    await user.click(screen.getByTestId("replacement-option-TC-009"));
    await user.click(screen.getByTestId("replacement-confirm"));

    expect(screen.getByTestId("case-supersede-replacement")).toHaveTextContent("other-spec:TC-009");
    await user.click(screen.getByTestId("case-supersede-submit"));

    expect(mutate).toHaveBeenCalledWith(
      {
        projectId: "p1",
        benchId: 4,
        caseId: "TC-001",
        lifecycle: { state: "superseded", replacement: "other-spec:TC-009" },
      },
      expect.anything(),
    );
  });

  it("carries an optional reason on a supersession", async () => {
    const mutate = vi.fn();
    mockSetLifecycle.mockReturnValue(makeMutationMock(mutate));
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    await user.click(screen.getByTestId("case-supersede-open"));
    await user.click(screen.getByTestId("case-supersede-choose"));
    // A same-spec choice stays bare, which is what a bare pointer means.
    await user.click(screen.getByTestId("replacement-option-TC-009"));
    await user.click(screen.getByTestId("replacement-confirm"));
    await user.type(screen.getByTestId("case-supersede-reason"), "split in two");
    await user.click(screen.getByTestId("case-supersede-submit"));

    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        lifecycle: { state: "superseded", replacement: "TC-009", reason: "split in two" },
      }),
      expect.anything(),
    );
  });

  // #1169 AC7: dismissing the picker returns focus to the control that opened it.
  it("returns focus to the opening control when the picker is dismissed", async () => {
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    await user.click(screen.getByTestId("case-supersede-open"));
    const opener = screen.getByTestId("case-supersede-choose");
    await user.click(opener);
    expect(screen.getByTestId("replacement-filter")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("replacement-filter")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  // SATCA-TC-056: a refused write says to reload rather than failing generically.
  it("surfaces a conflict as a reload prompt", () => {
    mockSetLifecycle.mockReturnValue({
      mutate: vi.fn(),
      isPending: false,
      error: new Error("The case file changed on disk. Reload the spec, then try again."),
    } as never);
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    const alert = screen.getByTestId("case-lifecycle-error");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent(/reload/i);
  });

  // #1173 AC1/AC3 (SATCA-TC-057): the retire and supersede forms are inline
  // disclosures, not dialogs, so each toggle declares its expanded state and
  // names the panel it governs instead of leaving the relationship visual only.
  it("declares each lifecycle toggle's disclosure state and the panel it controls", async () => {
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    const retire = screen.getByTestId("case-retire-open");
    const supersede = screen.getByTestId("case-supersede-open");
    expect(retire).toHaveAttribute("aria-expanded", "false");
    expect(supersede).toHaveAttribute("aria-expanded", "false");

    await user.click(retire);
    expect(retire).toHaveAttribute("aria-expanded", "true");
    expect(retire.getAttribute("aria-controls")).toBe(screen.getByTestId("case-retire-panel").id);
    expect(supersede).toHaveAttribute("aria-expanded", "false");

    await user.click(supersede);
    expect(supersede).toHaveAttribute("aria-expanded", "true");
    expect(supersede.getAttribute("aria-controls")).toBe(
      screen.getByTestId("case-supersede-panel").id,
    );
    // Only one panel is open at a time, and the closed toggle says so.
    expect(retire).toHaveAttribute("aria-expanded", "false");
  });

  it("is keyboard operable: the lifecycle toggles open their panel from the keyboard", async () => {
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    // Tabbed to, never clicked: the point is that the toggle is reachable by
    // keyboard alone from the top of the pane. The bound is generous but finite.
    const retire = screen.getByTestId("case-retire-open");
    for (let i = 0; i < 20 && document.activeElement !== retire; i += 1) {
      await user.tab();
    }
    expect(retire).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(retire).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("case-retire-reason")).toBeInTheDocument();
  });

  it("refuses to submit either form while its required field is empty", async () => {
    const user = userEvent.setup();
    render(<CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />);

    await user.click(screen.getByTestId("case-retire-open"));
    expect(screen.getByTestId("case-retire-submit")).toBeDisabled();
    await user.click(screen.getByTestId("case-supersede-open"));
    expect(screen.getByTestId("case-supersede-submit")).toBeDisabled();
  });

  // #1173 AC4: the case is about to leave the live list, which unmounts these
  // controls. The pane hands the id up so the panel can place focus on the
  // archived entry and announce the outcome, rather than losing focus to the body.
  it("reports the archived case id once the write succeeds, so focus can be placed", async () => {
    const mutate = vi.fn((_vars, options?: { onSuccess?: () => void }) => options?.onSuccess?.());
    mockSetLifecycle.mockReturnValue(makeMutationMock(mutate as never));
    const onArchived = vi.fn();
    const user = userEvent.setup();
    render(
      <CaseDetail
        projectId="p1"
        benchId={4}
        testCase={CASE}
        result={undefined}
        onArchived={onArchived}
      />,
    );

    await user.click(screen.getByTestId("case-retire-open"));
    await user.type(screen.getByTestId("case-retire-reason"), "covered by TC-009");
    await user.click(screen.getByTestId("case-retire-submit"));

    expect(onArchived).toHaveBeenCalledWith("TC-001");
    // The form closes on success, so the reviewer is not left in a stale panel.
    expect(screen.getByTestId("case-retire-open")).toHaveAttribute("aria-expanded", "false");
  });

  it("does not report an archived case when the write fails", async () => {
    const mutate = vi.fn();
    mockSetLifecycle.mockReturnValue(makeMutationMock(mutate));
    const onArchived = vi.fn();
    const user = userEvent.setup();
    render(
      <CaseDetail
        projectId="p1"
        benchId={4}
        testCase={CASE}
        result={undefined}
        onArchived={onArchived}
      />,
    );

    await user.click(screen.getByTestId("case-retire-open"));
    await user.type(screen.getByTestId("case-retire-reason"), "covered by TC-009");
    await user.click(screen.getByTestId("case-retire-submit"));

    expect(mutate).toHaveBeenCalled();
    expect(onArchived).not.toHaveBeenCalled();
  });

  it("has no axe violations with both lifecycle panels exercised", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <CaseDetail projectId="p1" benchId={4} testCase={CASE} result={undefined} />,
    );

    await user.click(screen.getByTestId("case-retire-open"));
    expectNoAxeFindings(await axe(container));

    await user.click(screen.getByTestId("case-supersede-open"));
    expectNoAxeFindings(await axe(container));
  });

  it("points an already-archived case at the archived section instead of re-archiving it", () => {
    const archived: Case = { ...CASE, lifecycle: { state: "retired", reason: "obsolete" } };
    render(<CaseDetail projectId="p1" benchId={4} testCase={archived} result={undefined} />);

    expect(screen.getByTestId("case-lifecycle-archived")).toHaveTextContent(/Archived section/);
    expect(screen.queryByTestId("case-retire-open")).not.toBeInTheDocument();
    expect(screen.queryByTestId("case-supersede-open")).not.toBeInTheDocument();
  });
});
