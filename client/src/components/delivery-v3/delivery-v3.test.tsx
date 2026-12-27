// DCB-TC-020: axe with the rules of WCAG 2.1 AA on each view and each dialog
// of the v3 Delivery tab. Each of its screens has a fixture file in
// shared/delivery-v3/fixtures/screens, and the fixture bench draws it as the
// built app does (see ScreenFixtureBench). A dialog renders in a portal, so
// axe reads the whole document.
//
// jsdom has no layout and no paint, and no stylesheet loads here. So axe
// cannot decide the contrast of a colour, and a pass in the dark theme would
// repeat the pass in the light theme: the built app checks both in a real browser
// (e2e/e2e-flow/delivery-v3-controls.spec.ts and delivery-v3-map.spec.ts).
import fs from "node:fs";
import path from "node:path";
import type { DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { parseScreenFixture } from "@roubo/shared/delivery-v3/screen-fixture";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { makeQueryClient, renderWithProviders } from "../../test/renderWithProviders";
import { openScreenBench, screenResponse, v3Tab, v3View } from "../../test/delivery-v3";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { SCREENS } from "../../../../shared/test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { makeSettings } from "../../test/settings";
import {
  noDeliveryCrossCheck,
  noDeliveryDigest,
  noDeliveryTime,
} from "../../test/delivery-fixtures";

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
  // The reads of the old tab, which the `old-record` screen draws.
  const oldRecord = parseScreenFixture(
    JSON.parse(fs.readFileSync(path.join(SCREENS, "old-record.json"), "utf8")),
  );
  if (!oldRecord.ok) throw new Error(oldRecord.error);
  server.answer(
    "GET /projects/:projectId/benches/:benchId/delivery",
    foldDelivery({ record: oldRecord.fixture.record as DeliveryRecord, events: [] }),
  );
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/time", noDeliveryTime());
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/digest", noDeliveryDigest());
  server.answer("POST /projects/:projectId/benches/:benchId/delivery/digest/seen");
  server.answer(
    "GET /projects/:projectId/benches/:benchId/delivery/crosscheck",
    noDeliveryCrossCheck(),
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
      const queryClient = makeQueryClient();
      openScreenBench(name, queryClient);
      await screen.findByTestId("screen-fixture-bench");
      await waitFor(() => {
        expect(screen.queryByText(`Reading the fixture of ${name}...`)).toBeNull();
      });
      // Each query of the screen settles before axe reads it. A read that
      // lands while axe runs mounts its controls outside act(). The record of
      // the old kernel draws its data a tick after its fetch ends, so the text
      // of its wait must be gone too.
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
        expect(screen.queryByText("Reading the delivery record...")).toBeNull();
      });
      await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
      expectNoAxeFindings(await axe(document.body, WCAG_21_AA));
    });
  }
});

describe("DCB-TC-166: a delivery of contract 3.0.0", () => {
  it("test_dcb_tc_166_has_no_link_adjustments_and_shows_the_tab_and_the_directive", async () => {
    const base = deliveryV3Record();
    expect(base.contract).toBe("3.0.0");
    const record = {
      ...base,
      directives: [
        {
          id: "dir-1",
          source: "session" as const,
          seq: 1,
          text: "Lay out the stacks in one row.",
          units: ["WU-003"],
          at: base.updated_at,
          withdrawn_at: null,
        },
      ],
    };
    renderWithProviders(v3Tab(v3View(record)));
    const views = within(screen.getByRole("navigation", { name: "Views of the delivery" }));
    expect(views.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Dependencies",
      "Cases, time and digest",
      "Steer and control",
    ]);
    for (const region of ["header", "main-session", "needs-you", "stack-board", "rail"]) {
      expect(document.querySelector(`[data-region="${region}"]`), region).not.toBeNull();
    }

    await userEvent.click(views.getByRole("button", { name: "Steer and control" }));
    const directives = screen.getByRole("list", { name: "Steering notes and their directives" });
    expect(directives).toHaveTextContent("Lay out the stacks in one row.");
    expect(directives).toHaveTextContent("WU-003");
    expect(screen.queryByRole("button", { name: /Withdraw/ })).toBeNull();
    expect(screen.queryByRole("list", { name: /Withdrawn/ })).toBeNull();
  });
});
