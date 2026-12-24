// DCB-TC-020: axe with the rules of WCAG 2.1 AA on each view and each dialog
// of the v3 Delivery tab. Each of its 28 screens has a fixture file in
// shared/delivery-v3/fixtures/screens, and the fixture bench draws it as the
// built app does (see ScreenFixtureBench). A dialog renders in a portal, so
// axe reads the whole document.
//
// jsdom has no layout and no paint, and no stylesheet loads here. So axe
// cannot decide the contrast of a colour, and a pass in the dark theme would
// repeat the pass in the light theme: the built app checks both in a real browser
// (e2e/e2e-flow/delivery-v3-controls.spec.ts and delivery-v3-map.spec.ts).
import fs from "node:fs";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import * as api from "../../lib/api";
import { expectNoAxeFindings } from "../../test/axe";
import { openScreenBench, screenResponse } from "../../test/delivery-v3";
import { SCREENS } from "../../../../shared/test/delivery-v3";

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

const SCREEN_NAMES = fs
  .readdirSync(SCREENS)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.slice(0, -".json".length))
  .sort();

// The rules of WCAG 2.1 A and AA.
const WCAG_21_AA = {
  runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
};

beforeEach(() => {
  vi.mocked(api.fetchScreenFixture).mockImplementation(async (name) => screenResponse(name));
});

afterEach(() => {
  cleanup();
});

describe("DCB-TC-020: pass axe in each view and dialog", () => {
  for (const name of SCREEN_NAMES) {
    it(`test_dcb_tc_020_the_${name}_screen_has_no_axe_violation`, async () => {
      openScreenBench(name);
      await screen.findByTestId("screen-fixture-bench");
      await waitFor(() => {
        expect(screen.queryByText(`Reading the fixture of ${name}...`)).toBeNull();
      });
      // Each query of the screen settles before axe reads it.
      await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
      expectNoAxeFindings(await axe(document.body, WCAG_21_AA));
    });
  }
});
