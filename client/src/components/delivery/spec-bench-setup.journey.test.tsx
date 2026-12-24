/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator sets up a Spec Bench from
// a specification and sees the delivery appear" (SB-TC-006, SB-FR-001,
// SB-FR-002, SB-FR-009, SB-US-001). It asserts the authoritative e2e_flow case
// SB-TC-006 step for step, so a divergence is integration drift and not a
// re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab with the real BenchCard and EmptyBenchCard), the bench page
// (BenchDetail with the real Delivery tab, map and health rail), the real React
// Query hooks, the real `lib/api` request layer and the real notification stream
// hook.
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
//   - server/routes/specbench-specs.ts answers the dialog's summary, from the
//     work-units.json of the spec in the project checkout.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The workspace of a bench is ready when the test says so, so a new bench is
// seen while it is preparing. The real launcher then launches the delivery
// session, and hands the fake delivery tooling the launch descriptor (event URL,
// controls URL, token). Started, the tooling writes the initial record into the
// spec folder of the workspace, as the delivery session does, and posts its
// first event to the event URL with the token.
//
// Failure-output contract: each SB-TC-006 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  RouboServer,
  SPEC_SUMMARY_ROUTE,
  WorkspaceTooling,
  declareServerJourney,
  initUnitRepository,
  journeyRecord,
  withPlan,
  worktreeOf,
} from "../../test/spec-bench-server";
import specbenchSpecsRouter from "../../../../server/routes/specbench-specs.js";
import { whenDeliveryBound } from "../../../../server/services/delivery-session-launcher.js";
import {
  BASE,
  PROJECT_ID,
  SPEC_FOLDER,
  SPEC_SLUG,
  choice,
  discoveredFixtureSpec,
  findSetUpSpecBench,
  journeySteps,
  openBenchFromCard,
  pickSpec,
  renderBenchesPage,
  setupDialog,
} from "../../test/spec-bench-journey";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import { WORK_UNITS_SCHEMA_ID, WORK_UNITS_SCHEMA_VERSION } from "@roubo/shared/work-units-contract";
import { healthChip } from "../../test/delivery-views";
import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
const OWNERS = {
  setup: "Spec Bench variant and its set up from a spec folder (SB-FR-001)",
  launch: "delivery session launch, delivery token and event ingest (SB-FR-002)",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
} as const;

// ── Fixture spec (SB-TC-006 preconditions) ──

const UNIT_IDS = ["A", "B", "C", "D"];

// The work-units.json of the spec: four units that deliver code, and two gates.
function workUnit(id: string, gateCases?: string[]) {
  return {
    id,
    title: `Unit ${id}`,
    type: "task",
    ...(gateCases && { kind: "verify" }),
    description: `The work of ${id}`,
    acceptance_criteria: [],
    depends_on: [],
    covers: [],
    implements: { requirement_ids: [], user_story_ids: [], test_case_ids: gateCases ?? [] },
  };
}

const workUnits = {
  $schema: WORK_UNITS_SCHEMA_ID,
  schemaVersion: WORK_UNITS_SCHEMA_VERSION,
  specSlug: SPEC_SLUG,
  units: [
    ...UNIT_IDS.map((id) => workUnit(id)),
    workUnit("gate-after-b", ["FX-TC-001"]),
    workUnit("gate-after-c", ["FX-TC-002"]),
  ],
};

// Step 3's expectation: the card of the new bench, with its badge and status.
async function expectPreparingSpecBenchCard(benchId: number): Promise<void> {
  const status = await screen.findByTestId("bench-card-status", {}, { timeout: 3000 });
  expect(status).toHaveTextContent("preparing");
  const card = status.closest<HTMLElement>("[data-testid='bench-card-frame']");
  if (!card) throw new Error("the bench status sits in no bench card");
  expect(within(card).getByText(`Bench ${benchId}`)).toBeInTheDocument();
  expect(within(card).getByTestId("bench-variant-badge")).toHaveTextContent("Spec Bench");
}

// Ends the provisioning of the one bench, and waits until the launcher has
// launched its session.
async function finishProvisioning(): Promise<Bench> {
  const bench = journey.server.benches[0];
  workspaceReady();
  await whenDeliveryBound(PROJECT_ID, bench.id);
  expect(journey.server.launches).toHaveLength(1);
  return bench;
}

let workspaceReady: () => void;

const journey = declareServerJourney({
  checkout: (checkout) => {
    writeFileSync(join(checkout, SPEC_FOLDER, "work-units.json"), JSON.stringify(workUnits));
    initUnitRepository(checkout);
  },
  server: (at) => {
    const ready = new Promise<void>((resolve) => {
      workspaceReady = resolve;
    });
    const server = new RouboServer(at, {
      mount: { router: specbenchSpecsRouter, route: SPEC_SUMMARY_ROUTE },
      workspace: async (bench) => {
        await ready;
        worktreeOf(at.checkout)(bench);
      },
    });
    server.reads[`${BASE}/testbench/specs`] = () => ({
      specs: [discoveredFixtureSpec(at.checkout)],
      invalid: [],
    });
    return server;
  },
});
const step = journeySteps("SB-TC-006", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench setup journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-006: Operator sets up a Spec Bench from a specification and sees the delivery appear", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    renderBenchesPage();

    // Step 1 is a setup step: the Benches page opens the setup dialog.
    await step(
      "1. Open the Benches page and click Set up Spec Bench",
      "a Set up Spec Bench control on the Benches page that opens the setup dialog",
      OWNERS.setup,
      async () => {
        await user.click(await findSetUpSpecBench(user));
        await waitFor(() => setupDialog());
      },
    );

    await step(
      "2. Pick fixture-spec in the dialog and choose Launch",
      "the dialog shows the spec fixture-spec, the mode Launch and a summary of 4 units and 2 gates",
      OWNERS.setup,
      async () => {
        await pickSpec(user, setupDialog(), SPEC_SLUG);
        await user.click(choice(setupDialog(), /^launch/i));
        await waitFor(() => {
          const dialog = setupDialog();
          // The Specification menu names the picked spec, the selected tab
          // is the mode, and the plan line under the menu reads the summary.
          const shown = `the dialog reads "${dialog.textContent ?? ""}"`;
          expect(
            within(dialog).getByRole("button", { name: /specification/i }),
            shown,
          ).toHaveTextContent(new RegExp(`^${SPEC_SLUG} `));
          const plan = within(dialog).getByTestId("specbench-setup-summary");
          expect(plan, shown).toHaveTextContent(/\b4 units\b/i);
          expect(plan, shown).toHaveTextContent(/\b2 gates\b/i);
          const launch = choice(dialog, /^launch/i);
          const pressed =
            launch.getAttribute("aria-selected") ??
            launch.getAttribute("aria-checked") ??
            launch.getAttribute("aria-pressed");
          expect(pressed, "the Launch tab is not the chosen mode").toBe("true");
        });
      },
    );

    const benchId = await step(
      "3. Confirm",
      "a new bench card appears with the Spec Bench variant badge and a preparing status",
      OWNERS.setup,
      async () => {
        await user.click(choice(setupDialog(), /confirm|set up/i));
        await waitFor(() => expect(journey.server.benches).toHaveLength(1), { timeout: 3000 });
        expect(journey.server.createRequests.at(-1)).toMatchObject({
          variant: "specbench",
          focusedSpecPath: expect.stringContaining(SPEC_FOLDER),
          delivery: { mode: "launch" },
        });
        const created = journey.server.benches[0].id;
        await expectPreparingSpecBenchCard(created);
        return created;
      },
    );

    // Step 4 is a setup step: the tooling starts with the token it was handed.
    await step(
      "4. Start the fake tooling with the token and post the initial record and a unit.started event",
      "the launch handed the tooling a token, and the event endpoint accepted its event with it",
      OWNERS.launch,
      async () => {
        const { record, files } = withPlan(journeyRecord());
        tooling.start(await finishProvisioning(), record, files);
        await tooling.post([tooling.event("unit.changed", { status: "running" }, "A")]);
      },
    );

    await step(
      "5. Open the bench",
      "the Delivery tab is the default tab, the map shows four units with A active, and the health chip shows the delivery state",
      `${OWNERS.deliveryTab}, ${OWNERS.launch}`,
      async () => {
        await openBenchFromCard(user, benchId);
        expect(screen.getAllByRole("tab")[0]).toBe(screen.getByRole("tab", { name: /delivery/i }));
        await waitFor(
          () => {
            const ids = screen
              .getAllByTestId(/^unit-node-/)
              .map((node) => node.dataset.testid?.slice("unit-node-".length));
            expect(ids.sort()).toEqual(UNIT_IDS);
            expect(screen.getByTestId("unit-node-A")).toHaveAttribute("data-status", "running");
          },
          { timeout: 3000 },
        );
        for (const id of UNIT_IDS.filter((unitId) => unitId !== "A")) {
          expect(screen.getByTestId(`unit-node-${id}`)).not.toHaveAttribute(
            "data-status",
            "running",
          );
        }

        const chip = healthChip();
        expect(chip).toHaveAttribute("data-health", "fresh");
        expect(chip).toHaveTextContent("fresh");
      },
    );
  });

  it("SB-TC-079: The set-up dialog offers attended and auto mode, with attended as the default", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    renderBenchesPage();

    await user.click(await findSetUpSpecBench(user));
    await waitFor(() => setupDialog());

    // Step 1: the Decisions control has two segments, Attended selected, and a
    // note that states what attended mode does.
    const decisions = within(setupDialog()).getByRole("radiogroup", { name: "Decisions" });
    const segments = within(decisions).getAllByRole("radio");
    expect(segments.map((segment) => segment.textContent)).toEqual(["Attended", "Auto"]);
    expect(within(decisions).getByRole("radio", { name: "Attended" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(decisions).getByRole("radio", { name: "Auto" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    const note = within(setupDialog()).getByTestId("decision-mode-note");
    expect(note).toHaveTextContent(/^You decide\./);

    // Step 2: select Auto, which updates the note, and set up in launch mode.
    await user.click(within(decisions).getByRole("radio", { name: "Auto" }));
    expect(within(decisions).getByRole("radio", { name: "Auto" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(note).toHaveTextContent(/^The agent decides\./);
    await pickSpec(user, setupDialog(), SPEC_SLUG);
    await user.click(choice(setupDialog(), /^launch/i));
    await waitFor(() =>
      expect(within(setupDialog()).getByTestId("specbench-setup-summary")).toHaveTextContent(
        /\b4 units\b/,
      ),
    );
    // Picking the spec keeps the chosen mode.
    expect(within(decisions).getByRole("radio", { name: "Auto" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(choice(setupDialog(), /confirm|set up/i));
    await waitFor(() => expect(journey.server.benches).toHaveLength(1), { timeout: 3000 });
    expect(journey.server.createRequests.at(-1)).toMatchObject({
      delivery: { mode: "launch", decisionMode: "auto" },
    });
    await finishProvisioning();
    expect(tooling.descriptor?.decisionMode).toBe("auto");
    await waitFor(() =>
      expect(screen.getByTestId("bench-variant-badge")).toHaveTextContent("Spec Bench · auto"),
    );
  });

  it("SB-TC-079: a set-up left on the default launches in attended mode, with no mode on the badge", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    renderBenchesPage();

    await user.click(await findSetUpSpecBench(user));
    await waitFor(() => setupDialog());
    await pickSpec(user, setupDialog(), SPEC_SLUG);
    await user.click(choice(setupDialog(), /^launch/i));
    await waitFor(() =>
      expect(within(setupDialog()).getByTestId("specbench-setup-summary")).toHaveTextContent(
        /\b4 units\b/,
      ),
    );
    await user.click(choice(setupDialog(), /confirm|set up/i));
    await waitFor(() => expect(journey.server.benches).toHaveLength(1), { timeout: 3000 });
    expect(journey.server.createRequests.at(-1)).toMatchObject({
      delivery: { mode: "launch", decisionMode: "attended" },
    });
    await finishProvisioning();
    expect(tooling.descriptor?.decisionMode).toBe("attended");
    const badge = await screen.findByTestId("bench-variant-badge");
    expect(badge).toHaveTextContent(/^Spec Bench$/);
  });
});
