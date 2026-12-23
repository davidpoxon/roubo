// #487: the archived-cases section surfaces orphaned case results (a case removed
// from the source plan whose results were retained, not deleted) so an authored
// mark or note is never lost from the reviewer's view (NFR-003). It renders only
// when at least one orphaned result exists, and shows each orphan's id, status,
// observation marks, and notes.
//
// #1161: the same section now also carries lifecycle-archived cases (retired or
// superseded in the source plan, and therefore excluded from the rollup and the
// live list). Both kinds coexist, each stating in text which situation it is.

// #1167: a lifecycle entry now carries Restore, the reversal of the action that
// archived it. The mutation hook is mocked so the section renders without a
// QueryClientProvider, the same way the case detail pane's hooks are.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BenchResults, Case, CaseLifecycle } from "@roubo/shared/testbench-contracts";
import ArchivedCases from "./ArchivedCases";
import { buildRollup, type ArchivedCaseModel } from "./rollup";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";

vi.mock("../../hooks/useTestbenchPlan", () => ({
  useSetCaseLifecycle: vi.fn(),
  caseLifecycleErrorMessage: (error: unknown) => (error ? (error as Error).message : null),
}));
import { useSetCaseLifecycle } from "../../hooks/useTestbenchPlan";

const mockSetLifecycle = vi.mocked(useSetCaseLifecycle);
const restoreMutate = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mockSetLifecycle.mockReturnValue({
    mutate: restoreMutate,
    isPending: false,
    error: null,
  } as never);
});

const AUTHOR = { name: "Reviewer", email: "r@example.com" };

function results(caseResults: BenchResults["caseResults"]): BenchResults {
  return { caseResults, updatedAt: "2026-06-08T09:00:00.000Z" };
}

// Omitting the lifecycle block yields a live case, which is what a revealable
// replacement pointer has to name (#1165).
function lifecycleCase(id: string, lifecycle?: CaseLifecycle): Case {
  return {
    id,
    title: `Case ${id}`,
    area: "rollup-and-panel",
    level: 1,
    type: "functional",
    steps: [],
    tags: [],
    linked_requirement_ids: ["SATCA-FR-006"],
    linked_user_story_ids: [],
    ...(lifecycle === undefined ? {} : { lifecycle }),
  };
}

// The archived entries the panel passes down are the rollup's own output, so the
// component tests build them the same way the panel does rather than by hand.
function archivedFor(cases: Case[], benchResults: BenchResults | null = null): ArchivedCaseModel[] {
  return buildRollup(cases, benchResults, "spec-and-test-case-archival").archived;
}

describe("ArchivedCases", () => {
  it("renders nothing when there are no results", () => {
    const { container } = render(<ArchivedCases results={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when no result is orphaned", () => {
    const { container } = render(
      <ArchivedCases
        results={results({
          "TC-A": { observationMarks: {}, derivedStatus: "passed", notes: [] },
        })}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("surfaces an orphaned case with its fail mark and note retained", () => {
    render(
      <ArchivedCases
        results={results({
          "TC-A": { observationMarks: {}, derivedStatus: "passed", notes: [] },
          "TC-B": {
            observationMarks: {
              "TC-B-S1-O1": { result: "fail", author: AUTHOR, timestamp: "2026-06-08T09:00:00Z" },
            },
            derivedStatus: "failed",
            notes: [
              {
                id: "n1",
                text: "broken redirect",
                author: AUTHOR,
                timestamp: "2026-06-08T09:00:00Z",
                statusAtWrite: "failed",
              },
            ],
            orphaned: true,
          },
        })}
      />,
    );

    const section = screen.getByTestId("archived-cases");
    expect(within(section).getByText("Archived")).toBeInTheDocument();
    // Only the orphaned case appears; the active TC-A is excluded.
    expect(screen.getByTestId("archived-case-TC-B")).toBeInTheDocument();
    expect(screen.queryByTestId("archived-case-TC-A")).not.toBeInTheDocument();

    const archivedB = screen.getByTestId("archived-case-TC-B");
    expect(within(archivedB).getByText("fail")).toBeInTheDocument();
    expect(within(archivedB).getByText("broken redirect")).toBeInTheDocument();
    expect(within(archivedB).getByText("Failed")).toBeInTheDocument();
  });

  it("shows an override status in preference to the derived status", () => {
    render(
      <ArchivedCases
        results={results({
          "TC-B": {
            observationMarks: {},
            derivedStatus: "failed",
            statusOverride: {
              status: "blocked",
              author: AUTHOR,
              timestamp: "2026-06-08T09:00:00Z",
            },
            notes: [],
            orphaned: true,
          },
        })}
      />,
    );
    const archivedB = screen.getByTestId("archived-case-TC-B");
    expect(within(archivedB).getByText("Blocked")).toBeInTheDocument();
  });
});

// #1161 (SATCA-FR-006/FR-007). A case retired or superseded in the source plan is
// still IN the plan, so it is never orphaned: without this section it would
// simply vanish from the panel once the rollup excluded it.
describe("ArchivedCases lifecycle entries (#1161)", () => {
  it("SATCA-TC-015: lists a retired case with its id, its state as text, and its reason", () => {
    const reason = "Superseded by the batch-level smoke check; kept for audit only.";
    render(
      <ArchivedCases
        results={null}
        archived={archivedFor([lifecycleCase("TC-A", { state: "retired", reason })], null)}
      />,
    );

    const entry = screen.getByTestId("archived-case-TC-A");
    expect(within(entry).getByText("TC-A")).toBeInTheDocument();
    // State as words, not colour alone.
    expect(within(entry).getByText("Retired")).toBeInTheDocument();
    // The reason is shown verbatim.
    expect(screen.getByTestId("archived-reason-TC-A")).toHaveTextContent(reason);
  });

  it("SATCA-TC-016: names a same-spec replacement and reveals it when activated", async () => {
    const onSelectCase = vi.fn();
    render(
      <ArchivedCases
        results={null}
        archived={archivedFor(
          [
            lifecycleCase("TC-A", { state: "superseded", replacement: "TC-B" }),
            // The target has to be in the plan and live to be revealable (#1165).
            lifecycleCase("TC-B"),
          ],
          null,
        )}
        onSelectCase={onSelectCase}
      />,
    );

    const entry = screen.getByTestId("archived-case-TC-A");
    expect(within(entry).getByText("Superseded")).toBeInTheDocument();
    const replacement = screen.getByTestId("archived-replacement-TC-A");
    expect(replacement).toHaveTextContent("Replaced by TC-B");

    await userEvent.click(replacement);
    expect(onSelectCase).toHaveBeenCalledWith("TC-B");
  });

  // #1165. A same-spec pointer is not proof the target can be revealed: the id may
  // be in no plan at all, or name a case that is itself archived and so absent
  // from the live list. Either way the panel could not resolve the selection, so
  // the pointer is named as text rather than rendered as a dead control.
  it("#1165: does not make a same-spec replacement activatable when the target is missing", async () => {
    const onSelectCase = vi.fn();
    render(
      <ArchivedCases
        results={null}
        archived={archivedFor(
          [lifecycleCase("TC-A", { state: "superseded", replacement: "TC-GONE" })],
          null,
        )}
        onSelectCase={onSelectCase}
      />,
    );

    const replacement = screen.getByTestId("archived-replacement-TC-A");
    // The verbatim pointer is still named, so the reviewer can see where the
    // author pointed even though nothing can be revealed.
    expect(replacement).toHaveTextContent("Replaced by TC-GONE");
    expect(replacement.tagName).toBe("P");
    expect(screen.queryByRole("button", { name: /Replaced by/ })).not.toBeInTheDocument();
    await userEvent.click(replacement);
    expect(onSelectCase).not.toHaveBeenCalled();
  });

  it("#1165: does not make a same-spec replacement activatable when the target is retired", async () => {
    const onSelectCase = vi.fn();
    render(
      <ArchivedCases
        results={null}
        archived={archivedFor(
          [
            lifecycleCase("TC-A", { state: "superseded", replacement: "TC-B" }),
            lifecycleCase("TC-B", { state: "retired", reason: "obsolete too" }),
          ],
          null,
        )}
        onSelectCase={onSelectCase}
      />,
    );

    const replacement = screen.getByTestId("archived-replacement-TC-A");
    expect(replacement).toHaveTextContent("Replaced by TC-B");
    expect(replacement.tagName).toBe("P");
    expect(screen.queryByRole("button", { name: /Replaced by/ })).not.toBeInTheDocument();
    await userEvent.click(replacement);
    expect(onSelectCase).not.toHaveBeenCalled();
  });

  it("names a cross-spec replacement without making it activatable", async () => {
    const onSelectCase = vi.fn();
    render(
      <ArchivedCases
        results={null}
        archived={archivedFor(
          [lifecycleCase("TC-A", { state: "superseded", replacement: "other-spec:TC-B" })],
          null,
        )}
        onSelectCase={onSelectCase}
      />,
    );

    const replacement = screen.getByTestId("archived-replacement-TC-A");
    expect(replacement).toHaveTextContent("Replaced by other-spec:TC-B");
    // No control to activate: the panel holds only this spec's plan.
    expect(screen.queryByRole("button", { name: /Replaced by/ })).not.toBeInTheDocument();
    await userEvent.click(replacement);
    expect(onSelectCase).not.toHaveBeenCalled();
  });

  it("SATCA-TC-017: retains marks, notes, and the status override on a retired case", () => {
    const benchResults = results({
      "TC-A": {
        observationMarks: {
          "S001-O01": { result: "pass", author: AUTHOR, timestamp: "2026-06-08T09:00:00Z" },
          "S001-O02": { result: "fail", author: AUTHOR, timestamp: "2026-06-08T09:01:00Z" },
        },
        derivedStatus: "failed",
        statusOverride: { status: "blocked", author: AUTHOR, timestamp: "2026-06-08T09:02:00Z" },
        notes: [
          {
            id: "n1",
            text: "flaky on CI",
            author: AUTHOR,
            timestamp: "2026-06-08T09:00:00Z",
            statusAtWrite: "failed",
          },
          {
            id: "n2",
            text: "raised upstream",
            author: AUTHOR,
            timestamp: "2026-06-08T09:01:00Z",
            statusAtWrite: "failed",
          },
        ],
      },
    });
    const cases = [lifecycleCase("TC-A", { state: "retired", reason: "obsolete" })];

    render(<ArchivedCases results={benchResults} archived={archivedFor(cases, benchResults)} />);

    const entry = screen.getByTestId("archived-case-TC-A");
    expect(within(entry).getByText("S001-O01")).toBeInTheDocument();
    expect(within(entry).getByText("S001-O02")).toBeInTheDocument();
    expect(within(entry).getByText("flaky on CI")).toBeInTheDocument();
    expect(within(entry).getByText("raised upstream")).toBeInTheDocument();
    // The override wins over the derived status, exactly as it did before.
    expect(within(entry).getByText("Blocked")).toBeInTheDocument();
    // The result is not orphaned, so it is not listed twice.
    expect(screen.getAllByTestId("archived-case-TC-A")).toHaveLength(1);
  });

  it("SATCA-TC-021: lifecycle-archived cases and orphaned results coexist, each saying which", () => {
    const benchResults = results({
      "TC-GONE": { observationMarks: {}, derivedStatus: "passed", notes: [], orphaned: true },
    });
    const cases = [lifecycleCase("TC-A", { state: "retired", reason: "obsolete" })];

    render(<ArchivedCases results={benchResults} archived={archivedFor(cases, benchResults)} />);

    const lifecycleEntry = screen.getByTestId("archived-case-TC-A");
    const orphanEntry = screen.getByTestId("archived-case-TC-GONE");
    expect(lifecycleEntry).toBeInTheDocument();
    expect(orphanEntry).toBeInTheDocument();

    // Each entry states which of the two situations it is, in distinct wording.
    expect(lifecycleEntry).toHaveTextContent("Still in the source plan");
    expect(within(lifecycleEntry).getByText("Retired")).toBeInTheDocument();
    expect(orphanEntry).toHaveTextContent("Removed from the source plan");
    expect(within(orphanEntry).getByText("Removed from plan")).toBeInTheDocument();

    // Both are counted in the section header, and neither is in the rollup.
    const section = screen.getByTestId("archived-cases");
    expect(within(section).getByText("2")).toBeInTheDocument();
    expect(buildRollup(cases, benchResults, "spec").overall.total).toBe(0);
  });

  it("renders the section for a lifecycle entry even with no orphaned results", () => {
    const { container } = render(
      <ArchivedCases
        results={null}
        archived={archivedFor([lifecycleCase("TC-A", { state: "retired", reason: "x" })], null)}
      />,
    );
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByTestId("archived-cases")).toBeInTheDocument();
  });
});

// #1167 (SATCA-TC-046, SATCA-FR-021): every lifecycle action is reversible, and
// the reversal lives on the archived entry, because retiring a case removes it
// from the live list that the retiring surface belongs to.
describe("ArchivedCases restore (#1167)", () => {
  function renderWithBench(cases: Case[], benchResults: BenchResults | null = null) {
    return render(
      <ArchivedCases
        results={benchResults}
        archived={archivedFor(cases, benchResults)}
        projectId="p1"
        benchId={7}
      />,
    );
  }

  it("clears the record for a retired case", async () => {
    const user = userEvent.setup();
    renderWithBench([lifecycleCase("TC-A", { state: "retired", reason: "obsolete" })]);

    await user.click(screen.getByTestId("archived-restore-TC-A"));

    expect(restoreMutate).toHaveBeenCalledWith({
      projectId: "p1",
      benchId: 7,
      caseId: "TC-A",
      lifecycle: null,
    });
  });

  it("clears the record for a superseded case", async () => {
    const user = userEvent.setup();
    renderWithBench([lifecycleCase("TC-B", { state: "superseded", replacement: "TC-C" })]);

    await user.click(screen.getByTestId("archived-restore-TC-B"));

    expect(restoreMutate).toHaveBeenCalledWith({
      projectId: "p1",
      benchId: 7,
      caseId: "TC-B",
      lifecycle: null,
    });
  });

  it("offers no restore on an orphaned result, which carries no record to clear", () => {
    const benchResults = results({
      "TC-GONE": { observationMarks: {}, derivedStatus: "passed", notes: [], orphaned: true },
    });
    renderWithBench([], benchResults);

    expect(screen.getByTestId("archived-case-TC-GONE")).toBeInTheDocument();
    expect(screen.queryByTestId("archived-restore-TC-GONE")).not.toBeInTheDocument();
  });

  it("offers no restore when the section has no bench context", () => {
    render(
      <ArchivedCases
        results={null}
        archived={archivedFor([lifecycleCase("TC-A", { state: "retired", reason: "x" })], null)}
      />,
    );
    expect(screen.queryByTestId("archived-restore-TC-A")).not.toBeInTheDocument();
  });

  // SATCA-TC-056: a refused write tells the reviewer to reload rather than
  // failing silently or pretending the case was restored.
  it("surfaces a refused restore as an alert", () => {
    mockSetLifecycle.mockReturnValue({
      mutate: restoreMutate,
      isPending: false,
      error: new Error("The case file changed on disk. Reload the spec, then try again."),
    } as never);
    renderWithBench([lifecycleCase("TC-A", { state: "retired", reason: "x" })]);

    const alert = screen.getByTestId("archived-restore-error-TC-A");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent(/reload/i);
  });
});

// #1173 (SATCA-TC-019, SATCA-NFR-005): the accessibility contract of the archived
// cases section. Its controls (Restore, and the "Replaced by" reveal) are
// reachable and operable by keyboard alone, the section is a named landmark, the
// lifecycle state of every entry is carried as text rather than by colour, and
// the rendered section reports zero axe findings in each of its shapes.
//
// It also holds the AC4 focus contract: after a case is retired or superseded it
// leaves the live list, and the panel hands this section the id of the case that
// just arrived so the matching entry takes focus rather than dropping it to the
// document body.
//
// Coverage gap: jsdom has no layout/paint engine, so axe cannot execute the
// color-contrast rule here (it silently reports zero contrast violations even
// when text fails AA in a real browser). The archival surfaces are scanned for
// real contrast in e2e/e2e-flow/archival-contrast.spec.ts.
describe("ArchivedCases: accessibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetLifecycle.mockReturnValue({
      mutate: restoreMutate,
      isPending: false,
      error: null,
    } as never);
  });

  const RETIRED = lifecycleCase("TC-A", { state: "retired", reason: "covered by TC-B" });

  const SUPERSEDED = lifecycleCase("TC-C", { state: "superseded", replacement: "TC-B" });

  const LIVE_TARGET = lifecycleCase("TC-B");

  function renderSection(props: Partial<React.ComponentProps<typeof ArchivedCases>> = {}) {
    return render(
      <ArchivedCases
        results={null}
        archived={archivedFor([RETIRED, SUPERSEDED, LIVE_TARGET])}
        projectId="p1"
        benchId={7}
        {...props}
      />,
    );
  }

  describe("ArchivedCases a11y: name and state as text (SATCA-TC-019 S001)", () => {
    it("names the section so it is reachable as a labelled region", () => {
      renderSection();
      expect(screen.getByRole("region", { name: "Archived cases" })).toBeInTheDocument();
    });

    it("states each entry's lifecycle state in words, not by colour alone", () => {
      renderSection({
        results: results({
          "TC-GONE": { observationMarks: {}, derivedStatus: "passed", notes: [], orphaned: true },
        }),
      });

      expect(
        within(screen.getByTestId("archived-case-TC-A")).getByText("Retired"),
      ).toBeInTheDocument();
      expect(
        within(screen.getByTestId("archived-case-TC-C")).getByText("Superseded"),
      ).toBeInTheDocument();
      expect(
        within(screen.getByTestId("archived-case-TC-GONE")).getByText("Removed from plan"),
      ).toBeInTheDocument();
    });
  });

  describe("ArchivedCases a11y: keyboard operation (SATCA-TC-019 S002-O01)", () => {
    it("reaches and operates Restore by keyboard alone", async () => {
      const user = userEvent.setup();
      renderSection({ archived: archivedFor([RETIRED]) });

      // Reached by tabbing, never by a mouse click. The section itself is the first
      // tab stop (#1200: it is a capped scroll container, so it must be keyboard
      // scrollable), and a retired entry offers Restore as its only control, so the
      // second Tab lands on it.
      await user.tab();
      expect(screen.getByTestId("archived-cases")).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("button", { name: /Restore/ })).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(restoreMutate).toHaveBeenCalledWith({
        projectId: "p1",
        benchId: 7,
        caseId: "TC-A",
        lifecycle: null,
      });

      restoreMutate.mockClear();
      await user.keyboard("[Space]");
      expect(restoreMutate).toHaveBeenCalledTimes(1);
    });

    it("reaches and operates the replacement reveal by keyboard alone", async () => {
      const user = userEvent.setup();
      const onSelectCase = vi.fn();
      renderSection({ archived: archivedFor([SUPERSEDED, LIVE_TARGET]), onSelectCase });

      // The section's own tab stop comes first (#1200), then the reveal.
      await user.tab();
      expect(screen.getByTestId("archived-cases")).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("button", { name: "Replaced by TC-B" })).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(onSelectCase).toHaveBeenCalledWith("TC-B");
    });

    it("keeps every control in the tab order, with the entries themselves skipped", async () => {
      const user = userEvent.setup();
      renderSection({ archived: archivedFor([SUPERSEDED, LIVE_TARGET]), onSelectCase: vi.fn() });

      // The scroll container leads (#1200), then every control in order; the entries
      // themselves stay skipped.
      await user.tab();
      expect(screen.getByTestId("archived-cases")).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("button", { name: "Replaced by TC-B" })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("button", { name: /Restore/ })).toHaveFocus();
    });

    // #1200. The section is a capped scroll container, so it needs a tab stop of its
    // own: without one, a shape holding no control leaves the content below the cap
    // with no keyboard route to it (axe scrollable-region-focusable, WCAG 2.1.1).
    // An orphaned-result entry is exactly that shape, since a case removed from the
    // plan has no lifecycle record to restore and so carries no control.
    it("is itself keyboard reachable when no entry offers a control", async () => {
      const user = userEvent.setup();
      render(
        <ArchivedCases
          results={results({
            "TC-GONE": { observationMarks: {}, derivedStatus: "passed", notes: [], orphaned: true },
          })}
          archived={[]}
        />,
      );

      const section = screen.getByTestId("archived-cases");
      expect(within(section).queryAllByRole("button")).toHaveLength(0);
      await user.tab();
      expect(section).toHaveFocus();
    });
  });

  // #1173 AC4. Retiring a case removes it from the live list, unmounting the
  // control that applied the action; the panel names the arriving case so this
  // section can land focus on it rather than letting it fall to the body.
  describe("ArchivedCases a11y: focus lands on the arriving case (SATCA-TC-057)", () => {
    it("focuses the entry named by focusCaseId once it mounts", () => {
      const { rerender } = render(
        <ArchivedCases results={null} archived={[]} projectId="p1" benchId={7} />,
      );
      expect(document.body).toHaveFocus();

      rerender(
        <ArchivedCases
          results={null}
          archived={archivedFor([RETIRED])}
          projectId="p1"
          benchId={7}
          focusCaseId="TC-A"
        />,
      );
      expect(screen.getByTestId("archived-case-TC-A")).toHaveFocus();
    });

    it("leaves focus alone on an ordinary render", () => {
      renderSection();
      expect(document.body).toHaveFocus();
    });

    it("does not put the focused entry into the tab order", () => {
      renderSection({ archived: archivedFor([RETIRED]), focusCaseId: "TC-A" });
      expect(screen.getByTestId("archived-case-TC-A")).toHaveAttribute("tabindex", "-1");
    });
  });

  describe("ArchivedCases a11y: axe (SATCA-TC-019 S002-O02)", () => {
    it("has no axe violations for lifecycle entries with marks, notes, and Restore", async () => {
      const benchResults = results({
        "TC-A": {
          observationMarks: {
            "S001-O01": { result: "pass", author: AUTHOR, timestamp: "2026-06-08T09:00:00Z" },
            "S001-O02": { result: "fail", author: AUTHOR, timestamp: "2026-06-08T09:01:00Z" },
          },
          derivedStatus: "failed",
          notes: [
            {
              id: "n1",
              text: "flaky on CI",
              author: AUTHOR,
              timestamp: "2026-06-08T09:00:00Z",
              statusAtWrite: "failed",
            },
          ],
        },
      });
      const { container } = render(
        <ArchivedCases
          results={benchResults}
          archived={archivedFor([RETIRED, SUPERSEDED, LIVE_TARGET], benchResults)}
          onSelectCase={vi.fn()}
          projectId="p1"
          benchId={7}
        />,
      );
      expectNoAxeFindings(await axe(container));
    });

    it("has no axe violations when a lifecycle entry and an orphaned result coexist", async () => {
      const benchResults = results({
        "TC-GONE": { observationMarks: {}, derivedStatus: "passed", notes: [], orphaned: true },
      });
      const { container } = render(
        <ArchivedCases
          results={benchResults}
          archived={archivedFor([RETIRED], benchResults)}
          projectId="p1"
          benchId={7}
        />,
      );
      expectNoAxeFindings(await axe(container));
    });

    it("has no axe violations with a refused restore showing", async () => {
      mockSetLifecycle.mockReturnValue({
        mutate: restoreMutate,
        isPending: false,
        error: new Error("The case file changed on disk. Reload the spec, then try again."),
      } as never);
      const { container } = renderSection({ archived: archivedFor([RETIRED]) });
      expectNoAxeFindings(await axe(container));
    });
  });
});
