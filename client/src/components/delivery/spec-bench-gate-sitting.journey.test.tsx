/// <reference types="node" />
//
// Integration-level E2E test for the journey "Operator sits an escalated gate
// from call to close" (SB-TC-068, SB-FR-023, SB-FR-024, SB-FR-025, SB-FR-026,
// SB-FR-027, SB-US-009). It asserts the authoritative e2e_flow case SB-TC-068
// step for step, so a divergence is integration drift and not a
// re-specification.
//
// What runs for real on the client: the bench page (BenchDetail with the real
// Delivery tab and the real Test bench tab of the Spec Bench, with the
// sitting's phases, its Open and Close controls, and each escalated case on
// the TestBench case surface with its status control, its Not met evidence
// form and its Stage control), the real React Query hooks, the real `lib/api`
// request layer, the real notification stream hook, which shows each
// action-needed notification through the desktop bridge, and the real
// deep-link hook, which follows the link of a clicked notification.
//
// What runs for real on the server: every route whose answer a step asserts,
// mounted in-process on an express app as server/index.ts mounts it and reached
// through supertest, as the route suites do:
//   - server/routes/benches.ts creates the bench in launch mode and hands it to
//     the real session launcher (server/services/delivery-session-launcher.ts),
//     which mints the token in the real registry and builds the launch
//     descriptor;
//   - server/routes/delivery-hooks.ts takes the fake tooling's events, checks
//     the token, appends them to the event log and, on gate.reached, starts the
//     preparation of the gate's sitting through the real gate pin service
//     (server/services/gate-pin.ts): it pins the gate commit on a detached
//     worktree, restarts the components from the pin, smoke-checks the build
//     on the bench's port, and raises the bench's delivery-sitting notification
//     through the real notification service;
//   - server/routes/delivery.ts answers the snapshot with the sitting, opens
//     the prepared sitting and closes it through the same gate pin service, and
//     reads the cross-check through the real loader over real git;
//   - server/routes/testbench.ts serves the sitting's plan, replays a case's
//     state recipe in the pin through the real replayer
//     (server/services/state-recipe-replay.ts), and takes the operator's marks
//     through the real Spec Bench provider
//     (server/lib/specbench-testbench-adapter.ts) and the real results writer,
//     which stamps the operator's git identity as the author in the workspace's
//     test-results.json; a Not met mark files a fix unit below the gate, read
//     from the spec's work-units.json by the real work-unit loader, through
//     the real fix-issue filer (server/services/fix-issue-filer.ts) and the
//     real tracker-action gateway (server/services/tracker-action-gateway.ts).
//
// Git is real: the project checkout is a git repository with one branch per
// unit, each with its own build.txt, and the bench workspace is a worktree of it
// on main, whose build.txt is the live build. The gate pin is a git worktree
// at B's commit, the gate commit, so it holds B's build.txt. The operator's git
// identity is the checkout's own user.name and user.email. The project has no
// github.com `origin`, so the cross-check consults no GitHub.
//
// The build is real too: a local HTTP server on the bench's port serves the
// build.txt of the root its component was last started from, so the smoke check
// probes a real URL, and the test reads which build is live from it.
//
// The stand-ins below those routes are in `client/src/test/spec-bench-server.ts`.
//
// The Spec Bench is set up from `fixture-spec` in launch mode before the
// journey starts, with its live build up from the workspace. Started, the fake
// delivery tooling writes the record into the bench workspace with A, B and D
// done and C running, each unit on its branch at its head, the plan, the
// results, and the spec's work-units.json, which names the tracker issue of the
// gate after B. A state recipe names the commit it was recorded at, so it
// cannot sit inside the gate commit it names: the tooling records the first
// case's recipe in the pin checkout, beside the delivery record's folder, once
// the pin is in place.
//
// Failure-output contract: each SB-TC-068 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import "../../test/server-terminal-stub";
import {
  journeyRecord,
  WorkspaceTooling,
  declareServerJourney,
  readSnapshot,
  setUpSpecBench,
  requestAnswered,
  RouboServer,
  TESTBENCH_ROUTE,
  routeServices,
  initUnitRepository,
  readResults,
  verifyFiles,
  type ServerPlace,
  type UnitId,
} from "../../test/spec-bench-server";
import { registerSpecbenchTestbenchAdapter } from "../../../../server/lib/specbench-testbench-adapter.js";
import { specbenchVariantHost } from "../../../../server/lib/specbench-variant-host.js";
import { computePlanHash } from "../../../../server/lib/testbench-store.js";
import testbenchRouter from "../../../../server/routes/testbench.js";
import {
  forgetGateSittingWatches,
  whenGateSittingPrepared,
} from "../../../../server/services/gate-pin.js";
import {
  SPEC_FOLDER,
  SPEC_SLUG,
  journeySteps,
  ownersOf,
  renderBenchPage,
  fixturePlan,
} from "../../test/spec-bench-journey";
import { git } from "../../../../shared/test/git";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench, ComponentStatus } from "@roubo/shared";
import { type DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import {
  STATE_RECIPE_SCHEMA_ID,
  STATE_RECIPE_SCHEMA_VERSION,
  type StateRecipe,
} from "@roubo/shared/state-recipe-contract";
import { WORK_UNITS_SCHEMA_ID, WORK_UNITS_SCHEMA_VERSION } from "@roubo/shared/work-units-contract";
import { declareIntegrationTest } from "../../test/integration-test";

// The fetch of the test process, kept before the client's fetch is stubbed: the
// smoke check, the recipe's http step and the test itself reach the build
// server with it.
const realFetch = globalThis.fetch;

// A call that the tracker-action gateway makes to the integration plugin.
interface TrackerCall {
  pluginId: string;
  method: string;
  params: unknown;
}

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// OWNERS holds exactly the six slices of this journey's blocked-by set, each
// named by the exact title of its issue, and every step names the ones whose
// code it crosses:
//   - hostResolver owns each step that resolves the Spec Bench host: the steps
//     that start or stop the components at the root the variant host's
//     componentRoot names (1, 3 and 6) and the steps that reach the testbench
//     routes through the TestbenchHostResolver (2 to 5);
//   - contracts owns step 4, whose recipe is read against the state recipe
//     contract.
// OUTSIDE_BLOCKED_BY names the slices a step also crosses that are not in the
// blocked-by set; the failure output labels them apart.
const OWNERS = {
  contracts: "'Delivery control and state recipe contracts'",
  hostResolver: "'TestbenchHostResolver replaces the four testbench variant guards'",
  pin: "'Gate pin service: detached worktree at the gate commit on the bench ports'",
  call: "'Call the operator to a gate only after the build is live and smoke-checked'",
  adapter: "'Specbench testbench adapter: marks on TestBench surfaces, evidence and fix units'",
  stage: "'State recipe replay through the stage route under the commit guard'",
} as const;

// Not from the blocked-by set: slices the journey also crosses.
const OUTSIDE_BLOCKED_BY = {
  contract: "delivery observation contract in shared with generated schema and drift coverage",
  reducer: "delivery reducer and selectors shared by server and client",
  ingest: "token-gated event ingest, sequence checks and the delivery stream frame",
  launcher: "record loader, token registry and session launcher for launch and attach",
} as const;

// ── Fixture project, repository, record and recipe (SB-TC-068 preconditions) ──

// The operator, as the checkout's git identity names them.
const OPERATOR = { name: "Ada Operator", email: "ada@example.test" };

// The build each checkout serves: the workspace's live build on main, and the
// build of each unit's commit.
const LIVE_BUILD = "live build on main";
const UNIT_BUILD: Record<UnitId | "main", string> = {
  main: LIVE_BUILD,
  A: "build of unit A",
  B: "build of unit B at the gate commit",
  C: "build of unit C",
  D: "build of unit D",
};

// The gate after B, escalated with two cases, and the gate after C's case.
const GATE = "gate-after-b";
const FIRST_CASE = "FX-TC-001";
const SECOND_CASE = "FX-TC-002";
const OTHER_GATE_CASE = "FX-TC-003";
const CASES = [FIRST_CASE, SECOND_CASE, OTHER_GATE_CASE];
const NOTE = "The banner never shows after the reload.";

// The gate's tracker issue, which the spec's work-units.json names, and the fix
// issue the tracker mints below it.
const GATE_TRACKER = {
  system: "github",
  ref: "12",
  url: "https://github.com/example/fixture/issues/12",
  blocked_by_refs: [],
} as const;
const GATE_REF = "example/fixture#12";
const FIX_REF = "example/fixture#13";

// The one component of the bench, and what the first case's recipe stages.
const COMPONENT = "web";
const STAGED_FILE = "state.txt";
const OBSERVATION = "The banner reads staged";

// The spec's work-units.json: the gate after B as a verify unit with its
// tracker issue.
const workUnits = {
  $schema: WORK_UNITS_SCHEMA_ID,
  schemaVersion: WORK_UNITS_SCHEMA_VERSION,
  specSlug: SPEC_SLUG,
  units: [
    {
      id: GATE,
      title: "Verify the gate after B",
      type: "task",
      kind: "verify",
      description: "The gate after B",
      acceptance_criteria: [],
      depends_on: [],
      covers: [],
      implements: {
        requirement_ids: [],
        user_story_ids: [],
        test_case_ids: [FIRST_CASE, SECOND_CASE],
      },
      tracker: GATE_TRACKER,
    },
  ],
};

let heads: Record<UnitId, string>;

// The conformant record fixture of four units A, B, C and D, a stack of A, B
// and C, and gates after B and after C, as the session writes it: A, B and D
// are done, C runs, each unit is on its branch at its head, and neither gate
// is decided yet.
function initialRecord(planHash: string): DeliveryRecord {
  return journeyRecord({
    planHash,
    heads,
    units: { A: "done", B: "done", C: "running" },
    gates: { [GATE]: { cases: [FIRST_CASE] }, "gate-after-c": { cases: [OTHER_GATE_CASE] } },
  });
}

// The first case's state recipe, recorded at the gate commit: it writes the
// staged state into the checkout, checks that the build answers, and asks the
// operator to open it.
function firstCaseRecipe(buildUrl: string): StateRecipe {
  return {
    $schema: STATE_RECIPE_SCHEMA_ID,
    schemaVersion: STATE_RECIPE_SCHEMA_VERSION,
    caseId: FIRST_CASE,
    unitId: "B",
    commit: heads.B,
    requires: [],
    steps: [
      { kind: "command", command: `printf staged > ${STAGED_FILE}` },
      { kind: "http", method: "GET", url: buildUrl, expectedStatus: 200 },
      { kind: "open-url", url: buildUrl },
    ],
    observation: { description: OBSERVATION, url: buildUrl },
  };
}

// ── The build ──
//
// The bench's one component: a local HTTP server on the bench's port, which
// serves the build.txt of the root the component was last started from, and
// answers 503 while it is stopped.
class BuildServer {
  root: string | undefined;
  private readonly server = http.createServer((_req, res) => {
    const root = this.root;
    if (root === undefined) {
      res.statusCode = 503;
      res.end("stopped");
      return;
    }
    res.statusCode = 200;
    res.end(readFileSync(join(root, "build.txt"), "utf8").trim());
  });

  async listen(): Promise<number> {
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    return (this.server.address() as AddressInfo).port;
  }

  close(): Promise<void> {
    return new Promise((done) => this.server.close(() => done()));
  }
}

// Write a state recipe into the spec folder of a checkout, as the tooling does.
function recordRecipe(checkoutPath: string, recipe: StateRecipe): void {
  const folder = join(checkoutPath, SPEC_FOLDER, "state-recipes");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${recipe.caseId}.json`), `${JSON.stringify(recipe, null, 2)}\n`);
}

// What the live build on a port answers.
async function readBuild(url: string): Promise<string> {
  const res = await realFetch(url);
  const text = await res.text();
  if (res.status !== 200) throw new Error(`the build at ${url} answered ${res.status}: ${text}`);
  return text;
}

// The precondition: a Spec Bench set up from fixture-spec in launch mode, its
// session launched with the token, its record written and conformant, and its
// live build up from the workspace on the bench's port.
async function setUpWithLiveBuild(tooling: WorkspaceTooling): Promise<Bench> {
  const planHash = computePlanHash(plan);
  const bench = await setUpSpecBench(journey, tooling, initialRecord(planHash), {
    files: { ...verifyFiles(plan, planHash), "work-units.json": workUnits },
  });

  const snapshot = await readSnapshot(bench.id);
  expect(snapshot.sitting, "precondition: the bench has a sitting already").toBeUndefined();
  expect(await readBuild(journey.server.buildUrl), "precondition: the live build is not up").toBe(
    LIVE_BUILD,
  );
  return bench;
}

// The worktrees git lists for the checkout's repository.
function worktreePaths(): string[] {
  return git(journey.checkout, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

function testBenchTab(): HTMLElement {
  return screen.getByRole("tab", { name: /test bench/i });
}

// The phase the sitting's banner reads.
function sittingPhase(): string | undefined {
  const banner = within(screen.getByTestId("specbench-testbench")).getByRole("region", {
    name: `Gate ${GATE} sitting`,
  });
  return banner.dataset.state;
}

function sittingCases(): HTMLElement[] {
  const list = screen.getByRole("list", { name: `Escalated cases of gate ${GATE}` });
  return within(list).getAllByTestId("sitting-case");
}

// Chooses a case in the sitting's Cases list and returns the Case panel that
// shows it on the TestBench case surface.
async function openSittingCase(
  user: ReturnType<typeof userEvent.setup>,
  caseId: string,
): Promise<HTMLElement> {
  const found = sittingCases().find((item) => item.dataset.caseId === caseId);
  if (found === undefined) throw new Error(`the sitting lists no case ${caseId}`);
  await user.click(within(found).getByRole("button"));
  return screen.getByRole("region", { name: `Case ${caseId}` });
}

// The fixture project with its one component, on its own port, over the
// workspace of the bench. The tracker of the project mints the fix issue on
// `createIssue`, and takes the block link on `addBlockedBy`.
class GateSittingServer extends RouboServer {
  /** Each stop and start of the components, with the root it ran at, in order. */
  componentCalls: { action: "stop" | "start"; root: string; names: string[] }[] = [];
  /** Each call of the tracker-action gateway to the integration plugin. */
  trackerCalls: TrackerCall[] = [];
  private readonly build = new BuildServer();
  buildPort = 0;

  constructor(private readonly place: ServerPlace) {
    super(place, {
      mount: { router: testbenchRouter, route: TESTBENCH_ROUTE },
    });
    routeServices.stopComponents = (projectId, benchId) => this.stopComponents(projectId, benchId);
    routeServices.startComponents = (projectId, benchId, names) =>
      this.startComponents(projectId, benchId, names);
    routeServices.trackerPluginId = "github-com";
    routeServices.invokePlugin = (pluginId, method, params) => {
      if (method !== "createIssue" && method !== "addBlockedBy") return undefined;
      this.trackerCalls.push({ pluginId, method, params });
      if (method === "addBlockedBy") return undefined;
      return { ref: FIX_REF, url: "https://github.com/example/fixture/issues/13" };
    };
  }

  async start(): Promise<this> {
    this.buildPort = await this.build.listen();
    return this;
  }

  get buildUrl(): string {
    return `http://127.0.0.1:${this.buildPort}/`;
  }

  override async close(): Promise<void> {
    await super.close();
    routeServices.stopComponents = undefined;
    routeServices.startComponents = undefined;
    routeServices.trackerPluginId = undefined;
    routeServices.invokePlugin = undefined;
    await this.build.close();
  }

  // The build on the port of the bench is a real server: the smoke check and
  // the http step of a recipe reach it.
  override fetch(input: RequestInfo | URL, init?: RequestInit) {
    const { host } = new URL(String(input), "http://localhost");
    return host === `127.0.0.1:${this.buildPort}`
      ? realFetch(input, init)
      : super.fetch(input, init);
  }

  protected override benchFields(): Partial<Bench> {
    return {
      ports: { [COMPONENT]: this.buildPort },
      components: {
        [COMPONENT]: { name: COMPONENT, status: "stopped", setupComplete: true } as ComponentStatus,
      },
    };
  }

  // The live build starts from the workspace of the bench.
  protected override async provision(bench: Bench): Promise<void> {
    await super.provision(bench);
    this.startComponents(bench.projectId, bench.id, [COMPONENT]);
  }

  private benchOf(projectId: string, benchId: number): Bench {
    const bench = this.benches.find((b) => b.projectId === projectId && b.id === benchId);
    if (bench === undefined) throw new Error(`the bench manager holds no bench ${benchId}`);
    return bench;
  }

  private stopComponents(projectId: string, benchId: number): void {
    const bench = this.benchOf(projectId, benchId);
    const root = specbenchVariantHost.componentRoot(bench);
    this.componentCalls.push({ action: "stop", root, names: Object.keys(bench.components) });
    for (const status of Object.values(bench.components)) {
      status.status = "stopped";
      status.url = undefined;
    }
    this.build.root = undefined;
  }

  // A start runs the component from the root that the Spec Bench variant host
  // names, on the port of the bench.
  private startComponents(projectId: string, benchId: number, names: string[]): Bench {
    const bench = this.benchOf(projectId, benchId);
    const root = specbenchVariantHost.componentRoot(bench);
    this.componentCalls.push({ action: "start", root, names: [...names] });
    for (const name of names) {
      const status = bench.components[name];
      if (status === undefined) continue;
      status.status = "running";
      status.error = undefined;
      status.url = `http://127.0.0.1:${bench.ports[name]}/`;
    }
    this.build.root = root;
    return bench;
  }
}

const plan = fixturePlan(Object.fromEntries(CASES.map((id) => [id, "FX-FR-001"])));
const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney({
  desktop: true,
  checkout: (checkout) => {
    heads = initUnitRepository(checkout, { operator: OPERATOR, build: UNIT_BUILD });
  },
  server: (at) => new GateSittingServer(at).start(),
});
const step = journeySteps("SB-TC-068", () => journey.server.unrouted);

beforeAll(() => registerSpecbenchTestbenchAdapter());
beforeEach(() => forgetGateSittingWatches());
afterEach(() => forgetGateSittingWatches());

declareIntegrationTest();

describe("Spec Bench gate sitting journey", () => {
  it("SB-TC-068: Operator sits an escalated gate from call to close", async () => {
    const user = userEvent.setup();
    const tooling = new WorkspaceTooling();
    journey.server.setLaunchExecutor((descriptor) => tooling.launched(descriptor));
    const bench = await setUpWithLiveBuild(tooling);
    const workspace = bench.workspacePath;
    const pinPath = `${workspace}-pin`;
    renderBenchPage(bench.id, { deepLinks: true });
    await waitFor(
      () =>
        expect(screen.getByRole("tab", { name: /delivery/i })).toHaveAttribute(
          "aria-selected",
          "true",
        ),
      { timeout: 3000 },
    );
    expect(testBenchTab()).toHaveAttribute("aria-selected", "false");

    // Step 1 is a setup step: the gate after B is escalated with two cases and
    // reached, and the server brings its build up at the gate commit.
    await step(
      `1. Post gate.reached for ${GATE} with two escalated cases and bring the build up`,
      `the event endpoint accepts the batch, and the preparation of the sitting of ${GATE} settles`,
      owners(["call", "pin", "hostResolver"], ["ingest", "reducer", "launcher"]),
      async () => {
        await tooling.post([
          tooling.event("gate.changed", {
            gate_id: GATE,
            status: "escalated",
            cases: [FIRST_CASE, SECOND_CASE],
          }),
          tooling.event("gate.reached", { gate_id: GATE }, "B"),
        ]);
        await whenGateSittingPrepared(bench);
        // The tooling records the first case's recipe at the gate commit, in
        // the pin.
        recordRecipe(pinPath, firstCaseRecipe(journey.server.buildUrl));
      },
    );

    await step(
      "2. Click the sitting notification",
      `a "Gate ready to sit" notification names ${GATE}, and clicking it opens the Test bench tab on the sitting of ${GATE} in its Ready to sit phase`,
      owners(["call", "adapter", "hostResolver"], ["reducer"]),
      async () => {
        await waitFor(
          () =>
            expect(journey.bridge.shown).toContainEqual(
              expect.objectContaining({
                title: "Gate ready to sit",
                body: `Gate ${GATE} is ready to sit: its build is live and smoke-checked`,
              }),
            ),
          { timeout: 5000 },
        );
        const called = journey.bridge.shown.filter((shown) => shown.title === "Gate ready to sit");
        expect(called, "the operator was called to the gate more than once").toHaveLength(1);
        const held = (journey.server.benches[0]?.notifications ?? []).filter(
          (n) => n.type === "delivery-sitting",
        );
        expect(held.map((n) => n.dedupeKey)).toEqual([GATE]);

        journey.bridge.followLink(called[0].routeTo ?? "");
        await waitFor(
          () =>
            expect(testBenchTab(), "the link did not open the Test bench tab").toHaveAttribute(
              "aria-selected",
              "true",
            ),
          { timeout: 3000 },
        );
        const sitting = await screen.findByTestId("specbench-testbench", {}, { timeout: 3000 });
        expect(
          await within(sitting).findByRole("heading", { name: `Gate ${GATE}` }, { timeout: 3000 }),
        ).toBeInTheDocument();
        await waitFor(() => expect(sittingPhase()).toBe("ready"), { timeout: 3000 });
        expect(within(sitting).getByRole("button", { name: "Open the sitting" })).toBeEnabled();
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.sitting).toMatchObject({
          gateId: GATE,
          state: "ready",
          smokeCheck: { passed: true },
        });
      },
    );

    await step(
      "3. Click Open sitting",
      `the pin is created at ${pinPath} on the gate commit ${heads.B}, the build restarts from it on the bench port ${String(journey.server.buildPort)}, and the two cases ${FIRST_CASE} and ${SECOND_CASE} rise in one after the other`,
      owners(["pin", "call", "adapter", "hostResolver"]),
      async () => {
        await user.click(screen.getByRole("button", { name: "Open the sitting" }));
        await requestAnswered(journey.server, bench.id, "POST", "delivery/sittings", 201);
        await waitFor(() => expect(sittingPhase()).toBe("open"), { timeout: 3000 });

        // The pin: a detached worktree of the repository at the gate commit.
        expect(bench.gatePin).toMatchObject({ gateId: GATE, workspacePath: pinPath });
        expect(existsSync(pinPath), "the pin worktree is not on disk").toBe(true);
        expect(worktreePaths()).toContain(pinPath);
        expect(git(pinPath, "rev-parse", "HEAD")).toBe(heads.B);
        expect(bench.deliverySitting).toMatchObject({ gateId: GATE, state: "open" });

        // The build: stopped in the workspace, restarted from the pin, and live
        // on the bench's port with the gate commit's build.
        expect(journey.server.componentCalls).toEqual([
          { action: "start", root: workspace, names: [COMPONENT] },
          { action: "stop", root: workspace, names: [COMPONENT] },
          { action: "start", root: pinPath, names: [COMPONENT] },
        ]);
        const web = bench.components[COMPONENT];
        expect(web?.status).toBe("running");
        expect(new URL(web?.url ?? "http://invalid/").port).toBe(String(bench.ports[COMPONENT]));
        expect(await readBuild(journey.server.buildUrl)).toBe(UNIT_BUILD.B);

        // The two cases rise in, in order, 40ms apart.
        await waitFor(() => expect(sittingCases()).toHaveLength(2), { timeout: 3000 });
        const items = sittingCases();
        expect(items.map((item) => item.dataset.caseId)).toEqual([FIRST_CASE, SECOND_CASE]);
        for (const item of items) expect(item).toHaveClass("animate-rise-in");
        expect(items.map((item) => item.style.animationDelay)).toEqual(["0ms", "40ms"]);
      },
    );

    await step(
      `4. Click Stage on the first case (${FIRST_CASE})`,
      `the recipe of ${FIRST_CASE} replays in the pin, step by step, and the staged state shows: staged at the gate commit ${heads.B}, look for "${OBSERVATION}"`,
      owners(["stage", "pin", "contracts", "hostResolver"]),
      async () => {
        const item = await openSittingCase(user, FIRST_CASE);
        await user.click(within(item).getByRole("button", { name: `Stage ${FIRST_CASE}` }));
        await requestAnswered(
          journey.server,
          bench.id,
          "POST",
          `testbench/cases/${FIRST_CASE}/stage`,
          200,
        );

        const staged = await within(item).findByRole(
          "region",
          { name: `Staged state of ${FIRST_CASE}` },
          { timeout: 3000 },
        );
        expect(staged).toHaveTextContent(`${FIRST_CASE} is staged at commit ${heads.B}`);
        expect(staged).toHaveTextContent(`Look for: ${OBSERVATION}`);
        const steps = within(staged).getByRole("list", {
          name: `Steps of the state recipe of ${FIRST_CASE}`,
        });
        expect(
          within(steps)
            .getAllByRole("listitem")
            .map((li) => li.dataset.stepStatus),
        ).toEqual(["passed", "passed", "passed"]);

        // The recipe ran in the pinned checkout, not in the workspace.
        expect(readFileSync(join(pinPath, STAGED_FILE), "utf8")).toBe("staged");
        expect(existsSync(join(workspace, STAGED_FILE))).toBe(false);
      },
    );

    await step(
      `5. Mark the first case (${FIRST_CASE}) Met and the second (${SECOND_CASE}) Not met with a note`,
      `both marks land in test-results.json with the operator, ${OPERATOR.name}, as author, and a fix unit, ${FIX_REF}, is filed below ${GATE}, which shows blocked`,
      owners(["adapter", "hostResolver"]),
      async () => {
        const first = await openSittingCase(user, FIRST_CASE);
        await user.click(within(first).getByRole("button", { name: /Case status/ }));
        await user.click(await screen.findByRole("option", { name: "Passed" }));
        await requestAnswered(
          journey.server,
          bench.id,
          "PUT",
          `testbench/cases/${FIRST_CASE}/status`,
          200,
        );

        const second = await openSittingCase(user, SECOND_CASE);
        await user.click(
          within(second).getByRole("button", { name: `Mark ${SECOND_CASE} Not met with evidence` }),
        );
        const form = within(second).getByRole("form", {
          name: `Not met evidence for ${SECOND_CASE}`,
        });
        await user.type(within(form).getByRole("textbox", { name: "Note" }), NOTE);
        await user.click(within(form).getByRole("button", { name: "Mark Not met" }));
        await requestAnswered(
          journey.server,
          bench.id,
          "PUT",
          `testbench/cases/${SECOND_CASE}/status`,
          200,
        );

        // Both marks land in the workspace's test-results.json.
        const results = readResults(bench);
        expect(results.caseResults[FIRST_CASE]?.statusOverride).toMatchObject({
          status: "passed",
          author: OPERATOR,
        });
        expect(results.caseResults[SECOND_CASE]?.statusOverride).toMatchObject({
          status: "failed",
          author: OPERATOR,
        });
        expect(results.caseResults[SECOND_CASE]?.notes?.map((note) => note.text)).toContain(NOTE);

        // One fix unit is filed below the gate, for the second case only: the
        // tracker is asked to create the fix issue with the note, then to link
        // it as a blocker of the gate's issue.
        expect(journey.server.trackerCalls).toEqual([
          {
            pluginId: routeServices.trackerPluginId,
            method: "createIssue",
            params: {
              repoFullName: "example/fixture",
              title: `Fix failed verify case ${SECOND_CASE} blocking gate ${GATE_REF}`,
              body: NOTE,
            },
          },
          {
            pluginId: routeServices.trackerPluginId,
            method: "addBlockedBy",
            params: { blockedRef: GATE_REF, blockerRef: FIX_REF },
          },
        ]);
        const snapshot = await readSnapshot(bench.id);
        expect(snapshot.sitting?.fixUnitBlockers).toEqual([
          expect.objectContaining({ caseId: SECOND_CASE, fixRef: FIX_REF }),
        ]);
        expect(snapshot.sitting?.blocked, "the gate does not read blocked").toBe(true);

        // The gate shows blocked on the sitting, by the fix unit of the case.
        await waitFor(
          () =>
            expect(screen.getByTestId("delivery-gate-sitting-blocked")).toHaveTextContent(
              `Blocked by a fix unit filed for cases marked Not met: ${FIX_REF} (${SECOND_CASE})`,
            ),
          { timeout: 3000 },
        );
        expect(screen.getByRole("region", { name: `Case ${SECOND_CASE}` })).toHaveTextContent(
          `Fix unit ${FIX_REF} blocks the gate.`,
        );
      },
    );

    await step(
      "6. Click Close sitting",
      `the pin at ${pinPath} is removed, and the live build returns from the workspace on the bench port ${String(journey.server.buildPort)}`,
      owners(["pin", "call", "hostResolver"]),
      async () => {
        await user.click(screen.getByRole("button", { name: "Close the sitting" }));
        await requestAnswered(journey.server, bench.id, "DELETE", "delivery/sittings/current", 204);

        // The pin is gone, from the disk, from git and from the bench.
        expect(existsSync(pinPath), "the pin worktree is still on disk").toBe(false);
        expect(worktreePaths()).not.toContain(pinPath);
        expect(bench.gatePin).toBeUndefined();
        expect(bench.deliverySitting).toBeUndefined();

        // The build was stopped in the pin and restarted from the workspace.
        expect(journey.server.componentCalls.slice(-2)).toEqual([
          { action: "stop", root: pinPath, names: [COMPONENT] },
          { action: "start", root: workspace, names: [COMPONENT] },
        ]);
        expect(bench.components[COMPONENT]?.status).toBe("running");
        expect(await readBuild(journey.server.buildUrl)).toBe(LIVE_BUILD);

        await waitFor(
          () =>
            expect(
              within(screen.getByTestId("specbench-testbench")).getByTestId("specbench-no-sitting"),
            ).toBeInTheDocument(),
          { timeout: 3000 },
        );
        // The marks outlive the sitting.
        const results = readResults(bench);
        expect(results.caseResults[FIRST_CASE]?.statusOverride?.status).toBe("passed");
        expect(results.caseResults[SECOND_CASE]?.statusOverride?.status).toBe("failed");
      },
    );
  }, 60_000);
});
