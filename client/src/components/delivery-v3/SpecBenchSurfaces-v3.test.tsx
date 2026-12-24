// The bench card and the Test bench tab read the tab switch before they select
// a view (DCB-FR-002): a record of contract 3 never reaches the old reads.
import { screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import { renderWithProviders } from "../../test/renderWithProviders";
import * as api from "../../lib/api";
import SpecBenchCardSummary from "../delivery/SpecBenchCardSummary";
import SpecBenchTestBench, { UNREAD_SITTING_NOTICE } from "../delivery/SpecBenchTestBench";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { serveDeliveryView } from "../../test/delivery-v3";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchDeliveryView: vi.fn(),
  fetchDelivery: vi.fn(),
}));
vi.mock("../testbench/TestBenchPanel", () => ({
  default: () => <div data-testid="testbench-panel" />,
}));

const bench = {
  id: 4,
  projectId: "demo",
  status: "active",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/demo-spec",
  deliveryBindMode: "launch",
} as Bench;

beforeEach(() => {
  vi.mocked(api.fetchDeliveryView).mockReset();
  vi.mocked(api.fetchDelivery).mockReset();
});

describe("SpecBenchCardSummary", () => {
  it("shows the phase and the open layers of a record of contract 3, with no old read", async () => {
    serveDeliveryView({
      contract: "v3",
      now: "2026-12-15T09:40:08Z",
      record: deliveryV3Record(),
      controls: [],
      history: [],
      session: { id: null, state: "none", attention: null },
    });
    renderWithProviders(
      <MemoryRouter>
        <SpecBenchCardSummary bench={bench} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("specbench-card-open")).toHaveTextContent(
      "4 of 5 open · 2 ready",
    );
    expect(screen.getByTestId("specbench-card-phase")).toHaveTextContent("running");
    expect(screen.getByRole("button", { name: "Open delivery" })).toBeInTheDocument();
    expect(api.fetchDelivery).not.toHaveBeenCalled();
  });

  it("names a record of a major Roubo does not read and offers Open bench only", async () => {
    serveDeliveryView({ contract: "unknown", found: "4.0.0", supported: [1, 3] });
    renderWithProviders(
      <MemoryRouter>
        <SpecBenchCardSummary bench={bench} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("specbench-card-error")).toHaveTextContent(
      "Contract version 4.0.0 is not read here",
    );
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open bench"]);
    expect(api.fetchDelivery).not.toHaveBeenCalled();
  });
});

describe("SpecBenchTestBench", () => {
  it("shows the read-only TestBench with no gate sitting for a record of contract 3", async () => {
    serveDeliveryView({
      contract: "v3",
      now: "2026-12-15T09:40:08Z",
      record: deliveryV3Record(),
      controls: [],
      history: [],
      session: { id: null, state: "none", attention: null },
    });
    renderWithProviders(<SpecBenchTestBench bench={bench} />);
    expect(await screen.findByTestId("specbench-no-sitting")).toHaveTextContent(
      UNREAD_SITTING_NOTICE,
    );
    expect(screen.getByTestId("testbench-panel")).toBeInTheDocument();
    expect(api.fetchDelivery).not.toHaveBeenCalled();
  });
});
