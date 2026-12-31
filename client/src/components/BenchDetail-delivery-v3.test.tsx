// The v3 Delivery tab of a bench while the operator is on another tab (#2110):
// an answer that comes meanwhile is on the Delivery tab on the return.
import "../test/bench-page-stubs";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useProjects } from "../hooks/useProjects";
import { ACTIVITY_REFETCH_MS } from "../hooks/useV3Activity";
import { deliveryV3Record } from "../../../shared/test/delivery";
import { serveDeliveryView, v3View } from "../test/delivery-v3";
import { passTime, useFakeClock } from "../test/fake-clock";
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

function renderBench(view: DeliveryV3View, activity: DeliveryV3Activity | null = null) {
  serveDeliveryView(view, activity);
  renderPage();
}

function renderPage() {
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

describe("DCB-FR-085: what an agent does right now", () => {
  const ACTIVITY = `GET ${BENCH}/delivery/v3/activity` as const;
  const doing = (label: string): DeliveryV3Activity => ({
    at: deliveryV3Record().updated_at,
    agents: [
      { dispatch: "d-11", kind: "run", label, since: "2026-12-15T09:39:20Z", said: "One to go." },
    ],
  });

  afterEach(() => vi.useRealTimers());

  it("follows the activity on both cards of the unit, with no change of the record", async () => {
    useFakeClock();
    renderBench(v3View(deliveryV3Record()), doing("Run the tests"));
    expect(await screen.findAllByText(/^Run the tests/)).toHaveLength(2);
    expect(screen.getAllByText("One to go.")).toHaveLength(2);
    server.answer(ACTIVITY, { activity: doing("Commit the change") });
    await passTime(ACTIVITY_REFETCH_MS);
    expect(await screen.findAllByText(/^Commit the change/)).toHaveLength(2);
    expect(screen.queryByText(/^Run the tests/)).toBeNull();
  });

  it("shows the facts of the record alone when the read fails", async () => {
    serveDeliveryView(v3View(deliveryV3Record()));
    server.answer(ACTIVITY, refusal(500, { error: "No" }));
    renderPage();
    expect(await screen.findAllByText("Writes the code, round 1 of 3")).toHaveLength(2);
    await waitFor(() => expect(server.requests(ACTIVITY).length).toBeGreaterThan(0));
    expect(screen.queryByTestId("agent-now")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads no activity while no agent runs", async () => {
    const record = deliveryV3Record();
    renderBench(v3View({ ...record, host: { ...record.host, agents: [] } }));
    expect(await screen.findByRole("region", { name: "Agents" })).toBeInTheDocument();
    expect(server.requests(ACTIVITY)).toEqual([]);
  });
});
