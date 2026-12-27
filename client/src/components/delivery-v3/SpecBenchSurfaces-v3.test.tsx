// The bench card and the Test bench tab read the tab switch before they select
// a view (DCB-FR-002): a record of contract 3 never reaches the old reads.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import { renderWithProviders } from "../../test/renderWithProviders";
import SpecBenchCardSummary from "../delivery/SpecBenchCardSummary";
import SpecBenchTestBench, {
  OLD_RECORD_SITTING_NOTICE,
  UNREAD_SITTING_NOTICE,
} from "../delivery/SpecBenchTestBench";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { serveDeliveryView } from "../../test/delivery-v3";
import { server } from "../../test/fake-server";

const FETCH_DELIVERY = "GET /projects/:projectId/benches/:benchId/delivery";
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
    expect(server.requests(FETCH_DELIVERY)).toEqual([]);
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
    expect(server.requests(FETCH_DELIVERY)).toEqual([]);
  });
});

describe("SpecBenchTestBench", () => {
  it("opens no sitting for a record of the old contract, and closes one that is left over", async () => {
    serveDeliveryView({ contract: "old" });
    const close = "DELETE /projects/:projectId/benches/:benchId/delivery/sittings/current";
    server.answer(close);
    renderWithProviders(
      <SpecBenchTestBench
        bench={{ ...bench, deliverySitting: {} as NonNullable<Bench["deliverySitting"]> }}
      />,
    );
    expect(await screen.findByText(OLD_RECORD_SITTING_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open the sitting" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Close the sitting" }));
    await waitFor(() => expect(server.requests(close)).toHaveLength(1));
  });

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
    expect(server.requests(FETCH_DELIVERY)).toEqual([]);
  });
});
