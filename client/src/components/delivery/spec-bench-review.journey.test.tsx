/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator reviews the agent's
// decisions from the bench and approves the delivery" (SB-TC-105, SB-FR-034,
// SB-FR-035, SB-FR-036, SB-FR-038, SB-US-014). It asserts the authoritative
// e2e_flow case SB-TC-105 step for step, so a divergence is integration drift
// and not a re-specification.
//
// What runs for real on the client: the bench page (BenchDetail with the real
// Delivery tab, its review pile with the agent decision cards, their Accept,
// Overturn and Discuss actions and the thread, the provisional gate's card and
// its Open sitting, the lifecycle controls with Approve, and the real Test
// bench tab of the Spec Bench with the sitting's provisional mark and its
// Confirm), the real React Query hooks, the real `lib/api` request layer and
// the real notification stream hook, which reads the snapshot again on each
// delivery frame and shows each action-needed notification through the
// desktop bridge.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode in auto mode
//     and hands it to the real session launcher
//     (server/services/delivery-session-launcher.ts), which mints the token in
//     the real registry and builds the launch descriptor;
//   - server/routes/delivery.ts answers the snapshot through the real record
//     loader over the bench's workspace and the real event log, takes the
//     accept, the thread message, the overturn and the approval into the real
//     control outbox, opens the gate's sitting through the real gate pin
//     service, and reads the cross-check through the real loader
//     (server/services/delivery-cross-check-loader.ts) over real git;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log, raises the review call's
//     notification through the real notification service, reads each control
//     back, and broadcasts each change through the real server/services/sse.ts;
//     it also serves the tooling's controls read;
//   - server/routes/testbench.ts serves the sitting's plan and takes the
//     operator's mark through the real Spec Bench provider
//     (server/lib/specbench-testbench-adapter.ts) and the real results writer,
//     which stamps the operator's git identity as the author in the
//     workspace's test-results.json;
//   - server/services/terminal.ts holds the delivery session as a terminal
//     session of the bench: the bench's terminal list, the live-session check
//     the thread route makes, and the session's input count, which step 6
//     reads.
//
// Git is real: the project checkout is a git repository with one branch per
// unit at the head the record names, and the bench workspace is a worktree of
// it, so the cross-check finds nothing. The operator's git identity is the
// checkout's own user.name and user.email. The project has no github.com
// `origin`, so the cross-check consults no GitHub.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The precondition "the build is live and smoke-checked" is the bench's
// prepared sitting of the gate after B in state `ready`, with a passed smoke
// check, as the gate pin service records it once a gate.reached's preparation
// passes; the preparation itself is SB-TC-058's journey, not this one.
//
// Started, the fake delivery tooling writes the record into the bench
// workspace in auto mode, with A, B and D done and C running, each unit on its
// branch at its head, the plan and the results in which the gate after C's
// case passes. It then posts the two decisions it made on its own and the
// provisional mark of the gate after B. In the journey it opens the review,
// reads the operator's controls from the controls endpoint and posts the
// events that apply them, each with the token.
//
// Failure-output contract: each SB-TC-105 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import { TerminalServer } from "../../test/server-terminal-pty";
import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  setUpSpecBench,
  requestAnswered,
  TESTBENCH_ROUTE,
  initUnitRepository,
  readResults,
  verifyFiles,
  type UnitId,
} from "../../test/spec-bench-server";
import { registerSpecbenchTestbenchAdapter } from "../../../../server/lib/specbench-testbench-adapter.js";
import { computePlanHash } from "../../../../server/lib/testbench-store.js";
import testbenchRouter from "../../../../server/routes/testbench.js";
import { forgetGateSittingWatches } from "../../../../server/services/gate-pin.js";
import { getSessionInputCount, getSessions } from "../../../../server/services/terminal.js";
import {
  PROJECT_ID,
  SPEC_FOLDER,
  journeySteps,
  ownersOf,
  renderBenchPage,
  fixturePlan,
  type ControlRead,
} from "../../test/spec-bench-journey";
import { approveButton } from "../../test/delivery-views";
import { join } from "node:path";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import { type DeliveryRecord } from "@roubo/shared/delivery-observation-contract";

import { openCostView, openDecisionsView, returnToMap } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// OWNERS is exactly this journey's blocked-by set, eight slices, each named by
// the exact title of its issue, and every step names at least one of them. A
// slice that a step also crosses but that sits outside the blocked-by set is
// labelled apart.
const OWNERS = {
  reviewCards: "'Agent decision cards on the pile and the review call notification'",
  reviewControls:
    "'Accept and overturn as review controls, early during a run and at an open review'",
  waitingRead: "'Waiting control read for the tooling'",
  thread: "'Discussion thread on the review card'",
  controlQueue: "'Durable control queue on the bench record with ordered replay at resume'",
  provisionalRules: "'Provisional gate rules in the cross-check and the approval refusals'",
  provisional:
    "'Provisional gate on the map, the gate card that opens a sitting, and the provisional mark with confirm'",
  surfaces:
    "'Keyboard and screen-reader paths for the mode switch, the review card, the thread and the provisional mark'",
} as const;

const OUTSIDE_BLOCKED_BY = {
  reducer: "'Delivery reducer and selectors shared by server and client'",
  controls: "'Control service, outbox and the token-gated controls endpoint'",
  ingest: "'Token-gated event ingest, sequence checks and the delivery stream frame'",
  launcher: "'Record loader, token registry and session launcher for launch and attach'",
  lifecycle: "'Role matrix and lifecycle controls: pause, wind-down, resume and approve'",
  sittingMarks: "marking a gate sitting's cases on the TestBench surfaces (SB-FR-026, SB-US-009)",
} as const;

// ── Fixture project, repository, record and decisions (SB-TC-105 preconditions) ──

// The operator, as the checkout's git identity names them.
const OPERATOR = { name: "Ada Operator", email: "ada@example.test" };

// The provisional gate after B, its one case, and the gate after C's case.
const GATE = "gate-after-b";
const GATE_CASE = "FX-TC-001";
const OTHER_GATE_CASE = "FX-TC-002";
const CASES = [GATE_CASE, OTHER_GATE_CASE];
const GATE_EVIDENCE = `The drive of ${GATE_CASE} showed the expected banner.`;

// The two decisions the session made on its own in auto mode, D-1 and D-2,
// oldest first: each is an agent card on the pile.
const D1 = {
  id: "decision-1",
  question: "Does the cache keep one file per unit or one per stack?",
  options: ["one file per unit", "one file per stack"],
  chosen: "one file per stack",
  decidedAt: "2026-01-06T10:00:00.000Z",
};
const D2 = {
  id: "decision-2",
  question: "Does the log rotate per unit or per stack?",
  options: ["rotate per unit", "rotate per stack"],
  chosen: "rotate per unit",
  decidedAt: "2026-01-06T10:05:00.000Z",
};
const DECIDING_UNIT = "B";
const QUESTION = "Why per unit, when the stack shares one log?";
const REPLY = "Per unit keeps each unit's log small enough to read in its drill-in.";
const SUMMARY = "Overturned to rotate per stack: the stack shares one log, so one file reads best.";

let heads: Record<UnitId, string>;

// The conformant record fixture of four units A, B, C and D, a stack of A, B
// and C, and gates after B and after C, as the session writes it in auto mode:
// A, B and D are done, C runs, each unit is on its branch at its head, the
// gate after B waits on its case and the gate after C passed.
function initialRecord(planHash: string): DeliveryRecord {
  return {
    ...journeyRecord({
      planHash,
      heads,
      units: { A: "done", B: "done", C: "running" },
      gates: {
        [GATE]: { cases: [GATE_CASE] },
        "gate-after-c": { status: "passed", cases: [OTHER_GATE_CASE] },
      },
    }),
    mode: { value: "auto", pending: null },
  };
}

let terminalTabSelected: { step: string; selected: boolean }[];

function terminalTab(): HTMLElement {
  return screen.getByRole("tab", { name: /terminal/i });
}

// The precondition: a Spec Bench set up from fixture-spec in launch mode in
// auto mode, its session launched with the token and running as the bench's
// main session, its record written and conformant, the two agent decisions on
// the pile, the gate after B provisional with one case, and its build live and
// smoke-checked.
async function setUpReviewedSpecBench(tooling: WorkspaceTooling): Promise<Bench> {
  const planHash = computePlanHash(plan);
  const bench = await setUpSpecBench(journey, tooling, initialRecord(planHash), {
    decisionMode: "auto",
    // The gate after C passed on its case.
    files: verifyFiles(plan, planHash, {
      [OTHER_GATE_CASE]: { observationMarks: {}, derivedStatus: "passed", notes: [] },
    }),
  });
  expect(tooling.descriptor?.decisionMode, "the session was not launched in auto").toBe("auto");
  expect(bench.deliverySessionId).toBe(journey.server.sessions[0]?.id);
  expect(journey.server.sessions[0]?.status, "the bench's main session does not run").toBe("live");

  await tooling.post([
    ...[D1, D2].map((decision) =>
      tooling.event(
        "decision.decided",
        {
          decision_id: decision.id,
          question: decision.question,
          options: decision.options,
          default: decision.options[0],
          chosen: decision.chosen,
          rationale: `The agent chose ${decision.chosen}.`,
          decided_at: decision.decidedAt,
        },
        DECIDING_UNIT,
      ),
    ),
    tooling.event(
      "gate.provisional",
      { gate_id: GATE, cases: [{ case: GATE_CASE, mark: "met", evidence: GATE_EVIDENCE }] },
      DECIDING_UNIT,
    ),
  ]);

  // The gate's build is live and smoke-checked: its prepared sitting is ready.
  const now = new Date().toISOString();
  bench.deliverySitting = {
    gateId: GATE,
    preparedAt: now,
    commit: heads.B,
    state: "ready",
    smokeCheck: { passed: true, checkedAt: now },
    resultsSpecPath: join(bench.workspacePath, SPEC_FOLDER),
  };

  const snapshot = await readSnapshot(bench.id);
  expect(snapshot.mode.value).toBe("auto");
  expect(snapshot.gatesById[GATE]?.gate.status).toBe("provisional");
  expect(snapshot.review.unreviewed).toEqual([D1.id, D2.id]);
  return bench;
}

// The cards on the review pile, top first, by decision or gate id.
function pileCards(): string[] {
  const pile = screen.queryByTestId("delivery-review-pile");
  if (pile === null) return [];
  const list = within(pile).queryByRole("list", { name: "Review pile" });
  if (list === null) return [];
  return within(list)
    .queryAllByTestId(/^review-card-/)
    .map((card) => card.dataset.testid?.slice("review-card-".length) ?? "");
}

function topCard(id: string): HTMLElement {
  const card = screen.getByTestId(`review-card-${id}`);
  expect(card, `${id} is not the top card`).toHaveAttribute("data-position", "top");
  return card;
}

function findControl(
  controls: ControlRead[],
  kind: string,
  targetId: string,
): ControlRead | undefined {
  return controls.find((control) => control.kind === kind && control.target_id === targetId);
}

const plan = fixturePlan(Object.fromEntries(CASES.map((id) => [id, "FX-FR-001"])));
const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  desktop: true,
  checkout: (checkout) => {
    heads = initUnitRepository(checkout, { operator: OPERATOR });
  },
  server: (at) =>
    new TerminalServer(at, {
      mount: { router: testbenchRouter, route: TESTBENCH_ROUTE },
    }),
});
const run = journeySteps("SB-TC-105", () => journey.server.unrouted);

// Each step also notes, once it ends, whether the bench page's Terminal tab is
// selected, so step 6 can show that the terminal was opened for no step.
const step: typeof run = (label, expectation, owningSlices, body) =>
  run(label, expectation, owningSlices, async () => {
    const result = await body();
    terminalTabSelected.push({
      step: label,
      selected: terminalTab().getAttribute("aria-selected") === "true",
    });
    return result;
  });

beforeAll(() => registerSpecbenchTestbenchAdapter());
beforeEach(() => {
  terminalTabSelected = [];
});
afterEach(() => forgetGateSittingWatches());

declareIntegrationTest();

describe("Spec Bench review journey", () => {
  it("SB-TC-105: Operator reviews the agent's decisions from the bench and approves the delivery", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const bench = await setUpReviewedSpecBench(tooling);
    renderBenchPage(bench.id);
    await waitFor(
      () =>
        expect(screen.getByRole("tab", { name: /delivery/i })).toHaveAttribute(
          "aria-selected",
          "true",
        ),
      { timeout: 3000 },
    );

    // The review pile is in the decisions and steering view (#1620).
    await openDecisionsView(user);

    // Precondition, not an observation: the pile holds the two agent cards,
    // oldest on top, and the provisional gate's card below them, and no
    // review has called the operator yet.
    await waitFor(() => expect(pileCards()).toEqual([D1.id, D2.id, GATE]), { timeout: 3000 });
    expect(journey.bridge.shown, "precondition: a notification was shown").toEqual([]);

    await step(
      "1. Post review.opened as the fake tooling and read the notification",
      `one notification names the count of the agent decision cards: "2 agent decisions wait for your review"`,
      owners(["reviewCards"], ["ingest", "reducer"]),
      async () => {
        await tooling.post([
          tooling.event("review.opened", {
            trigger: `${GATE} reached`,
            unreviewed: [D1.id, D2.id],
          }),
        ]);
        await waitFor(
          () =>
            expect(journey.bridge.shown).toContainEqual(
              expect.objectContaining({
                title: "Delivery review",
                body: "2 agent decisions wait for your review",
              }),
            ),
          { timeout: 3000 },
        );
        expect(
          journey.bridge.shown.filter((shown) => shown.title === "Delivery review"),
          "the review call was shown more than once",
        ).toHaveLength(1);
        const held = (
          journey.server.benches.find((b) => b.id === bench.id)?.notifications ?? []
        ).filter((n) => n.type === "delivery-decision");
        expect(held, "the bench holds one review notification").toHaveLength(1);
        const decisionCards = pileCards().filter((id) => id !== GATE);
        expect(held[0]?.metadata).toMatchObject({ review: true, count: decisionCards.length });
        expect(decisionCards).toEqual([D1.id, D2.id]);
      },
    );

    await step(
      `2. Accept D-1 (${D1.id})`,
      `the fake tooling reads a review_accept control for ${D1.id}, ${D1.id} stays on the pile until its review.outcome, and leaves after it`,
      owners(
        ["reviewControls", "waitingRead", "controlQueue", "reviewCards"],
        ["controls", "reducer"],
      ),
      async () => {
        await user.click(within(topCard(D1.id)).getByRole("button", { name: "Accept" }));
        await requestAnswered(
          journey.server,
          bench.id,
          "POST",
          `delivery/decisions/${D1.id}/accept`,
          202,
        );

        const controls = await tooling.readControls();
        const accept = findControl(controls, "review_accept", D1.id);
        expect(accept, `no review_accept control in ${JSON.stringify(controls)}`).toBeDefined();
        // Read by the tooling, but not applied: the card is still on the pile.
        expect(pileCards()).toContain(D1.id);

        await tooling.post([
          tooling.event(
            "review.outcome",
            { decision_id: D1.id, status: "accepted", control_seq: accept?.control_seq },
            DECIDING_UNIT,
          ),
        ]);
        await waitFor(() => expect(pileCards()).toEqual([D2.id, GATE]), { timeout: 3000 });
        expect(screen.getByTestId(`review-reviewed-${D1.id}`)).toHaveTextContent(
          `${D1.id} · accepted · chose ${D1.chosen}`,
        );
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.decisionsById[D1.id]?.review?.status).toBe("accepted");
      },
    );

    await step(
      `3. Open the thread on D-2 (${D2.id}), ask a question, and post a reply as the fake tooling`,
      `the fake tooling reads the question as a thread_message for ${D2.id}, and its reply shows on the card`,
      owners(["thread", "waitingRead", "controlQueue", "surfaces"], ["controls", "reducer"]),
      async () => {
        const card = topCard(D2.id);
        await user.click(within(card).getByRole("button", { name: "Discuss" }));
        await user.type(
          within(card).getByRole("textbox", { name: "Ask about this decision" }),
          QUESTION,
        );
        await user.click(within(card).getByRole("button", { name: "Send" }));
        await requestAnswered(
          journey.server,
          bench.id,
          "POST",
          `delivery/decisions/${D2.id}/thread`,
          202,
        );

        const controls = await tooling.readControls();
        const message = findControl(controls, "thread_message", D2.id);
        expect(message, `no thread_message control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(message?.body).toMatchObject({ text: QUESTION });

        await tooling.post([
          tooling.event(
            "review.reply",
            {
              decision_id: D2.id,
              text: REPLY,
              in_reply_to: String(message?.control_seq),
            },
            DECIDING_UNIT,
          ),
        ]);
        const log = await within(topCard(D2.id)).findByRole(
          "log",
          { name: `Messages on ${D2.id}` },
          { timeout: 3000 },
        );
        await waitFor(
          () => {
            const replies = within(log)
              .queryAllByRole("listitem")
              .filter((item) => item.dataset.from === "session");
            expect(replies.map((item) => item.textContent)).toEqual([
              expect.stringContaining(REPLY),
            ]);
          },
          { timeout: 3000 },
        );
        expect(within(log).getByText(QUESTION)).toBeInTheDocument();
      },
    );

    await step(
      `4. Overturn D-2 (${D2.id}) to its other option and post the outcome with a summary`,
      `${D2.id} leaves the pile, chooses "${D2.options[1]}", and its summary is recorded on the decision`,
      owners(["reviewControls", "waitingRead", "controlQueue", "thread"], ["controls", "reducer"]),
      async () => {
        const card = topCard(D2.id);
        const other = D2.options.find((option) => option !== D2.chosen) ?? "";
        await user.click(
          within(within(card).getByRole("group", { name: `Overturn ${D2.id} with` })).getByRole(
            "button",
            { name: `Overturn: ${other}` },
          ),
        );
        await requestAnswered(
          journey.server,
          bench.id,
          "POST",
          `delivery/decisions/${D2.id}/overturn`,
          202,
        );

        const controls = await tooling.readControls();
        const overturn = findControl(controls, "overturn", D2.id);
        expect(overturn, `no overturn control in ${JSON.stringify(controls)}`).toBeDefined();
        expect(overturn?.body).toMatchObject({ option: other });

        await tooling.post([
          tooling.event(
            "review.outcome",
            {
              decision_id: D2.id,
              status: "overturned",
              chosen: other,
              summary: SUMMARY,
              control_seq: overturn?.control_seq,
            },
            DECIDING_UNIT,
          ),
        ]);
        await waitFor(() => expect(pileCards()).toEqual([GATE]), { timeout: 3000 });
        expect(screen.getByTestId(`review-summary-${D2.id}`)).toHaveTextContent(SUMMARY);
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.decisionsById[D2.id]?.chosen).toBe(other);
        expect(snapshot.decisionsById[D2.id]?.review).toMatchObject({
          status: "overturned",
          summary: SUMMARY,
        });
      },
    );

    await step(
      "5. Open the sitting from the gate card and confirm the provisional mark",
      `the sitting of ${GATE} opens, and ${GATE_CASE}'s mark is in test-results.json as passed with the operator, ${OPERATOR.name}, as author`,
      owners(["provisional", "provisionalRules", "surfaces"], ["sittingMarks"]),
      async () => {
        const card = topCard(GATE);
        expect(within(card).getByTestId(`provisional-mark-badge-${GATE_CASE}`)).toHaveTextContent(
          "Met · provisional",
        );
        await user.click(within(card).getByRole("button", { name: "Open sitting" }));
        await requestAnswered(journey.server, bench.id, "POST", "delivery/sittings", 201);
        await waitFor(
          () =>
            expect(screen.getByRole("tab", { name: /test bench/i })).toHaveAttribute(
              "aria-selected",
              "true",
            ),
          { timeout: 3000 },
        );
        const list = await screen.findByRole(
          "list",
          { name: `Escalated cases of gate ${GATE}` },
          { timeout: 3000 },
        );
        const row = within(list)
          .getAllByTestId("sitting-case")
          .find((c) => c.dataset.caseId === GATE_CASE);
        if (row === undefined) throw new Error(`the sitting lists no case ${GATE_CASE}`);
        // The chosen case shows in the Case panel, on the TestBench case surface.
        await user.click(within(row).getByRole("button"));
        const sittingCase = screen.getByRole("region", { name: `Case ${GATE_CASE}` });
        await user.click(within(sittingCase).getByRole("button", { name: `Confirm ${GATE_CASE}` }));
        await requestAnswered(
          journey.server,
          bench.id,
          "PUT",
          `testbench/cases/${GATE_CASE}/status`,
          200,
        );
        await waitFor(
          () =>
            expect(
              within(sittingCase).getByTestId(`provisional-mark-badge-${GATE_CASE}`),
            ).toHaveTextContent("Met · confirmed"),
          { timeout: 3000 },
        );

        const results = readResults(bench);
        expect(results.caseResults[GATE_CASE]?.statusOverride).toMatchObject({
          status: "passed",
          author: OPERATOR,
        });
      },
    );

    await step(
      "6. Post gate.confirmed and the closing review state, then approve the delivery",
      "the review closes with nothing waiting, and the approval request returns 202",
      owners(["provisional", "provisionalRules", "reviewCards"], ["lifecycle", "controls"]),
      async () => {
        await tooling.post([
          tooling.event(
            "gate.confirmed",
            { gate_id: GATE, cases: [GATE_CASE], status: "passed" },
            DECIDING_UNIT,
          ),
          tooling.event("review.opened", { trigger: `${GATE} confirmed`, unreviewed: [] }),
        ]);
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.review.status, "the review did not close").toBe("none");
        expect(snapshot.gatesById[GATE]?.gate.status).toBe("passed");

        await user.click(screen.getByRole("tab", { name: /delivery/i }));
        // The tab opens on the map: the pile is in the decisions view, and
        // Approve in the cost, health and controls view.
        await openDecisionsView(user);
        await waitFor(() => expect(pileCards()).toEqual([]), { timeout: 3000 });
        await returnToMap(user);
        await openCostView(user);
        await waitFor(() => expect(approveButton()).toBeEnabled(), { timeout: 8000 });
        await user.click(approveButton());
        await requestAnswered(journey.server, bench.id, "POST", "delivery/approve", 202);
        const approved = await readSnapshot(bench.id);
        expect(approved.controls.filter((c) => c.kind === "approval")).toHaveLength(1);
      },
    );

    await step(
      "6. Post gate.confirmed and the closing review state, then approve the delivery: the terminal",
      "the terminal was not opened for any step: its tab was never selected, and the delivery session took no input",
      owners(["reviewControls", "thread", "provisional", "provisionalRules"], ["launcher"]),
      () => {
        expect(terminalTabSelected.filter((entry) => entry.selected)).toEqual([]);
        expect(terminalTabSelected).toHaveLength(6);
        const sessions = getSessions(PROJECT_ID, bench.id);
        expect(sessions.map((s) => s.id)).toEqual(journey.server.sessions.map((s) => s.id));
        for (const session of sessions) {
          expect(getSessionInputCount(session.id), `the input count of session ${session.id}`).toBe(
            0,
          );
        }
        for (const pty of journey.server.processes) {
          expect(pty.written).toEqual([]);
        }
      },
    );
  }, 60_000);
});
