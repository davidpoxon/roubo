/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator attaches a Spec Bench to
// a delivery started elsewhere" (SB-TC-007, SB-FR-003, SB-FR-022, SB-US-002).
// It asserts the authoritative e2e_flow case SB-TC-007 step for step, so a
// divergence is integration drift and not a re-specification.
//
// What runs for real on the client: the Benches page (BenchDashboard and
// BenchesTab with the real BenchCard and the real Set up Spec Bench dialog),
// the bench page (BenchDetail with the real Delivery tab, its health rail, map
// and lifecycle controls), the real React Query hooks, the real `lib/api`
// request layer and the real notification stream hook.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/specbench-specs.ts answers the dialog's summary, from the
//     record committed in a real git checkout at the commit that the real
//     resolveWorktreeStartCommit names for the project's worktree source
//     settings;
//   - server/routes/benches.ts creates the bench and hands it to the real
//     session launcher (server/services/delivery-session-launcher.ts), whose
//     create-time binding decides whether the bench launches anything;
//   - server/routes/delivery.ts answers the snapshot, the event reads and the
//     resume, through the real record loader over the bench's workspace, the
//     real event log and the real lifecycle check, and the resume launches
//     through the real launcher, which mints the token in the real registry and
//     builds the launch descriptor;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log, and broadcasts a delivery frame
//     through the real server/services/sse.ts.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The delivery was started elsewhere: its record is copied into the spec folder
// of the project checkout and committed there, two units in, and no session
// runs it. An attached bench launches nothing; its worktree checks the
// committed record out, so the bench reads it from its workspace. Resume
// launches the session with the record's resume argument, and the fake delivery
// tooling, handed that launch descriptor, posts its first event with the token.
//
// Failure-output contract: each SB-TC-007 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import {
  WorkspaceTooling,
  declareServerJourney,
  RouboServer,
  SPEC_SUMMARY_ROUTE,
  withPlan,
} from "../../test/spec-bench-server";
import "../../test/server-terminal-stub";
import {
  BASE,
  PROJECT_ID,
  SPEC_FOLDER,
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
import { healthChip } from "../../test/delivery-views";
import { git } from "../../../../shared/test/git";
import { deliveryEventNow } from "../../../../shared/test/delivery";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import {
  validateDeliveryRecord,
  type DeliveryRecord,
} from "@roubo/shared/delivery-observation-contract";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { fourUnitRecord } from "../../test/delivery-fixtures";

import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { returnToMap } from "../../test/delivery-views";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// OWNERS is exactly this journey's blocked-by set, named by slice title, and
// every step names at least one of them. A slice that a step also crosses but
// that sits outside the blocked-by set is labelled apart.
const OWNERS = {
  launcher: "record loader, token registry and session launcher for launch and attach (SB-FR-003)",
  controls: "control service, outbox and token-gated controls endpoint",
  lifecycle: "role matrix and lifecycle controls (SB-FR-022)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  setup: "Spec Bench variant and its set up from a spec folder (SB-FR-001)",
  health: "delivery health chip and staleness (SB-FR-019)",
  map: "delivery map graph and list views (SB-FR-010)",
  ingest: "delivery token and event ingest (SB-FR-007)",
} as const;

// ── Fixture project and record (SB-TC-007 preconditions) ──

// The conformant record fixture of four units A, B, C and D, a stack of A, B and
// C, and gates after B and after C, as a delivery started elsewhere leaves it
// two units in: A and B done, C and D pending, the lifecycle still running (the
// session ended without a pause), and the record last written an hour ago.
function twoUnitsInRecord(): DeliveryRecord {
  const record = fourUnitRecord();
  const written = new Date(Date.now() - 60 * 60_000).toISOString();
  return {
    ...record,
    units: record.units.map((unit) => ({
      ...unit,
      status: unit.id === "A" || unit.id === "B" ? "done" : "pending",
    })),
    health: { status: "ok", checked_at: written },
    lifecycle: { ...record.lifecycle, state: "running" },
    updated_at: written,
  };
}

const CHECKOUT_RECORD = join(SPEC_FOLDER, DELIVERY_RECORD_FILE);

// A copy of the record, and of the plan and the results of the spec, into the
// spec folder of the checkout's working tree.
function copyIntoCheckout(copied: DeliveryRecord): void {
  const { record, files } = withPlan(journey.modules, copied);
  for (const [name, value] of Object.entries({ [DELIVERY_RECORD_FILE]: record, ...files })) {
    const file = join(journey.checkout, SPEC_FOLDER, name);
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  }
}

// A commit of the working tree's record on the checked-out branch.
function commitCheckoutRecord(): void {
  git(journey.checkout, "add", "--", SPEC_FOLDER);
  git(journey.checkout, "commit", "-q", "-m", "delivery record");
}

// The created bench, once the real create-time binding has run: its workspace
// is provisioned and the launcher has decided whether to launch.
async function boundBench(): Promise<Bench> {
  await waitFor(() => expect(journey.server.benches).toHaveLength(1), { timeout: 3000 });
  const bench = journey.server.benches[0];
  await journey.modules.launcher.whenDeliveryBound(PROJECT_ID, bench.id);
  return bench;
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  modules: ["gitHelpers", "specbenchSpecs"],
  checkout: (checkout) => {
    git(checkout, "init", "-q", "-b", "main");
    writeFileSync(join(checkout, SPEC_FOLDER, "prd.md"), `# ${SPEC_SLUG}\n`);
    git(checkout, "add", "--", SPEC_FOLDER);
    git(checkout, "commit", "-q", "-m", "spec");
    git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(checkout, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  },
  server: ({ checkout, modules, ...at }) => {
    const server = new RouboServer(
      { checkout, modules, ...at },
      {
        mount: {
          router: modules.specbenchSpecs.default,
          route: SPEC_SUMMARY_ROUTE,
        },
        // The workspace is a worktree at the commit that the server starts a
        // bench from, so it holds what that commit holds and nothing of the
        // working tree of the checkout.
        workspace: async (bench) => {
          const start = await modules.gitHelpers.resolveWorktreeStartCommit(checkout, {
            branchFromDefault: true,
            pullLatest: true,
          });
          if (start === null) {
            bench.status = "error";
            return;
          }
          git(checkout, "worktree", "add", "-q", "-b", bench.branch, bench.workspacePath, start);
          bench.status = "active";
        },
      },
    );
    server.reads[`${BASE}/testbench/specs`] = () => ({
      specs: [discoveredFixtureSpec(checkout)],
      invalid: [],
    });
    return server;
  },
});
const step = journeySteps("SB-TC-007", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench attach journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-007: Operator attaches a Spec Bench to a delivery started elsewhere", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const record = twoUnitsInRecord();

    // Step 1 is a setup step: the delivery started elsewhere is copied into
    // the spec folder of the checkout, two units in, and committed, as a
    // delivery run elsewhere leaves it for a bench's worktree to check out.
    await step(
      "1. Copy the record fixture into fixture-spec as a delivery already two units in",
      "a conformant record at the contract version, with A and B done",
      owners(["launcher"]),
      () => {
        expect(validateDeliveryRecord(record).ok).toBe(true);
        copyIntoCheckout(record);
        commitCheckoutRecord();
        renderBenchesPage();
      },
    );

    await step(
      "2. Open Set up Spec Bench, choose Attach and pick fixture-spec",
      "the dialog shows the record's progress (2 of 4 units done) and lifecycle state (running), and says no session will be launched",
      owners(["launcher"], ["setup"]),
      async () => {
        await user.click(await findSetUpSpecBench(user));
        await waitFor(() => setupDialog());
        await user.click(choice(setupDialog(), /^attach/i));
        await pickSpec(user, setupDialog(), SPEC_SLUG);
        await waitFor(() => {
          const dialog = setupDialog();
          // The Attach tab is selected, and its Found line reads what the
          // summary found in the committed record.
          const shown = `the dialog reads "${dialog.textContent ?? ""}"`;
          expect(choice(dialog, /^attach/i), shown).toHaveAttribute("aria-selected", "true");
          const found = within(within(dialog).getByTestId("specbench-setup-summary-delivery"));
          expect(found.getByTestId("specbench-setup-summary-progress"), shown).toHaveTextContent(
            /^2 of 4 units done$/,
          );
          expect(found.getByTestId("specbench-setup-summary-lifecycle"), shown).toHaveTextContent(
            /^running$/,
          );
        });
        const note = within(setupDialog()).getByTestId("specbench-setup-attach-note");
        expect(note).toHaveTextContent(/no session will be launched/i);
      },
    );

    const benchId = await step(
      "3. Confirm and open the bench",
      "no session launches, the map shows A and B done and C pending, and the health chip reads attached",
      owners(["launcher"], ["setup", "health", "map"]),
      async () => {
        await user.click(choice(setupDialog(), /confirm|set up/i));
        const bench = await boundBench();
        expect(journey.server.createRequests.at(-1)).toMatchObject({
          variant: "specbench",
          focusedSpecPath: expect.stringContaining(SPEC_FOLDER),
          delivery: { mode: "attach" },
        });
        expect(bench.status, "the bench workspace was not provisioned").toBe("active");
        expect(journey.server.launches, "an attach launched a session").toHaveLength(0);
        expect(bench.deliveryTokenHash, "an attach minted a delivery token").toBeUndefined();
        await user.click(
          await screen.findByRole(
            "link",
            { name: new RegExp(`Bench ${bench.id}`) },
            { timeout: 3000 },
          ),
        );
        const deliveryTab = await screen.findByRole("tab", { name: /delivery/i });
        expect(deliveryTab).toHaveAttribute("aria-selected", "true");
        await waitFor(
          () => {
            expect(screen.getByTestId("unit-node-A")).toHaveAttribute("data-status", "done");
            expect(screen.getByTestId("unit-node-B")).toHaveAttribute("data-status", "done");
            expect(screen.getByTestId("unit-node-C")).toHaveAttribute("data-status", "pending");
          },
          { timeout: 3000 },
        );
        const chip = healthChip();
        expect(chip).toHaveAttribute("data-health", "attached");
        expect(chip).toHaveTextContent(/^attached$/);
        expect(chip).not.toHaveAttribute("data-tone", "active");
        return bench.id;
      },
    );

    await step(
      "4. Click Resume in the controls view",
      "the real resume route launches the session with the record's resume argument, and the health chip turns active once the first event arrives",
      owners(["lifecycle", "controls", "launcher"], ["health", "ingest"]),
      async () => {
        await user.click(screen.getByRole("button", { name: "Cost, health and controls" }));
        const controls = screen.getByRole("region", { name: "Cost, health and controls" });
        const lifecycle = within(controls).getByRole("region", { name: "Lifecycle" });
        const resume = within(lifecycle).getByRole("button", { name: "Resume" });
        await waitFor(() => expect(resume).toBeEnabled());
        await user.click(resume);
        await waitFor(() => expect(journey.server.launches).toHaveLength(1), { timeout: 3000 });
        const [launch] = journey.server.launches;
        const bench = journey.server.benches.find((b) => b.id === benchId);
        // The descriptor is the one the real launcher built for the resume.
        expect(launch.benchId).toBe(benchId);
        expect(launch.specSlug).toBe(SPEC_SLUG);
        expect(launch.workspacePath).toBe(bench?.workspacePath);
        expect(launch.descriptor.resume, "the resume argument the session launched with").toBe(
          record.delivery_id,
        );
        expect(bench?.deliverySessionId).toBe(`delivery-session-${benchId}-1`);
        // Back on the map, through the view's breadcrumb (#1620). No event has
        // arrived yet, so the chip is not active.
        await returnToMap(user);
        expect(healthChip()).not.toHaveAttribute("data-tone", "active");

        const status = await tooling.post([
          deliveryEventNow(record.last_event_seq + 1, "unit.changed", { status: "running" }, "C"),
        ]);
        expect(status).toBe(202);
        await waitFor(
          () => {
            const chip = healthChip();
            expect(chip).toHaveAttribute("data-tone", "active");
            expect(chip).toHaveAttribute("data-health", "fresh");
            expect(screen.getByTestId("unit-node-C")).toHaveAttribute("data-status", "running");
          },
          { timeout: 3000 },
        );
      },
    );
  });

  it("SB-TC-007: a record copied into fixture-spec but not committed is neither shown nor joined", async () => {
    const user = userEvent.setup();
    copyIntoCheckout(twoUnitsInRecord());
    renderBenchesPage();

    await user.click(await findSetUpSpecBench(user));
    await waitFor(() => setupDialog());
    await user.click(choice(setupDialog(), /^attach/i));
    await pickSpec(user, setupDialog(), SPEC_SLUG);
    await waitFor(() =>
      expect(
        within(setupDialog()).getByTestId("specbench-setup-summary-delivery"),
      ).toHaveTextContent(/no committed delivery record/i),
    );
    expect(within(setupDialog()).queryByTestId("specbench-setup-summary-progress")).toBeNull();

    await user.click(choice(setupDialog(), /confirm|set up/i));
    const bench = await boundBench();
    expect(bench.status, "the bench workspace was not provisioned").toBe("active");
    // The checkout's working tree holds the record, and the bench's worktree,
    // checked out from the commit, holds the spec folder without it.
    expect(existsSync(join(journey.checkout, CHECKOUT_RECORD))).toBe(true);
    expect(existsSync(join(bench.workspacePath, SPEC_FOLDER))).toBe(true);
    const read = await journey.server.fetch(`${BASE}/benches/${bench.id}/delivery`);
    expect(read.status).toBe(409);
    expect(await read.json()).toMatchObject({ code: "DELIVERY_RECORD_MISSING" });
  });
});
