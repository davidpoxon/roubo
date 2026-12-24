/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator steers the delivery and
// sees the read-back land" (SB-TC-045, SB-FR-016, SB-FR-017, SB-US-006). It
// asserts the authoritative e2e_flow case SB-TC-045 step for step, so a
// divergence is integration drift and not a re-specification.
//
// What runs for real on the client: the bench page (BenchDetail with the real
// Delivery tab, its boundary panel and its steering composer), the real React
// Query hooks, the real `lib/api` request layer and the real notification
// stream hook, which reads the snapshot again on each delivery frame.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher (server/services/delivery-session-launcher.ts),
//     which mints the token in the real registry and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot through the real record
//     loader over the bench's workspace and the real event log, and takes the
//     operator's steering note into the real control outbox;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log, reads the steering note back
//     into the outbox, and broadcasts each change through the real
//     server/services/sse.ts; it also serves the tooling's controls read.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The Spec Bench is set up from `fixture-spec` in launch mode before the
// journey starts. Started, the fake delivery tooling writes the record into the
// bench workspace with A and D done, B running and C waiting on B, so the next
// boundary is B finishing. In the journey it reads the operator's note from the
// controls endpoint, then posts the events that finish B, start C and read the
// note back, each with the token.
//
// Failure-output contract: each SB-TC-045 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  setUpSpecBench,
} from "../../test/spec-bench-server";
import { BASE, journeySteps, ownersOf, renderBenchPage } from "../../test/spec-bench-journey";
import { boundaryPanel } from "../../test/delivery-views";
import { deliveryEventNow } from "../../../../shared/test/delivery";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type DeliveryRecord } from "@roubo/shared/delivery-observation-contract";

import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { openDecisionsView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// OWNERS is exactly this journey's blocked-by set, named by its exact slice
// title. The set holds one slice, and every step names it. A slice that a step
// also crosses but that sits outside the blocked-by set is labelled apart,
// under its exact title.
const OWNERS = {
  steering: "'Steering composer, boundary panel and read-back' (SB-FR-016, SB-FR-017, SB-US-006)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  controls: "'Control service, outbox and the token-gated controls endpoint'",
  observationContract:
    "'Delivery observation contract in shared with generated schema and drift coverage'",
  reducer: "'Delivery reducer and selectors shared by server and client'",
  launcher: "'Record loader, token registry and session launcher for launch and attach'",
  ingest: "'Token-gated event ingest, sequence checks and the delivery stream frame'",
  map: "'Delivery map with graph and list views'",
} as const;

// ── Fixture project, record and note (SB-TC-045 preconditions) ──

// The note the operator sends, the boundary it lands at, and the sentence the
// session reads it back with.
const NOTE = "Prefer React Aria Dialog over a custom modal.";
const READ_BACK = "Will use Dialog from React Aria for every new modal from C on.";
const BOUNDARY_UNIT = "B";
const NEXT_BOUNDARY_UNIT = "C";

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as the session writes it while B runs: A
// and D are done and C waits on B, so the next boundary is B finishing.
function initialRecord(): DeliveryRecord {
  return journeyRecord({ units: { A: "done", B: "running" } });
}

const FIRST_SEQ = initialRecord().last_event_seq + 1;

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney();
const step = journeySteps("SB-TC-045", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench steering journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-045: Operator steers the delivery and sees the read-back land", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const bench = await setUpSpecBench(journey, tooling, initialRecord());
    renderBenchPage(bench.id);
    await waitFor(
      () =>
        expect(screen.getByRole("tab", { name: /delivery/i })).toHaveAttribute(
          "aria-selected",
          "true",
        ),
      { timeout: 3000 },
    );
    await screen.findByTestId("delivery-snapshot", {}, { timeout: 3000 });
    // Steering is in the decisions and steering view (#1620).
    await openDecisionsView(user);
    await screen.findByRole("region", { name: "Next boundary" }, { timeout: 3000 });

    const controlSeq = await step(
      "1. Type a steering note and send it",
      `the note "${NOTE}" shows queued under the next boundary, "${BOUNDARY_UNIT} finishes", and lands at that boundary`,
      owners(["steering"], ["controls", "reducer", "map"]),
      async () => {
        expect(within(boundaryPanel()).getByTestId("boundary-name")).toHaveTextContent(
          `${BOUNDARY_UNIT} finishes`,
        );
        expect(within(boundaryPanel()).getByTestId("boundary-queue-empty")).toBeInTheDocument();

        await user.type(screen.getByRole("textbox", { name: "Steering note" }), NOTE);
        await user.click(screen.getByRole("button", { name: "Send note" }));
        await waitFor(
          () =>
            expect(journey.server.answered).toContainEqual({
              method: "POST",
              path: `${BASE}/benches/${bench.id}/delivery/steering`,
              status: 202,
            }),
          { timeout: 3000 },
        );

        const queue = await within(boundaryPanel()).findByRole(
          "list",
          { name: "Queued for the next boundary" },
          { timeout: 3000 },
        );
        const items = within(queue).getAllByRole("listitem");
        expect(items).toHaveLength(1);
        const [queued] = items;
        expect(queued).toHaveAttribute("data-state", "queued");
        expect(within(queued).getByTestId("steering-note-state")).toHaveTextContent(/^queued$/);
        expect(queued).toHaveTextContent(NOTE);
        expect(queued).toHaveTextContent(`applies at the next boundary · ${BOUNDARY_UNIT}`);
        expect(within(queued).queryByTestId("steering-note-read-back")).toBeNull();
        expect(within(boundaryPanel()).getByTestId("boundary-name")).toHaveTextContent(
          `${BOUNDARY_UNIT} finishes`,
        );

        // The outbox holds the note for that boundary, not yet read back.
        const snapshot = await readSnapshot(bench.id);
        const control = snapshot.controls.find((c) => c.kind === "steering-note");
        expect(control, "the outbox holds no steering-note control").toBeDefined();
        expect(control?.body).toMatchObject({ note: NOTE, applies_at: BOUNDARY_UNIT });
        expect(control?.status).not.toBe("applied");
        expect(queued).toHaveAttribute("data-testid", `steering-note-${control?.control_seq}`);
        return control?.control_seq ?? 0;
      },
    );

    // Step 2 is a setup step: the tooling reads the note from the controls
    // endpoint, then finishes B, starts C and reads the note back.
    await step(
      "2. Post events that finish the current unit and reach the boundary with the read-back",
      `the tooling reads steering-note ${controlSeq} from the controls endpoint, and the event endpoint accepts ${BOUNDARY_UNIT} done, ${NEXT_BOUNDARY_UNIT} running and the steering.added that reads it back, with the token`,
      owners(["steering"], ["controls", "observationContract", "launcher", "ingest"]),
      async () => {
        const controls = await tooling.readControls();
        const note = controls.find(
          (control) => control.kind === "steering-note" && control.control_seq === controlSeq,
        );
        expect(note, `no steering-note control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(note?.body).toMatchObject({ note: NOTE, unit_ids: [], applies_at: BOUNDARY_UNIT });

        const status = await tooling.post([
          deliveryEventNow(FIRST_SEQ, "unit.changed", { status: "done" }, BOUNDARY_UNIT),
          deliveryEventNow(
            FIRST_SEQ + 1,
            "unit.changed",
            { status: "running" },
            NEXT_BOUNDARY_UNIT,
          ),
          deliveryEventNow(FIRST_SEQ + 2, "steering.added", {
            steering_id: `steering-read-back-${controlSeq}`,
            note: READ_BACK,
            unit_ids: [],
            control_seq: controlSeq,
          }),
        ]);
        expect(status).toBe(202);
      },
    );

    await step(
      "3. Read the note",
      `the note shows applied with the read-back "${READ_BACK}", and the boundary panel has moved to "${NEXT_BOUNDARY_UNIT} finishes" with nothing queued`,
      owners(["steering"], ["controls", "reducer", "ingest", "map"]),
      async () => {
        await waitFor(
          () => {
            const settled = screen.getByRole("list", { name: "Steering notes read back" });
            expect(within(settled).getByTestId(`steering-note-${controlSeq}`)).toHaveAttribute(
              "data-state",
              "applied",
            );
          },
          { timeout: 3000 },
        );
        const applied = screen.getByTestId(`steering-note-${controlSeq}`);
        expect(within(applied).getByTestId("steering-note-state")).toHaveTextContent(/^applied$/);
        expect(applied).toHaveTextContent(NOTE);
        expect(within(applied).getByTestId("steering-note-read-back")).toHaveTextContent(
          `Read-back: ${READ_BACK}`,
        );

        const panel = boundaryPanel();
        expect(within(panel).getByTestId("boundary-name")).toHaveTextContent(
          `${NEXT_BOUNDARY_UNIT} finishes`,
        );
        expect(within(panel).getByTestId("boundary-queue-empty")).toBeInTheDocument();
        expect(
          within(panel).queryByRole("list", { name: "Queued for the next boundary" }),
        ).toBeNull();
        expect(within(panel).queryByTestId(`steering-note-${controlSeq}`)).toBeNull();

        const snapshot = await readSnapshot(bench.id);
        const control = snapshot.controls.find((c) => c.control_seq === controlSeq);
        expect(control?.status, "the steering-note control was not marked applied").toBe("applied");
        expect(snapshot.unitsById[BOUNDARY_UNIT]?.status).toBe("done");
        expect(snapshot.unitsById[NEXT_BOUNDARY_UNIT]?.status).toBe("running");
      },
    );
  });
});
