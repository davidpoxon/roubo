// #726 (VG-FR-008, AC2/AC3): the batch view fetches the plan filtered to the gate's
// gating subset, elides a phase with no gating cases with a clear label (not an
// unlabelled empty card), and guards sign-off (the action is disabled whenever the
// gate's evaluated status is not `passed`).
//
// #833 (VG-FR-007/VG-FR-008, AC5/AC6): sign-off is now a real, persisted server action.
// The button's state is sourced from the SERVER (`gate.signedOff`), not local
// React state, so a signed-off batch reads back as signed off (the button shows
// "Reopen") after navigating away and back. A signed-off gate can be reopened.

import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/renderWithProviders";
import BatchView from "./BatchView";
import type { CaseStatus } from "@roubo/shared/testbench-contracts";
import { refusal, server } from "../../test/fake-server";
import { makeGate, testbenchPlan } from "../../test/testbench-plan";
import {
  benchResults,
  caseResult,
  makeCase,
  oneStepCase,
  retired,
} from "../../../../shared/test/testbench";

const MARK_OBSERVATION =
  "PUT /projects/:projectId/benches/:benchId/testbench/cases/:caseId/observations/:observationId";

const emptyPlan = (filteredToGateIds: string[]) => testbenchPlan([], { filteredToGateIds });

// The ?gateIds= subset uses the gate's RAW declared ids, so an all-L3/L4 gate
// still returns a case row here (the #912 batch-view half of the bug).
const planWithCase = (filteredToGateIds: string[]) =>
  testbenchPlan([makeCase("TC-L3", { title: "An L3 case", level: 3 })], { filteredToGateIds });

// A subset plan whose only case is retired (#1161). The plan is NOT empty, but the
// rollup excludes every non-live case, so the live case list would otherwise be an
// unlabelled empty card.
const planWithOnlyRetiredCase = (filteredToGateIds: string[]) =>
  testbenchPlan(
    [retired(makeCase("TC-RETIRED", { title: "A retired case" }), "covered by TC-002")],
    { filteredToGateIds },
  );

// A subset plan with one gating case plus a recorded result at the given effective
// status, so the batch view can render and select the case (#735, VG-US-006).
const planWithCaseStatus = (status: CaseStatus) =>
  testbenchPlan([oneStepCase("TC-024", { title: "A gating case" })], {
    results: benchResults({ "TC-024": caseResult(status) }),
    filteredToGateIds: ["WU-099"],
  });

describe("BatchView", () => {
  it("fetches the plan filtered to the gate's gating subset (AC2)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({
        status: "pending",
        unresolvedCaseIds: ["TC-1"],
        coveringUnitIds: ["WU-10"],
      }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await waitFor(() =>
      expect(server.requests("GET /projects/:projectId/benches/:benchId/testbench/plan")).toEqual([
        { path: "/projects/p1/benches/3/testbench/plan?gateIds=WU-099" },
      ]),
    );
  });

  it("elides a phase with no gating cases with a clear label, not an empty card (AC2)", async () => {
    server.answer("GET /projects/:projectId/gates/:gateId", makeGate({ status: "passed" }));
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/no gating cases/i)).toBeTruthy());
  });

  it("elides on a no_gating_cases gate even when the subset plan still has case rows (#912)", async () => {
    // The gate narrows to empty (all L3/L4), so the server reports no_gating_cases,
    // but the ?gateIds= subset still returns the raw L3 case row. The notice must
    // fire off the gate status, and the L3 case must NOT render as a case row.
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "no_gating_cases" }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCase(["WU-099"]),
    );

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
    server.answer("GET /projects/:projectId/gates/:gateId", makeGate({ status: "pending" }));
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithOnlyRetiredCase(["WU-099"]),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/no gating cases in scope/i)).toBeTruthy());
    expect(screen.queryByText("A retired case")).toBeNull();
  });

  it("disables 'Sign off batch' when the gate has not passed (AC3)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({
        status: "failed",
        unresolvedCaseIds: ["TC-1"],
        coveringUnitIds: ["WU-10"],
      }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText("Failed");
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    expect(signOff.getAttribute("data-disabled")).not.toBeNull();
    // Even if fired (stale UI), no server call is made for a non-passed gate.
    await userEvent.click(signOff);
    expect(server.requests("POST /projects/:projectId/gates/:gateId/sign-off")).toEqual([]);
  });

  it("enables 'Sign off batch' for a passed, not-signed-off gate (AC5)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "passed", signedOff: false }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText(/no gating cases/i);
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    expect(signOff.getAttribute("data-disabled")).toBeNull();
  });

  it("VG-TC-038: enables 'Sign off batch' when the last gating case is marked passed", async () => {
    // The server judges the gate, so it answers "passed" only after the mark.
    server.answer("GET /projects/:projectId/gates/:gateId", () =>
      server.requests(MARK_OBSERVATION).length === 0
        ? makeGate({ unresolvedCaseIds: ["TC-024"], coveringUnitIds: ["WU-10"] })
        : makeGate({ status: "passed" }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCaseStatus("not_started"),
    );
    server.answer(MARK_OBSERVATION, caseResult("passed"));

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await userEvent.click(await screen.findByText("A gating case"));
    expect(screen.getByRole("button", { name: "Sign off batch" })).toBeDisabled();

    await userEvent.click(screen.getByRole("radio", { name: "Pass" }));

    expect(server.requests(MARK_OBSERVATION)).toEqual([
      {
        path: "/projects/p1/benches/3/testbench/cases/TC-024/observations/O1",
        body: { result: "pass" },
      },
    ]);
    expect(await screen.findByText(/All gating cases passed/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign off batch" })).toBeEnabled();
  });

  it("signs off via the server and re-reads 'Reopen' from server state, not local state (AC5)", async () => {
    // First read: passed, not signed off. After the mutation invalidates, the
    // gate re-reads as signed off, so the button must toggle from server state.
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "passed", signedOff: false }),
      makeGate({ status: "passed", signedOff: true }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );
    server.answer(
      "POST /projects/:projectId/gates/:gateId/sign-off",
      makeGate({ status: "passed", signedOff: true }),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    // Wait for both queries to resolve so the sign-off button is enabled (a
    // disabled React Aria button ignores onPress).
    await screen.findByText(/no gating cases/i);
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    expect(signOff.getAttribute("data-disabled")).toBeNull();
    await userEvent.click(signOff);

    await waitFor(() => expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy());
    expect(server.requests("POST /projects/:projectId/gates/:gateId/sign-off")).toEqual([
      { path: "/projects/p1/gates/WU-099/sign-off" },
    ]);
  });

  it("holds the sign-off while an open issue blocks the gate, until 'Check again' finds it closed (VG-FR-010, #2076)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "passed", openBlockers: ["o/r#503"] }),
      makeGate({ status: "passed" }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCaseStatus("passed"),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const blockers = await screen.findByRole("list", { name: "Open blockers" });
    expect(within(blockers).getByText("o/r#503")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign off batch" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Check again" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Sign off batch" })).toBeEnabled(),
    );
    expect(screen.queryByRole("list", { name: "Open blockers" })).toBeNull();
  });

  it("names a blocker that the page did not know when the server refuses the sign-off (#2076)", async () => {
    server.answer("GET /projects/:projectId/gates/:gateId", makeGate({ status: "passed" }));
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCaseStatus("passed"),
    );
    server.answer(
      "POST /projects/:projectId/gates/:gateId/sign-off",
      refusal(409, { error: "Gate 'WU-099' cannot be signed off: o/r#503 blocks it." }),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText(/Nothing outstanding/);
    const gate = server.hold("GET /projects/:projectId/gates/:gateId");
    await userEvent.click(screen.getByRole("button", { name: "Sign off batch" }));

    // The reason does not wait for the next read of the gate.
    expect(await screen.findByRole("alert")).toHaveTextContent("o/r#503 blocks it");
    gate.release(makeGate({ status: "passed", openBlockers: ["o/r#503"] }));
    expect(await screen.findByRole("list", { name: "Open blockers" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign off batch" })).toBeDisabled();
  });

  // The button of VG-TC-039, whose owning test is the one of the close.
  it.each([
    {
      name: "a sign-off",
      signedOff: false,
      route: "POST /projects/:projectId/gates/:gateId/sign-off",
      idle: "Sign off batch",
      working: "Signing off...",
    },
    {
      name: "a reopen",
      signedOff: true,
      route: "DELETE /projects/:projectId/gates/:gateId/sign-off",
      idle: "Reopen",
      working: "Reopening...",
    },
  ] as const)(
    "$name says that it works, and cannot be pressed again, until the server answers",
    async ({ signedOff, route, idle, working }) => {
      const done = makeGate({ status: "passed", signedOff: !signedOff });
      server.answer(
        "GET /projects/:projectId/gates/:gateId",
        makeGate({ status: "passed", signedOff }),
      );
      server.answer(
        "GET /projects/:projectId/benches/:benchId/testbench/plan",
        planWithCaseStatus("passed"),
      );
      const request = server.hold(route);

      renderWithProviders(
        <BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />,
      );
      await screen.findByText(/Nothing outstanding/);
      await userEvent.click(screen.getByRole("button", { name: idle }));

      expect(await screen.findByRole("button", { name: working })).toBeDisabled();

      // The page reads the gate again after the answer, and still shows the work.
      const gate = server.hold("GET /projects/:projectId/gates/:gateId");
      const readsBefore = server.requests("GET /projects/:projectId/gates/:gateId").length;
      request.release(done);
      await waitFor(() =>
        expect(server.requests("GET /projects/:projectId/gates/:gateId").length).toBeGreaterThan(
          readsBefore,
        ),
      );
      expect(screen.getByRole("button", { name: working })).toBeDisabled();

      gate.release(done);
      expect(
        await screen.findByRole("button", { name: signedOff ? "Sign off batch" : "Reopen" }),
      ).toBeEnabled();
    },
  );

  it("shows 'Reopen' (server-sourced, persists across navigation) for a signed-off gate and reopens (AC5/AC6)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "passed", signedOff: true }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );
    server.answer(
      "DELETE /projects/:projectId/gates/:gateId/sign-off",
      makeGate({ status: "passed", signedOff: false }),
    );

    // A fresh render (e.g. after navigating away and back) re-reads the server
    // gate: signedOff is true, so the button shows "Reopen" with no local state.
    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const reopen = await screen.findByRole("button", { name: "Reopen" });
    expect(reopen.getAttribute("data-disabled")).toBeNull();
    await userEvent.click(reopen);
    await waitFor(() =>
      expect(server.requests("DELETE /projects/:projectId/gates/:gateId/sign-off")).toEqual([
        { path: "/projects/p1/gates/WU-099/sign-off" },
      ]),
    );
  });

  it("surfaces a clear error when sign-off fails (VG-NFR-005, loud degrade)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "passed", signedOff: false }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );
    server.answer(
      "POST /projects/:projectId/gates/:gateId/sign-off",
      refusal(409, { error: "Gate 'WU-099' has no tracker issue, so it cannot be signed off." }),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await screen.findByText(/no gating cases/i);
    const signOff = screen.getByRole("button", { name: "Sign off batch" });
    await userEvent.click(signOff);
    expect(await screen.findByText(/no tracker issue/)).toBeInTheDocument();
  });

  it("opens the fix-issue panel when the selected gating case is failed (VG-US-006, VG-TC-045 S001)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "failed", unresolvedCaseIds: ["TC-024"] }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCaseStatus("failed"),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    // Select the failed gating case; the fix-issue panel opens with the notes +
    // file action (AC1).
    const row = await screen.findByTestId("case-row");
    await userEvent.click(row);
    expect(await screen.findByRole("button", { name: /File fix issue & block gate/ })).toBeTruthy();
  });

  it("labels a gate case whose result is stale, in its row and its detail (#1696)", async () => {
    server.answer("GET /projects/:projectId/gates/:gateId", makeGate({ status: "stale" }));
    server.answer("GET /projects/:projectId/benches/:benchId/testbench/plan", {
      ...planWithCaseStatus("passed"),
      stale: true,
      currentCaseIds: [],
    });

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const row = await screen.findByTestId("case-row");
    expect(within(row).getByText("Stale")).toBeTruthy();
    // The gate state panel also reads "Stale"; the open case adds one more label.
    const before = screen.getAllByText("Stale").length;
    await userEvent.click(row);
    await waitFor(() => expect(screen.getAllByText("Stale")).toHaveLength(before + 1));
  });

  it("labels no gate case when its result is current (#1696)", async () => {
    server.answer("GET /projects/:projectId/gates/:gateId", makeGate({ status: "passed" }));
    server.answer("GET /projects/:projectId/benches/:benchId/testbench/plan", {
      ...planWithCaseStatus("passed"),
      currentCaseIds: ["TC-024"],
    });

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    await userEvent.click(await screen.findByTestId("case-row"));
    await waitFor(() => expect(screen.getAllByText("A gating case")).toHaveLength(2));
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("renders at most one primary button with a failed case selected (#1329)", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "failed", unresolvedCaseIds: ["TC-024"] }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCaseStatus("failed"),
    );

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
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      makeGate({ status: "pending", unresolvedCaseIds: ["TC-024"] }),
    );
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      planWithCaseStatus("passed"),
    );

    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={() => {}} />);
    const row = await screen.findByTestId("case-row");
    await userEvent.click(row);
    // The case detail opens, but a passed case offers no fix-issue action.
    await screen.findByRole("button", { name: "Close case detail" });
    expect(screen.queryByRole("button", { name: /File fix issue & block gate/ })).toBeNull();
  });

  it("invokes onBack from the back action", async () => {
    server.answer("GET /projects/:projectId/gates/:gateId", makeGate({ status: "passed" }));
    server.answer(
      "GET /projects/:projectId/benches/:benchId/testbench/plan",
      emptyPlan(["WU-099"]),
    );
    const onBack = vi.fn();
    renderWithProviders(<BatchView projectId="p1" benchId={3} gateId="WU-099" onBack={onBack} />);
    const back = await screen.findByRole("button", { name: /Back to batches/ });
    await userEvent.click(back);
    expect(onBack).toHaveBeenCalled();
  });
});
