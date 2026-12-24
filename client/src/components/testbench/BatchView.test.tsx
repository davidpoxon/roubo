// #726 (VG-FR-008, AC2/AC3): the batch view fetches the plan filtered to the gate's
// gating subset, elides a phase with no gating cases with a clear label (not an
// unlabelled empty card), and guards sign-off (the action is disabled whenever the
// gate's evaluated status is not `passed`).
//
// #833 (VG-FR-007/VG-FR-008, AC5/AC6): sign-off is now a real, persisted server action.
// The button's state is sourced from the SERVER (`gate.signedOff`), not local
// React state, so a signed-off batch reads back as signed off (the button shows
// "Reopen") after navigating away and back. A signed-off gate can be reopened.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/renderWithProviders";
import BatchView from "./BatchView";

vi.mock("../../lib/api");
import * as api from "../../lib/api";
const mockedApi = vi.mocked(api);

beforeEach(() => {
  vi.resetAllMocks();
});

function emptyPlan(filteredToGateIds: string[]) {
  return {
    plan: { $schema: "x", schemaVersion: "1.0.0", specSlug: "demo", cases: [] },
    results: null,
    stale: false,
    planHash: "h",
    recovered: false,
    filteredToGateIds,
  };
}

function planWithCase(filteredToGateIds: string[]) {
  // The ?gateIds= subset uses the gate's RAW declared ids, so an all-L3/L4 gate
  // still returns a case row here (the #912 batch-view half of the bug).
  return {
    plan: {
      $schema: "x",
      schemaVersion: "1.0.0",
      specSlug: "demo",
      cases: [
        {
          id: "TC-L3",
          title: "An L3 case",
          area: "demo",
          level: 3,
          type: "functional",
          steps: [],
          tags: [],
          linked_requirement_ids: ["FR-001"],
          linked_user_story_ids: [],
        },
      ],
    },
    results: null,
    stale: false,
    planHash: "h",
    recovered: false,
    filteredToGateIds,
  };
}

// A subset plan whose only case is retired (#1161). The plan is NOT empty, but the
// rollup excludes every non-live case, so the live case list would otherwise be an
// unlabelled empty card.
function planWithOnlyRetiredCase(filteredToGateIds: string[]) {
  return {
    plan: {
      $schema: "x",
      schemaVersion: "1.2.0",
      specSlug: "demo",
      cases: [
        {
          id: "TC-RETIRED",
          title: "A retired case",
          area: "demo",
          level: 1,
          type: "functional",
          steps: [],
          tags: [],
          linked_requirement_ids: ["FR-001"],
          linked_user_story_ids: [],
          lifecycle: { state: "retired", reason: "covered by TC-002" },
        },
      ],
    },
    results: null,
    stale: false,
    planHash: "h",
    recovered: false,
    filteredToGateIds,
  };
}

function gateState(overrides: Record<string, unknown>) {
  return {
    gateId: "WU-099",
    status: "pending",
    unresolvedCaseIds: [],
    coveringUnitIds: [],
    signedOff: false,
    ...overrides,
  };
}

// A subset plan with one gating case plus a recorded result at the given effective
// status, so the batch view can render and select the case (#735, VG-US-006).
function planWithCaseStatus(derivedStatus: string) {
  return {
    plan: {
      $schema: "x",
      schemaVersion: "1.0.0",
      specSlug: "demo",
      cases: [
        {
          id: "TC-024",
          title: "A gating case",
          area: "demo",
          level: 1,
          type: "functional",
          steps: [],
          tags: [],
          linked_requirement_ids: ["FR-009"],
          linked_user_story_ids: [],
        },
      ],
    },
    results: {
      schemaVersion: "1.0.0",
      planHash: "h",
      caseResults: {
        "TC-024": { observationMarks: {}, derivedStatus },
      },
    },
    stale: false,
    planHash: "h",
    recovered: false,
    filteredToGateIds: ["WU-099"],
  };
}

describe("BatchView", () => {
  it("fetches the plan filtered to the gate's gating subset (AC2)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({
        status: "pending",
        unresolvedCaseIds: ["TC-1"],
        coveringUnitIds: ["WU-10"],
      }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await waitFor(() =>
      expect(mockedApi.fetchTestbenchPlan).toHaveBeenCalledWith("p1", 3, ["WU-099"]),
    );
  });

  it("elides a phase with no gating cases with a clear label, not an empty card (AC2)", async () => {
    mockedApi.fetchGate.mockResolvedValue(gateState({ status: "passed" }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/no gating cases/i)).toBeTruthy());
  });

  it("elides on a no_gating_cases gate even when the subset plan still has case rows (#912)", async () => {
    // The gate narrows to empty (all L3/L4), so the server reports no_gating_cases,
    // but the ?gateIds= subset still returns the raw L3 case row. The notice must
    // fire off the gate status, and the L3 case must NOT render as a case row.
    mockedApi.fetchGate.mockResolvedValue(gateState({ status: "no_gating_cases" }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue(planWithCase(["WU-099"]) as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    // Both the gate-state panel and the case-list elision notice surface the
    // "no gating cases in scope" message for a no_gating_cases gate.
    const notices = await screen.findAllByText(/no gating cases in scope/i);
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("An L3 case")).toBeNull();
  });

  it("elides when the subset plan is non-empty but every case is non-live (#1161)", async () => {
    // The gate still reports `pending` (the server does not read lifecycle yet), and
    // the subset plan carries a case row, but the rollup excludes it as retired. The
    // notice must fire off the empty LIVE rollup, never an unlabelled empty card (AC2).
    mockedApi.fetchGate.mockResolvedValue(gateState({ status: "pending" }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue(planWithOnlyRetiredCase(["WU-099"]) as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/no gating cases in scope/i)).toBeTruthy());
    expect(screen.queryByText("A retired case")).toBeNull();
  });

  it("disables 'Sign off batch' when the gate has not passed (AC3)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({
        status: "failed",
        unresolvedCaseIds: ["TC-1"],
        coveringUnitIds: ["WU-10"],
      }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText("Failed");
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    expect(signOff.getAttribute("data-disabled")).not.toBeNull();
    // Even if fired (stale UI), no server call is made for a non-passed gate.
    await userEvent.click(signOff);
    expect(mockedApi.signOffGate).not.toHaveBeenCalled();
  });

  it("enables 'Sign off batch' for a passed, not-signed-off gate (AC5)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({ status: "passed", signedOff: false }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText(/no gating cases/i);
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    expect(signOff.getAttribute("data-disabled")).toBeNull();
  });

  it("VG-TC-038: enables 'Sign off batch' when the last gating case is marked passed", async () => {
    // The server judges the gate, so it answers "passed" only after the mark.
    const marked = { ...planWithCaseStatus("passed").results.caseResults["TC-024"], notes: [] };
    mockedApi.fetchGate.mockImplementation(async () =>
      mockedApi.markObservation.mock.calls.length === 0
        ? (gateState({ unresolvedCaseIds: ["TC-024"], coveringUnitIds: ["WU-10"] }) as never)
        : (gateState({ status: "passed" }) as never),
    );
    const data = planWithCaseStatus("not_started");
    data.plan.cases[0].steps = [
      { id: "S001", instruction: "Look", observations: [{ id: "S001-O01", expected: "It works" }] },
    ] as never;
    mockedApi.fetchTestbenchPlan.mockResolvedValue(data as never);
    mockedApi.markObservation.mockResolvedValue(marked as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await userEvent.click(await screen.findByText("A gating case"));
    expect(screen.getByRole("button", { name: "Sign off batch" })).toBeDisabled();

    await userEvent.click(screen.getByRole("radio", { name: "Pass" }));

    expect(mockedApi.markObservation).toHaveBeenCalledWith("p1", 3, "TC-024", "S001-O01", "pass");
    expect(await screen.findByText(/All gating cases passed/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign off batch" })).toBeEnabled();
  });

  it("signs off via the server and re-reads 'Reopen' from server state, not local state (AC5)", async () => {
    // First read: passed, not signed off. After the mutation invalidates, the
    // gate re-reads as signed off, so the button must toggle from server state.
    mockedApi.fetchGate
      .mockResolvedValueOnce(gateState({ status: "passed", signedOff: false }) as never)
      .mockResolvedValue(gateState({ status: "passed", signedOff: true }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);
    mockedApi.signOffGate.mockResolvedValue(
      gateState({ status: "passed", signedOff: true }) as never,
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    // Wait for both queries to resolve so the sign-off button is enabled (a
    // disabled React Aria button ignores onPress).
    await screen.findByText(/no gating cases/i);
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    expect(signOff.getAttribute("data-disabled")).toBeNull();
    await userEvent.click(signOff);

    await waitFor(() => expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy());
    expect(mockedApi.signOffGate).toHaveBeenCalledWith("p1", "WU-099");
  });

  it("shows 'Reopen' (server-sourced, persists across navigation) for a signed-off gate and reopens (AC5/AC6)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({ status: "passed", signedOff: true }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);
    mockedApi.reopenGate.mockResolvedValue(
      gateState({ status: "passed", signedOff: false }) as never,
    );

    // A fresh render (e.g. after navigating away and back) re-reads the server
    // gate: signedOff is true, so the button shows "Reopen" with no local state.
    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const reopen = await screen.findByRole("button", { name: "Reopen" });
    expect(reopen.getAttribute("data-disabled")).toBeNull();
    await userEvent.click(reopen);
    await waitFor(() => expect(mockedApi.reopenGate).toHaveBeenCalledWith("p1", "WU-099"));
  });

  it("surfaces a clear error when sign-off fails (VG-NFR-005, loud degrade)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({ status: "passed", signedOff: false }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);
    mockedApi.signOffGate.mockRejectedValue(
      new Error("Gate 'WU-099' has no tracker issue, so it cannot be signed off."),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText(/no gating cases/i);
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    await userEvent.click(signOff);
    expect(await screen.findByText(/no tracker issue/)).toBeInTheDocument();
  });

  it("opens the fix-issue panel when the selected gating case is failed (VG-US-006, VG-TC-045 S001)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({ status: "failed", unresolvedCaseIds: ["TC-024"] }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(planWithCaseStatus("failed") as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    // Select the failed gating case; the fix-issue panel opens with the notes +
    // file action (AC1).
    const row = await screen.findByTestId("case-row");
    await userEvent.click(row);
    expect(await screen.findByRole("button", { name: /File fix issue & block gate/ })).toBeTruthy();
  });

  it("labels a gate case whose result is stale, in its row and its detail (#1696)", async () => {
    mockedApi.fetchGate.mockResolvedValue(gateState({ status: "stale" }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue({
      ...planWithCaseStatus("passed"),
      stale: true,
      currentCaseIds: [],
    } as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const row = await screen.findByTestId("case-row");
    expect(within(row).getByText("Stale")).toBeTruthy();
    // The gate state panel also reads "Stale"; the open case adds one more label.
    const before = screen.getAllByText("Stale").length;
    await userEvent.click(row);
    await waitFor(() => expect(screen.getAllByText("Stale")).toHaveLength(before + 1));
  });

  it("labels no gate case when its result is current (#1696)", async () => {
    mockedApi.fetchGate.mockResolvedValue(gateState({ status: "passed" }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue({
      ...planWithCaseStatus("passed"),
      currentCaseIds: ["TC-024"],
    } as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await userEvent.click(await screen.findByTestId("case-row"));
    await waitFor(() => expect(screen.getAllByText("A gating case")).toHaveLength(2));
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("renders at most one primary button with a failed case selected (#1329)", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({ status: "failed", unresolvedCaseIds: ["TC-024"] }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(planWithCaseStatus("failed") as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await userEvent.click(await screen.findByTestId("case-row"));
    // All three candidate actions are on screen together. jsdom measures the
    // pane at zero width, so the notes sit in the bottom drawer; open it.
    await screen.findByRole("button", { name: /File fix issue & block gate/ });
    await userEvent.click(screen.getByRole("button", { name: /Notes \(\d+\)/ }));
    await screen.findByRole("button", { name: "Add note" });
    screen.getByRole("button", { name: "Sign off batch" });

    // DESIGN.md: at most one primary button per view. `bg-accent-hover` is not
    // the primary ground, so match the whole class token.
    const primaries = screen
      .getAllByRole("button")
      .filter((button) => button.className.split(/\s+/).includes("bg-accent"));
    expect(primaries.map((button) => button.textContent)).toEqual(["Sign off batch"]);
  });

  it("does not open the fix-issue panel for a non-failed selected case", async () => {
    mockedApi.fetchGate.mockResolvedValue(
      gateState({ status: "pending", unresolvedCaseIds: ["TC-024"] }) as never,
    );
    mockedApi.fetchTestbenchPlan.mockResolvedValue(planWithCaseStatus("passed") as never);

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const row = await screen.findByTestId("case-row");
    await userEvent.click(row);
    // The case detail opens, but a passed case offers no fix-issue action.
    await screen.findByRole("button", { name: "Close case detail" });
    expect(screen.queryByRole("button", { name: /File fix issue & block gate/ })).toBeNull();
  });

  it("invokes onBack from the back action", async () => {
    mockedApi.fetchGate.mockResolvedValue(gateState({ status: "passed" }) as never);
    mockedApi.fetchTestbenchPlan.mockResolvedValue(emptyPlan(["WU-099"]) as never);
    const onBack = vi.fn();
    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={onBack} />);
    const back = await screen.findByRole("button", { name: /Back to batches/ });
    await userEvent.click(back);
    expect(onBack).toHaveBeenCalled();
  });
});
