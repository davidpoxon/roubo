// The Test bench tab of a Spec Bench (SB-FR-026, #1653): the cases of the spec,
// read-only, whatever the bench holds as its delivery record, with the start-up
// of the delivery above them while there is none.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import { serveDeliveryView, v3View } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { renderWithProviders } from "../../test/renderWithProviders";
import type TestBenchPanel from "../testbench/TestBenchPanel";
import SpecBenchTestBench, {
  DELIVERY_STARTING_NOTICE,
  DELIVERY_STOPPED_NOTICE,
  READ_ONLY_NOTICE,
} from "./SpecBenchTestBench";
import { specCasesPath } from "./spec-cases-path";

vi.mock("../testbench/TestBenchPanel", () => ({
  default: ({ focusedSpecPath, readOnly }: Parameters<typeof TestBenchPanel>[0]) => (
    <div data-testid="testbench-panel" data-read-only={readOnly}>
      {focusedSpecPath}
    </div>
  ),
}));

const VIEW = "GET /projects/:projectId/benches/:benchId/delivery/view";

const bench = {
  id: 4,
  projectId: "demo",
  status: "active",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/demo-spec",
  deliveryBindMode: "launch",
  provisioningSteps: [],
  notifications: [],
  createdAt: "2026-10-16T09:00:00Z",
} as unknown as Bench;

function expectReadOnlyCases() {
  expect(screen.getByText(READ_ONLY_NOTICE)).toBeInTheDocument();
  const panel = screen.getByTestId("testbench-panel");
  expect(panel).toHaveAttribute("data-read-only", "true");
  expect(panel).toHaveTextContent("/repos/demo/.specifications/demo-spec/test-cases.json");
}

describe("SpecBenchTestBench", () => {
  it.each<[string, DeliveryView]>([
    ["of contract 3", v3View()],
    [
      "of a major that Roubo does not read",
      { contract: "unknown", found: "4.0.0", supported: [3] },
    ],
    ["that cannot be read", { contract: "invalid", error: { error: "not valid JSON" } }],
  ])("shows the cases read-only, with no start-up line, for a record %s", async (_name, view) => {
    serveDeliveryView(view);
    renderWithProviders(<SpecBenchTestBench bench={bench} />);
    await waitFor(() => expect(server.requests(VIEW)).toHaveLength(1));
    expectReadOnlyCases();
    expect(screen.queryByTestId("specbench-delivery-starting")).toBeNull();
  });

  it("shows the cases when no read returns the view", async () => {
    server.answer(VIEW, refusal(500, { error: "unreadable" }));
    renderWithProviders(<SpecBenchTestBench bench={bench} />);
    await waitFor(() => expect(server.requests(VIEW)).toHaveLength(1));
    expectReadOnlyCases();
    expect(screen.queryByTestId("specbench-delivery-starting")).toBeNull();
  });

  it("names the start-up of the delivery above the cases, and opens the Delivery tab", async () => {
    serveDeliveryView({ contract: "none" });
    const onOpenDelivery = vi.fn();
    renderWithProviders(<SpecBenchTestBench bench={bench} onOpenDelivery={onOpenDelivery} />);
    const line = await screen.findByTestId("specbench-delivery-starting");
    expect(line).toHaveAttribute("data-phase", "starting");
    expect(line).toHaveTextContent(DELIVERY_STARTING_NOTICE);
    expectReadOnlyCases();
    await userEvent.click(screen.getByRole("button", { name: "Open the delivery" }));
    expect(onOpenDelivery).toHaveBeenCalledTimes(1);
  });

  it("does not show a bench that is unavailable as a wait", async () => {
    serveDeliveryView({ contract: "none" });
    renderWithProviders(<SpecBenchTestBench bench={{ ...bench, status: "clearing" }} />);
    const line = await screen.findByTestId("specbench-delivery-starting");
    expect(line).toHaveAttribute("data-phase", "bench-unavailable");
    expect(line).toHaveTextContent(DELIVERY_STOPPED_NOTICE);
  });
});

describe("specCasesPath", () => {
  it("names the case file of the spec folder", () => {
    const file = "/repo/.specifications/fixture-spec/test-cases.json";
    expect(specCasesPath("/repo/.specifications/fixture-spec")).toBe(file);
    expect(specCasesPath("/repo/.specifications/fixture-spec/")).toBe(file);
    expect(specCasesPath(file)).toBe(file);
    expect(specCasesPath(undefined)).toBeUndefined();
  });
});
