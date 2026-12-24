/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator sets up an auto delivery
// and switches the mode from the bench" (SB-TC-104, SB-FR-031, SB-FR-032,
// SB-FR-033, SB-US-013). It asserts the authoritative e2e_flow case SB-TC-104
// step for step, so a divergence is integration drift and not a
// re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab with the real Set up Spec Bench dialog and its mode switch), the
// bench page (BenchDetail with the real Delivery tab, its mode label, its
// decision pile with the agent decisions to review, and the mode switch of its
// controls), the real React Query hooks, the real `lib/api` request layer and
// the real notification stream hook, which reads the snapshot again on each
// delivery frame and shows each action-needed notification through the desktop
// bridge.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode with the
//     decision mode the dialog chose and hands it to the real session launcher
//     (server/services/delivery-session-launcher.ts), which mints the token in
//     the real registry and builds the launch descriptor with that mode;
//   - server/routes/delivery.ts answers the snapshot through the real record
//     loader over the bench's workspace and the real event log, and takes the
//     operator's mode switch into the real control outbox;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log, raises the notifications that
//     an event calls for through the real notification service, reads the mode
//     switch back into the outbox, and broadcasts each change through the real
//     server/services/sse.ts; it also serves the tooling's controls read.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// Started, the fake delivery tooling writes the record into the bench
// workspace in the decision mode its launch descriptor names, with A done, B and
// D running and C waiting on B. In the journey it posts two decisions it made on
// its own, then reads the operator's mode switch from the controls endpoint and
// posts the events that finish B and apply the switch, each with the token.
//
// Failure-output contract: each SB-TC-104 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  RouboServer,
  withPlan,
} from "../../test/spec-bench-server";
import { whenDeliveryBound } from "../../../../server/services/delivery-session-launcher.js";
import {
  BASE,
  PROJECT_ID,
  SPEC_SLUG,
  choice,
  discoveredFixtureSpec,
  findSetUpSpecBench,
  journeySteps,
  ownersOf,
  pickSpec,
  renderBenchesPage,
  setupDialog,
} from "../../test/spec-bench-journey";
import { deliveryEventNow } from "../../../../shared/test/delivery";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SpecBenchDecisionMode } from "@roubo/shared";
import { type DeliveryRecord } from "@roubo/shared/delivery-observation-contract";

import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { openCostView } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// OWNERS is exactly this journey's blocked-by set, named by the exact title of
// each slice issue and the spec ids it implements, and every step names at
// least one of them. A slice that a step also crosses but that sits outside
// the blocked-by set is labelled apart.
const OWNERS = {
  setUpMode: "'Decision mode in the set-up dialog and the launch descriptor' (SB-FR-031)",
  modeSwitch:
    "'Mode switch control with a pending badge, the read-back, and the mode in the shell and the card' (SB-FR-032, SB-US-013)",
  reviewCards: "'Agent decision cards on the pile and the review call notification' (SB-FR-033)",
  surfaces:
    "'Keyboard and screen-reader paths for the mode switch, the review card, the thread and the provisional mark' (SB-NFR-004, SB-US-013)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  observationContract:
    "'Delivery observation contract in shared with generated schema and drift coverage'",
  reducer: "'Delivery reducer and selectors shared by server and client'",
  controls: "'Control service, outbox and the token-gated controls endpoint'",
  launch: "delivery session launch, delivery token and event ingest (SB-FR-002, SB-FR-007)",
  inbox: "'Decision inbox: notifications, answer in place and overturn a default'",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
} as const;

// ── Fixture project, record and decisions (SB-TC-104 preconditions) ──

// The two decisions the session makes on its own in auto mode, in the order it
// makes them: each joins the pile as an agent card to review.
const OPTIONS = ["one file per unit", "one file per stack", "one file per repo"];
const DECIDED = [
  {
    id: "decision-1",
    question: "Does the cache keep one file per unit or one per stack?",
    chosen: OPTIONS[1],
    decidedAt: "2026-01-01T10:00:00.000Z",
  },
  {
    id: "decision-2",
    question: "Does the log rotate per unit or per stack?",
    chosen: OPTIONS[0],
    decidedAt: "2026-01-01T10:05:00.000Z",
  },
] as const;
const DECIDING_UNIT = "B";

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as the session writes it while B and D run
// in the decision mode it was launched in: A is done and C waits on B.
function initialRecord(mode: SpecBenchDecisionMode = "attended"): DeliveryRecord {
  return {
    ...journeyRecord({ units: { A: "done", B: "running", D: "running" } }),
    mode: { value: mode, pending: null },
  };
}

const FIRST_SEQ = initialRecord().last_event_seq + 1;

// The segment of a mode switch, under its Decisions label.
function modeSegment(scope: HTMLElement, name: "Attended" | "Auto"): HTMLElement {
  const group = within(scope).getByRole("radiogroup", { name: "Decisions" });
  return within(group).getByRole("radio", { name });
}

// What the delivery shell names as the mode in effect.
function shellMode(): string {
  return screen.getByTestId("delivery-mode-label").textContent ?? "";
}

function modeControl(): HTMLElement {
  return screen.getByTestId("delivery-mode-control");
}

// The agent cards on the decision pile, oldest first, by decision id.
function agentCards(): string[] {
  const pile = screen.queryByTestId("delivery-review-pile");
  if (pile === null) return [];
  return within(pile)
    .queryAllByTestId(/^review-card-/)
    .map((card) => card.dataset.testid?.slice("review-card-".length) ?? "");
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  desktop: true,
  server: (at) => {
    const server = new RouboServer(at);
    const { units, stack } = initialRecord();
    server.reads[`${BASE}/testbench/specs`] = () => ({
      specs: [discoveredFixtureSpec(at.checkout)],
      invalid: [],
    });
    server.reads[`${BASE}/specbench/specs/${SPEC_SLUG}/summary`] = () => ({
      slug: SPEC_SLUG,
      units: units.length,
      gates: stack.gates.length,
    });
    return server;
  },
});
const step = journeySteps("SB-TC-104", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench auto mode journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-104: Operator sets up an auto delivery and switches the mode from the bench", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    renderBenchesPage();

    // Step 1 is a setup step: the dialog opens and Auto is selected.
    await step(
      "1. Open the Set up Spec Bench dialog and select Auto",
      "the Benches page opens the Set up Spec Bench dialog, and its Decisions switch selects Auto",
      owners(["setUpMode", "surfaces"]),
      async () => {
        await user.click(await findSetUpSpecBench(user));
        await waitFor(() => setupDialog());
        await user.click(modeSegment(setupDialog(), "Auto"));
        expect(modeSegment(setupDialog(), "Auto")).toHaveAttribute("aria-checked", "true");
      },
    );

    const bench = await step(
      "2. Set up the bench in launch mode",
      "the bench is set up in launch mode with the session launched in auto mode, and the delivery shell names auto mode",
      owners(["setUpMode"], ["launch", "deliveryTab"]),
      async () => {
        await pickSpec(user, setupDialog(), SPEC_SLUG);
        await user.click(choice(setupDialog(), /^launch/i));
        await waitFor(
          () =>
            expect(within(setupDialog()).getByTestId("specbench-setup-summary")).toHaveTextContent(
              /\b4 units\b/,
            ),
          { timeout: 3000 },
        );
        await user.click(choice(setupDialog(), /confirm|set up/i));
        await waitFor(() => expect(journey.server.benches).toHaveLength(1), { timeout: 3000 });
        expect(journey.server.createRequests.at(-1)).toMatchObject({
          variant: "specbench",
          delivery: { mode: "launch", decisionMode: "auto" },
        });
        const created = journey.server.benches[0];
        await whenDeliveryBound(PROJECT_ID, created.id);
        expect(journey.server.launches, "the launch-mode bench launched no session").toHaveLength(
          1,
        );
        expect(tooling.descriptor?.decisionMode, "the session was not launched in auto").toBe(
          "auto",
        );
        const { record, files } = withPlan(initialRecord(tooling.descriptor?.decisionMode));
        tooling.start(created, record, files);

        await user.click(
          await screen.findByRole(
            "link",
            { name: new RegExp(`Bench ${created.id}`) },
            { timeout: 3000 },
          ),
        );
        await waitFor(
          () => expect(shellMode(), "the delivery shell does not name auto mode").toBe("auto mode"),
          { timeout: 3000 },
        );
        return created;
      },
    );

    await step(
      "3. Post two decision.decided events as the fake tooling",
      `two agent cards, ${DECIDED.map((d) => d.id).join(" and ")}, collect on the pile, and no notification appears`,
      owners(["reviewCards"], ["observationContract", "reducer", "launch", "inbox"]),
      async () => {
        const status = await tooling.post(
          DECIDED.map((decided, index) =>
            deliveryEventNow(
              FIRST_SEQ + index,
              "decision.decided",
              {
                decision_id: decided.id,
                question: decided.question,
                options: OPTIONS,
                default: OPTIONS[0],
                chosen: decided.chosen,
                rationale: `The agent chose ${decided.chosen}.`,
                decided_at: decided.decidedAt,
              },
              DECIDING_UNIT,
            ),
          ),
        );
        expect(status).toBe(202);
        await waitFor(
          () =>
            expect(agentCards(), "the agent cards on the pile").toEqual(DECIDED.map((d) => d.id)),
          { timeout: 3000 },
        );
        expect(journey.bridge.shown, "a notification was shown").toEqual([]);
        const held = journey.server.benches.find((b) => b.id === bench.id)?.notifications ?? [];
        expect(
          held.map((n) => [n.type, n.dedupeKey]),
          "the bench holds a notification",
        ).toEqual([]);
        expect(shellMode()).toBe("auto mode");
      },
    );

    await step(
      "4. Select Attended on the mode switch in the controls",
      "the switch shows a pending badge, with Auto still the mode in effect",
      owners(["modeSwitch", "surfaces"], ["controls"]),
      async () => {
        // The mode switch is in the cost, health and controls view (#1620).
        await openCostView(user);
        expect(modeSegment(modeControl(), "Auto")).toHaveAttribute("aria-checked", "true");
        expect(within(modeControl()).queryByTestId("decision-mode-pending")).toBeNull();
        await user.click(modeSegment(modeControl(), "Attended"));
        await waitFor(
          () =>
            expect(
              within(modeControl()).getByTestId("decision-mode-pending"),
              "the switch shows no pending badge",
            ).toBeInTheDocument(),
          { timeout: 3000 },
        );
        expect(modeSegment(modeControl(), "Auto")).toHaveAttribute("aria-checked", "true");
        expect(shellMode()).toBe("auto mode");
      },
    );

    await step(
      "5. Post unit.done and a mode.changed event as the fake tooling",
      "the tooling reads the mode switch from the controls endpoint, and the event endpoint accepts the unit.done and the mode.changed that applies it",
      owners(["modeSwitch"], ["controls", "observationContract", "launch"]),
      async () => {
        const controls = await tooling.readControls();
        const modeSwitch = controls.find((control) => control.kind === "mode_switch");
        expect(modeSwitch, `no mode_switch control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(modeSwitch?.body.mode).toBe("attended");
        const status = await tooling.post([
          deliveryEventNow(
            FIRST_SEQ + DECIDED.length,
            "unit.changed",
            { status: "done" },
            DECIDING_UNIT,
          ),
          deliveryEventNow(FIRST_SEQ + DECIDED.length + 1, "mode.changed", {
            value: "attended",
            control_seq: modeSwitch?.control_seq,
          }),
        ]);
        expect(status).toBe(202);
      },
    );

    await step(
      "5. Post unit.done and a mode.changed event as the fake tooling: the shell",
      "the shell names attended mode, and the switch shows Attended with no pending badge",
      owners(["modeSwitch"], ["reducer", "deliveryTab"]),
      async () => {
        await waitFor(
          () =>
            expect(shellMode(), "the delivery shell does not name attended mode").toBe(
              "attended mode",
            ),
          { timeout: 3000 },
        );
        await waitFor(
          () => expect(within(modeControl()).queryByTestId("decision-mode-pending")).toBeNull(),
          { timeout: 3000 },
        );
        expect(modeSegment(modeControl(), "Attended")).toHaveAttribute("aria-checked", "true");
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.mode.value).toBe("attended");
        expect(snapshot.unitsById[DECIDING_UNIT]?.status).toBe("done");
      },
    );

    await step(
      "5. Post unit.done and a mode.changed event as the fake tooling: the pile",
      `the two agent cards, ${DECIDED.map((d) => d.id).join(" and ")}, are still on the pile`,
      owners(["reviewCards", "modeSwitch"], ["reducer"]),
      () => {
        expect(agentCards(), "the agent cards on the pile").toEqual(DECIDED.map((d) => d.id));
      },
    );
  });
});
