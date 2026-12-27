// A record of the old kernel on the Delivery tab (DCP-TC-091): its badges, its
// note while it is not complete, and the views of the old tab with no control
// that starts, resumes or changes the delivery.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import type { Bench } from "@roubo/shared";
import {
  noDeliveryCrossCheck,
  noDeliveryDigest,
  noDeliveryEvents,
  noDeliveryTime,
  deliverySnapshot,
} from "../../test/delivery-fixtures";
import { openCostView, openDecisionsView } from "../../test/delivery-views";
import { serveDeliveryView } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { renderWithProviders } from "../../test/renderWithProviders";
import DeliveryTabSwitch from "./DeliveryTabSwitch";

const bench = {
  id: 4,
  projectId: "demo",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/demo-spec",
  deliveryBindMode: "launch",
  notifications: [],
  createdAt: "2026-10-16T09:00:00Z",
} as unknown as Bench;

function serveRecord(state: "paused" | "complete") {
  const snapshot = deliverySnapshot(7);
  server.answer("GET /projects/:projectId/benches/:benchId/delivery", {
    ...snapshot,
    lifecycle: { ...snapshot.lifecycle, state },
    sitting: { gateId: "gate-after-b", state: "ready" },
    decisionsById: {
      "decision-1": {
        id: "decision-1",
        question: "One file per unit or one per stack?",
        options: ["one file per unit", "one file per stack"],
        default: "one file per unit",
        status: "open",
        raised_at: "2026-10-16T09:05:00Z",
      },
    },
  });
}

async function openRecord() {
  renderWithProviders(
    <MemoryRouter>
      <DeliveryTabSwitch bench={bench} />
    </MemoryRouter>,
  );
  await screen.findByTestId("delivery-snapshot");
}

beforeEach(() => {
  serveDeliveryView({ contract: "old" });
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/time", noDeliveryTime());
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/digest", noDeliveryDigest());
  server.answer("POST /projects/:projectId/benches/:benchId/delivery/digest/seen");
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/events", noDeliveryEvents());
  server.answer(
    "GET /projects/:projectId/benches/:benchId/delivery/crosscheck",
    noDeliveryCrossCheck(),
  );
  server.answer("GET /projects/:projectId/benches/:benchId/terminals", []);
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "Not found" }),
  );
});

describe("a record of the old kernel", () => {
  it("DCP-TC-091 shows the badges old kernel and read-only and the note while it is not complete", async () => {
    serveRecord("paused");
    await openRecord();
    const header = screen.getByTestId("old-record-header");
    expect(within(header).getByText("old kernel")).toBeInTheDocument();
    expect(within(header).getByText("read-only")).toBeInTheDocument();
    expect(screen.getByRole("note")).toBeInTheDocument();
  });

  it("DCP-TC-091 shows the badge read-only and no note for a complete record", async () => {
    serveRecord("complete");
    await openRecord();
    const header = screen.getByTestId("old-record-header");
    expect(within(header).getByText("read-only")).toBeInTheDocument();
    expect(within(header).queryByText("old kernel")).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("DCP-TC-091 has no control that starts, resumes or changes the delivery in any view", async () => {
    serveRecord("paused");
    await openRecord();
    const user = userEvent.setup();
    // No gate sitting shows.
    expect(screen.queryByRole("region", { name: /sitting/ })).toBeNull();

    await openDecisionsView(user);
    expect(screen.getByRole("article", { name: "Decision decision-1" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Options of decision-1" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Send/ })).toBeNull();

    await user.click(
      within(screen.getByRole("region", { name: "Decisions and steering" })).getByRole("button", {
        name: "Delivery",
      }),
    );
    await openCostView(user);
    for (const name of [/Pause/, /Wind down/, /Resume/, /Approve/, /Save/, /Launch/]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByTestId("delivery-mode-panel")).toBeNull();
  });
});
