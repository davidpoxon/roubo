/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator sees a disagreement and
// is blocked from the risky action only" (SB-TC-077, SB-FR-028, SB-FR-029,
// SB-FR-030, SB-US-010). It asserts the authoritative e2e_flow case SB-TC-077
// step for step, so a divergence is integration drift and not a
// re-specification.
//
// What runs for real on the client: the bench page (BenchDetail with the real
// Delivery tab, its health rail with the cross-check, its boundary panel with
// the steering composer, and its lifecycle controls with Approve), the real
// React Query hooks, which read the cross-check on its 5-second interval, the
// real `lib/api` request layer, and the real notification stream hook, which
// shows each action-needed notification through the desktop bridge.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher (server/services/delivery-session-launcher.ts),
//     which mints the token in the real registry and builds the launch
//     descriptor;
//   - server/routes/delivery.ts answers the snapshot and the cross-check, the
//     latter through the real loader (server/services/delivery-cross-check-
//     loader.ts), which reads the branches with `git for-each-ref` in the bench
//     workspace, runs the real cross-check, and raises and dismisses the
//     bench's delivery-crosscheck notification through the real notification
//     service; it refuses the approval while a blocking class is present, and
//     takes the operator's steering note into the real control outbox;
//   - server/routes/delivery-hooks.ts serves the fake tooling's controls read.
//
// Git is real: the project checkout is a git repository with one branch per
// unit, the bench workspace is a worktree of it, so a branch moved by hand in
// the checkout is what `git for-each-ref` reads in the workspace. The project
// has no github.com `origin`, so the cross-check consults no GitHub.
//
// "Wait for the next refresh": a branch moved by hand changes no file the
// loader watches and posts no event, so the refresh that sees it is the 60-second
// backstop. The test runs on fake timers that advance with real time, and moves
// the clock past the backstop (and past the 30-second window a backstop refresh
// can be deferred to) until the loader has run one more refresh; then past the
// view's 5-second cross-check read.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The Spec Bench is set up from `fixture-spec` in launch mode before the
// journey starts. Started, the fake delivery tooling writes the record into the
// bench workspace with A, B and D done and C running, each unit on its branch
// at the head the record names, gate after B passed and gate after C
// verifying, with the plan and the results that pass both gates: so nothing
// disagrees and Approve is enabled.
//
// Failure-output contract: each SB-TC-077 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  initUnitRepository,
  setUpSpecBench,
  verifyFiles,
  UNIT_BRANCH,
  unitGit,
  type UnitId,
} from "../../test/spec-bench-server";
import { computePlanHash } from "../../../../server/lib/testbench-store.js";
import {
  DELIVERY_CROSS_CHECK_BACKSTOP_MS,
  DELIVERY_CROSS_CHECK_THROTTLE_MS,
  deliveryCrossCheckRunCount,
  whenDeliveryCrossCheckIdle,
} from "../../../../server/services/delivery-cross-check-loader.js";
import {
  BASE,
  PROJECT_ID,
  journeySteps,
  ownersOf,
  renderBenchPage,
  requestJson,
  fixturePlan,
} from "../../test/spec-bench-journey";
import { approveButton, boundaryPanel } from "../../test/delivery-views";
import { git } from "../../../../shared/test/git";
import { describe, it, expect, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import { type DeliveryCrossCheckResponse } from "@roubo/shared/delivery-bench";
import { type CaseResult } from "@roubo/shared/testbench-contracts";
import { DELIVERY_CROSS_CHECK_REFETCH_MS } from "../../hooks/useDeliveryCrossCheck";

import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { openCostView, openDecisionsView, returnToMap } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// Each slice of the blocked-by set is named by what it delivers and its FR ids.
// A slice that a step also crosses is labelled apart.
const OWNERS = {
  crossCheck: "pure delivery cross-check over the nine disagreement classes (SB-FR-028)",
  loader:
    "delivery cross-check loader, its refresh triggers, the rail and the blocking-class notification (SB-FR-030)",
  blocking:
    "blocking cross-check classes refuse gate sittings and the approval, and nothing else (SB-FR-029)",
  provisional: "provisional gate rules in the cross-check and the approval (SB-FR-039)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  steering: "steering composer, boundary panel and read-back (SB-FR-016, SB-FR-017)",
  controls: "control service, outbox and the token-gated controls endpoint",
  lifecycle: "role matrix and lifecycle controls: pause, wind-down, resume and approve (SB-FR-022)",
  reducer: "delivery reducer and selectors shared by server and client",
  launcher: "record loader, token registry and session launcher for launch and attach",
} as const;

// ── Fixture project, repository and record (SB-TC-077 preconditions) ──

const CLASS = "head-commit-differs";
const MOVED_UNIT = "A";
const NOTE = "Hold the base layer until the branch is reconciled.";
const NEXT_BOUNDARY_UNIT = "C";

const CASES = ["FX-TC-001", "FX-TC-002"];

let heads: Record<UnitId, string>;

function branchHead(id: UnitId): string {
  return git(journey.checkout, "rev-parse", `refs/heads/${UNIT_BRANCH[id]}`);
}

// The record as the session writes it: A, B and D done and C running, each on
// its branch at its head; the gate after B passed and the gate after C
// verifying, both over cases the results pass.
function initialRecord(planHash: string): DeliveryRecord {
  return journeyRecord({
    planHash,
    heads,
    units: { A: "done", B: "done", C: "running" },
    gates: {
      "gate-after-b": { status: "passed", cases: ["FX-TC-001"] },
      "gate-after-c": { status: "verifying", cases: ["FX-TC-002"] },
    },
  });
}

// Waits for the next refresh of the bench's cross-check: moves the clock past
// the backstop, and past a deferred refresh's window, until the loader has run
// one refresh more than it had, and that refresh is done. Then moves the clock
// past the view's cross-check read interval, so the rail reads it.
async function waitForNextRefresh(benchId: number): Promise<void> {
  await whenDeliveryCrossCheckIdle(PROJECT_ID, benchId);
  const before = deliveryCrossCheckRunCount(PROJECT_ID, benchId);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await vi.advanceTimersByTimeAsync(
      attempt === 0 ? DELIVERY_CROSS_CHECK_BACKSTOP_MS : DELIVERY_CROSS_CHECK_THROTTLE_MS,
    );
    await whenDeliveryCrossCheckIdle(PROJECT_ID, benchId);
    if (deliveryCrossCheckRunCount(PROJECT_ID, benchId) > before) {
      await vi.advanceTimersByTimeAsync(DELIVERY_CROSS_CHECK_REFETCH_MS);
      return;
    }
  }
  throw new Error(
    `the cross-check ran no refresh after the backstop: still ${String(before)} refreshes`,
  );
}

function shortCommit(sha: string): string {
  return sha.slice(0, 7);
}

const plan = fixturePlan(Object.fromEntries(CASES.map((id) => [id, "FX-FR-001"])));
const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  desktop: true,
  checkout: (checkout) => {
    heads = initUnitRepository(checkout);
  },
});
const step = journeySteps("SB-TC-077", () => journey.server.unrouted);

function readCrossCheck(benchId: number): Promise<DeliveryCrossCheckResponse> {
  return requestJson("the cross-check read", 200, `${BASE}/benches/${benchId}/delivery/crosscheck`);
}

declareIntegrationTest();

describe("Spec Bench disagreement journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-077: Operator sees a disagreement and is blocked from the risky action only", async () => {
    // Fake timers that advance with real time, so the backstop refresh can be
    // reached without waiting a minute.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      shouldAdvanceTime: true,
    });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const planHash = computePlanHash(plan);
    const passed: CaseResult = { observationMarks: {}, derivedStatus: "passed", notes: [] };
    const bench = await setUpSpecBench(journey, tooling, initialRecord(planHash), {
      files: verifyFiles(plan, planHash, Object.fromEntries(CASES.map((id) => [id, passed]))),
    });
    const recordedHead = heads[MOVED_UNIT];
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
    // Approve is in the cost, health and controls view (#1620).
    await openCostView(user);

    // The precondition holds: the view has read the cross-check, which finds
    // nothing, and Approve is enabled.
    await waitFor(
      () =>
        expect(journey.server.answered).toContainEqual({
          method: "GET",
          path: `${BASE}/benches/${bench.id}/delivery/crosscheck`,
          status: 200,
        }),
      { timeout: 6000 },
    );
    await whenDeliveryCrossCheckIdle(PROJECT_ID, bench.id);
    expect((await readCrossCheck(bench.id)).disagreements).toEqual([]);
    await waitFor(() => expect(approveButton()).toBeEnabled(), { timeout: 3000 });
    expect(screen.queryByTestId("delivery-crosscheck")).toBeNull();
    expect(screen.queryByTestId("delivery-approve-reason")).toBeNull();

    // Step 1 is a setup step: a commit on A's branch, made by hand in the
    // project checkout, moves its head off the one the record names.
    const movedHead = await step(
      `1. Move ${MOVED_UNIT}'s branch head by hand in the project checkout`,
      `${UNIT_BRANCH[MOVED_UNIT]} moves from the recorded ${recordedHead} to a new commit`,
      owners(["crossCheck"]),
      () => {
        const { checkout } = journey;
        const message = "A hand commit on the base layer";
        const tree = `${recordedHead}^{tree}`;
        const moved = unitGit(checkout, "commit-tree", tree, "-p", recordedHead, "-m", message);
        git(checkout, "branch", "--force", UNIT_BRANCH[MOVED_UNIT], moved);
        expect(branchHead(MOVED_UNIT)).toBe(moved);
        expect(moved).not.toBe(recordedHead);
        return moved;
      },
    );

    await step(
      "2. Wait for the next refresh",
      `a notification names ${CLASS} for ${MOVED_UNIT}, and the rail lists the ${CLASS} disagreement of ${MOVED_UNIT}, blocking, with the recorded commit ${shortCommit(recordedHead)} and the branch's commit ${shortCommit(movedHead)}`,
      owners(["loader", "crossCheck"], ["reducer"]),
      async () => {
        await returnToMap(user);
        await waitForNextRefresh(bench.id);

        // The notification, shown through the desktop bridge.
        await waitFor(
          () =>
            expect(journey.bridge.shown).toContainEqual({
              title: "Delivery cross-check",
              body: `The delivery record disagrees with its source: ${CLASS} for ${MOVED_UNIT}`,
              routeTo: `roubo://project/${PROJECT_ID}/bench/${bench.id}`,
            }),
          { timeout: 3000 },
        );
        // The server holds the same notification for the bench card.
        const held = (journey.server.benches[0]?.notifications ?? []).filter(
          (n) => n.type === "delivery-crosscheck",
        );
        expect(held.map((n) => [n.dedupeKey, n.metadata])).toEqual([
          [CLASS, { class: CLASS, count: 1, unitIds: [MOVED_UNIT] }],
        ]);

        // The cross-check carries both commits.
        const crossCheck = await readCrossCheck(bench.id);
        expect(crossCheck.disagreements).toEqual([
          {
            class: CLASS,
            blocking: true,
            unitId: MOVED_UNIT,
            claimed: { local: recordedHead },
            observed: { local: movedHead },
            source: "git",
          },
        ]);

        // The rail lists it, with both commits.
        const rail = await screen.findByTestId("delivery-crosscheck", {}, { timeout: 3000 });
        const rows = within(rail).getAllByTestId("delivery-crosscheck-row");
        expect(rows).toHaveLength(1);
        const [row] = rows;
        expect(row).toHaveAttribute("data-class", CLASS);
        expect(row).toHaveAttribute("data-blocking", "true");
        expect(
          within(row).getByRole("button", { name: `${CLASS}, blocking, ${MOVED_UNIT}` }),
        ).toBeInTheDocument();
        expect(row).toHaveTextContent(`record local ${shortCommit(recordedHead)}`);
        expect(row).toHaveTextContent(`git local ${shortCommit(movedHead)}`);
      },
    );

    await step(
      "3. Click Approve",
      `the bench shows the approval blocked with ${CLASS} named, and the approve route refuses it with 409 CROSSCHECK_BLOCKED naming ${CLASS}`,
      owners(["blocking"], ["lifecycle"]),
      async () => {
        await openCostView(user);
        await user.click(approveButton());
        await waitFor(
          () => {
            expect(approveButton()).toBeDisabled();
            const reason = screen.getByTestId("delivery-approve-reason");
            expect(reason).toHaveAttribute("data-code", "CROSSCHECK_BLOCKED");
            expect(reason).toHaveTextContent(CLASS);
          },
          { timeout: 3000 },
        );

        // The route refuses the approval too, and no approval control is
        // queued for the session.
        const res = await journey.server.fetch(`${BASE}/benches/${bench.id}/delivery/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        expect(res.status).toBe(409);
        const body = (await res.json()) as { code?: string; classes?: string[]; error?: string };
        expect(body.code).toBe("CROSSCHECK_BLOCKED");
        expect(body.classes).toEqual([CLASS]);
        expect(body.error).toContain(CLASS);
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.controls.filter((c) => c.kind === "approval")).toEqual([]);
      },
    );

    await step(
      "4. Send a steering note",
      `the note "${NOTE}" is queued for the next boundary, "${NEXT_BOUNDARY_UNIT} finishes", and the session can read it from the controls endpoint`,
      owners(["blocking"], ["steering", "controls"]),
      async () => {
        // Steering is in the decisions and steering view.
        await returnToMap(user);
        await openDecisionsView(user);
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
        expect(within(boundaryPanel()).getByTestId("boundary-name")).toHaveTextContent(
          `${NEXT_BOUNDARY_UNIT} finishes`,
        );

        const controls = await tooling.readControls();
        const note = controls.find((control) => control.kind === "steering-note");
        expect(note, `no steering-note control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(note?.body).toMatchObject({ note: NOTE, applies_at: NEXT_BOUNDARY_UNIT });
        expect(note?.status).not.toBe("applied");
      },
    );

    await step(
      `5. Reset ${MOVED_UNIT}'s branch to the recorded commit and wait for the next refresh`,
      `the ${CLASS} disagreement clears from the rail, its notification is dismissed, and Approve is enabled again with no reason beneath it`,
      owners(["loader", "crossCheck", "blocking"], ["lifecycle"]),
      async () => {
        git(journey.checkout, "branch", "--force", UNIT_BRANCH[MOVED_UNIT], recordedHead);
        expect(branchHead(MOVED_UNIT)).toBe(recordedHead);
        await waitForNextRefresh(bench.id);

        expect((await readCrossCheck(bench.id)).disagreements).toEqual([]);
        await waitFor(() => expect(screen.queryByTestId("delivery-crosscheck")).toBeNull(), {
          timeout: 3000,
        });
        expect(
          (journey.server.benches[0]?.notifications ?? []).filter(
            (n) => n.type === "delivery-crosscheck",
          ),
        ).toEqual([]);

        await returnToMap(user);
        await openCostView(user);
        await waitFor(() => expect(approveButton()).toBeEnabled(), { timeout: 3000 });
        expect(screen.queryByTestId("delivery-approve-reason")).toBeNull();
      },
    );
  });
});
