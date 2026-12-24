/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator checks health and cost
// and reads the drift ledger" (SB-TC-056, SB-FR-018, SB-FR-019, SB-FR-020,
// SB-US-007). It asserts the authoritative e2e_flow case SB-TC-056 step for
// step, so a divergence is integration drift and not a re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab with the real BenchCard), the bench page (BenchDetail with the real
// Delivery tab, its health rail, its map, and its view of cost, health and
// controls with the burn meter, the jam list, the drift ledger and the
// controls), the real React Query hooks, the real `lib/api` request layer and
// the real notification stream hook.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher, which mints the token and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot
//     from the workspace of the bench and the real event log;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, and broadcasts each change through the real
//     server/services/sse.ts.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The Spec Bench is set up from `fixture-spec` in launch mode before the
// journey starts, through the same create route the setup journey crosses, and
// the fake delivery tooling holds the launch descriptor it was handed. Started,
// it writes the record into the bench workspace, and the operator opens the
// bench on it. In the journey, the tooling posts cost rows, a jam event and a
// drift event with the token while the bench is open, and the delivery frame
// on the notification stream moves the Delivery tab.
//
// Failure-output contract: each SB-TC-056 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import {
  WorkspaceTooling,
  declareServerJourney,
  journeyRecord,
  setUpSpecBench,
} from "../../test/spec-bench-server";
import "../../test/server-terminal-stub";
import {
  journeySteps,
  openBenchFromCard,
  ownersOf,
  renderBenchesPage,
} from "../../test/spec-bench-journey";
import { deliveryEventNow } from "../../../../shared/test/delivery";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryEvent, DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// The blocked-by slices come first, by title and FR id. A slice that a step
// also crosses but that sits outside the blocked-by set is labelled apart.
const OWNERS = {
  costHealth:
    "Burn meter, jam flags, drift ledger and the stale indicator (SB-FR-018, SB-FR-019, SB-FR-020)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  ingest: "Delivery session launch, delivery token and event ingest (SB-FR-002)",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
  reducer: "reducer and selectors (SB-FR-008, SB-FR-010, SB-FR-011)",
} as const;

// ── Fixture record and events (SB-TC-056 preconditions) ──

const JAMMED_UNIT = "B";
const SPEC_LAYER_PR = "https://github.com/demo/demo/pull/42";
const OLDER_PR = "https://github.com/demo/demo/pull/7";

// What the cost rows of the journey bring the burn to: B's run cost, and the
// coder's spend, which takes the delivery from 0.42 to 1.22 of a 5.00 budget.
const B_COST_USD = 0.8;
const CODER_SPEND_USD = 0.92;
const MAIN_SPEND_USD = 0.3;
const SPENT_USD = 1.22;

// The drift edit the tooling detects during the journey.
const DRIFT_FILE = "test-cases.json";
const DRIFT_SUMMARY = "Added a case for the retry path";
const DRIFT_IDS = ["FX-TC-004"];

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as the session writes it while B runs: A is
// done at its cost, the delivery has spent 0.42 by role, and the drift ledger
// holds one earlier spec edit.
function initialRecord(): DeliveryRecord {
  const record = journeyRecord({ units: { A: "done", [JAMMED_UNIT]: "running" } });
  return {
    ...record,
    budget: {
      ...record.budget,
      spent_usd: 0.42,
      by_role: { main: MAIN_SPEND_USD, "unit-coder": 0.12 },
    },
    drift: [
      {
        kind: "spec",
        detail: "Clarified a requirement",
        detected_at: record.updated_at,
        file: "prd.md",
        summary: "Clarified a requirement",
        ids: [],
        pr_url: OLDER_PR,
      },
    ],
  };
}

// Step 1 of the case: cost rows (B's cost and the coder's spend), a jam event
// for B and a drift event with its spec-layer pull request.
function journeyEvents(seq: number): DeliveryEvent[] {
  return [
    deliveryEventNow(seq, "unit.changed", { cost_usd: B_COST_USD }, JAMMED_UNIT),
    deliveryEventNow(seq + 1, "budget.changed", {
      spent_usd: SPENT_USD,
      by_role: { "unit-coder": CODER_SPEND_USD },
    }),
    deliveryEventNow(seq + 2, "unit.changed", { status: "jammed" }, JAMMED_UNIT),
    deliveryEventNow(seq + 3, "drift.detected", {
      kind: "spec",
      file: DRIFT_FILE,
      summary: DRIFT_SUMMARY,
      ids: DRIFT_IDS,
      pr_url: SPEC_LAYER_PR,
    }),
  ];
}

function costHealthControlsView(): HTMLElement {
  return screen.getByRole("region", { name: "Cost, health and controls" });
}

function newDriftRow(): HTMLElement {
  return within(costHealthControlsView()).getByTestId("delivery-drift-row-1");
}

function col(row: HTMLElement, name: string): string {
  return row.querySelector(`[data-col="${name}"]`)?.textContent ?? "";
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney();
const step = journeySteps("SB-TC-056", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench health and cost journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-056: Operator checks health and cost and reads the drift ledger", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const record = initialRecord();
    const bench = await setUpSpecBench(journey, tooling, record);
    renderBenchesPage();
    await openBenchFromCard(user, bench.id);
    await waitFor(
      () => {
        expect(screen.getByTestId("delivery-health-chip")).toHaveAttribute("data-health", "fresh");
        expect(screen.getByTestId("delivery-stat-spent")).toHaveTextContent("0.42");
        expect(screen.getAllByTestId(/^delivery-drift-row-/)).toHaveLength(1);
      },
      { timeout: 3000 },
    );

    // Step 1 is a setup step: the tooling posts while the bench is open.
    await step(
      "1. Post cost rows, a jam event and a drift event",
      "the event endpoint accepts the tooling's cost rows, jam event and drift event with the token",
      owners(["costHealth"], ["ingest"]),
      async () => {
        expect(await tooling.post(journeyEvents(record.last_event_seq + 1))).toBe(202);
      },
    );

    await step(
      "2. Read the header",
      `the health chip shows the jam: blocked, with ${JAMMED_UNIT} jammed`,
      owners(["costHealth"], ["deliveryTab", "reducer"]),
      async () => {
        const rail = screen.getByRole("group", { name: "Delivery health" });
        await waitFor(
          () =>
            expect(within(rail).getByTestId("delivery-health-chip")).toHaveAttribute(
              "data-health",
              "blocked",
            ),
          { timeout: 3000 },
        );
        const chip = within(rail).getByTestId("delivery-health-chip");
        expect(chip).toHaveTextContent(`blocked · ${JAMMED_UNIT} jammed`);
      },
    );

    await step(
      "3. Open the cost, health and controls view",
      `the burn meter shows ${SPENT_USD.toFixed(2)} spent with B's ${B_COST_USD.toFixed(2)} and the coder's ${CODER_SPEND_USD.toFixed(2)}, the jam is listed with unit ${JAMMED_UNIT}, and the drift ledger shows the new ${DRIFT_FILE} row with its pull request`,
      owners(["costHealth"], ["deliveryTab", "reducer"]),
      async () => {
        await user.click(screen.getByRole("button", { name: "Cost, health and controls" }));
        const view = costHealthControlsView();
        expect(view).toHaveFocus();

        // The burn meter shows the new spend.
        const burn = within(view).getByTestId("delivery-burn");
        expect(within(burn).getByTestId("delivery-stat-spent")).toHaveTextContent(
          SPENT_USD.toFixed(2),
        );
        expect(within(burn).getByTestId("delivery-stat-spent")).toHaveTextContent(
          "of 5.00 soft budget",
        );
        expect(within(burn).getByTestId(`delivery-burn-unit-${JAMMED_UNIT}`)).toHaveTextContent(
          B_COST_USD.toFixed(2),
        );
        expect(within(burn).getByTestId("delivery-burn-role-unit-coder")).toHaveTextContent(
          CODER_SPEND_USD.toFixed(2),
        );
        expect(within(burn).getByTestId("delivery-burn-role-main")).toHaveTextContent(
          MAIN_SPEND_USD.toFixed(2),
        );

        // The jam is listed with its unit.
        const jams = within(view).getByRole("region", { name: "Jams" });
        const rows = within(jams).getAllByTestId(/^delivery-jam-row-/);
        expect(rows.map((row) => row.dataset.unit)).toEqual([JAMMED_UNIT]);
        expect(col(rows[0], "unit")).toBe(JAMMED_UNIT);
        expect(col(rows[0], "title")).toBe("Second");
        expect(col(rows[0], "status")).toBe("jammed");

        // The drift ledger shows the new row with its pull request.
        const ledger = within(view).getByRole("region", { name: "Drift ledger" });
        expect(within(ledger).getAllByTestId(/^delivery-drift-row-/)).toHaveLength(2);
        const row = newDriftRow();
        expect([col(row, "file"), col(row, "summary"), col(row, "ids")]).toEqual([
          DRIFT_FILE,
          DRIFT_SUMMARY,
          DRIFT_IDS.join(""),
        ]);
        expect(within(row).getByRole("link", { name: "Spec-layer pull request" })).toHaveAttribute(
          "href",
          SPEC_LAYER_PR,
        );
      },
    );

    await step(
      "4. Click the drift row's pull request",
      `it opens the spec-layer pull request ${SPEC_LAYER_PR} in a new window`,
      owners(["costHealth"]),
      async () => {
        const link = within(newDriftRow()).getByRole("link", { name: "Spec-layer pull request" });
        const opened: string[] = [];
        // The click's default action is the navigation; jsdom implements
        // none, so the listener records where the click goes and stops it.
        const onClick = (clicked: MouseEvent) => {
          const anchor = (clicked.target as Element | null)?.closest("a");
          if (anchor !== null && anchor !== undefined && !clicked.defaultPrevented) {
            opened.push(anchor.href);
            clicked.preventDefault();
          }
        };
        document.addEventListener("click", onClick);
        try {
          await user.click(link);
        } finally {
          document.removeEventListener("click", onClick);
        }
        expect(opened).toEqual([SPEC_LAYER_PR]);
        expect(link).toHaveAttribute("target", "_blank");
        expect(link.getAttribute("rel") ?? "").toContain("noopener");
      },
    );
  });
});
