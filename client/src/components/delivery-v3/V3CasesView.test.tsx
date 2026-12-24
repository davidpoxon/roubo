// The cases view of the v3 Delivery tab when the plan gives no plain result of
// each case. V3Rail.test.tsx has the results of the cases (DCB-TC-017).
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Case } from "@roubo/shared/testbench-contracts";
import * as api from "../../lib/api";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3CasesView from "./V3CasesView";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchTestbenchPlan: vi.fn(),
}));

function planOf(ids: string[], current: string[]): api.TestbenchPlanResponse {
  const cases: Case[] = ids.map((id) => ({
    id,
    title: `What ${id} shows`,
    area: "delivery",
    level: 1,
    type: "functional",
    steps: [],
    tags: [],
    linked_requirement_ids: [],
    linked_user_story_ids: [],
  }));
  return {
    plan: { $schema: "x", schemaVersion: "1.2.0", specSlug: "demo", cases },
    results: {
      caseResults: Object.fromEntries(
        ids.map((id) => [id, { observationMarks: {}, derivedStatus: "passed", notes: [] }]),
      ),
      updatedAt: "2026-12-15T10:00:00Z",
    },
    stale: true,
    currentCaseIds: current,
    planHash: "h",
    recovered: false,
  } as api.TestbenchPlanResponse;
}

beforeEach(() => {
  vi.mocked(api.fetchTestbenchPlan).mockReset();
});

describe("the cases view", () => {
  it("marks the result of a case that changed since it was judged", async () => {
    vi.mocked(api.fetchTestbenchPlan).mockResolvedValue(planOf(["TC-001", "TC-002"], ["TC-002"]));
    renderWithProviders(<V3CasesView projectId="demo" benchId={4} />);
    const rows = await screen.findAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(/passed, stale$/);
    expect(rows[1]).toHaveTextContent(/passed$/);
  });

  it("says that it reads the plan, and then that the plan has no case", async () => {
    let answer: (plan: api.TestbenchPlanResponse) => void = () => undefined;
    vi.mocked(api.fetchTestbenchPlan).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderWithProviders(<V3CasesView projectId="demo" benchId={4} />);
    expect(screen.getByRole("status")).toHaveTextContent("Reading the test plan...");
    answer(planOf([], []));
    expect(await screen.findByText("The test plan has no case.")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says that the plan cannot be read, apart from a workspace that has none", async () => {
    vi.mocked(api.fetchTestbenchPlan).mockRejectedValue(new api.ApiError("broken", 500));
    renderWithProviders(<V3CasesView projectId="demo" benchId={4} />);
    expect(
      await screen.findByText("The test plan of the workspace cannot be read now."),
    ).toBeInTheDocument();
  });
});
