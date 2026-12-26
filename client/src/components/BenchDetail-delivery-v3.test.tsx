// The v3 Delivery tab of a bench while the operator is on another tab (#2110):
// an answer that comes meanwhile is on the Delivery tab on the return.
import "../test/bench-page-stubs";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useProjects } from "../hooks/useProjects";
import { deliveryV3Record } from "../../../shared/test/delivery";
import { serveDeliveryView, v3View } from "../test/delivery-v3";
import { refusal, server } from "../test/fake-server";
import { makeBench } from "../test/projects";
import { renderWithProviders } from "../test/renderWithProviders";
import { makeSettings } from "../test/settings";
import BenchDetail from "./BenchDetail";

const BENCH = "/projects/:projectId/benches/:benchId" as const;

beforeEach(() => {
  vi.mocked(useProjects).mockReturnValue({ data: [], isLoading: false } as unknown as ReturnType<
    typeof useProjects
  >);
  server.answer(
    `GET ${BENCH}`,
    makeBench({ id: 4, projectId: "demo", variant: "specbench", focusedSpecPath: "demo-spec" }),
  );
  server.answer(`GET ${BENCH}/testbench/plan`, refusal(404, { error: "no plan" }));
  server.answer("GET /projects/:projectId/agents", { agents: [], orphanedOverrides: [] });
  server.answer("GET /agents", { agents: [] });
  server.answer("GET /settings", makeSettings());
  server.answer(`DELETE ${BENCH}/notifications`, []);
});

function renderBench(view: DeliveryV3View) {
  serveDeliveryView(view);
  renderWithProviders(
    <MemoryRouter initialEntries={["/projects/demo/benches/4"]}>
      <Routes>
        <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

const selectTab = (name: string) => userEvent.click(screen.getByRole("tab", { name }));
const button = (name: string) => screen.findByRole("button", { name });

describe("the v3 Delivery tab while another tab of the bench is selected", () => {
  it("shows on the return that the confirmation of the plan failed", async () => {
    const send = server.hold(`POST ${BENCH}/delivery/v3/plan-confirm`);
    renderBench(v3View(deliveryV3Record({ phase: "awaiting_confirmation" })));
    await userEvent.click(await button("Confirm the plan"));
    await selectTab("Terminal");
    send.release(refusal(409, { error: "The plan is another one now" }));
    await selectTab("Delivery");
    expect(await screen.findByRole("alert")).toHaveTextContent("The plan is another one now");
  });

  it("keeps the error of the strip", async () => {
    server.answer(`POST ${BENCH}/delivery/v3/controls`, refusal(409, { error: "Not now" }));
    renderBench(v3View(deliveryV3Record({ phase: "paused" })));
    await userEvent.click(await button("Resume"));
    const strip = () => within(screen.getByRole("region", { name: "Needs you" }));
    expect(await strip().findByRole("alert")).toHaveTextContent("Not now");
    await selectTab("Info");
    await selectTab("Delivery");
    expect(strip().getByRole("alert")).toHaveTextContent("Not now");
  });

  it("opens no dialog over the other tab, and opens it on the return", async () => {
    const start = server.hold(`POST ${BENCH}/delivery/resume`);
    const record = deliveryV3Record();
    const now = new Date(Date.parse(record.host.run_seen_at) + 121_000).toISOString();
    renderBench(v3View(record, { now, session: { id: "s-1", state: "ended", attention: null } }));
    const strip = within(await screen.findByRole("region", { name: "Needs you" }));
    await userEvent.click(strip.getByRole("button", { name: "Start the host again" }));
    await selectTab("Terminal");
    // The bench reads its view again once the start has failed.
    const reads = server.requests(`GET ${BENCH}/delivery/view`).length;
    start.release(refusal(400, { error: "No such model", code: "AGENT_PARAM_UNDECLARED" }));
    await waitFor(() =>
      expect(server.requests(`GET ${BENCH}/delivery/view`).length).toBeGreaterThan(reads),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await selectTab("Delivery");
    expect(await screen.findByRole("dialog")).toHaveTextContent("No such model");
  });
});
