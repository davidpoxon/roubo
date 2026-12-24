/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator catches up after time
// away with the digest" (SB-TC-027, SB-FR-012, SB-US-012). It asserts the
// authoritative e2e_flow case SB-TC-027 step for step, so a divergence is
// integration drift and not a re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab), the bench page (BenchDetail with the real Delivery tab, its
// since-you-left digest, its map and its decision pile), the real React Query
// hooks, among them the digest hook that marks the delivery seen, the real
// `lib/api` request layer, and the real notification stream hook.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher (server/services/delivery-session-launcher.ts),
//     which mints the token in the real registry and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot through the real record
//     loader over the bench's workspace and the real event log, derives the
//     digest through the real shared derivation (shared/delivery-digest.ts)
//     above the bench's last viewed seq, and stores the last view the digest's
//     seen mark posts;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log and broadcasts each change
//     through the real server/services/sse.ts.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// A reload is a new mount of the app with a new query cache: nothing the client
// held survives it, and only what the server stored can keep the digest away.
//
// Failure-output contract: each SB-TC-027 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  setUpSpecBench,
} from "../../test/spec-bench-server";
import "../../test/server-terminal-stub";
import {
  BASE,
  PROJECT_ID,
  journeySteps,
  ownersOf,
  renderBenchesPage,
  requestJson,
} from "../../test/spec-bench-journey";
import { deliveryEventNow } from "../../../../shared/test/delivery";
import { describe, it, expect } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type DeliveryEvent,
  type DeliveryRecord,
} from "@roubo/shared/delivery-observation-contract";
import type { DeliveryDigest } from "@roubo/shared/delivery-digest";

import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { returnToMap } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// This journey's blocked-by set is one slice, and OWNERS names it, so every
// step names that slice. A slice that a step also crosses but that sits outside
// the blocked-by set is labelled apart.
const OWNERS = {
  digest: "'Since-you-left digest' (SB-FR-012, SB-US-012)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  reducer: "'Delivery reducer and selectors shared by server and client'",
  launcher: "'Record loader, token registry and session launcher for launch and attach'",
  ingest: "'Token-gated event ingest, sequence checks and the delivery stream frame'",
  inbox: "'Decision inbox: notifications, answer in place and overturn a default'",
  map: "'Delivery map with graph and list views'",
} as const;

// ── Fixture project, record and events (SB-TC-027 preconditions) ──

// The decision already on the pile when the operator leaves: open, and raised
// after the one the delivery proceeds on by default, so it sits on top until a
// digest link raises the other.
const OPEN_DECISION_ID = "decision-1";
const OPEN_QUESTION = "Which port does the preview server take?";
// The decision the session raises while the operator is away and goes on with
// its default.
const DEFAULTED_DECISION_ID = "decision-2";
const DEFAULTED_QUESTION = "Does the cache keep one file per unit or one per stack?";
const DEFAULT_OPTION = "one file per unit";
const OTHER_OPTION = "one file per stack";
// The unit that finishes while the operator is away.
const DONE_UNIT = "D";
const DONE_UNIT_TITLE = "Own";
// The drift entry the session records while the operator is away.
const DRIFT_SUMMARY = "A requirement was reworded";

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as the session writes it while B and D run:
// A is done, C waits on B, and one decision is open.
function initialRecord(): DeliveryRecord {
  return {
    ...journeyRecord({ units: { A: "done", B: "running", D: "running" } }),
    decisions: [
      {
        id: OPEN_DECISION_ID,
        question: OPEN_QUESTION,
        options: ["3000", "4000"],
        default: "3000",
        status: "open",
        unit_id: "C",
        raised_at: "2026-10-16T09:40:00Z",
      },
    ],
  };
}

const RECORD_SEQ = initialRecord().last_event_seq;
const FIRST_SEQ = RECORD_SEQ + 1;

// The events of the time away: a unit done, a decision raised and proceeded on
// its default, and a drift entry.
function timeAwayEvents(): DeliveryEvent[] {
  return [
    deliveryEventNow(FIRST_SEQ, "unit.changed", { status: "done" }, DONE_UNIT),
    deliveryEventNow(
      FIRST_SEQ + 1,
      "decision.raised",
      {
        decision_id: DEFAULTED_DECISION_ID,
        question: DEFAULTED_QUESTION,
        options: [DEFAULT_OPTION, OTHER_OPTION],
        default: DEFAULT_OPTION,
        unit_id: "B",
        raised_at: "2026-10-16T09:20:00Z",
      },
      "B",
    ),
    deliveryEventNow(FIRST_SEQ + 2, "decision.defaulted", { decision_id: DEFAULTED_DECISION_ID }),
    deliveryEventNow(FIRST_SEQ + 3, "drift.detected", {
      kind: "spec",
      file: "prd.md",
      detail: "prd.md changed",
      summary: DRIFT_SUMMARY,
    }),
  ];
}

const LAST_SEQ = FIRST_SEQ + 3;

function readDigest(benchId: number): Promise<DeliveryDigest> {
  return requestJson("the digest read", 200, `${BASE}/benches/${benchId}/delivery/digest`);
}

function lastViewedSeq(benchId: number): number | undefined {
  return journey.server.benches.find((bench) => bench.id === benchId)?.deliveryLastViewedSeq;
}

// Open the bench from the Benches page, as the operator does: a Spec Bench
// opens on its Delivery tab.
async function openBench(benchId: number, user: ReturnType<typeof userEvent.setup>) {
  const link = await screen.findByRole(
    "link",
    { name: new RegExp(`Bench ${benchId}`) },
    { timeout: 3000 },
  );
  await user.click(link);
  await waitFor(
    () =>
      expect(
        screen.getByRole("tab", { name: /delivery/i }),
        "the bench did not open on its Delivery tab",
      ).toHaveAttribute("aria-selected", "true"),
    { timeout: 3000 },
  );
  await screen.findByTestId("delivery-snapshot", {}, { timeout: 3000 });
}

// Whether `first` comes before `second` in the document.
function precedes(first: Element, second: Element): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({ desktop: true });
const step = journeySteps("SB-TC-027", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench digest journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-027: Operator catches up after time away with the digest", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const bench = await setUpSpecBench(journey, tooling, initialRecord());
    const digestPath = `${BASE}/benches/${bench.id}/delivery/digest`;

    // Step 1 is a setup step: the operator views the bench and leaves it. The
    // view is what the next digest starts from.
    await step(
      "1. View the bench and leave it",
      `the bench opens on its Delivery tab with no digest, its view is stored as the last view at seq ${RECORD_SEQ}, and the operator leaves`,
      owners(["digest"], ["launcher"]),
      async () => {
        const view = renderBenchesPage();
        await openBench(bench.id, user);
        await waitFor(() => expect(journey.server.count("GET", digestPath)).toBeGreaterThan(0), {
          timeout: 3000,
        });
        await waitFor(
          () =>
            expect(lastViewedSeq(bench.id), "the view was not stored as the last view").toBe(
              RECORD_SEQ,
            ),
          { timeout: 3000 },
        );
        expect(screen.queryByTestId("delivery-digest")).toBeNull();
        view.unmount();
      },
    );

    // Step 2 is a setup step: while the operator is away, the tooling posts a
    // unit done, a decision proceeded on its default and a drift entry.
    await step(
      "2. Post events covering a unit done, a decision proceeded on default and a drift entry",
      `the event endpoint accepts the four events of the time away with the token, up to seq ${LAST_SEQ}`,
      owners(["digest"], ["ingest", "reducer"]),
      async () => {
        const status = await tooling.post(timeAwayEvents());
        expect(status).toBe(202);
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.seq).toBe(LAST_SEQ);
        expect(snapshot.unitsById[DONE_UNIT]?.status).toBe("done");
        expect(snapshot.decisionsById[DEFAULTED_DECISION_ID]?.status).toBe("defaulted");
        expect(snapshot.drift.map((entry) => entry.summary)).toEqual([DRIFT_SUMMARY]);
        // The operator is still away: the last view has not moved.
        expect(lastViewedSeq(bench.id)).toBe(RECORD_SEQ);
      },
    );

    await step(
      "3. Reopen the bench",
      `the digest opens first, above the rest of the delivery, and lists the three changes: unit ${DONE_UNIT} running to done, ${DEFAULTED_DECISION_ID} defaulted, and the drift entry "${DRIFT_SUMMARY}"`,
      owners(["digest"], ["reducer"]),
      async () => {
        renderBenchesPage();
        await openBench(bench.id, user);
        const digest = await screen.findByTestId("delivery-digest", {}, { timeout: 3000 });
        expect(digest).toHaveAccessibleName("Since you left");

        // First: above the map and the rail, and the cost, health and
        // controls view, which holds the decision pile and the drift ledger.
        for (const testId of [
          "delivery-workspace",
          "delivery-map",
          "delivery-cost-health-controls",
        ]) {
          expect(
            precedes(digest, screen.getByTestId(testId)),
            `the digest does not come before ${testId}`,
          ).toBe(true);
        }

        // The three changes, one entry each, grouped by kind.
        const entries = within(digest).getAllByRole("listitem");
        expect(entries.map((entry) => entry.textContent)).toEqual([
          `${DONE_UNIT}${DONE_UNIT_TITLE}running to done`,
          `${DEFAULTED_DECISION_ID}${DEFAULTED_QUESTION}defaulted`,
          `spec${DRIFT_SUMMARY}new spec drift`,
        ]);
        expect(
          within(within(digest).getByTestId("delivery-digest-unit")).getByRole("button", {
            name: `Open unit ${DONE_UNIT}`,
          }),
        ).toBeInTheDocument();
        expect(
          within(within(digest).getByTestId("delivery-digest-decision")).getByRole("button", {
            name: `Show decision ${DEFAULTED_DECISION_ID}`,
          }),
        ).toBeInTheDocument();
        expect(
          within(within(digest).getByTestId("delivery-digest-drift")).getByRole("button", {
            name: `Show drift entry ${DRIFT_SUMMARY}`,
          }),
        ).toBeInTheDocument();
        expect(within(digest).queryByTestId("delivery-digest-gate")).toBeNull();
        expect(digest).toHaveAttribute("data-source", "events");
        // A digest on screen holds the last view back until it is marked seen.
        expect(lastViewedSeq(bench.id)).toBe(RECORD_SEQ);
      },
    );

    await step(
      `4. Click the decision entry ${DEFAULTED_DECISION_ID}`,
      `the decision pile opens, in view and focused, with ${DEFAULTED_DECISION_ID} on top, its default "${DEFAULT_OPTION}" applied, and ${OPEN_DECISION_ID} under it`,
      owners(["digest"], ["inbox", "reducer"]),
      async () => {
        const pile = () =>
          within(screen.getByRole("region", { name: "Decisions" })).getByRole("list", {
            name: "Decision pile",
          });
        // Before the click, the newer open decision is on top.
        expect(screen.getByTestId(`decision-card-${OPEN_DECISION_ID}`)).toHaveAttribute(
          "data-position",
          "top",
        );
        expect(screen.getByTestId(`decision-card-${DEFAULTED_DECISION_ID}`)).toHaveAttribute(
          "data-position",
          "lower",
        );

        const digest = screen.getByTestId("delivery-digest");
        await user.click(
          within(digest).getByRole("button", { name: `Show decision ${DEFAULTED_DECISION_ID}` }),
        );
        await waitFor(
          () => {
            const card = within(pile()).getByRole("article", {
              name: `Decision ${DEFAULTED_DECISION_ID}`,
            });
            expect(card).toHaveAttribute("data-position", "top");
            expect(within(pile()).getAllByRole("listitem")[0]).toContainElement(card);
          },
          { timeout: 3000 },
        );
        expect(
          screen.getByTestId("delivery-decision-pile-target"),
          "the decision pile was not brought into focus",
        ).toHaveFocus();
        const card = within(pile()).getByRole("article", {
          name: `Decision ${DEFAULTED_DECISION_ID}`,
        });
        expect(within(card).getByTestId("decision-badge")).toHaveTextContent(/^Default applied$/);
        expect(card).toHaveTextContent(DEFAULTED_QUESTION);
        expect(within(card).getByTestId("decision-applied")).toHaveTextContent(
          `Applied: ${DEFAULT_OPTION} (the default)`,
        );
        expect(screen.getByTestId(`decision-card-${OPEN_DECISION_ID}`)).toHaveAttribute(
          "data-position",
          "lower",
        );
        // Following a link is not marking the digest seen: it stays.
        expect(screen.getByTestId("delivery-digest")).toBeInTheDocument();
      },
    );

    await step(
      "5. Mark the digest seen",
      `the digest closes, the last view is stored at seq ${LAST_SEQ}, and after a reload the bench opens with no digest`,
      owners(["digest"]),
      async () => {
        // The digest is on the map, which the decisions view's breadcrumb
        // returns to (#1620).
        await returnToMap(user);
        const digest = screen.getByTestId("delivery-digest");
        await user.click(within(digest).getByRole("button", { name: "Dismiss" }));
        await waitFor(() => expect(screen.queryByTestId("delivery-digest")).toBeNull(), {
          timeout: 3000,
        });
        expect(lastViewedSeq(bench.id), "the seen mark was not stored").toBe(LAST_SEQ);

        // Reload: a new mount of the app, with nothing the client held.
        cleanup();
        const before = journey.server.count("GET", digestPath);
        const { queryClient } = renderBenchesPage();
        await openBench(bench.id, user);
        await waitFor(
          () => {
            expect(
              journey.server.count("GET", digestPath),
              "the reload read no digest",
            ).toBeGreaterThan(before);
            const read = queryClient.getQueryState(["delivery-digest", PROJECT_ID, bench.id]);
            expect(read?.status, "the reload's digest read did not settle").toBe("success");
            expect(read?.fetchStatus).toBe("idle");
          },
          { timeout: 3000 },
        );
        expect(
          screen.queryByTestId("delivery-digest"),
          "the digest came back on reload",
        ).toBeNull();
        const served = await readDigest(bench.id);
        expect(served.entries).toEqual([]);
        expect(served.lastViewedSeq).toBe(LAST_SEQ);
      },
    );
  });
});
