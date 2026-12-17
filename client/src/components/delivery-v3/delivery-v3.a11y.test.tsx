// @vitest-environment jsdom
// DCB-TC-020: axe with the rules of WCAG 2.1 AA on each view and each dialog
// of the v3 Delivery tab, in the dark and the light theme. Each of the 28
// screens of the prototype has a fixture file in
// shared/delivery-v3/fixtures/screens, and the fixture bench draws it as the
// built app does (see ScreenFixtureBench). A dialog renders in a portal, so
// axe reads the whole document.
//
// jsdom has no layout and no paint, so axe cannot decide the contrast of a
// colour here: the built app checks it in a real browser
// (e2e/e2e-flow/delivery-v3-controls.spec.ts and delivery-v3-map.spec.ts).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import {
  parseScreenFixture,
  screenFixtureView,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import * as api from "../../lib/api";
import { expectNoAxeFindings } from "../../test/axe";
import { renderWithProviders } from "../../test/renderWithProviders";
import { THEMES, resetTheme } from "../../test/themes";
import ScreenFixtureBench from "./ScreenFixtureBench";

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
const SCREEN_NAMES = fs
  .readdirSync(SCREENS)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.slice(0, -".json".length))
  .sort();

// The rules of WCAG 2.1 A and AA.
const WCAG_21_AA = {
  runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
};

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

function open(name: string) {
  return renderWithProviders(
    <MemoryRouter initialEntries={[`/projects/demo/benches/fixture?delivery-state=${name}`]}>
      <Routes>
        <Route
          path="/projects/:projectId/benches/:benchId"
          element={<ScreenFixtureBench fallback={<p>bench page</p>} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.fetchScreenFixture).mockImplementation(async (name) => responseOf(name));
});

afterEach(() => {
  cleanup();
  resetTheme();
});

describe("DCB-TC-020: pass axe in each view and dialog in both themes", () => {
  it("test_dcb_tc_020_reads_one_fixture_for_each_of_the_28_screens", () => {
    expect(SCREEN_NAMES).toHaveLength(28);
    expect(SCREEN_NAMES).toContain("map");
  });

  for (const theme of THEMES) {
    for (const name of SCREEN_NAMES) {
      it(`test_dcb_tc_020_the_${name}_screen_has_no_axe_violation_in_the_${theme}_theme`, async () => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        open(name);
        await screen.findByTestId("screen-fixture-bench");
        await waitFor(() => {
          expect(screen.queryByText(`Reading the fixture of ${name}...`)).toBeNull();
        });
        // Each query of the screen settles before axe reads it.
        await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
        expectNoAxeFindings(await axe(document.body, WCAG_21_AA));
      });
    }
  }
});
