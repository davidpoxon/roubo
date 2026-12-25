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
import { expectNoAxeFindings } from "../../test/axe";
import { openScreenBench, screenResponse } from "../../test/delivery-v3";
import { SCREENS } from "../../../../shared/test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { makeSettings } from "../../test/settings";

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
  server.answer("GET /projects/demo/benches/fixture/delivery/screens/:screen", ({ params }) =>
    screenResponse(params.screen),
  );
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
