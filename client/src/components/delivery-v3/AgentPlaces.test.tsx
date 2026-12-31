// The panel "Agents" of the v3 Delivery tab (#2197): a card for each agent, the
// free places, and the way to the view of a unit and back.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { screenView } from "../../../../shared/test/delivery-v3";
import { screenTab, unitElement, v3Tab, v3View } from "../../test/delivery-v3";
import { server } from "../../test/fake-server";
import { renderWithProviders } from "../../test/renderWithProviders";

const agents = () => screen.getByRole("region", { name: "Agents" });

describe("DCB-TC-195: the panel of the agents", () => {
  it("shows the places in use, the agent of each one, the free places and the progress", () => {
    const { record } = screenView("run-time");
    renderWithProviders(v3Tab(v3View(record)));
    expect(within(agents()).getByText("2 of 3 in use")).toBeInTheDocument();
    expect(
      within(agents()).getByText(
        "The open cap is reached: no new unit starts until a layer merges.",
      ),
    ).toBeInTheDocument();
    expect(within(agents()).getByText("4 of 41 units merged")).toBeInTheDocument();
    expect(
      within(agents())
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "WU-021Withdraw a notecoder · model-a, medium24 minWrites the code",
      "WU-028Add a bugcoder · model-a, medium24 minWrites the code",
      "Free",
    ]);
  });

  it("dcb_fr_080_says_the_same_as_the_layer_of_the_unit_on_the_board", () => {
    renderWithProviders(screenTab("delivery"));
    const places = screen.getAllByTestId("agent-work").filter((one) => agents().contains(one));
    expect(places.length).toBeGreaterThan(0);
    for (const place of places) {
      const unit = place.closest("[data-work-unit]")?.getAttribute("data-work-unit") ?? "";
      const layer = within(unitElement(unit, "stack-layer"));
      expect(layer.getByTestId("agent-work").textContent).toBe(place.textContent);
      // The layer says what its agent does in place of what it owes and waits for.
      expect(layer.queryByTestId("layer-owed")).toBeNull();
      expect(layer.queryByTestId("layer-wait")).toBeNull();
    }
  });

  it("opens the view of the unit of an agent, and gives the focus back to it", async () => {
    server.answer("GET /projects/:projectId/benches/:benchId/delivery/v3/timeline", { events: [] });
    renderWithProviders(v3Tab(v3View()));
    const open = () => within(agents()).getByRole("button", { name: /^Agent on WU-005: / });
    act(() => open().focus());
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: /^WU-005/ })).toHaveFocus();
    expect(screen.queryByRole("region", { name: "Agents" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(open()).toHaveFocus();
  });

  it("gives the focus to the layer of the unit when the agent has ended", async () => {
    server.answer("GET /projects/:projectId/benches/:benchId/delivery/v3/timeline", { events: [] });
    const { record } = v3View();
    const { rerender } = renderWithProviders(v3Tab(v3View(record)));
    await userEvent.click(within(agents()).getByRole("button", { name: /^Agent on WU-005: / }));
    rerender(v3Tab(v3View({ ...record, host: { ...record.host, agents: [] } })));
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(screen.getByRole("button", { name: /^Open WU-005/ })).toHaveFocus();
  });

  it("is not on the tab before the plan is confirmed", () => {
    renderWithProviders(v3Tab(screenView("plan")));
    expect(screen.queryByRole("region", { name: "Agents" })).not.toBeInTheDocument();
  });
});
