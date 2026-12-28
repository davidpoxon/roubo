// #487: the TestBench panel mounts the staleness banner + reconcile dialog +
// archived-cases surface (the #465 components, previously built standalone). This
// covers the wiring: the amber banner renders only when the server reports the
// plan stale, clicking Reconcile runs a preview and opens the dialog with the
// server-computed classification, Apply dispatches the apply mutation, and an
// orphaned result surfaces in the archived section.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
// The spec picker this panel opens uses a react-query mutation (#1166), so the
// panel must render inside a QueryClientProvider.
import { renderWithProviders as render } from "../../test/renderWithProviders";
import userEvent from "@testing-library/user-event";
import type { BenchResults } from "@roubo/shared/testbench-contracts";
import type { ReconcileClassification } from "@roubo/shared/testbench-domain";

const mockPreviewMutate = vi.hoisted(() => vi.fn());
const mockApplyMutate = vi.hoisted(() => vi.fn());

vi.mock("../../hooks/useTestbenchPlan", () => ({
  useTestbenchPlan: vi.fn(),
  useSetTestbenchFocus: () => ({ mutate: vi.fn(), isPending: false }),
  // #1167: the panel's archived entries and the case detail pane both reach for
  // the lifecycle mutation; neither is under test here, so stub it inert.
  useSetCaseLifecycle: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  caseLifecycleErrorMessage: () => null,
}));
// Mock only the two data-fetching hooks; keep the real pure helpers
// (partitionSpecs / deriveSpecSummary) the spec-picker imports from this module.
vi.mock("../../hooks/useTestbenchSpecs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useTestbenchSpecs")>();
  return {
    ...actual,
    useTestbenchSpecs: () => ({ data: [], isLoading: false, isError: false, error: null }),
    useManualPathValidation: () => ({ status: "idle" }),
  };
});
vi.mock("../../hooks/useReconcile", () => ({
  useReconcilePreview: () => ({ mutate: mockPreviewMutate, isPending: false, error: null }),
  useReconcileApply: () => ({ mutate: mockApplyMutate, isPending: false, error: null }),
  useReconcilePurge: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));

import TestBenchPanel from "./TestBenchPanel";
import { makeCase } from "../../../../shared/test/testbench";
import { setPlan } from "../../test/testbench-plan-hook";

const FOCUSED = "/repo/.specifications/demo/test-cases.json";

const CLASSIFICATION: ReconcileClassification = {
  added: ["TC-D"],
  unchanged: [],
  changed: [],
  removed: ["TC-B"],
};

beforeEach(() => {
  vi.clearAllMocks();
  // The panel now defaults to the Batches view on first visit (#842); this suite
  // exercises the Cases view, so seed the persisted per-bench view to "cases".
  localStorage.clear();
  localStorage.setItem(
    "roubo-bench-view-state",
    JSON.stringify({ "p1:1": { testbenchViewMode: "cases" } }),
  );
});

describe("TestBenchPanel reconcile wiring (#487)", () => {
  it("does not render the staleness banner when the plan is not stale", () => {
    setPlan([makeCase("TC-A")], { stale: false });
    render(<TestBenchPanel projectId="p1" benchId={1} focusedSpecPath={FOCUSED} />);
    expect(screen.queryByTestId("staleness-banner")).not.toBeInTheDocument();
  });

  it("renders the banner when stale, and opens the reconcile dialog on Reconcile", async () => {
    const user = userEvent.setup();
    setPlan([makeCase("TC-A")], { stale: true });
    mockPreviewMutate.mockImplementation((_vars, opts) => {
      opts.onSuccess({ classification: CLASSIFICATION, applied: false });
    });

    render(<TestBenchPanel projectId="p1" benchId={1} focusedSpecPath={FOCUSED} />);
    expect(screen.getByTestId("staleness-banner")).toBeInTheDocument();

    await user.click(screen.getByTestId("staleness-banner-reconcile"));
    expect(mockPreviewMutate).toHaveBeenCalled();

    const added = screen.getByTestId("reconcile-section-added");
    expect(within(added).getByText("TC-D")).toBeInTheDocument();
    const orphan = screen.getByTestId("reconcile-section-orphan");
    expect(within(orphan).getByText("TC-B")).toBeInTheDocument();

    await user.click(screen.getByTestId("reconcile-apply"));
    expect(mockApplyMutate).toHaveBeenCalledWith(
      { projectId: "p1", benchId: 1 },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  // #1696: the panel reads the per-case currency. A case whose result is not
  // current carries a Stale label, and the banner names it, so it stays after a
  // Reconcile that leaves a changed case stale.
  it("labels a stale case and names it in the banner", async () => {
    const user = userEvent.setup();
    const passed = {
      observationMarks: {},
      derivedStatus: "passed" as const,
      notes: [],
    };
    setPlan([makeCase("TC-A"), makeCase("TC-C")], {
      results: { caseResults: { "TC-A": passed, "TC-C": passed }, updatedAt: "t" },
      stale: true,
      currentCaseIds: ["TC-A"],
    });
    render(<TestBenchPanel projectId="p1" benchId={1} focusedSpecPath={FOCUSED} />);

    const banner = screen.getByTestId("staleness-banner");
    expect(banner.textContent).toContain("TC-C");
    expect(banner.textContent).not.toContain("TC-A");
    const rows = screen.getAllByTestId("case-row");
    const rowFor = (id: string): HTMLElement => {
      const row = rows.find((r) => r.textContent?.includes(id));
      if (row === undefined) throw new Error(`no row for ${id}`);
      return row;
    };
    expect(within(rowFor("TC-C")).getByText("Stale")).toBeInTheDocument();
    expect(within(rowFor("TC-A")).queryByText("Stale")).toBeNull();

    // The open case's detail carries the label too, for the stale case only.
    const inRows = screen.getAllByText("Stale").length;
    await user.click(rowFor("TC-C"));
    expect(screen.getAllByText("Stale")).toHaveLength(inRows + 1);
    await user.click(rowFor("TC-A"));
    expect(screen.getAllByText("Stale")).toHaveLength(inRows);
  });

  it("offers no Reconcile when the server reports nothing to reconcile, and names the cases to mark", () => {
    const passed = { observationMarks: {}, derivedStatus: "passed" as const, notes: [] };
    // An override over an older verdict makes TC-C current, yet it holds the
    // results stale: only the server's list names it.
    setPlan([makeCase("TC-A"), makeCase("TC-C")], {
      results: { caseResults: { "TC-C": passed }, updatedAt: "t" },
      stale: true,
      currentCaseIds: ["TC-C"],
      staleCaseIds: ["TC-C"],
      reconcilable: false,
    });
    render(<TestBenchPanel projectId="p1" benchId={1} focusedSpecPath={FOCUSED} />);
    expect(screen.getByText(/recorded against an earlier version: TC-C\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reconcile" })).toBeNull();
  });

  it("labels no case when the server sends no per-case currency", () => {
    const passed = { observationMarks: {}, derivedStatus: "passed" as const, notes: [] };
    setPlan([makeCase("TC-A")], {
      results: { caseResults: { "TC-A": passed }, updatedAt: "t" },
      stale: true,
    });
    render(<TestBenchPanel projectId="p1" benchId={1} focusedSpecPath={FOCUSED} />);
    expect(screen.getByTestId("staleness-banner")).toBeInTheDocument();
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("renders an orphaned result in the archived section", () => {
    const benchResults: BenchResults = {
      caseResults: {
        "TC-B": {
          observationMarks: {},
          derivedStatus: "failed",
          notes: [],
          orphaned: true,
        },
      },
      updatedAt: "2026-06-08T09:00:00.000Z",
    };
    setPlan([makeCase("TC-A")], { results: benchResults, stale: false });
    render(<TestBenchPanel projectId="p1" benchId={1} focusedSpecPath={FOCUSED} />);
    expect(screen.getByTestId("archived-case-TC-B")).toBeInTheDocument();
  });
});
