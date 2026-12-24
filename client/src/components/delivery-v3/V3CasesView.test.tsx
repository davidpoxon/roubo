// The cases view of the v3 Delivery tab when the plan gives no plain result of
// each case. V3Rail.test.tsx has the results of the cases (DCB-TC-017).
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../../test/renderWithProviders";
import { caseResult, makeCase } from "../../../../shared/test/testbench";
import { testbenchPlan } from "../../test/testbench-plan";
import V3CasesView from "./V3CasesView";
import { refusal, server } from "../../test/fake-server";

const FETCH_TESTBENCH_PLAN = "GET /projects/:projectId/benches/:benchId/testbench/plan";

describe("the cases view", () => {
  it("marks the result of a case that changed since it was judged", async () => {
    server.answer(
      FETCH_TESTBENCH_PLAN,
      testbenchPlan(
        [
          makeCase("TC-001", { title: "Changed since" }),
          makeCase("TC-002", { title: "As judged" }),
        ],
        {
          results: {
            caseResults: { "TC-001": caseResult("passed"), "TC-002": caseResult("passed") },
            updatedAt: "2026-12-15T10:00:00Z",
          },
          stale: true,
          currentCaseIds: ["TC-002"],
        },
      ),
    );
    renderWithProviders(<V3CasesView projectId="demo" benchId={4} />);
    const rows = await screen.findAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(/passed, stale$/);
    expect(rows[1]).toHaveTextContent(/passed$/);
  });

  it("says that it reads the plan, and then that the plan has no case", async () => {
    const read = server.hold(FETCH_TESTBENCH_PLAN);
    renderWithProviders(<V3CasesView projectId="demo" benchId={4} />);
    expect(screen.getByRole("status")).toHaveTextContent("Reading the test plan...");
    read.release(testbenchPlan([]));
    expect(await screen.findByText("The test plan has no case.")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says that the plan cannot be read, apart from a workspace that has none", async () => {
    server.answer(FETCH_TESTBENCH_PLAN, refusal(500, { error: "Internal server error" }));
    renderWithProviders(<V3CasesView projectId="demo" benchId={4} />);
    expect(
      await screen.findByText("The test plan of the workspace cannot be read now."),
    ).toBeInTheDocument();
  });
});
