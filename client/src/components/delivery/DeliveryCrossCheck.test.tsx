import { afterEach, describe, expect, it, beforeEach, vi } from "vitest";
import { cleanup, render, screen, within, act, waitFor } from "@testing-library/react";
import type {
  DeliveryCrossCheckDisagreement,
  DeliveryCrossCheckResponse,
} from "@roubo/shared/delivery-bench";
import { foldDelivery, createDeliveryReducer } from "@roubo/shared/delivery-reducer";
import { fourUnitRecord } from "../../test/delivery-fixtures";
import DeliveryRail from "./DeliveryHealth";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import {
  DELIVERY_RECORD_SCHEMA_ID,
  DELIVERY_RECORD_SCHEMA_VERSION,
  type DeliveryRecord,
} from "@roubo/shared/delivery-observation-contract";
import { renderWithProviders } from "../../test/renderWithProviders";
import * as api from "../../lib/api";
import DeliveryTabPanel from "./DeliveryTabPanel";
import { openCostView, returnToMap } from "../../test/delivery-views";

// For the tests of the whole tab below. The rail on its own reads no route.
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  const quiet = await import("../../test/delivery-fixtures");
  return {
    ...actual,
    fetchDelivery: vi.fn(),
    fetchDeliveryCrossCheck: vi.fn(),
    approveDelivery: vi.fn(),
    fetchTerminals: vi.fn(),
    // Not looked at here: each read answers as for a delivery where it has
    // nothing to show (#1840).
    fetchDeliveryTime: vi.fn(async () => quiet.noDeliveryTime()),
    fetchDeliveryDigest: vi.fn(async () => quiet.noDeliveryDigest()),
    markDeliveryDigestSeen: vi.fn(async () => undefined),
  };
});

afterEach(() => {
  cleanup();
});

// One disagreement of each of the nine classes, in the server's class order.
const NINE: DeliveryCrossCheckDisagreement[] = [
  {
    class: "branch-missing",
    blocking: true,
    unitId: "D",
    claimed: "fx/0-d",
    observed: null,
    source: "git",
  },
  {
    class: "head-commit-differs",
    blocking: true,
    unitId: "A",
    claimed: { local: "a".repeat(40) },
    observed: { local: "e".repeat(40) },
    source: "git",
  },
  {
    class: "layer-order-differs",
    blocking: false,
    stack: "A",
    claimed: ["fx/0-a", "fx/1-b", "fx/2-c"],
    observed: ["fx/0-a", "fx/2-c", "fx/1-b"],
    source: "stack",
  },
  {
    class: "pr-state-differs",
    blocking: true,
    unitId: "B",
    blocksAbove: ["C"],
    claimed: "https://github.com/example/fixture/pull/2",
    observed: "closed",
    source: "pull-request-api",
  },
  {
    class: "base-branch-differs",
    blocking: false,
    unitId: "C",
    claimed: "fx/1-b",
    observed: "main",
    source: "pull-request-api",
  },
  {
    class: "gate-state-differs",
    blocking: true,
    unitId: "gate-after-b",
    claimed: "passed",
    observed: "stale",
    source: "test-results.json",
  },
  {
    class: "case-status-differs",
    blocking: false,
    unitId: "gate-after-c",
    caseId: "FX-TC-003",
    claimed: "met",
    observed: "failed",
    source: "test-results.json",
  },
  {
    class: "plan-hash-mismatch",
    blocking: true,
    claimed: "hash-1",
    observed: "hash-2",
    source: "test-results.json",
  },
  {
    class: "record-stale",
    blocking: false,
    unitId: "B",
    claimed: "2026-10-16T09:30:00Z",
    observed: "2026-10-16T10:00:00Z",
    source: "git",
  },
];

function crossCheck(
  overrides: Partial<DeliveryCrossCheckResponse> = {},
): DeliveryCrossCheckResponse {
  return {
    disagreements: NINE,
    refreshedAt: "2026-10-16T10:00:05Z",
    sourceError: null,
    ...overrides,
  };
}

function renderRail(check: DeliveryCrossCheckResponse | undefined) {
  const snapshot = foldDelivery({ record: fourUnitRecord(), events: [] });
  return render(<DeliveryRail snapshot={snapshot} crossCheck={check} />);
}

describe("The cross-check on the delivery rail", () => {
  it("SB-TC-074 lists all nine disagreements on the rail, each with its class and whether it blocks", () => {
    renderRail(crossCheck());
    const rail = screen.getByRole("group", { name: "Delivery health" });
    const rows = within(rail).getAllByTestId("delivery-crosscheck-row");
    expect(rows).toHaveLength(9);
    expect(rows.map((row) => row.getAttribute("data-class"))).toEqual(NINE.map((d) => d.class));
    expect(rows[0]).toHaveTextContent("branch-missing");
    expect(rows[0]).toHaveTextContent("D");
    expect(rows[0]).toHaveTextContent("blocking");
    expect(rows[2]).toHaveTextContent("A");
    expect(rows[2]).toHaveTextContent("shown only");
    expect(rows[6]).toHaveTextContent("gate-after-c FX-TC-003");
    expect(rows[7]).toHaveTextContent("delivery");
    expect(screen.queryByTestId("delivery-crosscheck-source-error")).not.toBeInTheDocument();
  });

  it("SB-FR-030 shows the source error naming GitHub beside the previous list, and clears it on the next good refresh", () => {
    const { rerender } = renderRail(
      crossCheck({ sourceError: { source: "github", message: "fetch failed" } }),
    );
    const error = screen.getByTestId("delivery-crosscheck-source-error");
    expect(error).toHaveAttribute("role", "status");
    expect(error).toHaveTextContent("GitHub could not be read: fetch failed");
    expect(screen.getAllByTestId("delivery-crosscheck-row")).toHaveLength(9);

    const snapshot = foldDelivery({ record: fourUnitRecord(), events: [] });
    rerender(<DeliveryRail snapshot={snapshot} crossCheck={crossCheck()} />);
    expect(screen.queryByTestId("delivery-crosscheck-source-error")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("delivery-crosscheck-row")).toHaveLength(9);
  });

  it("shows nothing while the cross-check finds nothing, or has not been read", () => {
    const { rerender } = renderRail(crossCheck({ disagreements: [] }));
    expect(screen.queryByTestId("delivery-crosscheck")).not.toBeInTheDocument();
    const snapshot = foldDelivery({ record: fourUnitRecord(), events: [] });
    rerender(<DeliveryRail snapshot={snapshot} />);
    expect(screen.queryByTestId("delivery-crosscheck")).not.toBeInTheDocument();
  });
});

// The cross-check rail on the Delivery tab by keyboard and screen reader
// (SB-FR-029, SB-NFR-004, SB-US-010): each disagreement is an entry in the Tab
// order, announced with its class and whether it blocks; Enter on an entry
// focuses its unit or gate on the map; and a blocking class holds Approve
// back with the class named in place.
describe("The cross-check rail by keyboard and screen reader", () => {
  const bench = {
    id: 3,
    projectId: "demo",
    variant: "specbench",
    focusedSpecPath: "/repos/demo/.specifications/fixture-spec",
    deliveryBindMode: "attach",
  } as unknown as Bench;

  // Four units A, B, C and D, a stack of A, B and C, and gates after B and after
  // C, running, with no review and no gating case.
  function record(): DeliveryRecord {
    return {
      $schema: DELIVERY_RECORD_SCHEMA_ID,
      schemaVersion: DELIVERY_RECORD_SCHEMA_VERSION,
      delivery_id: "demo-delivery-1",
      spec_slug: "fixture-spec",
      plan_hash: "hash",
      mode: { value: "attended", pending: null },
      review: { status: "none", unreviewed: [] },
      stack: {
        stacks: { A: ["A", "B", "C"], D: ["D"] },
        gates: [
          { id: "gate-after-b", after: ["B"], status: "pending", cases: [] },
          { id: "gate-after-c", after: ["C"], status: "pending", cases: [] },
        ],
      },
      units: [
        { id: "A", title: "Base", status: "done", stack: "A", layer: 0, depends_on: [] },
        { id: "B", title: "Second", status: "running", stack: "A", layer: 1, depends_on: ["A"] },
        { id: "C", title: "Third", status: "pending", stack: "A", layer: 2, depends_on: ["B"] },
        { id: "D", title: "Own", status: "pending", stack: "D", layer: 0, depends_on: [] },
      ],
      decisions: [],
      steering: [],
      budget: { estimate_usd: 3.2, soft_budget_usd: 5, spent_usd: 0.42 },
      roles: { main: { tier: "balanced" } },
      health: { status: "ok", checked_at: "2026-10-16T09:30:00Z" },
      drift: [],
      seams: {},
      lifecycle: { state: "running", armed: true, started_at: "2026-10-16T09:00:00Z" },
      last_event_seq: 7,
      updated_at: "2026-10-16T09:30:00Z",
    };
  }

  const HEAD_MOVED: DeliveryCrossCheckDisagreement = {
    class: "head-commit-differs",
    blocking: true,
    unitId: "A",
    claimed: { local: "a".repeat(40) },
    observed: { local: "e".repeat(40) },
    source: "git",
  };

  const GATE_DIFFERS: DeliveryCrossCheckDisagreement = {
    class: "gate-state-differs",
    blocking: true,
    unitId: "gate-after-b",
    claimed: "passed",
    observed: "stale",
    source: "test-results.json",
  };

  const RECORD_STALE: DeliveryCrossCheckDisagreement = {
    class: "record-stale",
    blocking: false,
    unitId: "B",
    claimed: "2026-10-16T09:30:00Z",
    observed: "2026-10-16T10:00:00Z",
    source: "git",
  };

  // One disagreement of each display-only class.
  const DISPLAY_ONLY: DeliveryCrossCheckDisagreement[] = [
    {
      class: "layer-order-differs",
      blocking: false,
      stack: "A",
      claimed: ["fx/0-a", "fx/1-b", "fx/2-c"],
      observed: ["fx/0-a", "fx/2-c", "fx/1-b"],
      source: "stack",
    },
    {
      class: "base-branch-differs",
      blocking: false,
      unitId: "C",
      claimed: "fx/1-b",
      observed: "main",
      source: "pull-request-api",
    },
    {
      class: "case-status-differs",
      blocking: false,
      unitId: "gate-after-c",
      caseId: "FX-TC-003",
      claimed: "met",
      observed: "failed",
      source: "test-results.json",
    },
    RECORD_STALE,
  ];

  function withDisagreements(disagreements: DeliveryCrossCheckDisagreement[]): void {
    vi.mocked(api.fetchDeliveryCrossCheck).mockResolvedValue({
      disagreements,
      refreshedAt: "2026-10-16T10:00:05Z",
      sourceError: null,
    });
  }

  beforeEach(() => {
    vi.mocked(api.fetchDelivery).mockReset();
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      createDeliveryReducer().fold({ record: record(), events: [] }),
    );
    vi.mocked(api.fetchDeliveryCrossCheck).mockReset();
    vi.mocked(api.approveDelivery).mockReset();
    vi.mocked(api.fetchTerminals).mockReset();
    vi.mocked(api.fetchTerminals).mockResolvedValue([]);
  });

  async function rail(): Promise<HTMLElement> {
    return screen.findByRole("region", { name: "Cross-check" });
  }

  it("SB-TC-078 tabs to each of three entries, announced with its class and whether it blocks", async () => {
    withDisagreements([HEAD_MOVED, GATE_DIFFERS, RECORD_STALE]);
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const region = await rail();
    const entries = within(region).getAllByRole("button");
    expect(entries).toHaveLength(3);

    // Tab reaches the rail from the control before it, and then each entry.
    act(() => entries[0].focus());
    await user.tab({ shift: true });
    expect(region).not.toContainElement(document.activeElement as HTMLElement);
    await user.tab();
    expect(entries[0]).toHaveFocus();
    expect(entries[0]).toHaveAccessibleName("head-commit-differs, blocking, A");
    await user.tab();
    expect(entries[1]).toHaveFocus();
    expect(entries[1]).toHaveAccessibleName("gate-state-differs, blocking, gate-after-b");
    await user.tab();
    expect(entries[2]).toHaveFocus();
    expect(entries[2]).toHaveAccessibleName("record-stale, shown only, B");
  });

  it("SB-TC-078 Enter on an entry focuses its unit or gate on the map", async () => {
    withDisagreements([HEAD_MOVED, GATE_DIFFERS, RECORD_STALE]);
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const entries = within(await rail()).getAllByRole("button");

    act(() => entries[1].focus());
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("gate-marker-gate-after-b")).toHaveFocus();

    // And on a unit entry, the unit.
    act(() => entries[0].focus());
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("unit-node-A")).toHaveFocus();
    expect(screen.getByTestId("unit-node-A")).toHaveAttribute("aria-current", "true");
  });

  it("Enter on a gate entry focuses the row of the unit it follows in the list view", async () => {
    withDisagreements([GATE_DIFFERS]);
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const region = await rail();
    await user.click(screen.getByRole("button", { name: "List" }));
    const entry = within(region).getByRole("button", {
      name: "gate-state-differs, blocking, gate-after-b",
    });
    act(() => entry.focus());
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("unit-row-B")).toHaveFocus();
  });

  it("shows each display-only class on the rail as shown only, and it does not hold Approve back", async () => {
    withDisagreements(DISPLAY_ONLY);
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const region = await rail();
    const rows = within(region).getAllByTestId("delivery-crosscheck-row");
    expect(rows.map((row) => row.getAttribute("data-class"))).toEqual([
      "layer-order-differs",
      "base-branch-differs",
      "case-status-differs",
      "record-stale",
    ]);
    for (const row of rows) {
      expect(row).toHaveAttribute("data-blocking", "false");
      expect(within(row).getByRole("button")).toHaveAccessibleName(/, shown only, /);
    }
    await openCostView();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.queryByTestId("delivery-approve-reason")).not.toBeInTheDocument();
  });

  it("holds Approve back under a blocking class and names the class in place", async () => {
    withDisagreements([HEAD_MOVED]);
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await rail();
    await openCostView();
    const approve = screen.getByRole("button", { name: "Approve" });
    await waitFor(() => expect(approve).toBeDisabled());
    const reason = screen.getByTestId("delivery-approve-reason");
    expect(reason).toHaveAttribute("data-code", "CROSSCHECK_BLOCKED");
    expect(reason).toHaveTextContent("head-commit-differs");
    expect(approve).toHaveAccessibleDescription(/head-commit-differs/);
  });

  it("shows the route's CROSSCHECK_BLOCKED in place of a generic error when the view had not read the class yet", async () => {
    withDisagreements([]);
    vi.mocked(api.approveDelivery).mockRejectedValue(
      new api.ApiError(
        "The cross-check finds head-commit-differs, a blocking disagreement, which blocks the approval: reconcile the delivery record with its source of truth first",
        409,
        "CROSSCHECK_BLOCKED",
        { code: "CROSSCHECK_BLOCKED", classes: ["head-commit-differs"] },
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await openCostView(user);
    const approve = await screen.findByRole("button", { name: "Approve" });
    await waitFor(() => expect(approve).toBeEnabled());
    // The next cross-check read lists the class the route found.
    withDisagreements([HEAD_MOVED]);
    await user.click(approve);
    const reason = await screen.findByTestId("delivery-approve-reason");
    expect(reason).toHaveAttribute("data-code", "CROSSCHECK_BLOCKED");
    expect(reason).toHaveTextContent("head-commit-differs");
    expect(screen.queryByText("The approval was not sent")).not.toBeInTheDocument();
    // The refusal reads the cross-check again, so the rail lists the class.
    await returnToMap(user);
    const region = await rail();
    expect(within(region).getByRole("button")).toHaveAccessibleName(
      "head-commit-differs, blocking, A",
    );
  });
});
