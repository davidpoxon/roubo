// The gate pin of a sitting (SB-FR-024, SB-NFR-006, SB-US-009): POST
// /delivery/sittings stops the bench components, adds a detached worktree at
// the gate commit beside the workspace, prepares it (submodules, benches.setup,
// the components' one-time setup), records gatePin, restarts the components
// that ran from the pin, waits for them, smoke-checks the build they serve, and
// only then records deliverySitting and answers; DELETE
// /delivery/sittings/current reverses it; a gate commit git does not know is
// refused before anything moves.
//
// The workspace is a real git repository, so every worktree here is one git
// made, and benches.setup and the submodule update run for real in the pin.
// Only the component stop and start of the bench manager are faked: a start
// notes the component root it ran at and puts the component on a local HTTP
// server that serves the `build.txt` of that root, so the smoke check probes a
// real URL.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, ComponentStatus, PersistedBench, RouboConfig } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
} from "@roubo/shared/delivery-observation-contract";

// The smoke check waits between two tries of a URL through this function, and
// nothing else in the server imports it. Here it keeps the wait that was asked
// for and does not wait, so no test waits the retry time of the smoke check.
const smokeRetry = vi.hoisted(() => ({ waits: [] as number[] }));

vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: (ms: number): Promise<void> => {
    smokeRetry.waits.push(ms);
    return Promise.resolve();
  },
}));

// A start and a stop of a component leave the server, so they are stand-ins.
vi.mock("../services/bench-manager.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/bench-manager.js")>()),
  stopAllComponents: vi.fn(),
  startComponentsAndWait: vi.fn(),
}));

import * as benchManager from "../services/bench-manager.js";
import { forgetDeliveryControlMemory } from "../services/delivery-control-outbox.js";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import {
  forgetDeliveryCrossCheck,
  setDeliveryCrossCheckDeps,
} from "../services/delivery-cross-check-loader.js";
import { specbenchVariantHost } from "../lib/specbench-variant-host.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import * as stateService from "../services/state.js";
import {
  forgetGateSittingWatches,
  recheckGateSitting,
  resumeGateSittingWatches,
  SMOKE_RECHECK_MS,
  whenGateSittingPrepared,
} from "../services/gate-pin.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import router from "./delivery.js";
import {
  type UnitId,
  BEFORE_UPDATE,
  crossCheckRecord,
  gitAnswer,
  githubAnswer,
  writeCrossCheckSpec,
} from "../test/delivery-crosscheck-fixture.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useRepository } from "../test/repository.js";
import { useStreamedFrames } from "../test/sse-frames.js";

const TOKEN = "delivery-token-for-the-gate-pin";

// The marker benches.setup writes in the directory it runs in.
const SETUP_MARKER = ".bench-setup-ran";

const GATES = [
  {
    id: "gate-after-b",
    after: ["A", "B"],
    status: "passed",
    cases: ["FX-TC-001", "FX-TC-002"],
  },
  {
    id: "gate-after-c",
    after: ["C"],
    status: "provisional",
    cases: ["FX-TC-003"],
    provisionalCases: [
      { case: "FX-TC-003", mark: "met", evidence: "The suite row passed.", confirmed: false },
    ],
  },
];

const live = useLiveProjects();
const frames = useStreamedFrames();
let tmp: string;
let workspace: string;
let pin: string;
let specFolder: string;
let bench: Bench;
let app: express.Express;
// The head each unit's record entry names, and the one git reports for its
// branch to the cross-check.
let recordHead: Record<UnitId, string>;
let gitHead: Record<UnitId, string>;
// The commits of the workspace, oldest first.
let commits: string[];
// The component root each faked start and stop ran at, in order.
let componentCalls: string[];
// The component names each faked start was asked for.
let startedNames: string[][];
// The one-time setup flag of each component as a faked start found it.
let setupAtStart: Record<string, boolean>[];
// Whether the setup marker was in the root a faked start ran at.
let setupRanBeforeStart: boolean[];
// How a faked start ends, and what the build server answers.
let startOutcome: "running" | "error";
let serverStatus: number;
// A faked start waits for this, when set, after it noted its call.
let holdStart: Promise<void> | undefined;
let startEntered: (() => void) | undefined;
let server: http.Server;
let serverUrl: string;
const base = "/api/projects/demo/benches/1/delivery";

function run(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "protocol.file.allow=always",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

// Writes `build.txt` with `content` in `cwd` and commits it, returning the commit.
function commitBuild(content: string, cwd = workspace): string {
  fs.writeFileSync(path.join(cwd, "build.txt"), `${content}\n`);
  run(cwd, "add", "build.txt");
  run(cwd, "commit", "-q", "-m", content);
  return run(cwd, "rev-parse", "HEAD");
}

const copyWorkspace = useRepository((repository) => {
  run(repository, "init", "-q", "-b", "main", "--template=");
  return ["one", "two", "three"].map((content) => commitBuild(content, repository));
});

function writeSpec(): void {
  writeCrossCheckSpec(specFolder, { gates: GATES, heads: recordHead });
}

// The worktrees git lists for the workspace's repository: path to HEAD, with
// `detached` noted.
function worktrees(): Map<string, { head: string; detached: boolean }> {
  const list = new Map<string, { head: string; detached: boolean }>();
  for (const block of run(workspace, "worktree", "list", "--porcelain").split("\n\n")) {
    const lines = block.split("\n");
    const where = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    const head = lines.find((l) => l.startsWith("HEAD "))?.slice("HEAD ".length);
    if (where !== undefined && head !== undefined) {
      list.set(where, { head, detached: lines.includes("detached") });
    }
  }
  return list;
}

function componentStatus(): ComponentStatus["status"] | undefined {
  return bench.components.web?.status;
}

function configWith(overrides: Partial<RouboConfig> = {}): Partial<RouboConfig> {
  return {
    project: { name: "demo", displayName: "Fixture", repo: "example/fixture" },
    components: {
      web: { plugin: { id: "process" }, config: { command: "npm start", setup: "npm install" } },
      worker: { plugin: { id: "process" }, config: { command: "npm run worker" } },
    },
    ports: { web: { base: 5173 } },
    benches: { max: 5, setup: `printf ran > ${SETUP_MARKER}`, shell: true },
    ...overrides,
  };
}

function persisted(): PersistedBench | undefined {
  return live.persisted("demo", 1);
}

beforeEach(async () => {
  tmp = live.dir;
  workspace = path.join(tmp, "workspace");
  pin = `${workspace}-pin`;
  commits = [...copyWorkspace(workspace)];
  specFolder = path.join(workspace, ".specifications", "fixture-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  // A, B and C on one stack at the first three commits; the gate after B runs
  // after A and B, so its commit is B's head.
  recordHead = { A: commits[0], B: commits[1], C: commits[2], D: commits[0] };
  gitHead = { ...recordHead };
  writeSpec();

  live.addProject("demo", configWith(), workspace);
  bench = live.addBench(
    {
      projectId: "demo",
      variant: "specbench",
      focusedSpecPath: specFolder,
      workspacePath: workspace,
      deliveryDecisionMode: "auto",
      deliveryBindMode: "launch",
      deliveryTokenHash: hashDeliveryToken(TOKEN),
      ports: { web: 5173 },
    },
    {
      status: "active",
      components: {
        web: { name: "web", status: "running", setupComplete: true },
        worker: { name: "worker", status: "stopped", setupComplete: true },
      },
    },
  );

  smokeRetry.waits = [];
  // The build server: serves the build.txt of the bench's component root.
  serverStatus = 200;
  server = http.createServer((_req, res) => {
    const root = specbenchVariantHost.componentRoot(bench);
    res.statusCode = serverStatus;
    res.end(fs.readFileSync(path.join(root, "build.txt"), "utf8"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  componentCalls = [];
  startedNames = [];
  setupAtStart = [];
  setupRanBeforeStart = [];
  startOutcome = "running";
  holdStart = undefined;
  startEntered = undefined;
  vi.mocked(benchManager.stopAllComponents).mockReset();
  vi.mocked(benchManager.stopAllComponents).mockImplementation(async () => {
    componentCalls.push(`stop ${specbenchVariantHost.componentRoot(bench)}`);
    for (const status of Object.values(bench.components)) status.status = "stopped";
  });
  vi.mocked(benchManager.startComponentsAndWait).mockReset();
  vi.mocked(benchManager.startComponentsAndWait).mockImplementation(async (_p, _b, names) => {
    const root = specbenchVariantHost.componentRoot(bench);
    componentCalls.push(`start ${root}`);
    startedNames.push([...names]);
    setupRanBeforeStart.push(fs.existsSync(path.join(root, SETUP_MARKER)));
    setupAtStart.push(
      Object.fromEntries(names.map((name) => [name, bench.components[name].setupComplete])),
    );
    // The first start of a component saves the bench in the app: its setup ran,
    // or it has an error to notify.
    if (names.some((name) => !bench.components[name].setupComplete)) {
      stateService.updateBench(stateService.toPersistedBench(bench));
    }
    startEntered?.();
    if (holdStart !== undefined) await holdStart;
    for (const name of names) {
      const status = bench.components[name];
      if (startOutcome === "error") {
        status.status = "error";
        status.error = "exit code 1";
      } else {
        status.status = "running";
        status.error = undefined;
        status.url = serverUrl;
        status.setupComplete = true;
      }
    }
    return bench;
  });
  setDeliveryCrossCheckDeps({
    readGit: async () => gitAnswer({}, gitHead),
    resolveGitHubRepository: async () => ({ owner: "example", repo: "fixture" }),
    githubToken: async () => null,
    fetch: async (input) => githubAnswer(input),
    watch: () => ({ close: () => undefined }),
  });
  forgetDeliveryCrossCheck();
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
  forgetGateSittingWatches();
  app = express();
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  app.use(express.json());
  app.use("/api/hooks", deliveryHooksRouter);
  app.use("/api/projects", router);
});

afterEach(async () => {
  await whenGateSittingPrepared(bench);
  forgetGateSittingWatches();
  forgetDeliveryCrossCheck();
  setDeliveryCrossCheckDeps();
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.chmodSync(tmp, 0o755);
});

async function crossCheckClasses(): Promise<string[]> {
  const res = await request(app).get(`${base}/crosscheck`);
  expect(res.status).toBe(200);
  return (res.body.disagreements as { class: string }[]).map((d) => d.class);
}

async function openSitting(): Promise<request.Response> {
  expect(await crossCheckClasses()).toEqual([]);
  return request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
}

// The state of a refused open: no pin, no records, the workspace serving.
function expectNoPin(): void {
  expect(fs.existsSync(pin)).toBe(false);
  expect([...worktrees().keys()]).toEqual([workspace]);
  expect(bench.gatePin).toBeUndefined();
  expect(bench.deliverySitting).toBeUndefined();
  expect(specbenchVariantHost.componentRoot(bench)).toBe(workspace);
}

describe("the gate pin of a sitting", () => {
  it("SB-TC-059 opening a sitting pins a detached worktree at the gate commit on the bench ports", async () => {
    // Step 1: the sitting opens, and the components that ran restart from the
    // pin, after benches.setup ran there and with their one-time setup to run.
    const res = await openSitting();
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      gateId: "gate-after-b",
      openedAt: expect.any(String) as unknown as string,
      commit: commits[1],
      state: "open",
      smokeCheck: { passed: true, checkedAt: expect.any(String) as unknown as string },
      resultsSpecPath: specFolder,
    });
    expect(componentCalls).toEqual([`stop ${workspace}`, `start ${pin}`]);
    expect(startedNames).toEqual([["web"]]);
    expect(setupRanBeforeStart).toEqual([true]);
    expect(setupAtStart).toEqual([{ web: false }]);
    expect(fs.existsSync(path.join(workspace, SETUP_MARKER))).toBe(false);
    expect(componentStatus()).toBe("running");
    expect(bench.components.worker.status).toBe("stopped");
    expect(bench.ports).toEqual({ web: 5173 });

    // Step 2: git lists a detached worktree at the gate commit.
    expect(worktrees().get(pin)).toEqual({ head: commits[1], detached: true });

    // Step 3: the bench record holds the pin and the sitting, persisted.
    expect(bench.gatePin).toEqual({
      gateId: "gate-after-b",
      workspacePath: pin,
      commit: commits[1],
      workspaceSetupDone: ["web"],
      createdAt: res.body.openedAt as string,
    });
    expect(bench.deliverySitting).toEqual(res.body);
    expect(persisted()).toMatchObject({ gatePin: bench.gatePin, deliverySitting: res.body });

    // Step 4: the bench URL serves the pinned commit's build.
    expect(specbenchVariantHost.componentRoot(bench)).toBe(pin);
    const served = await fetch(bench.components.web.url as string);
    expect(await served.text()).toBe("two\n");
    expect(fs.readFileSync(path.join(workspace, "build.txt"), "utf8")).toBe("three\n");
  });

  it("SB-TC-059 answers only after the restarted components settle, and refuses a second open meanwhile with 409 SITTING_BUSY", async () => {
    expect(await crossCheckClasses()).toEqual([]);
    let release!: () => void;
    holdStart = new Promise<void>((resolve) => (release = resolve));
    const entered = new Promise<void>((resolve) => (startEntered = resolve));
    let answered = false;
    const first = request(app)
      .post(`${base}/sittings`)
      .send({ gateId: "gate-after-b" })
      .then((res) => {
        answered = true;
        return res;
      });
    await entered;

    const second = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("SITTING_BUSY");
    expect(answered).toBe(false);
    expect(bench.deliverySitting).toBeUndefined();

    release();
    const res = await first;
    expect(res.status).toBe(201);
    expect(bench.deliverySitting).toMatchObject({ gateId: "gate-after-b", state: "open" });
    expect(componentCalls).toEqual([`stop ${workspace}`, `start ${pin}`]);
  });

  it("SB-TC-059 refuses with 409 BUILD_NOT_SMOKE_CHECKED when a component does not start from the pin, and serves the workspace again", async () => {
    startOutcome = "error";
    const res = await openSitting();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BUILD_NOT_SMOKE_CHECKED");
    expect(res.body.error).toContain("component 'web' is error");
    expect(componentCalls).toEqual([
      `stop ${workspace}`,
      `start ${pin}`,
      `stop ${pin}`,
      `start ${workspace}`,
    ]);
    expectNoPin();
    // The workspace's setup flag is back: its setup is not run again.
    expect(setupAtStart.at(-1)).toEqual({ web: true });
    expect(persisted()).not.toHaveProperty("gatePin");
  });

  it("SB-TC-059 refuses with 409 BUILD_NOT_SMOKE_CHECKED when the pinned build's URL answers 5xx", async () => {
    serverStatus = 503;
    const res = await openSitting();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BUILD_NOT_SMOKE_CHECKED");
    expect(res.body.error).toContain("answered 503");
    expect(componentCalls.at(-1)).toBe(`start ${workspace}`);
    expectNoPin();
    // Three tries of the URL, with 500 ms before the second and the third.
    expect(smokeRetry.waits).toEqual([500, 500]);
  });

  it("SB-TC-059 refuses with 409 BUILD_NOT_SMOKE_CHECKED when benches.setup fails in the pin, before any component starts there", async () => {
    live.saveConfig(
      "demo",
      configWith({
        benches: { max: 5, setup: "echo no-install >&2; exit 3", shell: true },
      }),
    );
    const res = await openSitting();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BUILD_NOT_SMOKE_CHECKED");
    expect(res.body.error).toContain("no-install");
    expect(componentCalls).toEqual([`stop ${workspace}`, `start ${workspace}`]);
    expectNoPin();
  });

  it("SB-TC-059 answers 500 GATE_PIN_FAILED when git cannot add the worktree, and restarts the components from the workspace", async () => {
    expect(await crossCheckClasses()).toEqual([]);
    // The workspaces root takes no new directory, so `worktree add` fails.
    fs.chmodSync(tmp, 0o555);
    let res: request.Response;
    try {
      res = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    } finally {
      fs.chmodSync(tmp, 0o755);
    }
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("GATE_PIN_FAILED");
    expect(res.body.error).toContain(commits[1]);
    expect(componentCalls).toEqual([`stop ${workspace}`, `start ${workspace}`]);
    expectNoPin();
  });

  it("SB-TC-059 answers 409 GATE_PIN_PATH_TAKEN when git cannot remove a leftover at the pin path, with the components untouched", async () => {
    run(workspace, "worktree", "add", "-q", "--detach", pin, commits[0]);
    run(workspace, "worktree", "lock", pin);
    const res = await openSitting();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("GATE_PIN_PATH_TAKEN");
    expect(res.body.error).toContain(pin);
    expect(benchManager.stopAllComponents).not.toHaveBeenCalled();
    expect(benchManager.startComponentsAndWait).not.toHaveBeenCalled();
    expect(componentStatus()).toBe("running");
    expect(worktrees().get(pin)?.head).toBe(commits[0]);
    expect(bench.gatePin).toBeUndefined();
    expect(bench.deliverySitting).toBeUndefined();
  });

  it("SB-TC-059 removes a leftover pin worktree before it pins the gate commit", async () => {
    run(workspace, "worktree", "add", "-q", "--detach", pin, commits[0]);
    const res = await openSitting();
    expect(res.status).toBe(201);
    expect(worktrees().get(pin)).toEqual({ head: commits[1], detached: true });
    expect(fs.readFileSync(path.join(pin, "build.txt"), "utf8")).toBe("two\n");
  });

  it("SB-TC-059 pins a meta-repo's submodule commit in that submodule of the pin", async () => {
    // A submodule `app` from its own repository, mapped by the project. The
    // gate commit is a commit of the workspace's `app` that its origin lacks.
    const origin = path.join(tmp, "app-origin");
    fs.mkdirSync(origin);
    run(origin, "init", "-q", "-b", "main");
    commitBuild("app one", origin);
    run(workspace, "submodule", "add", "-q", origin, "app");
    run(workspace, "commit", "-q", "-m", "add app");
    const superCommit = run(workspace, "rev-parse", "HEAD");
    const appCommit = commitBuild("app two", path.join(workspace, "app"));
    recordHead = { ...recordHead, B: appCommit };
    gitHead = { ...recordHead };
    writeSpec();
    live.saveConfig(
      "demo",
      configWith({
        layout: { type: "meta-repo", submodules: { app: "app" } },
      }),
    );
    // The pin's submodule update clones the local origin.
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "protocol.file.allow";
    process.env.GIT_CONFIG_VALUE_0 = "always";
    try {
      const res = await openSitting();
      expect(res.status).toBe(201);
      expect(res.body.commit).toBe(appCommit);
      expect(bench.gatePin).toMatchObject({
        workspacePath: pin,
        commit: appCommit,
        submodulePath: "app",
      });
      expect(worktrees().get(pin)).toEqual({ head: superCommit, detached: true });
      expect(run(path.join(pin, "app"), "rev-parse", "HEAD")).toBe(appCommit);
      expect(fs.readFileSync(path.join(pin, "app", "build.txt"), "utf8")).toBe("app two\n");
      expect(setupRanBeforeStart).toEqual([true]);
      // Reconcile checks the submodule of the pin against the record.
      expect(await specbenchVariantHost.verifyVariantState(bench)).toEqual({ ok: true });

      const closed = await request(app).delete(`${base}/sittings/current`);
      expect(closed.status).toBe(204);
      expect(fs.existsSync(pin)).toBe(false);
      expect(worktrees().has(pin)).toBe(false);
    } finally {
      delete process.env.GIT_CONFIG_COUNT;
      delete process.env.GIT_CONFIG_KEY_0;
      delete process.env.GIT_CONFIG_VALUE_0;
    }
  });

  it("SB-TC-060 closing a sitting removes the pin and restores the live build", async () => {
    expect((await openSitting()).status).toBe(201);
    componentCalls = [];
    startedNames = [];

    const res = await request(app).delete(`${base}/sittings/current`);
    expect(res.status).toBe(204);
    expect(fs.existsSync(pin)).toBe(false);
    expect(worktrees().has(pin)).toBe(false);
    expect(bench.gatePin).toBeUndefined();
    expect(bench.deliverySitting).toBeUndefined();
    expect(persisted()).not.toHaveProperty("gatePin");
    expect(persisted()).not.toHaveProperty("deliverySitting");
    // Only the component that ran restarts, from the workspace, with the
    // workspace's own setup flag back.
    expect(componentCalls).toEqual([`stop ${pin}`, `start ${workspace}`]);
    expect(startedNames).toEqual([["web"]]);
    expect(setupAtStart.at(-1)).toEqual({ web: true });
    expect(specbenchVariantHost.componentRoot(bench)).toBe(workspace);
    const served = await fetch(bench.components.web.url as string);
    expect(await served.text()).toBe("three\n");

    // A second close finds no sitting.
    const again = await request(app).delete(`${base}/sittings/current`);
    expect(again.status).toBe(404);
    expect(again.body.code).toBe("SITTING_NOT_FOUND");
  });

  it("SB-TC-060 closing marks a component's setup pending again when it had not run in the workspace", async () => {
    bench.components.web.setupComplete = false;
    expect((await openSitting()).status).toBe(201);
    expect(bench.gatePin?.workspaceSetupDone).toEqual([]);
    expect(bench.components.web.setupComplete).toBe(true);

    expect((await request(app).delete(`${base}/sittings/current`)).status).toBe(204);
    expect(setupAtStart.at(-1)).toEqual({ web: false });
  });

  it("SB-TC-059 refuses an open with 409 GATE_PIN_LEFTOVER while a pin with no sitting holds the components, and the close releases it in order", async () => {
    // The workspace never ran the component's setup; the pin's start ran it there.
    bench.components.web.setupComplete = false;
    expect((await openSitting()).status).toBe(201);
    // A server stop cut the open short after the pin was recorded.
    bench.deliverySitting = undefined;
    expect(bench.components.web.setupComplete).toBe(true);
    componentCalls = [];
    const before = persisted();

    const res = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("GATE_PIN_LEFTOVER");
    expect(res.body.error).toContain("gate-after-b");
    // Nothing moved: the components still run from the pin, which stays.
    expect(componentCalls).toEqual([]);
    expect(componentStatus()).toBe("running");
    expect(worktrees().get(pin)).toEqual({ head: commits[1], detached: true });
    expect(bench.gatePin).toMatchObject({ workspacePath: pin, workspaceSetupDone: [] });
    expect(persisted()).toEqual(before);

    // The close stops the components before it removes the pin, and gives the
    // workspace back its own setup flags, not the pin's.
    const closed = await request(app).delete(`${base}/sittings/current`);
    expect(closed.status).toBe(204);
    expect(componentCalls).toEqual([`stop ${pin}`, `start ${workspace}`]);
    expect(setupAtStart.at(-1)).toEqual({ web: false });
    expect(fs.existsSync(pin)).toBe(false);
    expect(bench.gatePin).toBeUndefined();
  });

  // As when Docker does not run (#2052): `web` stops, and `worker` does not.
  function stopFailsOnce(): void {
    vi.mocked(benchManager.stopAllComponents).mockImplementationOnce(async () => {
      bench.components.web.status = "stopped";
      throw new Error("no daemon");
    });
  }

  it("SB-TC-059 moves nothing when a component does not stop, and starts the others again", async () => {
    bench.components.worker.status = "running";
    stopFailsOnce();

    const res = await openSitting();
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      code: "GATE_PIN_FAILED",
      error: expect.stringContaining("no daemon"),
    });
    expect(startedNames).toEqual([["web"]]);
    expect(bench.components.worker.status).toBe("running");
    expectNoPin();
  });

  it("SB-TC-059 removes the pin of a refused open when a component does not stop", async () => {
    serverStatus = 503;
    expect(await crossCheckClasses()).toEqual([]);
    vi.mocked(benchManager.startComponentsAndWait).mockImplementationOnce(async () => {
      bench.components.web = { ...bench.components.web, status: "running", url: serverUrl };
      stopFailsOnce();
      return bench;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BUILD_NOT_SMOKE_CHECKED");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no daemon"));
    expectNoPin();
  });

  it("SB-TC-060 a close keeps the sitting when a component does not stop", async () => {
    const opened = await openSitting();
    startedNames = [];
    stopFailsOnce();

    const res = await request(app).delete(`${base}/sittings/current`);
    expect(res.status).toBe(500);
    expect(res.body.error).toContain("no daemon");
    expect(bench.deliverySitting).toEqual(opened.body);
    expect(fs.existsSync(pin)).toBe(true);
    expect(startedNames).toEqual([["web"]]);
  });

  it("SB-TC-060 a close that cannot remove the pin answers 500 GATE_PIN_FAILED and keeps the sitting", async () => {
    const opened = await openSitting();
    expect(opened.status).toBe(201);
    run(workspace, "worktree", "lock", pin);
    componentCalls = [];
    const before = persisted();

    const res = await request(app).delete(`${base}/sittings/current`);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("GATE_PIN_FAILED");
    expect(res.body.error).toContain(pin);
    expect(fs.existsSync(pin)).toBe(true);
    expect(bench.deliverySitting).toEqual(opened.body);
    expect(bench.gatePin).toMatchObject({ workspacePath: pin, commit: commits[1] });
    expect(persisted()).toEqual(before);
    // The components that ran restart, from the pin the sitting keeps.
    expect(componentCalls).toEqual([`stop ${pin}`, `start ${pin}`]);
    expect(componentStatus()).toBe("running");
  });

  it("SB-TC-061 the pin holds its commit across a stack rebase", async () => {
    // Step 1: a sitting opens, then the stack head moves two commits on.
    expect((await openSitting()).status).toBe(201);
    commits.push(commitBuild("four"), commitBuild("five"));
    gitHead = { ...gitHead, B: commits[4] };

    // Step 2: the build served is still the pinned commit.
    expect(specbenchVariantHost.componentRoot(bench)).toBe(pin);
    const served = await fetch(bench.components.web.url as string);
    expect(await served.text()).toBe("two\n");
    expect(worktrees().get(pin)).toEqual({ head: commits[1], detached: true });

    // Step 3: the cross-check may list head-commit-differs, and the sitting
    // stays open.
    forgetDeliveryCrossCheck();
    expect(await crossCheckClasses()).toContain("head-commit-differs");
    expect(bench.deliverySitting).toMatchObject({ gateId: "gate-after-b", state: "open" });
    expect(bench.gatePin?.commit).toBe(commits[1]);

    // Step 4: reconcile after a restart verifies the pin.
    expect(await specbenchVariantHost.verifyVariantState(bench)).toEqual({ ok: true });
  });

  it("SB-TC-066 opening a sitting at an unknown commit is refused", async () => {
    const unknown = "f".repeat(40);
    recordHead = { ...recordHead, B: unknown };
    gitHead = { ...gitHead, B: unknown };
    writeSpec();

    const res = await openSitting();
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("GATE_COMMIT_UNKNOWN");
    expect(res.body.error).toContain(unknown);
    expect(res.body.error).toMatch(/unknown/);
    expect(benchManager.stopAllComponents).not.toHaveBeenCalled();
    expect(benchManager.startComponentsAndWait).not.toHaveBeenCalled();
    expect(componentStatus()).toBe("running");
    expectNoPin();
  });

  it("answers 409 GATE_COMMIT_MISSING when the gate's top unit has no head", async () => {
    const withoutHead = crossCheckRecord({ gates: GATES, heads: recordHead }) as unknown as {
      units: { id: string; head?: string }[];
    };
    for (const unit of withoutHead.units) if (unit.id === "B") delete unit.head;
    fs.writeFileSync(
      path.join(specFolder, "delivery-observation.json"),
      `${JSON.stringify(withoutHead, null, 2)}\n`,
    );
    const res = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "GATE_COMMIT_MISSING", gateId: "gate-after-b" });
    expect(fs.existsSync(pin)).toBe(false);
  });

  it("SB-TC-058 records the smoke check of a sitting opened with no prepared pin on deliverySitting.smokeCheck", async () => {
    const res = await openSitting();
    expect(res.status).toBe(201);
    expect(bench.deliverySitting?.smokeCheck).toEqual({
      passed: true,
      checkedAt: expect.any(String) as unknown as string,
    });
    expect(Number.isNaN(Date.parse(bench.deliverySitting?.smokeCheck?.checkedAt ?? ""))).toBe(
      false,
    );
  });

  it("SB-TC-059 keeps the components stopped across the pin when none ran, and still prepares the pin", async () => {
    bench.components.web.status = "stopped";
    expect((await openSitting()).status).toBe(201);
    expect(componentCalls).toEqual([]);
    expect(worktrees().get(pin)?.head).toBe(commits[1]);
    expect(fs.existsSync(path.join(pin, SETUP_MARKER))).toBe(true);
    // The pin's own start runs the component's one-time setup there.
    expect(bench.components.web.setupComplete).toBe(false);
  });
});

describe("the call to a gate sitting after gate.reached", () => {
  // Posts the delivery session's gate.reached for the gate after B, and waits
  // for the preparation it starts after the answer.
  async function reachGate(seq = 8): Promise<request.Response> {
    const res = await postGateReached(seq);
    await whenGateSittingPrepared(bench);
    return res;
  }

  // Posts the gate.reached and answers once the hook did, while the
  // preparation it started may still run.
  async function postGateReached(seq = 8): Promise<request.Response> {
    const res = await request(app)
      .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=${bench.projectId}&benchId=${bench.id}`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({
        events: [
          {
            $schema: DELIVERY_EVENT_SCHEMA_ID,
            schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
            delivery_id: "fixture-delivery",
            type: "gate.reached",
            seq,
            ts: "2026-10-16T09:40:00Z",
            payload: { gate_id: "gate-after-b" },
          },
        ],
      });
    expect(res.status).toBe(202);
    return res;
  }

  const sittingNotifications = () =>
    bench.notifications.filter((n) => n.type === "delivery-sitting");

  // The `controls` delivery frames sent for the bench since the last clear.
  function controlsFrames(): Record<string, unknown>[] {
    return frames.filter((frame) => frame.type === "delivery" && frame.change === "controls");
  }

  // A promise and the function that settles it.
  function gate(): { promise: Promise<void>; open: () => void } {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  }

  async function snapshotSitting(): Promise<unknown> {
    const res = await request(app).get(base);
    expect(res.status).toBe(200);
    return res.body.sitting;
  }

  it("SB-TC-058 shows the gate waiting for build and raises no sitting notification while the build is down", async () => {
    serverStatus = 503;
    await reachGate();

    // The server pinned the gate commit and restarted the components from it.
    expect(worktrees().get(pin)).toEqual({ head: commits[1], detached: true });
    expect(componentCalls).toEqual([`stop ${workspace}`, `start ${pin}`]);
    expect(bench.gatePin).toMatchObject({ gateId: "gate-after-b", commit: commits[1] });

    // The gate waits for its build, with the failed smoke check recorded.
    expect(bench.deliverySitting).toMatchObject({
      gateId: "gate-after-b",
      commit: commits[1],
      state: "preparing",
      resultsSpecPath: specFolder,
    });
    expect(bench.deliverySitting?.openedAt).toBeUndefined();
    expect(bench.deliverySitting?.smokeCheck).toEqual({
      passed: false,
      checkedAt: expect.any(String) as unknown as string,
      detail: expect.stringContaining("answered 503") as unknown as string,
    });
    expect(await snapshotSitting()).toEqual({
      gateId: "gate-after-b",
      state: "preparing",
      commit: commits[1],
      smokeCheck: bench.deliverySitting?.smokeCheck,
    });
    expect(sittingNotifications()).toEqual([]);
    expect(persisted()?.deliverySitting).toMatchObject({ state: "preparing" });

    // A check while the build is still down calls no one either.
    expect((await recheckGateSitting(bench))?.state).toBe("preparing");
    expect(sittingNotifications()).toEqual([]);
  });

  it("SB-TC-058 raises the sitting notification and shows the gate ready to sit once the build is up at the stack head and the smoke check passes", async () => {
    serverStatus = 503;
    await reachGate();
    expect(bench.deliverySitting?.state).toBe("preparing");
    expect(sittingNotifications()).toEqual([]);

    // The build comes up at the stack head, and the next check passes.
    serverStatus = 200;
    const sitting = await recheckGateSitting(bench);
    expect(sitting?.state).toBe("ready");
    expect(bench.deliverySitting?.smokeCheck).toEqual({
      passed: true,
      checkedAt: expect.any(String) as unknown as string,
    });
    const served = await fetch(bench.components.web.url as string);
    expect(await served.text()).toBe("two\n");
    expect(sittingNotifications()).toEqual([
      expect.objectContaining({
        type: "delivery-sitting",
        priority: "action-needed",
        dedupeKey: "gate-after-b",
        metadata: { gateId: "gate-after-b", commit: commits[1] },
      }),
    ]);
    expect(await snapshotSitting()).toMatchObject({ gateId: "gate-after-b", state: "ready" });

    // The operator opens the sitting on the ready pin: nothing moves again,
    // and the call goes.
    expect(await crossCheckClasses()).toEqual([]);
    const opened = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({
      gateId: "gate-after-b",
      commit: commits[1],
      state: "open",
      smokeCheck: { passed: true },
    });
    expect(typeof opened.body.openedAt).toBe("string");
    expect(componentCalls).toEqual([`stop ${workspace}`, `start ${pin}`]);
    expect(sittingNotifications()).toEqual([]);
    expect(await snapshotSitting()).toMatchObject({ state: "open" });
  });

  it("SB-TC-058 calls the operator once a component that failed to start from the pin is brought up", async () => {
    startOutcome = "error";
    await reachGate();
    expect(bench.deliverySitting?.state).toBe("preparing");
    expect(bench.deliverySitting?.smokeCheck?.detail).toContain("component 'web' is error");
    // The pin stays: the build is down, not the pin.
    expect(worktrees().get(pin)?.head).toBe(commits[1]);
    expect(sittingNotifications()).toEqual([]);

    // The operator starts the component again; it runs from the pin.
    startOutcome = "running";
    await benchManager.startComponentsAndWait(bench.projectId, bench.id, ["web"]);
    expect(componentCalls.at(-1)).toBe(`start ${pin}`);
    expect((await recheckGateSitting(bench))?.state).toBe("ready");
    expect(sittingNotifications()).toHaveLength(1);
  });

  it("SB-TC-058 waits for build while no component of the bench runs", async () => {
    bench.components.web.status = "stopped";
    await reachGate();
    expect(bench.deliverySitting?.state).toBe("preparing");
    expect(bench.deliverySitting?.smokeCheck?.detail).toMatch(/no component of the bench runs/);
    expect(sittingNotifications()).toEqual([]);

    await benchManager.startComponentsAndWait(bench.projectId, bench.id, ["web"]);
    expect((await recheckGateSitting(bench))?.state).toBe("ready");
    expect(sittingNotifications()).toHaveLength(1);
  });

  it("SB-TC-058 calls the operator at once when the build is up when the gate is reached", async () => {
    await reachGate();
    expect(bench.deliverySitting).toMatchObject({
      state: "ready",
      smokeCheck: { passed: true },
    });
    expect(sittingNotifications()).toHaveLength(1);
  });

  it("SB-TC-058 refuses POST /sittings with 409 BUILD_NOT_SMOKE_CHECKED before the smoke check passes", async () => {
    serverStatus = 503;
    await reachGate();
    expect(await crossCheckClasses()).toEqual([]);
    const calls = [...componentCalls];

    const res = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BUILD_NOT_SMOKE_CHECKED");
    expect(res.body.error).toMatch(/not smoke-checked/);
    // Nothing moved: the pin waits for its build.
    expect(componentCalls).toEqual(calls);
    expect(bench.deliverySitting?.state).toBe("preparing");
    expect(worktrees().get(pin)?.head).toBe(commits[1]);
    expect(sittingNotifications()).toEqual([]);

    // Another gate's sitting is refused while this one is prepared.
    const other = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-c" });
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({ code: "SITTING_OPEN", gateId: "gate-after-b" });
  });

  it("SB-TC-058 a second gate.reached prepares nothing while the bench has a sitting", async () => {
    serverStatus = 503;
    await reachGate(8);
    const calls = [...componentCalls];
    await reachGate(9);
    expect(componentCalls).toEqual(calls);
    expect(bench.deliverySitting?.state).toBe("preparing");
  });

  it("SB-TC-058 closing a prepared sitting removes the pin and dismisses the call", async () => {
    await reachGate();
    expect(sittingNotifications()).toHaveLength(1);
    const res = await request(app).delete(`${base}/sittings/current`);
    expect(res.status).toBe(204);
    expect(bench.deliverySitting).toBeUndefined();
    expect(bench.gatePin).toBeUndefined();
    expect(fs.existsSync(pin)).toBe(false);
    expect(sittingNotifications()).toEqual([]);
    expect(await snapshotSitting()).toBeUndefined();
    // No check runs on once the sitting is gone.
    expect(await recheckGateSitting(bench)).toBeUndefined();
  });

  it("SB-TC-058 shows the gate waiting for build and refuses POST /sittings with 409 BUILD_NOT_SMOKE_CHECKED while the preparation still runs", async () => {
    // The preparation holds while it stops the components, before the pin.
    const held = gate();
    const entered = gate();
    vi.mocked(benchManager.stopAllComponents).mockImplementationOnce(async () => {
      entered.open();
      await held.promise;
      componentCalls.push(`stop ${specbenchVariantHost.componentRoot(bench)}`);
      for (const status of Object.values(bench.components)) status.status = "stopped";
    });
    frames.length = 0;
    await postGateReached();
    await entered.promise;

    // The gate already waits for its build, persisted and announced.
    expect(bench.gatePin).toBeUndefined();
    expect(bench.deliverySitting).toMatchObject({
      gateId: "gate-after-b",
      state: "preparing",
      commit: commits[1],
      resultsSpecPath: specFolder,
    });
    expect(persisted()?.deliverySitting).toMatchObject({ state: "preparing" });
    expect(controlsFrames()).toHaveLength(1);
    expect(await snapshotSitting()).toEqual({
      gateId: "gate-after-b",
      state: "preparing",
      commit: commits[1],
    });
    expect(sittingNotifications()).toEqual([]);

    // Opening the sitting now is refused as not smoke-checked, not as busy.
    expect(await crossCheckClasses()).toEqual([]);
    const res = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BUILD_NOT_SMOKE_CHECKED");
    expect(res.body.error).toMatch(/not smoke-checked/);

    // The preparation goes on, and the build is up, so the operator is called.
    held.open();
    await whenGateSittingPrepared(bench);
    expect(bench.deliverySitting).toMatchObject({ state: "ready", smokeCheck: { passed: true } });
    expect(sittingNotifications()).toHaveLength(1);
  });

  it("SB-TC-058 clears the waiting gate when its commit cannot be pinned", async () => {
    recordHead.B = "0123456789abcdef0123456789abcdef01234567";
    gitHead.B = recordHead.B;
    writeSpec();
    frames.length = 0;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await reachGate();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `[gate-pin] Could not prepare the sitting of gate gate-after-b on bench ${bench.id}: The gate commit ${recordHead.B} of gate gate-after-b is unknown to git`,
      ),
    );
    expect(bench.deliverySitting).toBeUndefined();
    expect(bench.gatePin).toBeUndefined();
    expect(fs.existsSync(pin)).toBe(false);
    expect(componentCalls).toEqual([]);
    expect(sittingNotifications()).toEqual([]);
    // Announced once as preparing and once as gone.
    expect(controlsFrames()).toHaveLength(2);
    expect(await snapshotSitting()).toBeUndefined();
  });

  it("SB-TC-058 sends a controls delivery frame when the sitting is preparing, ready, open and closed", async () => {
    frames.length = 0;
    serverStatus = 503;
    await reachGate();
    // Preparing, then its first failed smoke check.
    expect(controlsFrames()).toHaveLength(2);
    for (const frame of controlsFrames()) {
      expect(frame).toMatchObject({ projectId: "demo", benchId: 1, seq: expect.any(Number) });
    }

    serverStatus = 200;
    frames.length = 0;
    expect((await recheckGateSitting(bench))?.state).toBe("ready");
    expect(controlsFrames()).toHaveLength(1);

    expect(await crossCheckClasses()).toEqual([]);
    frames.length = 0;
    const opened = await request(app).post(`${base}/sittings`).send({ gateId: "gate-after-b" });
    expect(opened.status).toBe(201);
    expect(controlsFrames()).toHaveLength(1);

    frames.length = 0;
    expect((await request(app).delete(`${base}/sittings/current`)).status).toBe(204);
    expect(controlsFrames()).toHaveLength(1);
  });

  describe("the recheck timer", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("SB-TC-058 checks the build again every SMOKE_RECHECK_MS and calls the operator once it is up", async () => {
      bench.components.web.status = "stopped";
      await reachGate();
      expect(bench.deliverySitting?.state).toBe("preparing");

      // The operator brings the build up; nothing checks it before the timer.
      await benchManager.startComponentsAndWait(bench.projectId, bench.id, ["web"]);
      frames.length = 0;
      await vi.advanceTimersByTimeAsync(SMOKE_RECHECK_MS - 1);
      expect(bench.deliverySitting?.state).toBe("preparing");
      expect(sittingNotifications()).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(bench.deliverySitting?.state).toBe("ready"));
      expect(sittingNotifications()).toHaveLength(1);
      expect(controlsFrames()).toHaveLength(1);

      // Once it passed, no check calls the operator again.
      await vi.advanceTimersByTimeAsync(SMOKE_RECHECK_MS * 2);
      expect(sittingNotifications()).toHaveLength(1);
      expect(controlsFrames()).toHaveLength(1);
    });

    it("SB-TC-058 keeps the recheck going when it fires while another operation holds the bench", async () => {
      // The preparation holds once the pin is recorded, while it restarts the
      // components from it.
      const held = gate();
      const entered = gate();
      holdStart = held.promise;
      startEntered = entered.open;
      await postGateReached();
      await entered.promise;
      expect(bench.gatePin).toBeDefined();
      expect(bench.deliverySitting?.state).toBe("preparing");

      const before = vi.getTimerCount();
      expect(await recheckGateSitting(bench)).toBe(bench.deliverySitting);
      expect(vi.getTimerCount()).toBe(before + 1);
      // The timer fires while the bench is still held: it schedules the next.
      await vi.advanceTimersByTimeAsync(SMOKE_RECHECK_MS);
      expect(vi.getTimerCount()).toBe(before + 1);
      expect(bench.deliverySitting?.state).toBe("preparing");

      held.open();
      await whenGateSittingPrepared(bench);
      expect(bench.deliverySitting?.state).toBe("ready");
      expect(sittingNotifications()).toHaveLength(1);
    });

    it("SB-TC-058 keeps checking the build when the restart after the pin record throws", async () => {
      // The restart from the pin throws out of its own error handling: the
      // error it logs cannot be read.
      const unreadable = Object.defineProperty(new Error(), "message", {
        get() {
          throw new Error("the restart error cannot be read");
        },
      });
      vi.mocked(benchManager.startComponentsAndWait).mockImplementationOnce(async () => {
        throw unreadable;
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      await reachGate();
      expect(warnSpy).toHaveBeenCalledWith(
        `[gate-pin] Could not prepare the sitting of gate gate-after-b on bench ${bench.id}: the restart error cannot be read`,
      );

      // The pin stands, so the gate waits for its build, not yet checked.
      expect(bench.gatePin).toMatchObject({ gateId: "gate-after-b", commit: commits[1] });
      expect(bench.deliverySitting).toMatchObject({ gateId: "gate-after-b", state: "preparing" });
      expect(bench.deliverySitting?.smokeCheck).toBeUndefined();
      expect(sittingNotifications()).toEqual([]);

      // The operator brings the build up; the next check calls the operator.
      await benchManager.startComponentsAndWait(bench.projectId, bench.id, ["web"]);
      expect(componentCalls.at(-1)).toBe(`start ${pin}`);
      await vi.advanceTimersByTimeAsync(SMOKE_RECHECK_MS);
      await vi.waitFor(() => expect(bench.deliverySitting?.state).toBe("ready"));
      expect(bench.deliverySitting?.smokeCheck).toMatchObject({ passed: true });
      expect(sittingNotifications()).toHaveLength(1);
    });

    it("SB-TC-058 checks a waiting gate again after a server restart and calls the operator once the build is up", async () => {
      bench.components.web.status = "stopped";
      await reachGate();
      expect(bench.deliverySitting?.state).toBe("preparing");

      // A restart forgets the timers; the persisted sitting still waits.
      forgetGateSittingWatches();
      await benchManager.startComponentsAndWait(bench.projectId, bench.id, ["web"]);
      await vi.advanceTimersByTimeAsync(SMOKE_RECHECK_MS * 2);
      expect(bench.deliverySitting?.state).toBe("preparing");
      expect(sittingNotifications()).toEqual([]);

      resumeGateSittingWatches([bench]);
      await vi.advanceTimersByTimeAsync(SMOKE_RECHECK_MS);
      await vi.waitFor(() => expect(bench.deliverySitting?.state).toBe("ready"));
      expect(sittingNotifications()).toHaveLength(1);
    });
  });

  it("SB-TC-058 prepares a waiting gate again after a server restart cut its preparation short before the pin", async () => {
    bench.deliverySitting = {
      gateId: "gate-after-b",
      state: "preparing",
      preparedAt: BEFORE_UPDATE,
      commit: commits[1],
      resultsSpecPath: specFolder,
    };
    resumeGateSittingWatches([bench]);
    expect(bench.deliverySitting).toMatchObject({ gateId: "gate-after-b", state: "preparing" });
    await whenGateSittingPrepared(bench);
    expect(worktrees().get(pin)).toEqual({ head: commits[1], detached: true });
    expect(bench.deliverySitting).toMatchObject({ state: "ready", commit: commits[1] });
    expect(sittingNotifications()).toHaveLength(1);
  });

  it("SB-TC-058 leaves the waiting gate of a bench in error after a server restart", async () => {
    bench.status = "error";
    bench.deliverySitting = {
      gateId: "gate-after-b",
      state: "preparing",
      commit: commits[1],
      resultsSpecPath: specFolder,
    };
    resumeGateSittingWatches([bench]);
    await whenGateSittingPrepared(bench);
    expect(bench.gatePin).toBeUndefined();
    expect(componentCalls).toEqual([]);
    expect(bench.deliverySitting?.state).toBe("preparing");
  });

  it("SB-TC-058 a gate.reached that names no gate prepares nothing", async () => {
    const res = await request(app)
      .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=${bench.projectId}&benchId=${bench.id}`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({
        events: [
          {
            $schema: DELIVERY_EVENT_SCHEMA_ID,
            schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
            delivery_id: "fixture-delivery",
            type: "gate.reached",
            seq: 8,
            ts: "2026-10-16T09:40:00Z",
            payload: {},
          },
        ],
      });
    expect(res.status).toBe(202);
    await whenGateSittingPrepared(bench);
    expect(bench.deliverySitting).toBeUndefined();
    expect(componentCalls).toEqual([]);
  });
});
