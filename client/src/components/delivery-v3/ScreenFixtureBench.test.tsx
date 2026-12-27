// The views of the Delivery tab, each drawn from the fixture file of its
// screen through the bench `fixture` of the project `demo` (DCB-WU-028): the
// path /projects/demo/benches/fixture?delivery-state=<screen> shows the tab
// with the record of that file. Each assertion is about what the tab shows
// for the record, or about the bench page that shows when the server
// registered no fixture bench. The fixture bench itself is for development
// and tests, and has no test of its own.
//
// The start-up is a stand-in here: its own suite covers it.
import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shownRegions } from "../../test/regions";
import { openScreenBench, screenResponse } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { makeSettings } from "../../test/settings";

const FETCH_SCREEN_FIXTURE = "GET /projects/demo/benches/fixture/delivery/screens/:screen";

vi.mock("../delivery/DeliveryStartup", () => ({
  default: () => <section data-testid="delivery-startup">start-up</section>,
}));

beforeEach(() => {
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/v3/timeline", { events: [] });
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/v3/digest", {
    lastViewedSeq: null,
    seq: 0,
    complete: true,
    entries: [],
  });
  server.answer("POST /projects/:projectId/benches/:benchId/delivery/v3/digest/seen");
  server.answer("GET /projects/:projectId/testbench/specs", { specs: [], invalid: [] });
  server.answer("GET /agents", { agents: [] });
  server.answer("GET /projects/:projectId/agents", { agents: [], orphanedOverrides: [] });
  server.answer("GET /settings", makeSettings());
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "Not found" }),
  );
  server.answer(FETCH_SCREEN_FIXTURE, ({ params: { screen: name } }) =>
    [
      "delivery",
      "digest",
      "host-stopped",
      "no-delivery",
      "relaunch",
      "relaunch-model",
      "session-outside",
      "setup",
      "unit",
      "version",
    ].includes(name)
      ? screenResponse(name)
      : { screen: name, found: false },
  );
});

describe("DCB-WU-028 the fixture bench", () => {
  it("dcb_wu_028_shows_the_delivery_tab_with_the_record_of_the_delivery_screen (the demonstration)", async () => {
    openScreenBench("delivery");
    const header = await screen.findByTestId("v3-header");
    expect(screen.getByRole("tab", { name: "Delivery" })).toHaveAttribute("aria-selected", "true");
    expect(within(header).getByTestId("v3-header-phase")).toHaveTextContent("running");
    expect(screen.getByRole("region", { name: "Delivery" })).toBeInTheDocument();
    expect(screen.queryByText(/Timeline of/)).toBeNull();
  });

  it("dcb_wu_028_shows_the_set_up_for_the_no_delivery_screen", async () => {
    openScreenBench("no-delivery");
    expect(await screen.findByTestId("delivery-none")).toHaveTextContent(
      "No delivery on this bench",
    );
    expect(screen.queryByRole("region", { name: "Delivery" })).toBeNull();
  });

  it("dcb_wu_028_shows_the_version_message_for_the_version_screen", async () => {
    openScreenBench("version");
    expect(await screen.findByTestId("delivery-version-message")).toHaveTextContent(
      "This record has contract version 4.0.0",
    );
    expect(screen.queryByRole("region", { name: "Delivery" })).toBeNull();
  });

  it("dcb_wu_028_opens_the_unit_view_of_one_layer_for_the_unit_screen", async () => {
    openScreenBench("unit");
    expect(await screen.findByRole("heading", { name: "Timeline of WU-005" })).toBeInTheDocument();
    expect(screen.getByTestId("unit-facts")).toBeInTheDocument();
    expect(
      server.requests("GET /projects/:projectId/benches/:benchId/delivery/v3/timeline"),
    ).toEqual([{ path: "/projects/demo/benches/0/delivery/v3/timeline?unit=WU-005" }]);
  });

  it("dcb_wu_003_opens_the_digest_in_place_of_the_board", async () => {
    openScreenBench("digest");
    expect(await screen.findByTestId("v3-digest")).toBeInTheDocument();
    expect(shownRegions()).not.toContain("stack-board");
    expect(server.requests("GET /projects/:projectId/benches/:benchId/delivery/v3/digest")).toEqual(
      [{ path: "/projects/demo/benches/0/delivery/v3/digest" }],
    );
    expect(await screen.findByTestId("v3-cases-unread")).toBeInTheDocument();
  });

  it("dcp_wu_035_opens_the_set_up_dialog_with_no_kernel_field_for_the_setup_screen", async () => {
    openScreenBench("setup");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("data-region", "dialog");
    expect(within(dialog).getByRole("button", { name: /delivery agent/i })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /kernel/i })).toBeNull();
    // The dialog is the screen: no view of the tab shows behind it.
    expect(screen.queryByTestId("delivery-none")).toBeNull();
    expect(shownRegions()).toEqual(["dialog"]);
  });

  it("dcb_wu_028_shows_the_bench_page_when_the_server_registered_no_fixture_bench", async () => {
    server.answer(FETCH_SCREEN_FIXTURE, refusal(404, "Not Found"));
    openScreenBench("delivery");
    expect(await screen.findByTestId("bench-page")).toBeInTheDocument();
    expect(screen.queryByTestId("screen-fixture-bench")).toBeNull();
  });

  it("dcb_wu_028_shows_the_bench_page_without_delivery_state", () => {
    openScreenBench();
    expect(screen.getByTestId("bench-page")).toBeInTheDocument();
    expect(server.requests(FETCH_SCREEN_FIXTURE)).toEqual([]);
  });
});

// DCB-WU-011: the screens of the host session. Each relaunch dialog stands
// over the tab of the stopped host.
describe("DCB-WU-011 the screens of the host session", () => {
  it("dcb_wu_011_the_host_stopped_screen_shows_the_stopped_host_in_the_line_and_the_strip", async () => {
    openScreenBench("host-stopped");
    await screen.findByRole("region", { name: "Delivery" });
    expect(screen.getByTestId("session-state")).toHaveTextContent("Stopped");
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("host stopped");
    expect(screen.getByTestId("session-seen")).toHaveTextContent("last sign of life 4 min ago");
    const stopped = screen.getAllByTestId("needs-you-item")[0];
    expect(stopped).toHaveAttribute("data-kind", "stopped");
    expect(within(stopped).getByRole("button", { name: "Start the host again" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("session-outside")).toBeNull();
  });

  it("dcb_wu_011_the_session_outside_screen_shows_the_host_outside_roubo_with_no_terminal_and_no_relaunch", async () => {
    openScreenBench("session-outside");
    await screen.findByRole("region", { name: "Delivery" });
    expect(screen.getByTestId("session-outside")).toHaveTextContent("runs outside Roubo");
    expect(screen.queryByRole("button", { name: "Start the host again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open the terminal" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dcb_wu_011_the_relaunch_screen_shows_the_dialog_of_a_live_session_over_the_stopped_host", async () => {
    openScreenBench("relaunch");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("A session of this delivery is still open");
    expect(dialog).toHaveTextContent("It shows no sign of life for 4 minutes.");
    expect(within(dialog).getByRole("button", { name: "Open the terminal" })).toBeInTheDocument();
    // The tab of the stopped host is behind the dialog.
    expect(document.querySelector('[data-region="main-session"]')).toHaveAttribute(
      "data-host",
      "stopped",
    );
  });

  it("dcb_wu_011_the_relaunch_model_screen_shows_the_dialog_of_the_model_over_the_stopped_host", async () => {
    openScreenBench("relaunch-model");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Start the host again");
    expect(within(dialog).getByRole("button", { name: "Start the host" })).toBeInTheDocument();
    expect(document.querySelector('[data-region="main-session"]')).toHaveAttribute(
      "data-host",
      "stopped",
    );
  });
});
