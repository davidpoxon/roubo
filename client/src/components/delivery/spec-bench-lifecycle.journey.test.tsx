/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator controls models and
// lifecycle without the terminal" (SB-TC-057, SB-FR-021, SB-FR-022, SB-US-008).
// It asserts the authoritative e2e_flow case SB-TC-057 step for step, so a
// divergence is integration drift and not a re-specification.
//
// What runs for real on the client: the bench page (BenchDetail with the real
// Delivery tab, its health rail, its role matrix and its lifecycle controls
// with the wind-down dialog), the real React Query hooks, the real `lib/api`
// request layer and the real notification stream hook, which reads the
// snapshot again on each delivery frame.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher (server/services/delivery-session-launcher.ts),
//     which mints the token in the real registry and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot through the real record
//     loader over the bench's workspace and the real event log, takes the role
//     change and the wind-down into the real control outbox, and resumes the
//     delivery through the real launcher, whose lifecycle and live-session
//     checks decide whether it may;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log, reads each control back into
//     the outbox, and broadcasts each change through the real
//     server/services/sse.ts; it also serves the tooling's controls read;
//   - server/services/terminal.ts holds each delivery session as a terminal
//     session of the bench: the bench's terminal list, the live-session check
//     the resume route makes, and the session's input count, which step 5 reads.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The Spec Bench is set up from `fixture-spec` in launch mode before the
// journey starts. Started, the fake delivery tooling writes the record into the
// bench workspace with A and D done, B running and C waiting on B, and the
// unit-coder role on the fast tier. In the journey it reads the operator's
// controls from the controls endpoint and posts the events that apply them,
// each with the token; wound down, its process ends, and resumed, it posts
// with the new token the relaunch handed it.
//
// Failure-output contract: each SB-TC-057 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import { TerminalServer } from "../../test/server-terminal-pty";
import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  requestAnswered,
  setUpSpecBench,
} from "../../test/spec-bench-server";
import {
  getSession,
  getSessionInputCount,
  getSessions,
} from "../../../../server/services/terminal.js";
import {
  PROJECT_ID,
  SPEC_SLUG,
  journeySteps,
  ownersOf,
  renderBenchPage,
} from "../../test/spec-bench-journey";
import { healthChip } from "../../test/delivery-views";
import { describe, it, expect, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type DeliveryRecord } from "@roubo/shared/delivery-observation-contract";

import { openCostView, returnToMap } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// OWNERS holds exactly the two slices of this journey's blocked-by set, each by
// its exact title, and every step names both as its owners. A slice that a
// step also crosses but that sits outside the blocked-by set is listed apart
// in OUTSIDE_BLOCKED_BY, by its exact title, and is never named as an owner.
const OWNERS = {
  controls: "Control service, outbox and the token-gated controls endpoint",
  lifecycle: "Role matrix and lifecycle controls: pause, wind-down, resume and approve",
} as const;

const OUTSIDE_BLOCKED_BY = {
  reducer: "Delivery reducer and selectors shared by server and client",
  ingest: "Token-gated event ingest, sequence checks and the delivery stream frame",
  launcher: "Record loader, token registry and session launcher for launch and attach",
} as const;

// ── Fixture project and record (SB-TC-057 preconditions) ──

// The role whose model the operator changes, from the tier it runs on to the
// one the operator picks, and the boundary at which the session applies it.
const ROLE = "unit-coder";
const CURRENT_TIER = "fast";
const NEW_TIER = "large";
// The effort the operator picks beside the model (#1615); the record names
// none for the role before the change.
const NEW_EFFORT = "high";
const BOUNDARY_UNIT = "B";
const NEXT_UNIT = "C";

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as the session writes it while B runs: A
// and D are done, C waits on B, the delivery is running, and the unit-coder
// role runs on the fast tier.
function initialRecord(): DeliveryRecord {
  const record = journeyRecord({ units: { A: "done", B: "running" } });
  return {
    ...record,
    roles: { main: { tier: "balanced" }, [ROLE]: { tier: CURRENT_TIER } },
    lifecycle: { ...record.lifecycle, state: "running" },
  };
}

const controlsView = () => screen.getByRole("region", { name: "Cost, health and controls" });

function roleRow(): HTMLElement {
  return within(controlsView()).getByTestId(`role-row-${ROLE}`);
}

function lifecycleButton(name: string): HTMLElement {
  const lifecycle = within(controlsView()).getByRole("region", { name: "Lifecycle" });
  return within(lifecycle).getByRole("button", { name });
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  server: (at) => new TerminalServer(at),
});
const step = journeySteps("SB-TC-057", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench lifecycle journey", () => {
  it("SB-TC-057: Operator controls models and lifecycle without the terminal", async () => {
    // Fake timers that advance with real time, so the next read of the
    // terminal list on its interval can be reached without a wait for it.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const bench = await setUpSpecBench(journey, tooling, initialRecord());
    expect(bench.deliverySessionId).toBe(journey.server.sessions[0]?.id);
    const record = initialRecord();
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

    // Precondition of step 1, not an observation of it: the record the test
    // wrote has the role on its current tier with no pending change. The role
    // matrix and the lifecycle controls are in the cost, health and controls
    // view (#1620); the health chip is on the map.
    await user.click(screen.getByRole("button", { name: "Cost, health and controls" }));
    expect(roleRow(), "precondition of step 1: the role row is current").toHaveAttribute(
      "data-state",
      "current",
    );
    expect(
      within(controlsView()).getByRole("combobox", { name: `Model of ${ROLE}` }),
      "precondition of step 1: the role runs on its current tier",
    ).toHaveValue(CURRENT_TIER);

    const roleControlSeq = await step(
      "1. Change a role's model and save",
      `the ${ROLE} row shows pending with the ${NEW_TIER} model, and the outbox holds the role change`,
      owners(["lifecycle", "controls"], ["reducer"]),
      async () => {
        await user.selectOptions(
          within(controlsView()).getByRole("combobox", { name: `Model of ${ROLE}` }),
          NEW_TIER,
        );
        await user.selectOptions(
          within(controlsView()).getByRole("combobox", { name: `Effort of ${ROLE}` }),
          NEW_EFFORT,
        );
        await user.click(
          within(controlsView()).getByRole("button", {
            name: `Save the model and effort of ${ROLE}`,
          }),
        );
        await requestAnswered(journey.server, bench.id, "PUT", "delivery/roles", 202);
        await waitFor(() => expect(roleRow()).toHaveAttribute("data-state", "pending"), {
          timeout: 3000,
        });
        expect(within(roleRow()).getByTestId(`role-pending-${ROLE}`)).toHaveTextContent(
          `pending · ${NEW_TIER} · ${NEW_EFFORT}`,
        );

        const snapshot = await readSnapshot(bench.id);
        const control = snapshot.controls.find(
          (c) => c.kind === "role-change" && c.target_id === ROLE,
        );
        expect(control, "the outbox holds no role-change control").toBeDefined();
        expect(control?.body).toMatchObject({ tier: NEW_TIER, effort: NEW_EFFORT });
        expect(control?.status).not.toBe("applied");
        expect(snapshot.roles[ROLE]?.tier).toBe(CURRENT_TIER);
        return control?.control_seq ?? 0;
      },
    );

    // Step 2 is a setup step: the tooling reads the role change from the
    // controls endpoint, then reaches the boundary (B done, C running) and
    // applies it there.
    await step(
      "2. Post the boundary and roles.applied events",
      `the ${ROLE} row shows current with the ${NEW_TIER} model and no pending change`,
      owners(["lifecycle", "controls"], ["ingest", "reducer"]),
      async () => {
        const controls = await tooling.readControls();
        const change = controls.find(
          (control) => control.kind === "role-change" && control.control_seq === roleControlSeq,
        );
        expect(change, `no role-change control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(change).toMatchObject({
          target_id: ROLE,
          body: { tier: NEW_TIER, effort: NEW_EFFORT },
        });

        await tooling.post([
          tooling.event("unit.changed", { status: "done" }, BOUNDARY_UNIT),
          tooling.event("unit.changed", { status: "running" }, NEXT_UNIT),
          tooling.event("roles.applied", {
            role: ROLE,
            tier: NEW_TIER,
            effort: NEW_EFFORT,
            control_seq: roleControlSeq,
          }),
        ]);

        await waitFor(() => expect(roleRow()).toHaveAttribute("data-state", "current"), {
          timeout: 3000,
        });
        expect(
          within(controlsView()).getByRole("combobox", { name: `Model of ${ROLE}` }),
        ).toHaveValue(NEW_TIER);
        expect(
          within(controlsView()).getByRole("combobox", { name: `Effort of ${ROLE}` }),
        ).toHaveValue(NEW_EFFORT);
        expect(within(controlsView()).queryByTestId(`role-pending-${ROLE}`)).toBeNull();

        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.roles[ROLE]).toMatchObject({ tier: NEW_TIER, effort: NEW_EFFORT });
        const control = snapshot.controls.find((c) => c.control_seq === roleControlSeq);
        expect(control?.status, "the role-change control was not marked applied").toBe("applied");
      },
    );

    await step(
      "3. Click Wind down and confirm",
      "the wind-down control reaches the outbox, the chip does not read wound down until the session's lifecycle.changed arrives, and reads wound down after it",
      owners(["lifecycle", "controls"], ["ingest"]),
      async () => {
        await user.click(lifecycleButton("Wind down"));
        const dialog = await screen.findByRole("alertdialog", { name: "Wind down the delivery?" });
        await user.click(within(dialog).getByRole("button", { name: "Confirm wind down" }));
        await requestAnswered(journey.server, bench.id, "POST", "delivery/wind-down", 202);
        await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
        await returnToMap(user);
        expect(healthChip()).not.toHaveAttribute("data-health", "wound down");

        const controls = await tooling.readControls();
        const windDown = controls.find((control) => control.kind === "wind-down");
        expect(windDown, `no wind-down control in ${JSON.stringify(controls)}`).toBeDefined();
        await tooling.post([
          tooling.event("lifecycle.changed", {
            state: "wound_down",
            control_seq: windDown?.control_seq,
          }),
        ]);
        // The session finishes the unit it is on, starts no other, and its
        // process ends.
        journey.server.processes[0]?._emit("exit", { exitCode: 0 });

        await waitFor(
          () => {
            const chip = healthChip();
            expect(chip).toHaveAttribute("data-health", "wound down");
            expect(chip).toHaveTextContent(/^wound down$/);
          },
          { timeout: 3000 },
        );
        await openCostView(user);
        expect(lifecycleButton("Wind down")).toBeDisabled();
      },
    );

    // Precondition of step 4, not an observation of it: the tooling's process
    // ended in step 3, so the first session must read ended before Resume.
    const [first] = journey.server.sessions;
    expect(
      getSession(first.id)?.status,
      "precondition of step 4: the wound-down session has ended",
    ).toBe("ended");

    await step(
      "4. Click Resume",
      "the real resume route relaunches the session with the record's resume argument, and the chip returns to active once the session's lifecycle.changed arrives",
      owners(["lifecycle", "controls"], ["launcher", "ingest"]),
      async () => {
        // The bench's terminal list is read again every 5 seconds, so Resume
        // is enabled once it shows the wound-down session ended.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000);
        });
        await waitFor(() => expect(lifecycleButton("Resume")).toBeEnabled(), { timeout: 3000 });
        await user.click(lifecycleButton("Resume"));
        await requestAnswered(journey.server, bench.id, "POST", "delivery/resume", 202);

        expect(journey.server.launches, "Resume did not relaunch the session").toHaveLength(2);
        const relaunch = journey.server.launches[1];
        expect(relaunch.benchId).toBe(bench.id);
        expect(relaunch.specSlug).toBe(SPEC_SLUG);
        expect(relaunch.descriptor.resume, "the resume argument the session launched with").toBe(
          record.delivery_id,
        );
        expect(bench.deliverySessionId).toBe(journey.server.sessions[1]?.id);
        await returnToMap(user);
        expect(healthChip()).not.toHaveAttribute("data-tone", "active");

        await tooling.post([tooling.event("lifecycle.changed", { state: "running" })]);
        await waitFor(
          () => {
            const chip = healthChip();
            expect(chip).toHaveAttribute("data-tone", "active");
            expect(chip).toHaveAttribute("data-health", "fresh");
          },
          { timeout: 3000 },
        );
      },
    );

    await step(
      "5. Read the terminal session log",
      "each delivery session of the bench has an input count of 0: no operator input was typed into the terminal",
      owners(["controls", "lifecycle"], ["launcher"]),
      () => {
        const sessions = getSessions(PROJECT_ID, bench.id);
        expect(sessions.map((s) => s.id).sort()).toEqual(
          journey.server.sessions.map((s) => s.id).sort(),
        );
        for (const session of sessions) {
          expect(getSessionInputCount(session.id), `the input count of session ${session.id}`).toBe(
            0,
          );
        }
        // The processes behind the sessions were written nothing either.
        for (const pty of journey.server.processes) {
          expect(pty.write).not.toHaveBeenCalled();
        }
      },
    );
  }, 30_000);
});
