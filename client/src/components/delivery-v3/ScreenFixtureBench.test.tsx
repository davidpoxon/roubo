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
    ["delivery", "digest", "no-delivery", "setup", "unit", "version"].includes(name)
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
    expect(await screen.findByText(/Timeline of/)).toHaveTextContent("Timeline of WU-002");
    expect(screen.getByTestId("unit-facts")).toBeInTheDocument();
    expect(api.fetchDeliveryV3Timeline).toHaveBeenCalledWith("demo", 0, "WU-002");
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
    open(`${PATH}?delivery-state=approval`);
    const panel = await screen.findByRole("tabpanel");
    expect(await within(panel).findByText("No fixture for approval")).toBeInTheDocument();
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
    expect(openedUnitOf(fixtureOf("unit"))).toBe("WU-002");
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
    expect(openedViewOf(fixtureOf("unit"))).toEqual({ name: "unit", unit: "WU-002" });
    expect(openedViewOf(fixtureOf("delivery"))).toBeNull();
    expect(openedViewOf(fixtureOf("setup"))).toBeNull();
  });

  it("dcb_wu_008_opens_the_setup_dialog_only_for_the_setup_screen", () => {
    expect(openedDialogOf(fixtureOf("setup"))).toBe("setup");
    expect(openedDialogOf(fixtureOf("no-delivery"))).toBeNull();
    expect(openedDialogOf(fixtureOf("digest"))).toBeNull();
  });
});

function fixtureOf(name: string) {
  const response = responseOf(name);
  if (!response.found) throw new Error(`no fixture for ${name}`);
  return response.fixture;
}
