/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator reads where the delivery
// stands from the map and progress" (SB-TC-026, SB-FR-010, SB-FR-011,
// SB-US-003). It asserts the authoritative e2e_flow case SB-TC-026 step for
// step, so a divergence is integration drift and not a re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab with the real BenchCard), the bench page (BenchDetail with the real
// Delivery tab, its health rail, progress stats, map, list and unit drill-in),
// the real React Query hooks, the real `lib/api` request layer and the real
// notification stream hook.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher, which mints the token and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot, the progress and the timeline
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
// it writes the record into the bench workspace and posts the events that take
// units A and B to done and pass the gate after B, with the token.
//
// Failure-output contract: each SB-TC-026 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  WorkspaceTooling,
  declareServerJourney,
  journeyRecord,
  setUpSpecBench,
  verifyFiles,
} from "../../test/spec-bench-server";
import { computePlanHash } from "../../../../server/lib/testbench-store.js";
import {
  fixturePlan,
  journeySteps,
  openBenchFromCard,
  ownersOf,
  renderBenchesPage,
} from "../../test/spec-bench-journey";
import { deliveryEventNow } from "../../../../shared/test/delivery";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryEvent } from "@roubo/shared/delivery-observation-contract";
import type { CaseResult } from "@roubo/shared/testbench-contracts";
import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// The blocked-by slices come first, by title and FR id. A slice that a step
// also crosses but that sits outside the blocked-by set is labelled apart.
const OWNERS = {
  reducer: "reducer and selectors (SB-FR-008, SB-FR-010, SB-FR-011)",
  routes: "snapshot and events routes (SB-FR-008, SB-FR-013)",
  map: "delivery map graph and list views (SB-FR-010)",
  progress: "progress (SB-FR-011)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  launch: "delivery session launch, delivery token and event ingest (SB-FR-002)",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
  drillIn: "unit drill-in with its timeline, terminal, diff and verify (SB-FR-013)",
  health: "delivery health chip and staleness (SB-FR-019)",
} as const;

// ── Fixture spec, record and events (SB-TC-026 preconditions) ──

const UNIT_IDS = ["A", "B", "C", "D"];
const GATE_AFTER_B = "gate-after-b";
const GATE_AFTER_C = "gate-after-c";
const CASES_AFTER_B = ["FX-TC-001", "FX-TC-002"];
const GATES = {
  [GATE_AFTER_B]: { cases: CASES_AFTER_B },
  [GATE_AFTER_C]: { cases: ["FX-TC-003"] },
};

const plan = fixturePlan({
  "FX-TC-001": "FX-FR-001",
  "FX-TC-002": "FX-FR-001",
  "FX-TC-003": "FX-FR-002",
});

// What the tooling posts by the time the operator opens the bench: A and B run
// and finish, the gate after B passes, and C starts.
function deliveryEvents(seq: number): DeliveryEvent[] {
  return [
    deliveryEventNow(seq, "unit.changed", { status: "running" }, "A"),
    deliveryEventNow(seq + 1, "unit.changed", { status: "done" }, "A"),
    deliveryEventNow(seq + 2, "unit.changed", { status: "running" }, "B"),
    deliveryEventNow(seq + 3, "unit.changed", { status: "done" }, "B"),
    deliveryEventNow(seq + 4, "gate.changed", { gate_id: GATE_AFTER_B, status: "passed" }),
    deliveryEventNow(seq + 5, "unit.changed", { status: "running" }, "C"),
  ];
}

// What a unit node of the graph reads, to compare with its list row.
interface UnitReading {
  name: string;
  status: string;
}

function graphReadings(): Map<string, UnitReading> {
  const readings = new Map<string, UnitReading>();
  for (const id of UNIT_IDS) {
    const node = screen.getByTestId(`unit-node-${id}`);
    readings.set(id, {
      name: node.getAttribute("aria-label") ?? "",
      status: node.dataset.status ?? "",
    });
  }
  return readings;
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({});
const step = journeySteps("SB-TC-026", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench progress journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-026: Operator reads where the delivery stands from the map and progress", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const planHash = computePlanHash(plan);
    const passed: CaseResult = { observationMarks: {}, derivedStatus: "passed", notes: [] };
    const record = journeyRecord({ planHash, gates: GATES });
    const bench = await setUpSpecBench(journey, tooling, record, {
      files: verifyFiles(
        plan,
        planHash,
        Object.fromEntries(CASES_AFTER_B.map((id) => [id, passed])),
      ),
    });
    const events = deliveryEvents(record.last_event_seq + 1);
    renderBenchesPage();

    // Step 1 is a setup step: the delivery has moved on before the bench opens.
    await step(
      "1. Open the bench after two units are done and one gate has passed",
      "the event endpoint accepts the tooling's events, and the bench opens on its Delivery tab with A and B done",
      owners(["routes", "reducer"], ["launch", "deliveryTab"]),
      async () => {
        await tooling.post(events);
        await openBenchFromCard(user, bench.id);
        await waitFor(
          () => {
            expect(screen.getByTestId("unit-node-A")).toHaveAttribute("data-status", "done");
            expect(screen.getByTestId("unit-node-B")).toHaveAttribute("data-status", "done");
            expect(screen.getByTestId(`gate-marker-${GATE_AFTER_B}`)).toBeInTheDocument();
          },
          { timeout: 3000 },
        );
      },
    );

    await step(
      "2. Read the header",
      "the health chip shows the delivery state, and the progress stat shows cases met and requirements covered",
      owners(["reducer", "progress"], ["health"]),
      () => {
        const rail = screen.getByRole("group", { name: "Delivery health" });
        const chip = within(rail).getByTestId("delivery-health-chip");
        expect(chip).toHaveAttribute("data-health", "fresh");
        expect(chip).toHaveTextContent("fresh");
        // Two of the three gating cases are met; FX-FR-001 is covered by both
        // cases of the gate after B, and FX-FR-002 waits on the gate after C.
        expect(screen.getByTestId("delivery-header-cases")).toHaveTextContent("2 of 3 cases met");
        expect(screen.getByTestId("delivery-header-requirements")).toHaveTextContent(
          "1 of 2 requirements covered",
        );
      },
    );

    await step(
      "3. Hover the gate after B",
      `the gate after B shows passed and the count of cases it gated (${CASES_AFTER_B.length})`,
      owners(["map", "reducer"]),
      async () => {
        const marker = screen.getByTestId(`gate-marker-${GATE_AFTER_B}`);
        await user.hover(marker);
        const shown = within(screen.getByTestId("delivery-graph")).queryByRole("tooltip");
        if (!shown) {
          throw new Error(
            `hovering the gate after B shows nothing more; the marker reads "${marker.textContent ?? ""}"`,
          );
        }
        expect(shown).toHaveTextContent(/\bpassed\b/);
        expect(shown).toHaveTextContent(new RegExp(`\\b${CASES_AFTER_B.length} cases\\b`));
        expect(marker).toHaveTextContent("passed");
        await user.unhover(marker);
      },
    );

    const graph = await step(
      "4. Click unit C",
      "the drill-in of unit C opens on C's timeline, which holds C's events",
      owners(["routes", "map"], ["drillIn"]),
      async () => {
        const readings = graphReadings();
        await user.click(screen.getByTestId("unit-node-C"));
        const drillIn = await screen.findByRole("region", { name: "Unit C" });
        const panels = within(drillIn).getByTestId("unit-drill-in");
        const timeline = within(panels).getByRole("region", { name: "Timeline of unit C" });
        expect(within(panels).getAllByRole("region")[0]).toBe(timeline);
        const ofC = events.filter((item) => item.unit_id === "C").map((item) => item.seq);
        const newest = `timeline-event-${ofC.at(-1) ?? -1}`;
        await waitFor(() => expect(within(timeline).getByTestId(newest)).toBeInTheDocument());
        const rows = within(timeline).getAllByTestId(/^timeline-event-/);
        const seqs = rows.map((row) => Number(row.dataset.seq));
        expect(seqs.sort((a, b) => a - b)).toEqual(ofC);
        return readings;
      },
    );

    await step(
      "5. Return to the map and switch to list view",
      "the list shows one row per unit with the same status, stack and layer as the graph, and B's row names the gate after B as passed",
      owners(["map"]),
      async () => {
        const drillIn = screen.getByRole("region", { name: "Unit C" });
        await user.click(within(drillIn).getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("region", { name: "Unit C" })).not.toBeInTheDocument();
        const views = screen.getByRole("group", { name: "Map view" });
        await user.click(within(views).getByRole("button", { name: "List" }));
        const list = await screen.findByTestId("delivery-list");
        expect(screen.queryByTestId("delivery-graph")).not.toBeInTheDocument();
        const row = (id: string) => within(list).getByTestId(`unit-row-${id}`);
        const rows = within(list).getAllByTestId(/^unit-row-/);
        const rowIds = rows.map((item) => item.dataset.testid?.slice("unit-row-".length));
        expect(rowIds.sort()).toEqual(UNIT_IDS);
        for (const id of UNIT_IDS) {
          const reading = graph.get(id);
          expect(row(id)).toHaveAttribute("data-status", reading?.status);
          expect(row(id).getAttribute("aria-label") ?? "").toContain(reading?.name ?? "");
        }
        expect(row("A")).toHaveAttribute("data-status", "done");
        expect(row("B")).toHaveAttribute("data-status", "done");
        expect(row("B")).toHaveTextContent(`${GATE_AFTER_B} · passed`);
        expect(row("C")).toHaveTextContent(`${GATE_AFTER_C} · pending`);
      },
    );
  });
});
