// @vitest-environment jsdom
// The bench `fixture` of the project `demo` (DCB-WU-028): the path
// /projects/demo/benches/fixture?delivery-state=<screen> shows the Delivery tab
// with the fixture of that screen.
//
// The start-up is a stand-in here: its own suite covers it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseScreenFixture,
  screenFixtureView,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import * as api from "../../lib/api";
import { ApiError } from "../../lib/api";
import { renderWithProviders } from "../../test/renderWithProviders";
import ScreenFixtureBench from "./ScreenFixtureBench";
import {
  openedDialogOf,
  openedUnitOf,
  openedViewOf,
  screenFixtureBench,
} from "./screen-fixture-bench";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchScreenFixture: vi.fn(),
  fetchDeliveryV3Timeline: vi.fn(async () => ({ events: [] })),
  fetchDeliveryV3Digest: vi.fn(async () => ({
    lastViewedSeq: null,
    seq: 0,
    complete: true,
    entries: [],
  })),
  markDeliveryV3DigestSeen: vi.fn(async () => undefined),
  fetchSpecs: vi.fn(async () => ({ specs: [], invalid: [] })),
  fetchAgentPlugins: vi.fn(async () => ({ agents: [] })),
  fetchProjectAgents: vi.fn(async () => ({ agents: [], orphanedOverrides: [] })),
  fetchSettings: vi.fn(async () => ({ jigs: {} })),
  fetchTestbenchPlan: vi.fn(async () => {
    throw new (await import("../../lib/api")).ApiError("Not found", 404);
  }),
}));
vi.mock("../delivery/DeliveryStartup", () => ({
  default: () => <section data-testid="delivery-startup">start-up</section>,
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.resolve(here, "../../../../shared/delivery-v3/fixtures/screens");

function responseOf(name: string): ScreenFixtureResponse {
  const parsed = parseScreenFixture(
    JSON.parse(fs.readFileSync(path.join(SCREENS, `${name}.json`), "utf8")),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    screen: name,
    found: true,
    fixture: parsed.fixture,
    view: screenFixtureView(parsed.fixture),
  };
}

function open(url: string) {
  return renderWithProviders(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route
          path="/projects/:projectId/benches/:benchId"
          element={<ScreenFixtureBench fallback={<p data-testid="bench-page">bench page</p>} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

const PATH = "/projects/demo/benches/fixture";

beforeEach(() => {
  vi.mocked(api.fetchScreenFixture).mockReset();
  vi.mocked(api.fetchScreenFixture).mockImplementation(async (name) =>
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
      ? responseOf(name)
      : { screen: name, found: false },
  );
});

describe("DCB-WU-028 the fixture bench", () => {
  it("dcb_wu_028_shows_the_delivery_tab_with_the_record_of_the_delivery_screen (the demonstration)", async () => {
    open(`${PATH}?delivery-state=delivery`);
    const header = await screen.findByTestId("v3-header");
    expect(screen.getByRole("tab", { name: "Delivery" })).toHaveAttribute("aria-selected", "true");
    expect(within(header).getByTestId("v3-header-phase")).toHaveTextContent("running");
    expect(screen.getByTestId("v3-delivery-tab")).toBeInTheDocument();
    expect(screen.queryByText(/Timeline of/)).toBeNull();
  });

  it("dcb_wu_028_shows_the_set_up_for_the_no_delivery_screen", async () => {
    open(`${PATH}?delivery-state=no-delivery`);
    expect(await screen.findByTestId("delivery-none")).toHaveTextContent(
      "No delivery on this bench",
    );
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();
  });

  it("dcb_wu_028_shows_the_version_message_for_the_version_screen", async () => {
    open(`${PATH}?delivery-state=version`);
    expect(await screen.findByTestId("delivery-version-message")).toHaveTextContent(
      "This record has contract version 4.0.0",
    );
    expect(screen.queryByTestId("v3-delivery-tab")).toBeNull();
  });

  it("dcb_wu_028_opens_the_unit_view_of_one_layer_for_the_unit_screen", async () => {
    open(`${PATH}?delivery-state=unit`);
    expect(await screen.findByRole("heading", { name: "Timeline of WU-005" })).toBeInTheDocument();
    expect(screen.getByTestId("unit-facts")).toBeInTheDocument();
    expect(api.fetchDeliveryV3Timeline).toHaveBeenCalledWith("demo", 0, "WU-005");
  });

  it("dcb_wu_003_opens_the_digest_screen_with_the_header_the_main_session_then_the_digest", async () => {
    const { container } = open(`${PATH}?delivery-state=digest`);
    expect(await screen.findByTestId("v3-digest")).toBeInTheDocument();
    const regions = [...container.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    );
    expect(regions).toEqual(["header", "main-session", "digest"]);
    expect(api.fetchDeliveryV3Digest).toHaveBeenCalledWith("demo", 0);
    expect(await screen.findByTestId("v3-cases-unread")).toBeInTheDocument();
  });

  it("dcb_wu_008_opens_the_set_up_dialog_with_the_kernel_field_for_the_setup_screen", async () => {
    open(`${PATH}?delivery-state=setup`);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("data-region", "dialog");
    expect(within(dialog).getByRole("button", { name: /delivery kernel/i })).toHaveTextContent(
      "Current kernel · /product-dev:deliver-spec",
    );
    // The dialog is the screen: no view of the tab shows behind it.
    expect(screen.queryByTestId("delivery-none")).toBeNull();
    expect(
      [...document.querySelectorAll("[data-region]")].map((element) =>
        element.getAttribute("data-region"),
      ),
    ).toEqual(["dialog"]);
  });

  it("dcb_wu_028_names_a_screen_with_no_fixture_file_in_the_tab", async () => {
    open(`${PATH}?delivery-state=no-such-screen`);
    const panel = await screen.findByRole("tabpanel");
    expect(await within(panel).findByText("No fixture for no-such-screen")).toBeInTheDocument();
  });

  it("dcb_wu_028_shows_the_bench_page_when_the_server_registered_no_fixture_bench", async () => {
    vi.mocked(api.fetchScreenFixture).mockRejectedValue(new ApiError("Not Found", 404));
    open(`${PATH}?delivery-state=delivery`);
    expect(await screen.findByTestId("bench-page")).toBeInTheDocument();
    expect(screen.queryByTestId("screen-fixture-bench")).toBeNull();
  });

  it("dcb_wu_028_shows_the_bench_page_without_delivery_state", () => {
    open(PATH);
    expect(screen.getByTestId("bench-page")).toBeInTheDocument();
    expect(api.fetchScreenFixture).not.toHaveBeenCalled();
  });

  it("dcb_wu_028_names_a_fixture_that_cannot_be_read", async () => {
    vi.mocked(api.fetchScreenFixture).mockRejectedValue(
      new ApiError("The fixture of the screen bad is invalid: (root): x", 500, "INVALID_FIXTURE"),
    );
    open(`${PATH}?delivery-state=bad`);
    expect(await screen.findByRole("alert")).toHaveTextContent("The fixture cannot be read");
  });
});

describe("DCB-WU-028 the bench of a fixture", () => {
  it("dcb_wu_028_is_a_spec_bench_of_the_spec_of_the_record", () => {
    const bench = screenFixtureBench(fixtureOf("delivery"));
    expect(bench).toMatchObject({
      id: 0,
      projectId: "demo",
      variant: "specbench",
      focusedSpecPath: ".specifications/demo-spec",
    });
    expect(screenFixtureBench(fixtureOf("no-delivery")).focusedSpecPath).toBe(
      ".specifications/demo-spec",
    );
  });

  it("dcb_wu_028_opens_a_unit_only_for_the_unit_view", () => {
    expect(openedUnitOf(fixtureOf("unit"))).toBe("WU-005");
    expect(openedUnitOf(fixtureOf("merge-ready"))).toBeNull();
    expect(openedUnitOf(fixtureOf("delivery"))).toBeNull();
    expect(
      openedUnitOf({
        ...fixtureOf("delivery"),
        open: { kind: "dialog", name: "unit", subject: "WU-002" },
      }),
    ).toBeNull();
  });
});

describe("DCB-WU-003 the view that a fixture opens", () => {
  it("dcb_wu_003_opens_the_digest_view_and_the_unit_view", () => {
    expect(openedViewOf(fixtureOf("digest"))).toEqual({ name: "digest" });
    expect(openedViewOf(fixtureOf("unit"))).toEqual({ name: "unit", unit: "WU-005" });
    expect(openedViewOf(fixtureOf("merge-ready"))).toEqual({ name: "merge", unit: "WU-002" });
    expect(openedViewOf(fixtureOf("merge-no-url"))).toEqual({ name: "merge", unit: "WU-002" });
    expect(openedViewOf(fixtureOf("delivery"))).toBeNull();
    expect(openedViewOf(fixtureOf("setup"))).toBeNull();
  });

  it("dcb_wu_008_opens_the_setup_dialog_only_for_the_setup_screen", () => {
    expect(openedDialogOf(fixtureOf("setup"))).toBe("setup");
    expect(openedDialogOf(fixtureOf("no-delivery"))).toBeNull();
    expect(openedDialogOf(fixtureOf("digest"))).toBeNull();
  });
});

// DCB-WU-011: the screens of the host session. The stopped host and the host
// outside Roubo show the tab with its regions; each relaunch dialog is the
// screen, with no region of the tab behind it.
describe("DCB-WU-011 the screens of the host session", () => {
  // The regions of the delivery home, in the order of the page.
  const HOME_REGIONS = ["header", "main-session", "needs-you", "stack-board", "rail"];

  function regions(): string[] {
    return [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    );
  }

  it("dcb_wu_011_the_host_stopped_screen_shows_the_stopped_host_in_the_line_and_the_strip", async () => {
    open(`${PATH}?delivery-state=host-stopped`);
    await screen.findByTestId("v3-delivery-tab");
    expect(regions()).toEqual(["header", "main-session", "needs-you", "stack-board", "rail"]);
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
    open(`${PATH}?delivery-state=session-outside`);
    await screen.findByTestId("v3-delivery-tab");
    expect(regions()).toEqual(["header", "main-session", "needs-you", "stack-board", "rail"]);
    expect(screen.getByTestId("session-outside")).toHaveTextContent("runs outside Roubo");
    expect(screen.queryByRole("button", { name: "Start the host again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open the terminal" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dcb_wu_011_the_relaunch_screen_shows_the_dialog_of_a_live_session_over_the_stopped_host", async () => {
    open(`${PATH}?delivery-state=relaunch`);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("A session of this delivery is still open");
    expect(dialog).toHaveTextContent("It shows no sign of life for 4 minutes.");
    expect(within(dialog).getByRole("button", { name: "Open the terminal" })).toBeInTheDocument();
    // The board of the stopped host is behind the dialog.
    expect(regions()).toEqual([...HOME_REGIONS, "dialog"]);
    expect(document.querySelector('[data-region="main-session"]')).toHaveAttribute(
      "data-host",
      "stopped",
    );
  });

  it("dcb_wu_011_the_relaunch_model_screen_shows_the_dialog_of_the_model_over_the_stopped_host", async () => {
    open(`${PATH}?delivery-state=relaunch-model`);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Start the host again");
    expect(within(dialog).getByRole("button", { name: "Start the host" })).toBeInTheDocument();
    expect(regions()).toEqual([...HOME_REGIONS, "dialog"]);
    expect(document.querySelector('[data-region="main-session"]')).toHaveAttribute(
      "data-host",
      "stopped",
    );
  });

  it("dcb_wu_011_opens_each_relaunch_dialog_only_for_its_screen", () => {
    expect(openedDialogOf(fixtureOf("relaunch"))).toBe("relaunch");
    expect(openedDialogOf(fixtureOf("relaunch-model"))).toBe("relaunch-model");
    expect(openedDialogOf(fixtureOf("host-stopped"))).toBeNull();
    expect(openedDialogOf(fixtureOf("session-outside"))).toBeNull();
  });
});

function fixtureOf(name: string) {
  const response = responseOf(name);
  if (!response.found) throw new Error(`no fixture for ${name}`);
  return response.fixture;
}
