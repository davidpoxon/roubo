/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator answers a question from
// the inbox without blocking the delivery" (SB-TC-044, SB-FR-014, SB-FR-015,
// SB-US-005). It asserts the authoritative e2e_flow case SB-TC-044 step for
// step, so a divergence is integration drift and not a re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab), the bench page (BenchDetail with the real Delivery tab, its map
// and its decision pile), the real React Query hooks, the real `lib/api`
// request layer, the real notification stream hook, which shows each
// action-needed notification through the desktop bridge, and the real deep-link
// hook, which follows a notification's link.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher (server/services/delivery-session-launcher.ts),
//     which mints the token in the real registry and builds the launch
//     descriptor, and clears the bench-level notifications when it is opened;
//   - server/routes/delivery.ts answers the snapshot through the real record
//     loader over the bench's workspace and the real event log, and takes the
//     operator's answer into the real control outbox;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log, raises and dismisses the
//     decision's notification through the real notification service, reads the
//     answer back into the outbox, and broadcasts each change through the real
//     server/services/sse.ts; it also serves the tooling's controls read.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The Spec Bench is set up from `fixture-spec` in launch mode before the
// journey starts. Started, the fake delivery tooling writes the record into the
// bench workspace with A done, B and D running and C waiting on B. In the
// journey it raises a decision for unit B while D runs, finishes D while the
// decision is open, then reads the operator's answer from the controls
// endpoint and posts its decision.answered, each with the token.
//
// Failure-output contract: each SB-TC-044 step runs inside step(), which on a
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
  PROJECT_ID,
  journeySteps,
  ownersOf,
  renderBenchesPage,
} from "../../test/spec-bench-journey";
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
// OWNERS is exactly this journey's blocked-by set, named by slice title, and
// every step names at least one of them. A slice that a step also crosses but
// that sits outside the blocked-by set is labelled apart.
const OWNERS = {
  controlContracts: "'Delivery control and state recipe contracts'",
  controls: "'Control service, outbox and the token-gated controls endpoint'",
  inbox: "'Decision inbox: notifications, answer in place and overturn a default'",
} as const;

const OUTSIDE_BLOCKED_BY = {
  observationContract:
    "'Delivery observation contract in shared with generated schema and drift coverage'",
  reducer: "'Delivery reducer and selectors shared by server and client'",
  launch: "delivery session launch, delivery token and event ingest (SB-FR-002, SB-FR-007)",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
  map: "delivery map graph and list views (SB-FR-010)",
} as const;

// ── Fixture project, record and decision (SB-TC-044 preconditions) ──

// The decision the case raises while unit D is active. Unit B asks it, so C,
// which depends on B, builds on its choice; B and D go on.
const DECISION_ID = "decision-1";
const DECISION_UNIT = "B";
const QUESTION = "Does the cache keep one file per unit or one per stack?";
const DEFAULT_OPTION = "one file per unit";
const OTHER_OPTION = "one file per stack";
const HELD_UNITS = "C";
const CONTINUING_UNITS = "B, D";

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as the session writes it while B and D run:
// A is done and C waits on B.
function initialRecord(): DeliveryRecord {
  return journeyRecord({ units: { A: "done", B: "running", D: "running" } });
}

const FIRST_SEQ = initialRecord().last_event_seq + 1;

function decisionsRegion(): HTMLElement {
  return screen.getByRole("region", { name: "Decisions" });
}

function topCard(): HTMLElement {
  const card = within(decisionsRegion()).getByRole("article", {
    name: `Decision ${DECISION_ID}`,
  });
  expect(card).toHaveAttribute("data-position", "top");
  return card;
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({ desktop: true });
const step = journeySteps("SB-TC-044", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench decision journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-044: Operator answers a question from the inbox without blocking the delivery", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const bench = await setUpSpecBench(journey, tooling, initialRecord());
    renderBenchesPage({ deepLinks: true });
    await screen.findByRole("link", { name: new RegExp(`Bench ${bench.id}`) }, { timeout: 3000 });

    // Step 1 is a setup step: the tooling raises the decision while D runs.
    await step(
      `1. Post decision.raised for ${DECISION_ID} while unit D is active`,
      `the event endpoint accepts the decision.raised of ${DECISION_ID} with the token while D is running`,
      owners(["inbox"], ["observationContract", "launch"]),
      async () => {
        const before = await readSnapshot(bench.id);
        expect(before.unitsById.D?.status, "unit D is not active").toBe("running");
        const status = await tooling.post([
          deliveryEventNow(
            FIRST_SEQ,
            "decision.raised",
            {
              decision_id: DECISION_ID,
              question: QUESTION,
              options: [DEFAULT_OPTION, OTHER_OPTION],
              default: DEFAULT_OPTION,
              unit_id: DECISION_UNIT,
            },
            DECISION_UNIT,
          ),
        ]);
        expect(status).toBe(202);
      },
    );

    const link = await step(
      "2. Read the notification",
      `a notification titled "Delivery decision ${DECISION_ID}" asks "${QUESTION}" and links to the decision pile of bench ${bench.id}`,
      owners(["inbox"]),
      async () => {
        await waitFor(() => expect(journey.bridge.shown).toHaveLength(1), { timeout: 3000 });
        const [shown] = journey.bridge.shown;
        expect(shown.title).toBe(`Delivery decision ${DECISION_ID}`);
        expect(shown.body).toBe(QUESTION);
        expect(shown.routeTo).toBe(`roubo://project/${PROJECT_ID}/bench/${bench.id}/decisions`);
        // The server holds the same notification for the bench card.
        const held = journey.server.benches[0]?.notifications ?? [];
        expect(held.map((n) => [n.type, n.dedupeKey])).toEqual([
          ["delivery-decision", DECISION_ID],
        ]);
        return shown.routeTo ?? "";
      },
    );

    await step(
      "3. Open the pile",
      `following the link from the bench's Terminal tab opens its Delivery tab on the decision pile, once, with ${DECISION_ID} on top and its default "${DEFAULT_OPTION}" marked, ${HELD_UNITS} held and ${CONTINUING_UNITS} continuing`,
      owners(["inbox"], ["reducer", "deliveryTab"]),
      async () => {
        // The operator is on the bench, on another tab than Delivery, which a
        // Spec Bench opens on by default: so only the link can select Delivery.
        await user.click(screen.getByRole("link", { name: new RegExp(`Bench ${bench.id}`) }));
        await user.click(await screen.findByRole("tab", { name: /terminal/i }, { timeout: 3000 }));
        expect(screen.getByRole("tab", { name: /terminal/i })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        expect(screen.queryByTestId("delivery-decision-pile-target")).toBeNull();

        journey.bridge.followLink(link);
        await waitFor(
          () =>
            expect(
              screen.getByRole("tab", { name: /delivery/i }),
              "the link did not select the Delivery tab",
            ).toHaveAttribute("aria-selected", "true"),
          { timeout: 3000 },
        );
        await waitFor(
          () => {
            const target = screen.getByTestId("delivery-decision-pile-target");
            expect(target, "the link did not bring the pile into focus").toHaveFocus();
            expect(within(target).getByRole("region", { name: "Decisions" })).toBeInTheDocument();
          },
          { timeout: 3000 },
        );

        // The link takes focus once: a return to the Delivery tab under the
        // same link, by keyboard, leaves the focus on the tab, not on the pile.
        // The Home key moves the focus to the first tab, Delivery, and selects
        // it, so the panel mounts after the tab has the focus.
        await user.click(screen.getByRole("tab", { name: /terminal/i }));
        expect(screen.queryByTestId("delivery-decision-pile-target")).toBeNull();
        const deliveryTab = screen.getByRole("tab", { name: /delivery/i });
        await user.keyboard("{Home}");
        expect(deliveryTab).toHaveAttribute("aria-selected", "true");
        expect(await screen.findByTestId("delivery-decision-pile-target")).toBeInTheDocument();
        expect(
          deliveryTab,
          "a return to the Delivery tab moved the focus to the pile",
        ).toHaveFocus();
        // The return opens the tab on the map, so the operator opens the
        // decisions view from the rail to read the pile (#1620).
        await openDecisionsView(user);
        const card = topCard();
        const pile = within(decisionsRegion()).getByRole("list", { name: "Decision pile" });
        expect(within(pile).getAllByRole("listitem")[0]).toContainElement(card);
        expect(within(card).getByTestId("decision-badge")).toHaveTextContent(/^Open$/);
        expect(card).toHaveTextContent(QUESTION);
        const options = within(card).getByRole("group", { name: `Options of ${DECISION_ID}` });
        const buttons = within(options).getAllByRole("button");
        expect(buttons.map((button) => button.textContent)).toEqual([
          `${DEFAULT_OPTION} (default)`,
          OTHER_OPTION,
        ]);
        expect(within(card).getByTestId("decision-held-units")).toHaveTextContent(
          new RegExp(`^${HELD_UNITS}$`),
        );
        expect(within(card).getByTestId("decision-continuing-units")).toHaveTextContent(
          new RegExp(`^${CONTINUING_UNITS}$`),
        );
      },
    );

    await step(
      "4. Post unit.done for D",
      `D turns done on the map while ${DECISION_ID} is still open`,
      owners(["inbox"], ["reducer", "launch", "map"]),
      async () => {
        expect(screen.getByTestId("unit-node-D")).toHaveAttribute("data-status", "running");
        const status = await tooling.post([
          deliveryEventNow(FIRST_SEQ + 1, "unit.changed", { status: "done" }, "D"),
        ]);
        expect(status).toBe(202);
        await waitFor(
          () => expect(screen.getByTestId("unit-node-D")).toHaveAttribute("data-status", "done"),
          { timeout: 3000 },
        );
        expect(within(topCard()).getByTestId("decision-badge")).toHaveTextContent(/^Open$/);
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.decisionsById[DECISION_ID]?.status).toBe("open");
      },
    );

    await step(
      `5. Answer ${DECISION_ID} and post the decision.answered event`,
      `the answer waits in the outbox until the decision.answered reads it back, then ${DECISION_ID} is marked applied and the pile is empty`,
      owners(["inbox", "controls", "controlContracts"], ["observationContract", "launch"]),
      async () => {
        const options = within(topCard()).getByRole("group", {
          name: `Options of ${DECISION_ID}`,
        });
        await user.click(within(options).getByRole("button", { name: OTHER_OPTION }));
        await waitFor(
          () =>
            expect(within(topCard()).getByTestId("decision-badge")).toHaveTextContent(
              /^Answer pending$/,
            ),
          { timeout: 3000 },
        );

        // The tooling reads the answer from the controls endpoint.
        const controls = await tooling.readControls();
        const answer = controls.find(
          (control) => control.kind === "decision-answer" && control.target_id === DECISION_ID,
        );
        expect(answer, `no decision-answer control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(answer?.body.option).toBe(OTHER_OPTION);
        const status = await tooling.post([
          deliveryEventNow(FIRST_SEQ + 2, "decision.answered", {
            decision_id: DECISION_ID,
            answer: OTHER_OPTION,
            control_seq: answer?.control_seq,
          }),
        ]);
        expect(status).toBe(202);

        await waitFor(
          () => {
            expect(screen.getByTestId("decision-announcer")).toHaveTextContent(
              `${DECISION_ID} answered with ${OTHER_OPTION}: applied.`,
            );
            const region = decisionsRegion();
            expect(within(region).queryByTestId(`decision-card-${DECISION_ID}`)).toBeNull();
            expect(within(region).queryByTestId(`decision-leaving-${DECISION_ID}`)).toBeNull();
            expect(within(region).queryByRole("list", { name: "Decision pile" })).toBeNull();
            expect(region).toHaveTextContent("No open decisions");
          },
          { timeout: 3000 },
        );
        const snapshot = await readSnapshot(bench.id);
        const applied = snapshot.controls.find(
          (control) => control.control_seq === answer?.control_seq,
        );
        expect(applied?.status, "the answer control was not marked applied").toBe("applied");
        expect(snapshot.decisionsById[DECISION_ID]?.status).toBe("answered");
      },
    );
  });
});
