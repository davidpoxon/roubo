// The server of a delivery journey: the real routers of `server/`, mounted in
// this process on an express app as `server/index.ts` mounts them, and reached
// through supertest. The stand-ins sit below the routes:
//
//   - the bench manager claims the bench and makes its workspace;
//   - the launch executor records each launch and gives its descriptor to the
//     fake delivery tooling;
//   - the notification stream writes to a fake response, which hands each frame
//     to the EventSource of the client;
//   - the plugins, the issues, the tools and the state file are stubs, as in the
//     route tests.
//
// A few reads that no step asserts have an answer in `reads`. A request that
// nothing serves gets a 404, and its name is in the text of a step that fails.
//
// Import `server-terminal-stub.ts` or `server-terminal-pty.ts` beside this
// module: it says which terminal service the server has.
import {
  DesktopBridge,
  FakeDeliveryTooling,
  PROJECT_ID,
  BASE,
  SPEC_FOLDER,
  connectClient,
  createSpecBench,
  fixturePlan,
  fixtureProject,
  openEventSource,
  requestJson,
  respond,
  type FakeEventSource,
  type JourneyServer,
  type ServerAnswer,
} from "./spec-bench-journey";
import { fourUnitRecord } from "./delivery-fixtures";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanup, waitFor } from "@testing-library/react";
import express from "express";
import request from "supertest";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { Bench, SpecBenchDecisionMode } from "@roubo/shared";
import {
  DELIVERY_CONTROLS_HOOK_PATH,
  DELIVERY_EVENT_HOOK_PATH,
  DELIVERY_RECORD_FILE,
  type DeliveryCrossCheckResponse,
  type DeliveryLaunchDescriptor,
  type DeliverySnapshotResponse,
} from "@roubo/shared/delivery-bench";
import {
  validateDeliveryRecord,
  type DeliveryEvent,
  type DeliveryRecord,
} from "@roubo/shared/delivery-observation-contract";
import {
  TEST_RESULTS_SCHEMA_ID,
  TEST_RESULTS_SCHEMA_VERSION,
  type CaseResult,
  type TestCasesPlan,
} from "@roubo/shared/testbench-contracts";
import { deliveryEventNow } from "../../../shared/test/delivery";
import { git, gitAt } from "../../../shared/test/git";
import { caseResult } from "../../../shared/test/testbench";

interface CreateBenchOptions {
  variant?: string;
  focusedSpecPath?: string;
  delivery?: { mode: string; decisionMode?: string };
}

// What the module stubs below give the routes. A test server fills it in.
const routeServices = vi.hoisted(() => {
  class BenchError extends Error {
    constructor(
      message: string,
      readonly code: string,
    ) {
      super(message);
      this.name = "BenchError";
    }
  }
  return {
    BenchError,
    benches: [] as Bench[],
    project: undefined as unknown,
    createBench: undefined as
      ((projectId: string, options: CreateBenchOptions) => Bench) | undefined,
    provisioned: new Map<number, Promise<void>>(),
    stopComponents: undefined as ((projectId: string, benchId: number) => void) | undefined,
    startComponents: undefined as
      ((projectId: string, benchId: number, names: string[]) => Bench | undefined) | undefined,
    // The integration plugin of the project. When a journey names one, it is
    // installed, it has the consent, and it can file a fix unit.
    trackerPluginId: undefined as string | undefined,
    invokePlugin: undefined as
      ((pluginId: string, method: string, params: unknown) => unknown) | undefined,
  };
});
export { routeServices };

vi.mock("../../../server/services/bench-manager.js", () => ({
  BenchError: routeServices.BenchError,
  getBench: vi.fn((projectId: string, benchId: number) =>
    routeServices.benches.find((bench) => bench.projectId === projectId && bench.id === benchId),
  ),
  getBenches: vi.fn((projectId: string) =>
    routeServices.benches.filter((bench) => bench.projectId === projectId),
  ),
  createBench: vi.fn((projectId: string, _branch?: string, options?: CreateBenchOptions) => {
    if (routeServices.createBench === undefined) throw new Error("no bench manager stand-in");
    return routeServices.createBench(projectId, options ?? {});
  }),
  whenWorkspaceProvisioned: vi.fn(
    (_projectId: string, benchId: number) =>
      routeServices.provisioned.get(benchId) ?? Promise.resolve(),
  ),
  isBenchLive: vi.fn(() => true),
  // The stop and the start of the components, which the gate pin service runs.
  stopAllComponents: vi.fn((projectId: string, benchId: number) => {
    if (routeServices.stopComponents === undefined) throw new Error("no component stand-in");
    routeServices.stopComponents(projectId, benchId);
    return Promise.resolve();
  }),
  startComponentsAndWait: vi.fn((projectId: string, benchId: number, names: string[]) => {
    if (routeServices.startComponents === undefined) throw new Error("no component stand-in");
    return Promise.resolve(routeServices.startComponents(projectId, benchId, names));
  }),
  // No component of the fixture project declares a one-time setup.
  componentHasSetup: vi.fn(() => false),
}));
vi.mock("../../../server/services/project-registry.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getProject: vi.fn(() => routeServices.project),
    resolveEnforceIssueDependencies: vi.fn(() => false),
  };
});
vi.mock("../../../server/services/tool-launcher.js", () => ({
  getResolvedTools: vi.fn(),
  executeTool: vi.fn(),
}));
vi.mock("../../../server/services/issue-assignment.js", () => ({
  createBenchAndAssignFromIssue: vi.fn(),
}));
vi.mock("../../../server/routes/plugin-route-helpers.js", () => ({
  getActivePluginOrRespond: vi.fn(),
  fetchPluginComments: vi.fn(),
  resolveActivePluginQuiet: vi.fn(),
}));
vi.mock("../../../server/services/plugin-manager.js", () => ({
  invoke: vi.fn((pluginId: string, method: string, params: unknown) =>
    Promise.resolve(routeServices.invokePlugin?.(pluginId, method, params)),
  ),
  getAgentManifests: vi.fn(() => []),
  getRecord: vi.fn(),
  getConnection: vi.fn(),
  listInstalled: vi.fn(() =>
    routeServices.trackerPluginId === undefined
      ? []
      : [
          {
            id: routeServices.trackerPluginId,
            manifest: { capabilities: { supportsCreateIssue: true, supportsBlockingLinks: true } },
          },
        ],
  ),
  HOST_API_VERSION: "1.4.0",
}));
vi.mock("../../../server/services/start-gate.js", () => ({
  assertGateOpen: vi.fn(),
  fetchIssueForStart: vi.fn(),
}));
vi.mock("../../../server/services/active-plugin.js", () => ({
  resolveActivePlugin: vi.fn(() => {
    const id = routeServices.trackerPluginId;
    return id === undefined ? undefined : { pluginId: id, integrationId: id, pageSize: 50 };
  }),
}));
vi.mock("../../../server/services/plugin-consent-state.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    hasConsent: vi.fn((pluginId: string) => pluginId === routeServices.trackerPluginId),
  };
});
vi.mock("../../../server/services/git-state.js", () => ({
  getDirtyState: vi.fn(),
}));

// ── The real modules ──

// The modules load before the first test and not with the imports of this file,
// so that each mock of the journey is in place, in whatever order it imports the
// files that hold them. The shape that the journeys use of each module is
// declared here.
const SERVER_ROOT = "../../../server";

interface LaunchRequest {
  projectId: string;
  benchId: number;
  workspacePath: string;
  specSlug: string;
  descriptor: DeliveryLaunchDescriptor;
}

// The part of an express Response that `services/sse.ts` writes to.
interface StreamResponse {
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(chunk: string): boolean;
  on(event: string, listener: () => void): void;
}

export interface TerminalSession {
  id: string;
  status: string;
}

interface RouterModule {
  default: express.Router;
}

interface CoreModules {
  benches: RouterModule;
  delivery: RouterModule;
  deliveryHooks: RouterModule & { deliveryEventBodyParser: express.RequestHandler };
  eventLog: { forgetDeliveryEventLog: () => void };
  controlOutbox: { forgetDeliveryControlMemory: () => void };
  launcher: {
    setDeliveryLaunchExecutor: (executor: {
      launch(request: LaunchRequest): Promise<{ sessionId?: string }>;
    }) => void;
    resetDeliveryLaunchExecutor: () => void;
    whenDeliveryBound: (projectId: string, benchId: number) => Promise<void>;
  };
  crossCheck: {
    DELIVERY_CROSS_CHECK_BACKSTOP_MS: number;
    DELIVERY_CROSS_CHECK_THROTTLE_MS: number;
    deliveryCrossCheckRunCount: (projectId: string, benchId: number) => number;
    readDeliveryCrossCheck: (bench: Bench) => Promise<DeliveryCrossCheckResponse>;
    whenDeliveryCrossCheckIdle: (projectId: string, benchId: number) => Promise<void>;
    forgetDeliveryCrossCheck: (projectId?: string, benchId?: number) => void;
  };
  sse: {
    addClient: (res: StreamResponse) => void;
    broadcastBenchStatus: (bench: Bench) => void;
    _resetClientsForTest: () => void;
  };
  testbenchStore: { computePlanHash: (plan: TestCasesPlan) => string };
}

const CORE: Record<keyof CoreModules, string> = {
  benches: "routes/benches.js",
  delivery: "routes/delivery.js",
  deliveryHooks: "routes/delivery-hooks.js",
  eventLog: "services/delivery-event-log.js",
  controlOutbox: "services/delivery-control-outbox.js",
  launcher: "services/delivery-session-launcher.js",
  crossCheck: "services/delivery-cross-check-loader.js",
  sse: "services/sse.js",
  testbenchStore: "lib/testbench-store.js",
};

// The modules that only some journeys load.
interface ExtraModules {
  gatePin: {
    forgetGateSittingWatches: () => void;
    whenGateSittingPrepared: (bench: Bench) => Promise<void>;
  };
  gitHelpers: {
    resolveWorktreeStartCommit: (
      repoPath: string,
      source: { branchFromDefault: boolean; pullLatest: boolean },
    ) => Promise<string | null>;
  };
  specbenchSpecs: RouterModule;
  specbenchTestbench: { registerSpecbenchTestbenchAdapter: () => void };
  terminal: {
    createSession: (
      projectId: string,
      benchId: number,
      workspacePath: string,
      projectName: string,
    ) => TerminalSession;
    getSession: (sessionId: string) => TerminalSession | undefined;
    getSessions: (projectId: string, benchId: number) => TerminalSession[];
    getSessionInputCount: (sessionId: string) => number | undefined;
    destroyAllSessions: () => void;
  };
  testbench: RouterModule;
  variantHost: { specbenchVariantHost: { componentRoot: (bench: Bench) => string } };
}

const EXTRA: Record<keyof ExtraModules, string> = {
  gatePin: "services/gate-pin.js",
  gitHelpers: "services/git-helpers.js",
  specbenchSpecs: "routes/specbench-specs.js",
  specbenchTestbench: "lib/specbench-testbench-adapter.js",
  terminal: "services/terminal.js",
  testbench: "routes/testbench.js",
  variantHost: "lib/specbench-variant-host.js",
};

export type ServerModules<Extra extends keyof ExtraModules = never> = CoreModules &
  Pick<ExtraModules, Extra>;

async function loadServerModules<Extra extends keyof ExtraModules>(
  extra: Extra[],
): Promise<ServerModules<Extra>> {
  const files = { ...CORE, ...Object.fromEntries(extra.map((name) => [name, EXTRA[name]])) };
  const loaded: Record<string, unknown> = {};
  for (const [name, file] of Object.entries(files)) {
    loaded[name] = await import(/* @vite-ignore */ `${SERVER_ROOT}/${file}`);
  }
  return loaded as unknown as ServerModules<Extra>;
}

// ── The server ──

/** Where a server runs: its modules, and the checkout of the project in the folder of the test. */
export interface ServerPlace<Extra extends keyof ExtraModules = never> {
  modules: ServerModules<Extra>;
  scratch: string;
  checkout: string;
}

/** The requests that the real routers answer. A journey that mounts one more router adds its own. */
export interface RealRoute {
  methods: string[];
  path: RegExp;
}

const REAL_ROUTES: RealRoute[] = [
  { methods: ["GET", "POST"], path: new RegExp(`^${BASE}/benches$`) },
  { methods: ["GET"], path: new RegExp(`^${BASE}/benches/\\d+$`) },
  { methods: ["DELETE"], path: new RegExp(`^${BASE}/benches/\\d+/notifications$`) },
  {
    methods: ["GET", "POST", "PUT", "DELETE"],
    path: new RegExp(`^${BASE}/benches/\\d+/delivery(/.*)?$`),
  },
  { methods: ["POST"], path: new RegExp(`^${DELIVERY_EVENT_HOOK_PATH}$`) },
  { methods: ["GET"], path: new RegExp(`^${DELIVERY_CONTROLS_HOOK_PATH}$`) },
];

export const TESTBENCH_ROUTE: RealRoute = {
  methods: ["GET", "PUT", "POST"],
  path: new RegExp(`^${BASE}/benches/\\d+/testbench(/.*)?$`),
};

export const SPEC_SUMMARY_ROUTE: RealRoute = {
  methods: ["GET"],
  path: new RegExp(`^${BASE}/specbench/specs/[^/]+/summary$`),
};

/** Make the workspace of a bench as a git worktree of `main`. */
export function worktreeOf(checkout: string) {
  return (bench: Bench): void => {
    git(checkout, "worktree", "add", "--quiet", "-b", bench.branch, bench.workspacePath, "main");
    bench.status = "active";
  };
}

interface RouboServerOptions {
  /** One more router of the server, and the requests that it answers. */
  mount?: { router: express.Router; route: RealRoute };
  /** Make the workspace of a bench, and set its status. The default is `worktreeOf`. */
  workspace?: (bench: Bench) => void | Promise<void>;
}

type SupertestMethod = (url: string) => request.Test;

export class RouboServer implements JourneyServer {
  unrouted: string[] = [];
  /** Each request of the client, as `<METHOD> <path>`. */
  requests: string[] = [];
  /** Each request that the real routers answered. */
  answered: { method: string; path: string; status: number }[] = [];
  /** The body of each request to create a bench, as the client sent it. */
  createRequests: unknown[] = [];
  /** Each launch that the real launcher handed its executor. */
  launches: LaunchRequest[] = [];
  /** The answers to the reads that no step asserts, by path. */
  reads: Record<string, () => unknown> = {
    "/api/benches": () => this.benches,
    [`${BASE}/testbench/specs`]: () => ({ specs: [], invalid: [] }),
  };
  private readonly app = express();
  private readonly routes: RealRoute[];
  private streams: FakeEventSource[] = [];
  private onLaunch: ((descriptor: DeliveryLaunchDescriptor) => void) | undefined;

  constructor(
    protected readonly at: ServerPlace,
    private readonly options: RouboServerOptions = {},
  ) {
    const { modules } = at;
    const { mount } = options;
    this.routes = mount ? [...REAL_ROUTES, mount.route] : REAL_ROUTES;
    this.app.use(DELIVERY_EVENT_HOOK_PATH, modules.deliveryHooks.deliveryEventBodyParser);
    this.app.use(express.json({ limit: "210kb" }));
    this.app.use("/api/projects", modules.benches.default);
    this.app.use("/api/projects", modules.delivery.default);
    if (mount) this.app.use("/api/projects", mount.router);
    this.app.use("/api/hooks", modules.deliveryHooks.default);
    routeServices.benches = [];
    routeServices.provisioned = new Map();
    routeServices.project = fixtureProject(at.checkout);
    routeServices.createBench = (projectId, create) => this.createBench(projectId, create);
    modules.launcher.setDeliveryLaunchExecutor({
      launch: async (launch) => {
        this.launches.push(launch);
        const sessionId = this.openSession(launch);
        this.onLaunch?.(launch.descriptor);
        return { sessionId };
      },
    });
  }

  get benches(): Bench[] {
    return routeServices.benches;
  }

  setLaunchExecutor(onLaunch: (descriptor: DeliveryLaunchDescriptor) => void): void {
    this.onLaunch = onLaunch;
  }

  /** How many times the client asked for `<METHOD> <path>`. */
  count(method: string, path: string): number {
    return this.requests.filter((made) => made === `${method} ${path}`).length;
  }

  /** Open the terminal session of a launch, and give its id. */
  protected openSession(launch: LaunchRequest): string {
    return `delivery-session-${launch.benchId}-${this.launches.length}`;
  }

  /** The terminal sessions of a bench, as its terminal list names them. */
  protected sessionsOf(_benchId: number): unknown[] {
    return [];
  }

  /** The fields of a new bench that the journey sets. */
  protected benchFields(): Partial<Bench> {
    return {};
  }

  openStream(): FakeEventSource {
    const closed: (() => void)[] = [];
    const source = openEventSource(() => {
      for (const listener of closed) listener();
    });
    this.at.modules.sse.addClient({
      setHeader: () => undefined,
      flushHeaders: () => undefined,
      write: (chunk) => {
        for (const line of chunk.split("\n")) {
          if (line.startsWith("data: ") && source.readyState === 1) {
            source.onmessage?.({ data: line.slice("data: ".length) } as MessageEvent);
          }
        }
        return true;
      },
      on: (name, listener) => {
        if (name === "close") closed.push(listener);
      },
    });
    this.streams.push(source);
    return source;
  }

  close(): void | Promise<void> {
    for (const stream of this.streams) stream.close();
    this.at.modules.launcher.resetDeliveryLaunchExecutor();
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<ServerAnswer | Response> {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname;
    this.requests.push(`${method} ${path}`);
    if (this.routes.some((route) => route.methods.includes(method) && route.path.test(path))) {
      if (method === "POST" && path === `${BASE}/benches` && typeof init?.body === "string") {
        this.createRequests.push(JSON.parse(init.body) as unknown);
      }
      const answer = await this.routed(method, `${path}${url.search}`, init);
      this.answered.push({ method, path, status: answer.status });
      return answer;
    }
    if (method === "GET") {
      const terminals = new RegExp(`^${BASE}/benches/(\\d+)/terminals$`).exec(path);
      if (terminals !== null) return respond(200, this.sessionsOf(Number(terminals[1])));
      const read = this.reads[path];
      if (read !== undefined) return respond(200, read());
    }
    this.unrouted.push(`${method} ${path}${url.search}`);
    return respond(404, { error: `The server has no ${method} ${path}`, code: "NOT_FOUND" });
  }

  // A request that the real routers answer, in this process.
  private async routed(
    method: string,
    target: string,
    init: RequestInit | undefined,
  ): Promise<ServerAnswer> {
    const agent = request(this.app) as unknown as Record<string, SupertestMethod>;
    let pending = agent[method.toLowerCase()](target);
    new Headers(init?.headers).forEach((value, name) => {
      pending = pending.set(name, value);
    });
    const res = typeof init?.body === "string" ? await pending.send(init.body) : await pending;
    return respond(res.status, res.body as unknown);
  }

  // The create of the bench manager: it claims the bench with the modes that the
  // route hands it, and makes its workspace.
  private createBench(projectId: string, options: CreateBenchOptions): Bench {
    const { checkout, scratch } = this.at;
    const folder = resolve(checkout, options.focusedSpecPath ?? "");
    if (folder !== join(checkout, SPEC_FOLDER) || !existsSync(folder)) {
      throw new routeServices.BenchError(
        `Invalid focusedSpecPath: no spec folder ${String(options.focusedSpecPath)}`,
        "INVALID_FOCUS",
      );
    }
    const id = routeServices.benches.length + 1;
    const bench: Bench = {
      id,
      projectId,
      branch: `bench-${id}`,
      workspacePath: join(scratch, "workspaces", `bench-${id}`),
      status: "preparing",
      ports: {},
      components: {},
      createdAt: new Date().toISOString(),
      provisioningSteps: [],
      teardownSteps: [],
      notifications: [],
      variant: "specbench",
      focusedSpecPath: folder,
      ...(options.delivery && {
        deliveryBindMode: options.delivery.mode as Bench["deliveryBindMode"],
      }),
      ...(options.delivery?.decisionMode !== undefined && {
        deliveryDecisionMode: options.delivery.decisionMode as Bench["deliveryDecisionMode"],
      }),
      ...this.benchFields(),
    };
    routeServices.benches.push(bench);
    routeServices.provisioned.set(id, this.provision(bench));
    return bench;
  }

  protected async provision(bench: Bench): Promise<void> {
    await (this.options.workspace ?? worktreeOf(this.at.checkout))(bench);
    this.at.modules.sse.broadcastBenchStatus(bench);
  }
}

// ── The journey ──

export interface ServerJourney<
  Server extends RouboServer,
  Extra extends keyof ExtraModules,
> extends ServerPlace<Extra> {
  server: Server;
  bridge: DesktopBridge;
}

interface ServerJourneyOptions<Server extends RouboServer, Extra extends keyof ExtraModules> {
  /** The modules of the server that the journey uses beside the core ones. */
  modules?: Extra[];
  /** Put the client in the desktop shell. */
  desktop?: boolean;
  /** Fill the checkout, which has an empty spec folder. The default is `initUnitRepository`. */
  checkout?: (checkout: string) => void;
  /** Make the server of one test. */
  server?: (at: ServerPlace<Extra>) => Server | Promise<Server>;
}

/**
 * Give each test of the file a server of its own and a client that talks to it.
 * The fields of the result are those of the test that runs.
 */
export function declareServerJourney<
  Server extends RouboServer = RouboServer,
  Extra extends keyof ExtraModules = never,
>(options: ServerJourneyOptions<Server, Extra> = {}): ServerJourney<Server, Extra> {
  const journey = {} as ServerJourney<Server, Extra>;

  beforeAll(async () => {
    journey.modules = await loadServerModules(options.modules ?? []);
  });

  beforeEach(async () => {
    localStorage.clear();
    journey.modules.eventLog.forgetDeliveryEventLog();
    journey.modules.controlOutbox.forgetDeliveryControlMemory();
    journey.modules.crossCheck.forgetDeliveryCrossCheck();
    journey.scratch = realpathSync(mkdtempSync(join(tmpdir(), "spec-bench-journey-")));
    journey.checkout = join(journey.scratch, "checkout");
    mkdirSync(join(journey.checkout, SPEC_FOLDER), { recursive: true });
    mkdirSync(join(journey.scratch, "workspaces"));
    (options.checkout ?? initUnitRepository)(journey.checkout);
    journey.server = options.server
      ? await options.server(journey)
      : (new RouboServer(journey) as Server);
    journey.bridge = new DesktopBridge();
    if (options.desktop) journey.bridge.install();
    connectClient(journey.server, fixtureProject(journey.checkout));
  });

  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    const { bridge, modules, scratch, server } = journey;
    // Each bench starts its cross-check again, so that the read holds the last
    // events and files of the test. The folder of the test goes at the end, and no
    // refresh may run git in a folder that is gone.
    const { forgetDeliveryCrossCheck, readDeliveryCrossCheck, whenDeliveryCrossCheckIdle } =
      modules.crossCheck;
    const crossChecks = await Promise.all(
      server.benches.map(async (bench) => {
        await whenDeliveryCrossCheckIdle(PROJECT_ID, bench.id);
        forgetDeliveryCrossCheck(PROJECT_ID, bench.id);
        await readDeliveryCrossCheck(bench);
        await whenDeliveryCrossCheckIdle(PROJECT_ID, bench.id);
        return readDeliveryCrossCheck(bench);
      }),
    );
    forgetDeliveryCrossCheck();
    await server.close();
    modules.sse._resetClientsForTest();
    if (options.desktop) bridge.uninstall();
    vi.unstubAllGlobals();
    modules.eventLog.forgetDeliveryEventLog();
    modules.controlOutbox.forgetDeliveryControlMemory();
    rmSync(scratch, { recursive: true, force: true });
    // A record that disagrees with its workspace sends a notification, at a time
    // that depends on the speed of the machine.
    expect(
      crossChecks.flatMap((read) => read.disagreements),
      "the record of the delivery disagrees with its workspace",
    ).toEqual([]);
  });

  return journey;
}

/** Write the record, and each of `files` as JSON beside it, into the spec folder of `root`. */
export function writeSpecFiles(
  root: string,
  record: unknown,
  files: Record<string, unknown> = {},
): void {
  const folder = join(root, SPEC_FOLDER);
  mkdirSync(folder, { recursive: true });
  for (const [name, value] of Object.entries({ [DELIVERY_RECORD_FILE]: record, ...files })) {
    writeFileSync(join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
  }
}

/** The delivery session that writes into the workspace of its bench. */
export class WorkspaceTooling extends FakeDeliveryTooling {
  private nextSeq = 0;

  /** Write the record, and each of `files` as JSON beside it, into the spec folder. */
  start(bench: Bench, record: DeliveryRecord, files: Record<string, unknown> = {}): void {
    this.held();
    const validated = validateDeliveryRecord(record);
    if (!validated.ok) {
      throw new Error(`the record fixture is not conformant: ${validated.errors.join("; ")}`);
    }
    this.nextSeq = record.last_event_seq + 1;
    writeSpecFiles(bench.workspacePath, record, files);
  }

  /** The next event of the delivery that `start` wrote. */
  event(type: string, payload: Record<string, unknown>, unitId?: string): DeliveryEvent {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    return deliveryEventNow(seq, type, payload, unitId);
  }
}

/** The snapshot of a bench, as the client reads it. */
export function readSnapshot(benchId: number): Promise<DeliverySnapshotResponse> {
  return requestJson("the snapshot read", 200, `${BASE}/benches/${benchId}/delivery`);
}

interface SetUpOptions {
  decisionMode?: SpecBenchDecisionMode;
  /** The files of the spec folder beside the record, each written as JSON. */
  files?: Record<string, unknown>;
}

/**
 * Set up the launch-mode Spec Bench of the fixture spec, and start `tooling` on
 * it with `record`. The snapshot of the bench is readable then. A journey that
 * gives no files gets those of `withPlan`.
 */
export async function setUpSpecBench(
  { modules, server }: { modules: ServerModules; server: RouboServer },
  tooling: WorkspaceTooling,
  record: DeliveryRecord,
  { decisionMode, files }: SetUpOptions = {},
): Promise<Bench> {
  const id = await createSpecBench(decisionMode);
  await modules.launcher.whenDeliveryBound(PROJECT_ID, id);
  const bench = server.benches.find((b) => b.id === id);
  if (bench === undefined) throw new Error(`the bench manager holds no bench ${id}`);
  expect(server.launches, "the launch-mode bench launched no session").toHaveLength(1);
  const written = files === undefined ? withPlan(modules, record) : { record, files };
  tooling.start(bench, written.record, written.files);
  await readSnapshot(id);
  return bench;
}

/** Wait until `server` answered a request of the client on a bench with `status`. */
export async function requestAnswered(
  server: RouboServer,
  benchId: number,
  method: string,
  route: string,
  status: number,
): Promise<void> {
  const path = `${BASE}/benches/${benchId}/${route}`;
  await waitFor(() => expect(server.answered).toContainEqual({ method, path, status }), {
    timeout: 5000,
  });
}

// ── The repository of the units ──

/** The branch of each unit of `fourUnitRecord()`. */
export const UNIT_BRANCH = { A: "fx/0-a", B: "fx/1-b", C: "fx/2-c", D: "fx/0-d" } as const;
export type UnitId = keyof typeof UNIT_BRANCH;

/** The git of the unit repository. Its commits are older than each record of a journey. */
export const unitGit = gitAt("2026-01-05T09:00:00Z");

interface UnitRepositoryOptions {
  /** The git identity of the checkout. */
  operator?: { name: string; email: string };
  /** What `build.txt` holds on `main` and on the branch of each unit. */
  build?: Record<UnitId | "main", string>;
}

/**
 * Make a repository in `checkout`, with a branch for each unit: A, B and C on
 * each other, and D on `main`. The result is the head of each branch.
 */
export function initUnitRepository(
  checkout: string,
  { operator, build }: UnitRepositoryOptions = {},
): Record<UnitId, string> {
  const commit = (at: UnitId | "main") => {
    if (build) writeFileSync(join(checkout, "build.txt"), `${build[at]}\n`);
    unitGit(checkout, "add", ".");
    unitGit(checkout, "commit", "--quiet", "--allow-empty", "-m", `Commit of ${at}`);
    return unitGit(checkout, "rev-parse", "HEAD");
  };
  const branch = (id: UnitId, from: string) => {
    unitGit(checkout, "checkout", "--quiet", "-b", UNIT_BRANCH[id], from);
    return commit(id);
  };
  unitGit(checkout, "init", "--quiet", "--initial-branch=main");
  if (operator) {
    unitGit(checkout, "config", "user.name", operator.name);
    unitGit(checkout, "config", "user.email", operator.email);
  }
  writeFileSync(join(checkout, "README.md"), "Fixture project\n");
  commit("main");
  const heads = {
    A: branch("A", "main"),
    B: branch("B", UNIT_BRANCH.A),
    C: branch("C", UNIT_BRANCH.B),
    D: branch("D", "main"),
  };
  unitGit(checkout, "checkout", "--quiet", "main");
  return heads;
}

// ── The record of the delivery ──

interface JourneyRecord {
  planHash?: string;
  /** The status of a unit. D is done without one, and each other unit waits. */
  units?: Partial<Record<UnitId, string>>;
  /** The state of a gate, by its id. A gate without a status waits. */
  gates?: Record<string, { status?: string; cases?: string[] }>;
  /** The heads of `initUnitRepository`: each unit is on its branch then. */
  heads?: Record<UnitId, string>;
}

/** The record of four units as the session writes it now, with its health checked. */
export function journeyRecord(state: JourneyRecord = {}): DeliveryRecord {
  const { planHash, units = {}, gates = {}, heads } = state;
  const record = fourUnitRecord();
  const now = new Date().toISOString();
  return {
    ...record,
    ...(planHash !== undefined && { plan_hash: planHash }),
    units: record.units.map((unit) => {
      const id = unit.id as UnitId;
      return {
        ...unit,
        status: units[id] ?? (id === "D" ? "done" : "pending"),
        ...(heads && { branch: UNIT_BRANCH[id], head: heads[id] }),
      };
    }),
    stack: {
      ...record.stack,
      gates: record.stack.gates.map((gate) => ({ ...gate, status: "pending", ...gates[gate.id] })),
    },
    health: { status: "ok", checked_at: now },
    updated_at: now,
  };
}

// ── The plan and the results of the spec ──

/** The files of a spec whose results are those of `plan`. */
export function verifyFiles(
  plan: TestCasesPlan,
  planHash: string,
  caseResults: Record<string, CaseResult> = {},
): Record<string, unknown> {
  return {
    "test-cases.json": plan,
    "test-results.json": {
      $schema: TEST_RESULTS_SCHEMA_ID,
      schemaVersion: TEST_RESULTS_SCHEMA_VERSION,
      planHash,
      caseResults,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * `record`, and the plan and the results of its spec that agree with it: each
 * case of a passed gate has passed, and no other case has a result.
 */
export function withPlan(
  { testbenchStore }: ServerModules,
  record: DeliveryRecord,
): { record: DeliveryRecord; files: Record<string, unknown> } {
  const { gates } = record.stack;
  const plan = fixturePlan(
    Object.fromEntries(gates.flatMap((gate) => gate.cases.map((id) => [id, "FX-FR-001"]))),
  );
  const planHash = testbenchStore.computePlanHash(plan);
  const passed = gates
    .filter((gate) => gate.status === "passed")
    .flatMap((gate) => gate.cases.map((id) => [id, caseResult("passed")]));
  return {
    record: { ...record, plan_hash: planHash },
    files: verifyFiles(plan, planHash, Object.fromEntries(passed)),
  };
}

interface WrittenResults {
  caseResults: Record<
    string,
    {
      statusOverride?: { status: string; author: { name: string; email: string } };
      notes?: { text: string }[];
    }
  >;
}

/** The results that the workspace of `bench` holds. */
export function readResults(bench: Bench): WrittenResults {
  const file = join(bench.workspacePath, SPEC_FOLDER, "test-results.json");
  return JSON.parse(readFileSync(file, "utf8")) as WrittenResults;
}
