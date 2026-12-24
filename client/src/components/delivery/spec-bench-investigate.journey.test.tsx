/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator investigates a failed
// unit from timeline to diff" (SB-TC-034, SB-FR-013, SB-US-004). It asserts the
// authoritative e2e_flow case SB-TC-034 step for step, so a divergence is
// integration drift and not a re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab with the real BenchCard), the bench page (BenchDetail with the real
// Delivery tab, its map and the unit drill-in with its timeline, Diff and Verify
// panels), the real React Query hooks, the real `lib/api` request layer and the
// real notification stream hook.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher, which mints the token and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot, the timeline and the diff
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
// A to done, commit B's layer, fail the gate after B and end B in a failed
// review, with the token.
//
// Failure-output contract: each SB-TC-034 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  WorkspaceTooling,
  declareServerJourney,
  journeyRecord,
  initUnitRepository,
  setUpSpecBench,
  verifyFiles,
  type UnitId,
} from "../../test/spec-bench-server";
import { computePlanHash } from "../../../../server/lib/testbench-store.js";
import {
  fixturePlan,
  journeySteps,
  openBenchFromCard,
  ownersOf,
  renderBenchesPage,
} from "../../test/spec-bench-journey";
import { deliveryEvent } from "../../../../shared/test/delivery";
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
  drillIn:
    "Unit drill-in with timeline, terminal beside it, and diff and verify beneath (SB-FR-013)",
  routes: "Delivery snapshot and events routes (SB-FR-008, SB-FR-013)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  launch: "delivery session launch, delivery token and event ingest (SB-FR-002)",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
  map: "delivery map graph and list views (SB-FR-010)",
  reducer: "reducer and selectors (SB-FR-008, SB-FR-010, SB-FR-011)",
} as const;

// ── Fixture spec, layers, record and events (SB-TC-034 preconditions) ──

const GATE_AFTER_B = "gate-after-b";
const CASES_AFTER_B = ["FX-TC-001", "FX-TC-002"];
const GATES = {
  [GATE_AFTER_B]: { cases: CASES_AFTER_B },
  "gate-after-c": { cases: ["FX-TC-003"] },
};
const FAILED_CASE = "FX-TC-001";
const PASSED_CASE = "FX-TC-002";

// What `build.txt` holds on each layer, so the diff of B's layer names both.
const BUILD = { main: "trunk", A: "base layer", B: "second layer", C: "third layer", D: "own" };
const B_LAYER_CHANGE = [
  "--- a/build.txt",
  "+++ b/build.txt",
  "@@ -1 +1 @@",
  "-base layer",
  "+second layer",
  "",
].join("\n");

// What B's failed review reports, in its event and in the results of the gate.
const FAILURE_SUMMARY = "Review failed: FX-TC-001 expected 2, got 3";
const FAILED_EVIDENCE = "vitest report: FX-TC-001 expected 2, got 3 (src/second.test.ts:12)";
const FAILED_NOTE = "The second layer changes the value the case reads.";

const plan = fixturePlan({
  "FX-TC-001": "FX-FR-001",
  "FX-TC-002": "FX-FR-001",
  "FX-TC-003": "FX-FR-002",
});

// The results of the gate after B, as the verify run writes them: one case
// failed, with its evidence and a note, and one passed.
function gateAfterBResults(): Record<string, CaseResult> {
  const author = { name: "verifier", email: "verifier@example.test" };
  const timestamp = new Date().toISOString();
  return {
    [FAILED_CASE]: {
      observationMarks: {},
      derivedStatus: "failed",
      verification: {
        tier: "b",
        confidence: "high",
        evidence: [FAILED_EVIDENCE],
        author,
        timestamp,
      },
      notes: [{ id: "note-1", text: FAILED_NOTE, author, timestamp, statusAtWrite: "failed" }],
    },
    [PASSED_CASE]: { observationMarks: {}, derivedStatus: "passed", notes: [] },
  };
}

// The events that take A to done, commit B's layer, fail the gate after B and
// end B in a failed review, from `seq` on. Each event has a time of its own.
function deliveryEvents(seq: number): DeliveryEvent[] {
  const at = (index: number) => ({ ts: `2026-10-16T09:40:0${index}Z` });
  const changed = (index: number, unit: UnitId, payload: Record<string, unknown>) =>
    deliveryEvent(seq + index, "unit.changed", payload, unit, at(index));
  const gate = { gate_id: GATE_AFTER_B, status: "failed" };
  return [
    changed(0, "A", { status: "running" }),
    changed(1, "A", { status: "done", head: heads.A }),
    changed(2, "B", { status: "running" }),
    changed(3, "B", { head: heads.B, summary: "Committed the second layer" }),
    deliveryEvent(seq + 4, "gate.changed", gate, undefined, at(4)),
    changed(5, "B", { status: "failed", summary: FAILURE_SUMMARY }),
  ];
}

function drillInOfB(): HTMLElement {
  return within(screen.getByRole("region", { name: "Unit B" })).getByTestId("unit-drill-in");
}

let heads: Record<UnitId, string>;

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  checkout: (checkout) => {
    heads = initUnitRepository(checkout, { build: BUILD });
  },
});
const step = journeySteps("SB-TC-034", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench investigate journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-034: Operator investigates a failed unit from timeline to diff", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const planHash = computePlanHash(plan);
    const record = journeyRecord({ planHash, gates: GATES });
    const results = gateAfterBResults();
    const bench = await setUpSpecBench(journey, tooling, record, {
      files: verifyFiles(plan, planHash, results),
    });
    const events = deliveryEvents(record.last_event_seq + 1);
    const failure = events[events.length - 1];
    renderBenchesPage();

    // Step 1 is a setup step: B's events, ending in a failed review.
    await step(
      "1. Post events for B that end in a failed review",
      "the event endpoint accepts the tooling's events, and the bench opens on its Delivery tab with B failed on the map",
      owners(["routes"], ["launch", "deliveryTab", "map", "reducer"]),
      async () => {
        await tooling.post(events);
        await openBenchFromCard(user, bench.id);
        await waitFor(
          () => {
            expect(screen.getByTestId("unit-node-A")).toHaveAttribute("data-status", "done");
            expect(screen.getByTestId("unit-node-B")).toHaveAttribute("data-status", "failed");
          },
          { timeout: 3000 },
        );
      },
    );

    await step(
      "2. Click B on the map",
      `B's drill-in opens on its timeline, which holds B's events and ends with the failure event (seq ${failure.seq}, "${FAILURE_SUMMARY}")`,
      owners(["drillIn", "routes"], ["map"]),
      async () => {
        await user.click(screen.getByTestId("unit-node-B"));
        const panels = drillInOfB();
        const timeline = within(panels).getByRole("region", { name: "Timeline of unit B" });
        expect(within(panels).getAllByRole("region")[0]).toBe(timeline);
        const newestId = `timeline-event-${failure.seq}`;
        await waitFor(() => expect(within(timeline).getByTestId(newestId)).toBeInTheDocument());
        const ofB = events.filter((item) => item.unit_id === "B").map((item) => item.seq);
        const rows = within(timeline).getAllByTestId(/^timeline-event-/);
        const seqs = rows.map((row) => Number(row.dataset.seq));
        expect([...seqs].sort((a, b) => a - b)).toEqual(ofB);
        // Newest first: the row at the top is the last event of B's timeline.
        expect(rows[0]).toHaveAttribute("data-seq", String(failure.seq));
        expect(Math.max(...seqs)).toBe(failure.seq);
        expect(rows[0]).toHaveTextContent(FAILURE_SUMMARY);
      },
    );

    await step(
      "3. Read the failure event",
      `the failure event's row names its kind, its time and the failure ("${FAILURE_SUMMARY}"), and the drill-in holds no terminal`,
      owners(["drillIn", "routes"]),
      async () => {
        const panels = drillInOfB();
        const timeline = within(panels).getByRole("region", { name: "Timeline of unit B" });
        const row = within(timeline).getByTestId(`timeline-event-${failure.seq}`);
        expect(row).toHaveTextContent(failure.type);
        expect(within(row).getByText(FAILURE_SUMMARY)).toBeInTheDocument();
        expect(row.querySelector("time")).toHaveAttribute("dateTime", failure.ts);
        // The delivery runs in the bench's Terminal tab, not the drill-in (#1659).
        expect(within(panels).queryByRole("region", { name: /Terminal/ })).toBeNull();
      },
    );

    await step(
      "4. Open the Diff panel",
      `the Diff panel shows the diff of B's layer, from A's head ${heads.A.slice(0, 8)} to B's head ${heads.B.slice(0, 8)}`,
      owners(["drillIn", "routes"], ["reducer"]),
      async () => {
        const panels = drillInOfB();
        const diff = within(panels).getByRole("region", { name: "Diff of unit B" });
        await user.click(diff);
        expect(diff).toHaveFocus();
        const text = await within(diff).findByTestId("unit-diff-text");
        expect(text.textContent?.match(/^diff --git /gm)).toHaveLength(1);
        expect(text.textContent).toContain(B_LAYER_CHANGE);
        expect(diff).toHaveTextContent(`${heads.A.slice(0, 8)}..${heads.B.slice(0, 8)}`);
      },
    );

    await step(
      "5. Open the Verify panel",
      `the Verify panel lists ${FAILED_CASE} as failed with its evidence ("${FAILED_EVIDENCE}", "${FAILED_NOTE}")`,
      owners(["drillIn"], ["reducer"]),
      async () => {
        const panels = drillInOfB();
        // The Verify panel is the second tab beside Diff (#1621).
        await user.click(within(panels).getByRole("tab", { name: "Verify" }));
        const verify = within(panels).getByRole("region", { name: "Verify results of unit B" });
        await user.click(verify);
        expect(verify).toHaveFocus();
        const failedCases = CASES_AFTER_B.filter((id) => results[id]?.derivedStatus === "failed");
        expect(failedCases).toEqual([FAILED_CASE]);
        // The cases sit under the gate after B, one row each (#1659).
        const gate = within(verify).getByTestId(`unit-verify-${GATE_AFTER_B}`);
        for (const id of failedCases) {
          const row = within(gate).getByRole("button", { name: new RegExp(`^${id} `) });
          expect(row).toHaveAccessibleName(/, Failed/);
          expect(row).toHaveTextContent("tier b · high");
          // The row opens the evidence beneath it.
          await user.click(row);
          const evidence = within(gate).getByRole("list", { name: `Evidence of ${id}` });
          const lines = within(evidence)
            .getAllByRole("listitem")
            .map((item) => item.textContent);
          expect(lines).toEqual([FAILED_EVIDENCE, FAILED_NOTE]);
        }
        expect(
          within(gate).getByRole("button", { name: new RegExp(`^${PASSED_CASE} `) }),
        ).toHaveAccessibleName(/, Passed/);
      },
    );
  });
});
