import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { makeQueryClient, renderWithProviders } from "../../test/renderWithProviders";
import { cycleRecord, fourUnitRecord, unitChanged } from "../../test/delivery-fixtures";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import DeliveryMap from "./DeliveryMap";

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  const quiet = await import("../../test/delivery-fixtures");
  return {
    ...actual,
    fetchDelivery: vi.fn(),
    resumeDelivery: vi.fn(),
    launchDelivery: vi.fn(),
    fetchTerminals: vi.fn(),
    fetchDeliveryEvents: vi.fn(),
    fetchDeliveryUnitDiff: vi.fn(),
    // Not looked at here: each read answers as for a delivery where it has
    // nothing to show (#1840).
    fetchDeliveryTime: vi.fn(async () => quiet.noDeliveryTime()),
    fetchDeliveryCrossCheck: vi.fn(async () => quiet.noDeliveryCrossCheck()),
    fetchDeliveryDigest: vi.fn(async () => quiet.noDeliveryDigest()),
    markDeliveryDigestSeen: vi.fn(async () => undefined),
  };
});
import * as api from "../../lib/api";
import { useNotificationStream } from "../../hooks/useNotificationStream";
import DeliveryTabPanel from "./DeliveryTabPanel";
import { openCostView, returnToMap } from "../../test/delivery-views";

const bench = {
  id: 3,
  projectId: "demo",
  variant: "specbench",
  status: "active",
  focusedSpecPath: "/repos/demo/.specifications/fixture-spec",
  deliveryBindMode: "launch",
} as unknown as Bench;

// A stand-in for the notification stream, so a test can post the delivery
// frame that the server sends when it accepts an event.
interface FakeSource {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onopen: ((event: Event) => void) | null;
  readyState: number;
  close: () => void;
}
let source: FakeSource;
const FakeEventSource = vi.fn(function FakeEventSourceCtor() {
  source = { onmessage: null, onerror: null, onopen: null, readyState: 1, close: vi.fn() };
  return source;
});

function postFrame(seq: number) {
  source.onmessage?.({
    data: JSON.stringify({
      type: "delivery",
      projectId: "demo",
      benchId: 3,
      change: "snapshot",
      seq,
    }),
  } as MessageEvent);
}

function Harness() {
  useNotificationStream();
  return <DeliveryTabPanel bench={bench} />;
}

function nodeIds(): string[] {
  return screen.getAllByTestId(/^unit-node-/).map((node) => node.dataset.testid?.slice(10) ?? "");
}

function rowIds(): string[] {
  return screen.getAllByTestId(/^unit-row-/).map((row) => row.dataset.testid?.slice(9) ?? "");
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.mocked(api.fetchDelivery).mockReset();
  vi.mocked(api.resumeDelivery).mockReset();
  vi.mocked(api.fetchTerminals).mockReset();
  vi.mocked(api.fetchTerminals).mockResolvedValue([]);
  // A unit's drill-in reads its events and its diff.
  vi.mocked(api.fetchDeliveryEvents).mockResolvedValue({ events: [], acceptedSeq: 7 });
  vi.mocked(api.fetchDeliveryUnitDiff).mockImplementation(async (_p, _b, unit) => ({
    unit,
    base: null,
    head: null,
    diff: "",
    truncated: false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Delivery map", () => {
  it("SB-TC-020 shows units, edges, stack layers, gate state and unit status, and moves A to done within 2 seconds of the event", async () => {
    const record = fourUnitRecord();
    vi.mocked(api.fetchDelivery).mockResolvedValue(foldDelivery({ record, events: [] }));
    renderWithProviders(<Harness />);

    // Step 1: the Delivery tab in graph view.
    const graph = await screen.findByTestId("delivery-graph");
    expect(nodeIds().sort()).toEqual(["A", "B", "C", "D"]);

    const dependencyEdges = graph.querySelectorAll('[data-edge-kind="depends_on"]');
    expect(
      [...dependencyEdges].map(
        (edge) => `${edge.getAttribute("data-edge-from")}>${edge.getAttribute("data-edge-to")}`,
      ),
    ).toEqual(["unit:A>unit:B", "unit:B>unit:C"]);

    // Each stack has an outline and a label; a node carries its stack and its
    // layer, as data and as a layer chip.
    expect(within(graph).getByTestId("delivery-lane-A")).toHaveTextContent("stack A · 3 units");
    expect(within(graph).getByTestId("delivery-lane-D")).toHaveTextContent("stack D · 1 unit");
    expect(within(graph).getByTestId("delivery-stack-outline-A")).toBeTruthy();
    expect(within(graph).getByTestId("delivery-stack-outline-D")).toBeTruthy();
    for (const [id, stack, layer] of [
      ["A", "A", 0],
      ["B", "A", 1],
      ["C", "A", 2],
      ["D", "D", 0],
    ] as const) {
      const node = screen.getByTestId(`unit-node-${id}`);
      expect(node).toHaveAttribute("data-stack", stack);
      expect(node).toHaveAttribute("data-layer", String(layer));
      expect(screen.getByTestId(`unit-layer-${id}`)).toHaveTextContent(`L${layer}`);
    }

    const markers = screen.getAllByTestId(/^gate-marker-/);
    expect(markers).toHaveLength(2);
    for (const [gateId, unitId] of [
      ["gate-after-b", "B"],
      ["gate-after-c", "C"],
    ]) {
      const marker = screen.getByTestId(`gate-marker-${gateId}`);
      const unit = screen.getByTestId(`unit-node-${unitId}`);
      // After the unit in reading order, and joined to it by a gate edge.
      expect(unit.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(
        graph.querySelector(
          `[data-edge-kind="gate"][data-edge-from="gate:${gateId}"][data-edge-to="unit:${unitId}"]`,
        ),
      ).not.toBeNull();
    }
    expect(within(graph).getByTestId("delivery-graph-legend")).toHaveTextContent(
      "depends onmergedlive pathgates the next batch",
    );
    expect(screen.getByTestId("gate-marker-gate-after-b")).toHaveTextContent("pending");
    expect(screen.getByTestId("gate-marker-gate-after-c")).toHaveTextContent("passed");

    expect(screen.getByTestId("unit-node-A")).toHaveTextContent("running");
    expect(screen.getByTestId("unit-node-B")).toHaveTextContent("pending");
    expect(screen.getByTestId("unit-node-C")).toHaveTextContent("pending");
    expect(screen.getByTestId("unit-node-D")).toHaveTextContent("done");

    // Step 2: the tooling posts the unit's done event; the server folds it and
    // sends a frame at the new seq.
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record, events: [unitChanged(8, "A", "done")] }),
    );
    const posted = performance.now();
    act(() => postFrame(8));
    await waitFor(
      () => expect(screen.getByTestId("unit-node-A")).toHaveAttribute("data-status", "done"),
      { timeout: 2_000 },
    );
    expect(performance.now() - posted).toBeLessThan(2_000);
    expect(screen.getByTestId("unit-node-A")).toHaveTextContent("done");
  });

  it("SB-TC-021 shows the same units in the list, toggles back to the graph with the selection kept, and restores the last view on reload", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: fourUnitRecord(), events: [] }),
    );
    const first = renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await screen.findByTestId("delivery-graph");
    // A press opens B's drill-in as a view of its own; the map keeps B selected
    // and gives it the focus back on the return.
    await userEvent.click(screen.getByTestId("unit-node-B"));
    await returnToMap();
    expect(screen.getByTestId("unit-node-B")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("unit-node-B")).toHaveFocus();

    // Step 1: the list toggle.
    await userEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.queryByTestId("delivery-graph")).not.toBeInTheDocument();
    expect(rowIds()).toEqual(["A", "B", "C", "D"]);
    const row = (id: string) => screen.getByTestId(`unit-row-${id}`);
    const cell = (id: string, col: string) =>
      row(id).querySelector(`[data-col="${col}"]`)?.textContent ?? "";
    expect([cell("A", "stack"), cell("A", "layer"), cell("A", "status")]).toEqual([
      "A",
      "0",
      "running",
    ]);
    expect([cell("B", "stack"), cell("B", "layer"), cell("B", "gate")]).toEqual([
      "A",
      "1",
      "gate-after-b · pending",
    ]);
    expect([cell("C", "layer"), cell("C", "gate")]).toEqual(["2", "gate-after-c · passed"]);
    expect([
      cell("D", "stack"),
      cell("D", "layer"),
      cell("D", "status"),
      cell("D", "gate"),
    ]).toEqual(["D", "0", "done", "no gate"]);
    expect(row("B")).toHaveAttribute("aria-current", "true");

    // Step 2: the graph toggle.
    await userEvent.click(screen.getByRole("button", { name: "Graph" }));
    expect(screen.getByTestId("delivery-graph")).toBeInTheDocument();
    expect(screen.getByTestId("unit-node-B")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("unit-node-A")).not.toHaveAttribute("aria-current");

    // Step 3: choose the list again, then reload.
    await userEvent.click(screen.getByRole("button", { name: "List" }));
    first.unmount();
    renderWithProviders(<DeliveryTabPanel bench={bench} />, { queryClient: makeQueryClient() });
    expect(await screen.findByTestId("delivery-list")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("delivery-graph")).not.toBeInTheDocument();
  });

  it("SB-TC-028 names the dependency cycle on the map while the rest of the bench stays interactive", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: cycleRecord(), events: [] }),
    );
    vi.mocked(api.resumeDelivery).mockResolvedValue({ resume: "demo-delivery-1" });
    renderWithProviders(<DeliveryTabPanel bench={bench} />);

    const error = await screen.findByTestId("delivery-map-cycle");
    expect(error).toHaveAttribute("role", "alert");
    expect(error).toHaveTextContent("cycle");
    expect(error).toHaveTextContent("A depends on C, C depends on A.");
    expect(screen.queryByTestId("delivery-graph")).not.toBeInTheDocument();
    expect(screen.queryByTestId("delivery-list")).not.toBeInTheDocument();

    // The rest of the tab still answers.
    expect(screen.getByTestId("delivery-lifecycle")).toHaveTextContent("running");
    await openCostView();
    await userEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(api.resumeDelivery).toHaveBeenCalledWith("demo", 3));
  });

  it("draws the map again once the cycle is fixed", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: cycleRecord(), events: [] }),
    );
    const queryClient = makeQueryClient();
    renderWithProviders(<DeliveryTabPanel bench={bench} />, { queryClient });
    await screen.findByTestId("delivery-map-cycle");

    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: fourUnitRecord(), events: [] }),
    );
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(screen.getByTestId("delivery-graph")).toBeInTheDocument());
    expect(screen.queryByTestId("delivery-map-cycle")).not.toBeInTheDocument();
  });

  it("opens the drill-in of a gate and closes it", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: fourUnitRecord(), events: [] }),
    );
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await userEvent.click(await screen.findByTestId("gate-marker-gate-after-c"));

    const drillIn = screen.getByRole("region", { name: "Gate gate-after-c" });
    // The gate drill-in is headed at level 2, as the unit drill-in is.
    expect(
      within(drillIn).getByRole("heading", { level: 2, name: "Gate gate-after-c" }),
    ).toHaveFocus();
    expect(within(drillIn).getByText("FX-TC-002")).toBeInTheDocument();
    expect(within(drillIn).getByText("passed")).toBeInTheDocument();
    await userEvent.click(within(drillIn).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("delivery-drill-in")).not.toBeInTheDocument();
  });

  it("SB-TC-058 names the gate's sitting in the gate's drill-in, and no sitting in another gate's", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue({
      ...foldDelivery({ record: fourUnitRecord(), events: [] }),
      sitting: {
        gateId: "gate-after-b",
        state: "preparing",
        commit: "b".repeat(40),
        smokeCheck: {
          passed: false,
          checkedAt: "2026-10-16T09:40:00Z",
          detail: "no component of the bench runs, so no build is live",
        },
      },
    });
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await userEvent.click(await screen.findByTestId("gate-marker-gate-after-b"));

    const drillIn = screen.getByRole("region", { name: "Gate gate-after-b" });
    expect(within(drillIn).getByText("Sitting")).toBeInTheDocument();
    expect(within(drillIn).getByTestId("gate-detail-sitting")).toHaveTextContent(
      "waiting for build",
    );
    await userEvent.click(within(drillIn).getByRole("button", { name: "Close" }));

    await userEvent.click(screen.getByTestId("gate-marker-gate-after-c"));
    const other = screen.getByRole("region", { name: "Gate gate-after-c" });
    expect(within(other).queryByTestId("gate-detail-sitting")).not.toBeInTheDocument();
  });

  it("shows a gate's state and the count of the cases it gates under the pointer", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: fourUnitRecord(), events: [] }),
    );
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const marker = await screen.findByTestId("gate-marker-gate-after-c");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(marker).toHaveAccessibleDescription("passed · 1 case gated");

    await userEvent.hover(marker);
    expect(screen.getByRole("tooltip")).toHaveTextContent("passed · 1 case gated");
    await userEvent.unhover(marker);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("opens the drill-in of a unit from its list row", async () => {
    localStorage.setItem(
      "roubo-bench-view-state",
      JSON.stringify({ "demo:3": { deliveryMapView: "list" } }),
    );
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: fourUnitRecord(), events: [] }),
    );
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await userEvent.click(await screen.findByTestId("unit-row-C"));

    // The drill-in's chips name the unit's stack, layer and base, and the
    // gate after it (#1621). C depends only on its base, B, so no chip repeats
    // the dependency.
    const drillIn = screen.getByRole("region", { name: "Unit C" });
    expect(within(drillIn).getByTestId("unit-chip-stack")).toHaveTextContent(
      "stack A · layer 2 · base B",
    );
    expect(within(drillIn).queryByTestId("unit-chip-dependencies")).not.toBeInTheDocument();
    expect(within(drillIn).getByTestId("unit-chip-gate-gate-after-c")).toHaveTextContent(
      "gate gate-after-c · passed",
    );
  });

  it("SB-TC-047 marks a jammed unit on the map and on the health chip, and clears both when the unit resumes", async () => {
    const record = fourUnitRecord();
    const jam = unitChanged(8, "B", "held");
    vi.mocked(api.fetchDelivery).mockResolvedValue(foldDelivery({ record, events: [jam] }));
    renderWithProviders(<Harness />);

    // Step 1: the unit.changed that jams B.
    const node = await screen.findByTestId("unit-node-B");
    expect(node).toHaveAttribute("data-jammed", "true");
    expect(node).toHaveAccessibleName(expect.stringContaining("jammed"));
    expect(screen.getByTestId("unit-jam-mark-B")).toHaveTextContent("jammed");
    expect(screen.queryByTestId("unit-jam-mark-A")).not.toBeInTheDocument();
    const chip = screen.getByTestId("delivery-health-chip");
    expect(chip).toHaveAttribute("data-health", "blocked");
    expect(chip).toHaveTextContent("blocked · B jammed");

    // Step 2: the unit.changed that resumes B.
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record, events: [jam, unitChanged(9, "B", "running")] }),
    );
    act(() => postFrame(9));
    await waitFor(() =>
      expect(screen.getByTestId("unit-node-B")).not.toHaveAttribute("data-jammed"),
    );
    expect(screen.queryByTestId("unit-jam-mark-B")).not.toBeInTheDocument();
    expect(screen.getByTestId("delivery-health-chip")).not.toHaveAttribute(
      "data-health",
      "blocked",
    );
  });

  it("keeps a dragged node where it was dropped for the bench, and forgets it on Reset layout", async () => {
    vi.mocked(api.fetchDelivery).mockResolvedValue(
      foldDelivery({ record: fourUnitRecord(), events: [] }),
    );
    const first = renderWithProviders(<Harness />);
    const node = await screen.findByTestId("unit-node-B");
    const left = parseFloat(node.style.left);
    expect(screen.getByRole("button", { name: "Reset layout" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    act(() => {
      fireEvent.pointerDown(node, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(node, { pointerId: 1, clientX: 610, clientY: 10 });
      fireEvent.pointerUp(node, { pointerId: 1, clientX: 610, clientY: 10 });
    });
    const kept = JSON.parse(localStorage.getItem("roubo-bench-view-state") ?? "{}") as Record<
      string,
      { deliveryGraphLayout?: { positions: Record<string, unknown>; pinned: string[] } }
    >;
    const layout = kept["demo:3"]?.deliveryGraphLayout;
    expect(layout?.pinned).toEqual(["unit:B"]);
    expect(Object.keys(layout?.positions ?? {}).sort()).toEqual([
      "gate:gate-after-b",
      "gate:gate-after-c",
      "unit:A",
      "unit:B",
      "unit:C",
      "unit:D",
    ]);
    // B now sits right of where it was, against the rest of the graph.
    const relativeLeft = () =>
      parseFloat(screen.getByTestId("unit-node-B").style.left) -
      parseFloat(screen.getByTestId("unit-node-A").style.left);
    const moved = relativeLeft();
    expect(moved).toBeGreaterThan(left - parseFloat(screen.getByTestId("unit-node-A").style.left));

    // A reload lays the graph out from the kept places.
    first.unmount();
    renderWithProviders(<Harness />, { queryClient: makeQueryClient() });
    await screen.findByTestId("unit-node-B");
    expect(relativeLeft()).toBeCloseTo(moved, 0);

    await userEvent.click(screen.getByRole("button", { name: "Reset layout" }));
    expect(
      (
        JSON.parse(localStorage.getItem("roubo-bench-view-state") ?? "{}") as Record<string, object>
      )["demo:3"],
    ).not.toHaveProperty("deliveryGraphLayout");
    expect(screen.getByRole("button", { name: "Reset layout" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe("Delivery map accessibility", () => {
  function snapshot() {
    return foldDelivery({ record: fourUnitRecord(), events: [] });
  }

  const FOCUS_RING = ["focus-visible:ring-2", "focus-visible:ring-focus-ring"];

  beforeEach(() => {
    localStorage.clear();
    vi.mocked(api.fetchDelivery).mockResolvedValue(snapshot());
    vi.mocked(api.fetchDeliveryEvents).mockResolvedValue({ events: [], acceptedSeq: 7 });
    vi.mocked(api.fetchDeliveryUnitDiff).mockImplementation(async (_p, _b, unit) => ({
      unit,
      base: null,
      head: null,
      diff: "",
      truncated: false,
    }));
  });

  afterEach(() => {
    cleanup();
  });

  it("SB-TC-025 is fully operable by keyboard and screen reader in both views", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const { container } = renderWithProviders(
      <DeliveryMap projectId="demo" benchId={3} snapshot={snapshot()} onOpen={onOpen} />,
    );

    // Step 1: Tab through the graph view. The view toggle comes first, then
    // the graph's viewport, then every node and gate marker in dependency
    // order.
    await user.tab();
    expect(screen.getByRole("button", { name: "Graph" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "List" })).toHaveFocus();
    // The graph's viewport, where the arrow keys pan (#1656).
    await user.tab();
    expect(screen.getByRole("group", { name: "Delivery graph" })).toHaveFocus();
    const expected = [
      "unit-node-A",
      "unit-node-B",
      "gate-marker-gate-after-b",
      "unit-node-C",
      "gate-marker-gate-after-c",
      "unit-node-D",
    ];
    for (const testId of expected) {
      await user.tab();
      const focused = screen.getByTestId(testId);
      expect(focused).toHaveFocus();
      for (const ring of FOCUS_RING) expect(focused.className).toContain(ring);
    }

    // Step 2: Enter on a node opens its drill-in, which the tab shows as a
    // view of its own (#1620).
    act(() => screen.getByTestId("unit-node-B").focus());
    await user.keyboard("{Enter}");
    expect(onOpen).toHaveBeenLastCalledWith({ kind: "unit", id: "B" });

    // Step 3: every node is named with its id, status and layer, and axe finds
    // nothing in either view.
    for (const [id, status, layer] of [
      ["A", "running", 0],
      ["B", "pending", 1],
      ["C", "pending", 2],
      ["D", "done", 0],
    ] as const) {
      const name = screen.getByTestId(`unit-node-${id}`).getAttribute("aria-label") ?? "";
      expect(name).toContain(id);
      expect(name).toContain(status);
      expect(name).toContain(`layer ${layer}`);
    }
    expect(screen.getByRole("button", { name: /^Gate gate-after-b, pending/ })).toBeInTheDocument();
    expectNoAxeFindings(await axe(container));

    await user.click(screen.getByRole("button", { name: "List" }));
    for (const id of ["A", "B", "C", "D"]) {
      const row = screen.getByTestId(`unit-row-${id}`);
      for (const ring of FOCUS_RING) expect(row.className).toContain(ring);
    }
    act(() => screen.getByTestId("unit-row-C").focus());
    await user.keyboard("{Enter}");
    expect(onOpen).toHaveBeenLastCalledWith({ kind: "unit", id: "C" });
    expectNoAxeFindings(await axe(container));
  });

  for (const view of ["graph", "list"] as const) {
    it(`has no axe findings in the ${view} view`, async () => {
      localStorage.setItem(
        "roubo-bench-view-state",
        JSON.stringify({ "demo:3": { deliveryMapView: view } }),
      );
      const { container } = render(
        <DeliveryMap projectId="demo" benchId={3} snapshot={snapshot()} />,
      );
      expect(
        screen.getByTestId(view === "graph" ? "delivery-graph" : "delivery-list"),
      ).toBeInTheDocument();
      expectNoAxeFindings(await axe(container));
    });
  }
});
