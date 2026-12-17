// @vitest-environment jsdom
// The Delivery tab switch (DCB-FR-001, DCB-FR-002, DCB-FR-007): it reads the
// view and shows the old tab, the v3 tab, the set-up or the version message
// (DCB-TC-004, DCB-TC-005, DCB-TC-007, DCB-TC-008, DCB-TC-010, DCB-TC-011).
//
// The old tab and the start-up are stand-ins here: their own suites cover
// them, and DCB-TC-114 runs those suites unchanged.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import { makeQueryClient, renderWithProviders } from "../../test/renderWithProviders";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import * as api from "../../lib/api";
import { deliveryViewQueryKey } from "../../hooks/useDeliveryView";
import DeliveryTabSwitch from "./DeliveryTabSwitch";

// The item at `index`, which the test knows is there.
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchDeliveryView: vi.fn(),
}));
vi.mock("../delivery/DeliveryTabPanel", () => ({
  default: () => <div data-testid="old-delivery-tab">old tab</div>,
}));
vi.mock("../delivery/DeliveryStartup", () => ({
  default: () => (
    <section data-testid="delivery-startup">
      <button type="button">Launch the delivery</button>
    </section>
  ),
}));

const bench = {
  id: 4,
  projectId: "demo",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/demo-spec",
  deliveryBindMode: "launch",
} as Bench;

function v3View(record = v3FixtureRecord()): DeliveryView {
  return {
    contract: "v3",
    now: "2026-12-15T09:40:08Z",
    record,
    controls: [],
    history: [],
    session: { id: null, state: "none", attention: null },
  };
}

function serve(view: DeliveryView): void {
  vi.mocked(api.fetchDeliveryView).mockResolvedValue(view);
}

function regions(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-region]")].map(
    (element) => element.getAttribute("data-region") ?? "",
  );
}

beforeEach(() => {
  vi.mocked(api.fetchDeliveryView).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the Delivery tab switch", () => {
  it("shows the v3 tab with its header for a record of contract 3 (the demonstration)", async () => {
    serve(v3View());
    renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    const header = await screen.findByTestId("v3-header");
    expect(within(header).getByTestId("v3-header-open")).toHaveTextContent("4 of 5 open · 2 ready");
    expect(within(header).getByTestId("v3-header-phase")).toHaveTextContent("running");
    expect(screen.queryByTestId("old-delivery-tab")).toBeNull();
  });

  it("lays out the regions of the delivery screen: header, main session, needs you and the stack board, then the rail", async () => {
    serve(v3View());
    const { container } = renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    await screen.findByTestId("v3-delivery-tab");
    expect(regions(container)).toEqual([
      "header",
      "main-session",
      "needs-you",
      "stack-board",
      "rail",
    ]);
    // The rail sits beside the stack board, in a row of its own.
    const board = container.querySelector('[data-region="stack-board"]');
    const rail = container.querySelector('[data-region="rail"]');
    expect(board?.parentElement).toBe(rail?.parentElement);
    // The delivery screen holds neither the empty region of the no-delivery
    // screen nor the version message.
    expect(screen.queryByTestId("delivery-none")).toBeNull();
    expect(screen.queryByTestId("delivery-version-message")).toBeNull();
  });

  it("shows the last sign of life of the host from host.run_seen_at", async () => {
    serve(v3View());
    renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    expect(await screen.findByTestId("session-seen")).toHaveTextContent(
      "last sign of life 8 s ago",
    );
  });

  it("DCB-TC-004 dcb_tc_004 shows the old tab for a record of the old contract", async () => {
    serve({ contract: "old" });
    renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    expect(await screen.findByTestId("old-delivery-tab")).toBeInTheDocument();
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();
  });

  it("shows the old tab when the view cannot be read, so the old tab names its own error", async () => {
    vi.mocked(api.fetchDeliveryView).mockRejectedValue(new Error("Not found"));
    renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    expect(await screen.findByTestId("old-delivery-tab")).toBeInTheDocument();
  });

  it("keeps the v3 tab when a later read of the view fails", async () => {
    serve(v3View());
    const queryClient = makeQueryClient();
    renderWithProviders(<DeliveryTabSwitch bench={bench} />, { queryClient });
    await screen.findByTestId("v3-delivery-tab");

    vi.mocked(api.fetchDeliveryView).mockRejectedValue(new Error("Too many requests"));
    await act(() => queryClient.invalidateQueries({ queryKey: deliveryViewQueryKey("demo", 4) }));
    await waitFor(() =>
      expect(queryClient.getQueryState(deliveryViewQueryKey("demo", 4))?.status).toBe("error"),
    );
    expect(screen.getByTestId("v3-delivery-tab")).toBeInTheDocument();
    expect(screen.queryByTestId("old-delivery-tab")).toBeNull();
  });

  it("shows the old tab with no query client to read the view", () => {
    render(<DeliveryTabSwitch bench={bench} />);
    expect(screen.getByTestId("old-delivery-tab")).toBeInTheDocument();
  });

  it("DCB-TC-007 dcb_tc_007 says the bench has no delivery, offers the set-up and shows no error", async () => {
    serve({ contract: "none" });
    const { container } = renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    const none = await screen.findByTestId("delivery-none");
    expect(within(none).getByRole("heading")).toHaveTextContent("No delivery on this bench");
    expect(within(none).getByTestId("delivery-startup")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(regions(container)).toEqual(["empty"]);
    // The no-delivery screen shows neither the delivery nor the version screen.
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();
    expect(screen.queryByTestId("delivery-version-message")).toBeNull();
  });

  it("DCB-TC-005 dcb_tc_005 names version 4.0.0 and the majors Roubo reads, with no delivery data and no control", async () => {
    serve({ contract: "unknown", found: "4.0.0", supported: [1, 3] });
    const { container } = renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    const message = await screen.findByTestId("delivery-version-message");
    expect(within(message).getByRole("heading")).toHaveTextContent(
      "This record has contract version 4.0.0",
    );
    expect(message).toHaveTextContent("reads the major versions 1 and 3");
    expect(message).toHaveTextContent(".specifications/demo-spec/delivery-observation.json");
    // No stack, decision or cost, and no control that writes to the delivery.
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();
    expect(screen.queryByTestId("old-delivery-tab")).toBeNull();
    expect(screen.queryByRole("region", { name: "Stacks" })).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(regions(container)).toEqual(["empty"]);
    expect(screen.queryByTestId("delivery-none")).toBeNull();
  });

  it("shows the read error of a record that cannot be read", async () => {
    serve({ contract: "invalid", error: { error: "The delivery record is not valid JSON" } });
    renderWithProviders(<DeliveryTabSwitch bench={bench} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The delivery record cannot be read");
    expect(alert).toHaveTextContent("The delivery record is not valid JSON");
  });
});

describe("the view the switch reads again", () => {
  it("DCB-TC-008 dcb_tc_008 the board shows the layer state of the record", async () => {
    const record = v3FixtureRecord();
    at(at(record.stacks, 0).layers, 0).state = "published";
    serve(v3View(record));
    const queryClient = makeQueryClient();
    const { container } = renderWithProviders(<DeliveryTabSwitch bench={bench} />, {
      queryClient,
    });
    await screen.findByTestId("v3-delivery-tab");
    expect(container.querySelector('[data-unit="WU-002"]')).toHaveAttribute(
      "data-state",
      "published",
    );

    const ready = v3FixtureRecord();
    at(at(ready.stacks, 0).layers, 0).state = "ready";
    serve(v3View(ready));
    await act(() => queryClient.invalidateQueries({ queryKey: deliveryViewQueryKey("demo", 4) }));
    await waitFor(() =>
      expect(container.querySelector('[data-unit="WU-002"]')).toHaveAttribute(
        "data-state",
        "ready",
      ),
    );
  });

  it("DCB-TC-010 dcb_tc_010 changes the reader when a later delivery writes a record of another contract", async () => {
    serve(v3View());
    const queryClient = makeQueryClient();
    renderWithProviders(<DeliveryTabSwitch bench={bench} />, { queryClient });
    await screen.findAllByText(/Where does the bench show the reason/);

    serve({ contract: "old" });
    await act(() => queryClient.invalidateQueries({ queryKey: deliveryViewQueryKey("demo", 4) }));
    await screen.findByTestId("old-delivery-tab");
    expect(screen.queryAllByText(/Where does the bench show the reason/)).toEqual([]);
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();

    const third = { ...v3FixtureRecord(), delivery_id: "demo-delivery-third", decisions: [] };
    serve(v3View(third));
    await act(() => queryClient.invalidateQueries({ queryKey: deliveryViewQueryKey("demo", 4) }));
    await screen.findByTestId("v3-delivery-tab");
    expect(screen.queryAllByText(/Where does the bench show the reason/)).toEqual([]);
    // The strip of the third delivery holds no decision of the first one.
    const strip = screen.getByRole("region", { name: "Needs you" });
    expect(strip.querySelectorAll('[data-kind="decision"]')).toHaveLength(0);
  });

  it("DCB-TC-011 dcb_tc_011 keeps the view the server keeps, and shows the read error once the server gives it", async () => {
    serve(v3View());
    const queryClient = makeQueryClient();
    renderWithProviders(<DeliveryTabSwitch bench={bench} />, { queryClient });
    await screen.findByTestId("v3-delivery-tab");

    // While the record is half written the server answers the last good view.
    await act(() => queryClient.invalidateQueries({ queryKey: deliveryViewQueryKey("demo", 4) }));
    expect(screen.getByTestId("v3-delivery-tab")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();

    serve({ contract: "invalid", error: { error: "The delivery record is not valid JSON" } });
    await act(() => queryClient.invalidateQueries({ queryKey: deliveryViewQueryKey("demo", 4) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not valid JSON");
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();
  });
});
