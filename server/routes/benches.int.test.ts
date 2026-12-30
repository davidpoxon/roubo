// The bench routes over real projects and benches, real git workspaces, and two
// plugins that run as processes: a tracker, and a component plugin whose processes
// the server starts and stops. Docker and the internet are the stand-ins.
import { addCatalog } from "../test/live-catalogs.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench, BenchNotification, PersistedBench, RouboConfig } from "@roubo/shared";
import { git } from "../../shared/test/git.js";

const { listContainers, inspectContainer } = vi.hoisted(() => ({
  listContainers: vi.fn(),
  inspectContainer: vi.fn(),
}));
vi.mock("dockerode", () => ({
  default: class {
    listContainers = listContainers;
    listVolumes = async () => ({ Volumes: [] });
    listNetworks = async () => [];
    getContainer = (id: string) => ({ inspect: () => inspectContainer(id) });
  },
}));

import router from "./benches.js";
import { takeComponentSnapshot } from "../lib/bench-config.js";
import { pluginProcessId } from "../lib/plugin-process-id.js";
import * as benchManager from "../services/bench-manager.js";
import { getComposeProjectName, isStartingContainers } from "../services/docker.js";
import { removeConsent, upsertConsent } from "../services/plugin-consent-state.js";
import * as pluginManager from "../services/plugin-manager.js";
import { getProcessPid, stopAllProcesses } from "../services/process-manager.js";
import * as projectRegistry from "../services/project-registry.js";
import * as ledger from "../services/resource-ownership-ledger.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { cleared } from "../test/benches.js";
import { catalogEntry } from "../test/catalog.js";
import { makeConfig } from "../test/fixtures.js";
import { useLivePlugins } from "../test/live-plugins.js";
import { useLiveProjects } from "../test/live-projects.js";
import { initRepository, useRepository } from "../test/repository.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { isAlive } from "../test/process.js";
import { waitFor } from "../test/waits.js";
import { whileWriteFails } from "../test/write-fails.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

const app = appWith("/", router);
const live = useLiveProjects();
const tracker = useLiveTracker("github-com");
useLivePlugins("component-descriptor", [{ id: "runner", kind: "component" }]);

/** A component that runs until it is stopped, after it wrote these lines. */
const runs = (id = "runner", lines = 1) => ({
  plugin: { id },
  config: {
    kind: "process",
    shell: true,
    command: `for i in $(seq ${lines}); do echo "line $i"; done; exec tail -f /dev/null`,
  },
});

const url = "/p1/benches/1";
/** A container of the user, which a component can have. */
const container = {
  Id: "0123456789abcdef",
  Names: ["/db-1"],
  Image: "postgres:16",
  State: "running",
  Ports: [{ PrivatePort: 5432, PublicPort: 15432 }],
};
const assign = (body: object) => request(app).post(`${url}/assign-container`).send(body);
let repoPath: string;
let workspacePath: string;

/** A project whose component `backend` runs, with this in its `roubo.yaml` too. */
function addProject(config: Partial<RouboConfig> = {}): void {
  live.addProject("p1", { components: { backend: runs() }, ...config });
}

function addBench(record: Partial<PersistedBench> = {}, runtime: Partial<Bench> = {}): Bench {
  return live.addBench({ id: 1, projectId: "p1", workspacePath, ...record }, runtime);
}

/** A plugin update refuses the config of `p1`, and then its file stops to parse. */
function loseConfig(): void {
  const manifest = pluginManager.getRecord("runner")?.manifest;
  if (!manifest) throw new Error("the plugin has no manifest");
  manifest.configSchema = { type: "object", required: ["port"] };
  projectRegistry.revalidateComponentBindings();
  delete manifest.configSchema;
  expectConsole("info", /surface=project-config .* outcome=rejected/);
  const file = path.join(live.dir, "repo-p1", ".roubo", "roubo.yaml");
  fs.writeFileSync(file, "components: [");
  expect(projectRegistry.reloadConfig("p1").config).toBeUndefined();
}

/** What a forced removal of `p1` does with its benches. */
async function removeBenchesByForce(): Promise<void> {
  // Its folder is no git repository, or is not there.
  expectConsole(
    "warn",
    /Force unregister (worktree remove failed for bench 1 |of 'p1': repository .* is missing, so bench 1's)/,
  );
  await benchManager.removeProjectBenchWorkspaces("p1", path.join(live.dir, "repo-p1"), []);
  benchManager.dropProjectBenches("p1");
}

const copyRepository = useRepository((repository) => {
  initRepository(repository);
  // What a remote has is not lost with a bench.
  git(repository, "update-ref", "refs/remotes/origin/main", "HEAD");
});

beforeEach(() => {
  repoPath = path.join(live.dir, "repo");
  workspacePath = path.join(live.dir, "workspace");
  fs.mkdirSync(workspacePath);
});

afterEach(stopAllProcesses);

describe("a request that names no bench", () => {
  const routes = [
    ["get", "", undefined],
    ["delete", "", undefined],
    ["delete", "?removeWorkspace=true", undefined],
    ["post", "/start", undefined],
    ["post", "/stop", undefined],
    ["post", "/restart-with-config", undefined],
    ["post", "/cleanup-and-retry", undefined],
    ["post", "/components/backend/start", undefined],
    ["post", "/components/backend/stop", undefined],
    ["get", "/tools", undefined],
    ["post", "/tools/0/execute", undefined],
    ["post", "/assign-container", { containerId: "abc", component: "backend" }],
    ["delete", "/assign-container/backend", undefined],
    ["delete", "/notifications", undefined],
    ["delete", "/notifications/n1", undefined],
    ["post", "/notifications/n1/seen", undefined],
  ] as const;

  it.each([...routes, ["get", "/components/backend/logs"], ["get", "/audit-log"]] as const)(
    "answers 400 to %s benches/abc%s",
    async (method, rest, body?: object) => {
      addProject();
      const res = await request(app)[method](`/p1/benches/abc${rest}`).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/invalid bench id/i);
    },
  );

  // The four routes that start and stop what runs answer 400, and so does a tool.
  it.each(
    routes.map(([method, rest, body]) => {
      const refused = /start$|stop$|execute$/.test(rest);
      return [method, rest, refused ? 400 : 404, body] as const;
    }),
  )("%s benches/9%s answers %i", async (method, rest, status, body) => {
    addProject();
    const res = await request(app)[method](`/p1/benches/9${rest}`).send(body);
    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(/bench.*not found/i);
  });
});

describe("GET /:projectId/benches", () => {
  const issue = (number: number, externalId = String(number)) => ({
    assignedIssue: {
      number,
      externalId,
      integrationId: "github-com",
      title: "A",
      issueType: null,
    },
  });

  it("lists the benches of the project", async () => {
    addProject();
    addBench({ branch: "one" });
    addBench({ id: 2, branch: "two" });

    const res = await request(app).get("/p1/benches").expect(200);

    expect(res.body).toMatchObject([
      { id: 1, projectId: "p1", branch: "one", status: "idle" },
      { id: 2, projectId: "p1", branch: "two", status: "idle" },
    ]);
    await request(app).get("/p2/benches").expect(200, []);
  });

  // #297: the number of a security alert is not the number of an issue.
  it("filters by the number of an issue, and leaves out an alert with that number", async () => {
    addProject();
    addBench(issue(42));
    addBench({ id: 2, ...issue(42, "owner/repo#code-scanning-42") });
    addBench({ id: 3, ...issue(99) });

    const res = await request(app).get("/p1/benches?issue=42").expect(200);

    expect(res.body.map((bench: Bench) => bench.id)).toEqual([1]);
  });

  it("HR-TC-006: a legacy bench without a snapshot is listed with stale=false after a roubo.yaml change", async () => {
    addProject();
    addBench();
    live.saveConfig("p1", { ports: { backend: { base: 6000 } } });

    const res = await request(app).get("/p1/benches").expect(200);

    expect(res.body).toMatchObject([{ id: 1, stale: false }]);
    expect(res.body[0]).not.toHaveProperty("componentSnapshot");
  });
});

describe("GET /:projectId/benches/:id", () => {
  const blockedOf = async () => {
    const res = await request(app).get(url).expect(200);
    return res.body.assignedIssue?.blockedBy;
  };

  /** A bench on the issue 42 of the tracker, with the start gate on or off. */
  function addIssueBench(enforceIssueDependencies: boolean, externalId = "owner/repo#42"): void {
    addProject({
      project: { name: "p1", displayName: "P1", repo: "owner/repo" },
      integration: { plugin: "github-com" },
      benches: { max: 5, enforceIssueDependencies },
    });
    addBench({
      assignedIssue: {
        number: 42,
        externalId,
        integrationId: "github-com",
        title: "Fix bug",
        issueType: null,
      },
    });
  }

  const block = (blockedBy: string[]) =>
    tracker.addWithComment({ externalId: "owner/repo#42", blockedBy }, "");

  it("HR-TC-007: GET bench reports stale=true after a roubo.yaml change and stale=false after a revert", async () => {
    const setUp = { components: { backend: runs() } };
    addProject(setUp);
    addBench({ componentSnapshot: takeComponentSnapshot(makeConfig(setUp)) });

    live.saveConfig("p1", { ...setUp, ports: { backend: { base: 6000 } } });
    const changed = await request(app).get(url).expect(200);
    live.saveConfig("p1", setUp);
    const reverted = await request(app).get(url).expect(200);

    expect(changed.body).toMatchObject({ stale: true, componentSnapshot: expect.any(Object) });
    expect(reverted.body.stale).toBe(false);
  });

  it.each([
    ["the id that the bench holds", "owner/repo#42"],
    // #1461: a bench from before the plugins holds the bare number.
    ["the bare number, with the repository of the project", "42"],
  ])("names what blocks the issue, which it reads by %s", async (_which, externalId) => {
    addIssueBench(true, externalId);
    block(["owner/repo#5"]);

    expect(await blockedOf()).toEqual(["owner/repo#5"]);
    expect(tracker.callsOf("getIssue")).toEqual([{ externalId: "owner/repo#42" }]);
  });

  it.each([
    ["nothing blocks the issue", true, () => block([])],
    ["the tracker does not answer", true, () => tracker.refuse("getIssue", "down")],
    ["there is no start gate", false, () => block(["owner/repo#5"])],
  ])("names no blocker when %s", async (_when, enforce, prepare) => {
    addIssueBench(enforce);
    prepare();

    expect(await blockedOf()).toBeUndefined();
    expect(tracker.callsOf("getIssue")).toHaveLength(enforce ? 1 : 0);
  });

  it("names no blocker when the project has no plugin, or the bench no issue", async () => {
    addIssueBench(true);
    live.saveConfig("p1", { benches: { max: 5, enforceIssueDependencies: true } });
    expect(await blockedOf()).toBeUndefined();

    live.saveConfig("p1", {
      integration: { plugin: "github-com" },
      benches: { max: 5, enforceIssueDependencies: true },
    });
    addBench();
    expect(await blockedOf()).toBeUndefined();
    expect(tracker.calls()).toEqual([]);
  });
});

/** A bench in a worktree of the repository of the project. */
function addWorktree(components: RouboConfig["components"] = { backend: runs() }): Bench {
  copyRepository(repoPath);
  fs.rmdirSync(workspacePath);
  git(repoPath, "worktree", "add", "-q", "-b", "bench-1", workspacePath);
  live.addProject("p1", { components }, repoPath);
  return addBench({ branch: "bench-1" });
}

describe("DELETE /:projectId/benches/:id", () => {
  const makeDirty = () => fs.writeFileSync(path.join(workspacePath, "new.txt"), "work");
  const branches = () => git(repoPath, "branch", "--format=%(refname:short)").split("\n");

  it("clears a bench and leaves its workspace, with the work in it", async () => {
    addWorktree();
    makeDirty();

    const res = await request(app).delete(`${url}?removeWorkspace=false`).expect(202);

    expect(res.body).toMatchObject({ id: 1, status: "clearing" });
    await cleared("p1", 1);
    expect(live.persisted("p1", 1)).toBeUndefined();
    expect(fs.existsSync(path.join(workspacePath, "new.txt"))).toBe(true);
    expect(branches()).toEqual(["bench-1", "main"]);
  });

  it.each([
    ["removeWorkspace=true", "the bench has no work", () => {}],
    ["removeWorkspace=true&force=true", "the user gives the work up", makeDirty],
  ])("with %s removes the workspace and its branch when %s", async (query, _when, prepare) => {
    addWorktree();
    prepare();

    await request(app).delete(`${url}?${query}`).expect(202);

    await cleared("p1", 1);
    expect(fs.existsSync(workspacePath)).toBe(false);
    expect(branches()).toEqual(["main"]);
  });

  it("keeps the bench and says why when its workspace has work", async () => {
    addWorktree();
    makeDirty();

    const res = await request(app).delete(`${url}?removeWorkspace=true`).expect(409);

    expect(res.body).toMatchObject({
      code: "bench-dirty",
      reasons: [{ kind: "dirty-worktree", detail: "1 untracked" }],
    });
    expect(benchManager.getBench("p1", 1)?.status).toBe("idle");
    expect(fs.existsSync(workspacePath)).toBe(true);
  });
});

describe("the components of a bench", () => {
  const start = (name = "backend") => request(app).post(`${url}/components/${name}/start`);
  const statusOf = (name = "backend") => benchManager.getBench("p1", 1)?.components[name].status;

  it("start and stop with the bench", async () => {
    addProject();
    addBench();

    const started = await request(app).post(`${url}/start`).expect(200);
    expect(started.body).toMatchObject({ id: 1, status: "preparing" });
    await waitFor(() => benchManager.getBench("p1", 1)?.status === "active");

    const stopped = await request(app).post(`${url}/stop`).expect(200);
    expect(stopped.body).toMatchObject({
      status: "idle",
      components: { backend: { status: "stopped" } },
    });
  });

  it("start and stop one at a time", async () => {
    addProject({ components: { backend: runs(), worker: runs() } });
    addBench();

    const started = await start().expect(200);
    expect(started.body.components).toMatchObject({
      backend: { status: "running" },
      worker: { status: "stopped" },
    });

    const stopped = await request(app).post(`${url}/components/backend/stop`).expect(200);
    expect(stopped.body.components).toMatchObject({ backend: { status: "stopped" } });
  });

  // #2032: bench numbers restart at 1 in each project.
  it("run beside the same component of a bench with the same number in another project", async () => {
    const post = (projectId: string, action: string) =>
      request(app).post(`/${projectId}/benches/1/components/backend/${action}`).expect(200);
    const backendOf = async (projectId: string) => {
      await benchManager.refreshComponentStatuses();
      const backend = benchManager.getBench(projectId, 1)?.components.backend;
      return { status: backend?.status, pid: Number(backend?.pid) };
    };
    addProject();
    addBench();
    live.addProject("p2", {
      components: { backend: runs() },
      ports: { backend: { base: 6000 } },
    });
    live.addBench({ id: 1, projectId: "p2", workspacePath });

    await post("p1", "start");
    const first = await backendOf("p1");
    await post("p2", "start");
    const second = await backendOf("p2");

    expect(second.pid).not.toBe(first.pid);
    expect([first.pid, second.pid].map(isAlive)).toEqual([true, true]);

    await post("p1", "stop");

    expect([first.pid, second.pid].map(isAlive)).toEqual([false, true]);
    expect(await backendOf("p1")).toMatchObject({ status: "stopped" });
    expect(await backendOf("p2")).toEqual({ status: "running", pid: second.pid });
  });

  // #2030: they run on, and nothing can ask their plugin for them.
  describe.each([
    ["the plugin is disabled", () => pluginManager.disable("runner")],
    ["the project loses its config", loseConfig],
  ])("that run when %s", (_, change) => {
    let pids: number[];

    beforeEach(async () => {
      addProject({ components: { backend: runs(), worker: runs() } });
      addBench();
      await start().expect(200);
      await start("worker").expect(200);
      const { backend, worker } = benchManager.getBench("p1", 1)?.components ?? {};
      pids = [Number(backend.pid), Number(worker.pid)];
      await change();
    });

    afterEach(() => pluginManager.enable("runner"));

    it("give their logs", async () => {
      await vi.waitFor(async () => {
        const res = await request(app).get(`${url}/components/backend/logs`).expect(200);
        expect(res.body.logs).toMatchObject([{ text: "line 1" }]);
      });
    });

    it("stop one at a time", async () => {
      await request(app).post(`${url}/components/backend/stop`).expect(200);
      expect(pids.map(isAlive)).toEqual([false, true]);
    });

    it("stop with the bench", async () => {
      await request(app).post(`${url}/stop`).expect(200);
      expect(pids.map(isAlive)).toEqual([false, false]);
    });

    it("stop when the bench is cleared", async () => {
      await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
      await cleared("p1", 1);
      expect(pids.map(isAlive)).toEqual([false, false]);
    });

    it("stop when the project is removed by force", async () => {
      await removeBenchesByForce();
      expect(pids.map(isAlive)).toEqual([false, false]);
    });
  });

  describe.each([
    ["is ended by the signal", "exec tail -f /dev/null"],
    [
      "takes the signal and ends as if it was done",
      "trap 'exit 0' TERM; while :; do sleep 0.05; done",
    ],
  ])("with a setup that runs and %s", (_, rest) => {
    const inWorkspace = (name: string) => path.join(workspacePath, name);
    const mainId = pluginProcessId({ pluginId: "runner", projectId: "p1", benchId: 1 }, "backend");
    let bench: Bench;
    let started: Promise<unknown>;
    let setupPid: number;

    beforeEach(async () => {
      const { plugin, config } = runs();
      const setup = `echo $$ > setup.tmp; mv setup.tmp setup; ${rest}`;
      bench = addWorktree({ backend: { plugin, config: { ...config, setup } } });
      bench.components.backend.setupComplete = false;
      started = start().then((res) => res);
      await waitFor(() => fs.existsSync(inWorkspace("setup")));
      setupPid = Number(fs.readFileSync(inWorkspace("setup"), "utf-8"));
    });

    it("do not start when the bench is cleared", async () => {
      await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
      await cleared("p1", 1);
      await started;

      expect(isAlive(setupPid)).toBe(false);
      expect(getProcessPid(mainId)).toBeUndefined();
      expect(bench).toMatchObject({
        status: "clearing",
        components: { backend: { status: "stopped" } },
        notifications: [],
      });
      expect(live.persisted("p1", 1)).toBeUndefined();
    });

    it("do not start when the project is removed by force", async () => {
      await removeBenchesByForce();
      await started;

      expect(isAlive(setupPid)).toBe(false);
      expect(getProcessPid(mainId)).toBeUndefined();
    });

    it("do not start when the bench is cleaned up and set up again", async () => {
      projectRegistry.updateProjectSettings("p1", {
        worktreeSource: { branchFromDefault: false, pullLatest: false },
      });
      // Another component failed to start, so the bench offers the retry.
      bench.error = "Component 'worker' failed to start";
      await request(app).post(`${url}/cleanup-and-retry`).expect(200);
      await started;
      await benchManager.whenWorkspaceProvisioned("p1", 1);

      expect(isAlive(setupPid)).toBe(false);
      expect(getProcessPid(mainId)).toBeUndefined();
      expect(bench).toMatchObject({ status: "idle", notifications: [] });
      expect(bench.components.backend).toEqual({
        name: "backend",
        status: "stopped",
        setupComplete: false,
      });
      expect(fs.readdirSync(workspacePath)).not.toContain("setup");

      // It can start again. Clear ends that start before the next test.
      await request(app).post(`${url}/start`).expect(200);
      await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
      await cleared("p1", 1);
    });
  });

  const clear = async () => {
    await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
    await cleared("p1", 1);
  };

  /** The ways in which a bench goes, or loses what it started. */
  const takedowns: [string, (bench: Bench) => Promise<void>][] = [
    ["is cleared", clear],
    ["goes with its project, which is removed by force", removeBenchesByForce],
    [
      "is cleaned up and set up again",
      async (bench) => {
        projectRegistry.updateProjectSettings("p1", {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        });
        bench.error = "Component 'worker' failed to start";
        await request(app).post(`${url}/cleanup-and-retry`).expect(200);
        await benchManager.whenWorkspaceProvisioned("p1", 1);
      },
    ],
  ];

  // The stand-in for `docker` starts its container late, as after a long pull.
  describe("with a `docker compose up` that runs", () => {
    const inDocker = (name: string) => path.join(live.dir, "docker", name);
    let bench: Bench;
    let started: Promise<unknown>;
    let upPid: number;

    beforeEach(async () => {
      const script = [
        "#!/bin/sh",
        `cd "${inDocker("")}"`,
        'case " $* " in',
        '*" up "*) echo $$ > up.tmp; mv up.tmp up; while [ ! -e pulled ]; do sleep 0.02; done; touch container ;;',
        '*" down "*) if [ -e off ]; then exit 1; fi; rm -f container ;;',
        "esac",
      ];
      fs.mkdirSync(inDocker(""));
      fs.writeFileSync(inDocker("docker"), script.join("\n"), { mode: 0o755 });
      vi.stubEnv("PATH", `${inDocker("")}${path.delimiter}${process.env.PATH}`);
      listContainers.mockResolvedValue([]);
      const config = { kind: "docker", composeFile: "docker-compose.yml", service: "db" };
      bench = addWorktree({ backend: { plugin: { id: "runner" }, config } });
      started = start().then((res) => res);
      await waitFor(() => fs.existsSync(inDocker("up")));
      upPid = Number(fs.readFileSync(inDocker("up"), "utf-8"));
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** Let the `up` go on, and see what it leaves. */
    const containerIsLeft = async () => {
      fs.writeFileSync(inDocker("pulled"), "");
      await waitFor(() => !isAlive(upPid));
      await started;
      return fs.existsSync(inDocker("container"));
    };

    it.each(takedowns)("leave no container when the bench %s (#2043)", async (_, takeDown) => {
      await takeDown(bench);
      expect(await containerIsLeft()).toBe(false);
    });

    it.each(takedowns)(
      "leave no container when the user assigns another one, and the bench %s (#2043)",
      async (_, takeDown) => {
        listContainers.mockResolvedValue([container]);
        await assign({ containerId: "0123456789ab", component: "backend" }).expect(200);

        await takeDown(bench);
        expect(await containerIsLeft()).toBe(false);
      },
    );

    it("keep the bench when Docker does not take the project down (#2052)", async () => {
      fs.writeFileSync(inDocker("off"), "");
      await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
      await waitFor(() => bench.status === "error");
      await started;
      expect(bench.error).toContain("docker compose ended with code 1");

      fs.rmSync(inDocker("off"));
      await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
      await cleared("p1", 1);
    });
  });

  // The stand-in for `docker` selects containers as Compose does: by the services
  // of a file, or by the project. It runs a hook only when it has the file. Of
  // the other commands it knows `docker stop`, for the containers of the bench.
  describe("with containers", () => {
    const noDocker = "failed to connect to the docker API";
    const portInUse = "port is already allocated";
    const noImage = "manifest unknown";
    const inDocker = (name: string) => path.join(live.dir, "docker", name);
    const containers = (project = getComposeProjectName("p1", 1)) =>
      fs.readdirSync(inDocker(project)).sort();
    const running = () =>
      containers().filter(
        (name) =>
          fs.readFileSync(inDocker(`${getComposeProjectName("p1", 1)}/${name}`), "utf-8") === "up",
      );
    const hooks = () => fs.readFileSync(inDocker("hooks"), "utf-8").split("\n").filter(Boolean);
    const docker = (service: string) => ({
      plugin: { id: "runner" },
      config: {
        kind: "docker",
        composeFile: `${service}.yml`,
        service,
        env: { NEEDED_PORT: "5432" },
      },
    });

    const removeByForceWithoutDocker = async () => {
      expectConsole("warn", "stays in the ledger, so the startup sweep takes it down");
      await removeBenchesByForce();
    };

    beforeEach(() => {
      const script = [
        "#!/bin/sh",
        `cd "${inDocker("")}"`,
        `if [ -e off ]; then echo "${noDocker}" >&2; exit 1; fi`,
        'if [ "$1" = stop ]; then',
        `  if [ -e no-stop ]; then echo "${noDocker}" >&2; exit 1; fi`,
        "  if [ -e slow-stop ]; then touch stopping; fi",
        "  while [ -e slow-stop ]; do sleep 0.02; done",
        "  shift",
        `  for id; do printf stopped > "${getComposeProjectName("p1", 1)}/$id"; done`,
        "  exit",
        "fi",
        'if [ "$1" != compose ]; then rm -f other/*; exit; fi',
        "file=",
        'if [ "$2" = -f ]; then file=${3%.yml}; shift 2; fi',
        'if [ -n "$file" ] && [ -z "${NEEDED_PORT-$(cat default-port)}" ]; then exit 1; fi',
        'mkdir -p "$3"; cd "$3"; shift 3',
        'hook() { if [ -e "$file" ]; then echo "$file" >> ../hooks; fi; }',
        'case "$1" in',
        'up) while [ -e "../pulling-$3" ]; do sleep 0.02; done',
        `  if [ -e ../no-image ]; then echo "${noImage}" >&2; exit 1; fi`,
        '  printf up > "$3"',
        `  if [ -e ../port-in-use ]; then printf created > "$3"; echo "${portInUse}" >&2; exit 1; fi ;;`,
        'stop) hook; if [ -e "$2" ]; then printf stopped > "$2"; fi ;;',
        'down) hook; if [ -n "$file" ]; then rm -f "$file"; else rm -f ./*; fi ;;',
        "esac",
      ];
      fs.mkdirSync(inDocker("other"), { recursive: true });
      fs.writeFileSync(inDocker("other/db-1"), "");
      fs.writeFileSync(inDocker("hooks"), "");
      fs.writeFileSync(inDocker("docker"), script.join("\n"), { mode: 0o755 });
      fs.writeFileSync(inDocker("default-port"), "5432");
      vi.stubEnv("PATH", `${inDocker("")}${path.delimiter}${process.env.PATH}`);
      listContainers.mockImplementation(async (options?: { all: boolean }) => {
        if (fs.existsSync(inDocker("off"))) throw new Error(noDocker);
        const project = getComposeProjectName("p1", 1);
        const names = fs.existsSync(inDocker(project)) ? containers() : [];
        const listed = names.filter((name) => options?.all || running().includes(name));
        const ofBench = listed.map((name) => ({
          ...container,
          Id: name,
          State: running().includes(name) ? "running" : "exited",
          Status: "Up 1 second",
          Labels: { "com.docker.compose.project": project, "com.docker.compose.service": name },
        }));
        return [container, ...ofBench];
      });
      inspectContainer.mockResolvedValue({ State: { Running: true, Status: "running" } });
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("stop the container of a file that asks for a variable (#2049)", async () => {
      fs.writeFileSync(inDocker("default-port"), "");
      addWorktree({ db: docker("db"), cache: docker("cache") });
      await start("db").expect(200);
      await start("cache").expect(200);
      expect(running()).toEqual(["cache", "db"]);

      await request(app).post(`${url}/components/db/stop`).expect(200);
      expect(running()).toEqual(["cache"]);
    });

    it.each(takedowns)("leave no container when the bench %s (#2049)", async (_, takeDown) => {
      fs.writeFileSync(inDocker("default-port"), "");
      const bench = addWorktree({ db: docker("db"), cache: docker("cache") });
      await start("db").expect(200);
      await start("cache").expect(200);

      await takeDown(bench);
      expect(containers()).toEqual([]);
    });

    it.each(takedowns)(
      "leave no container when the user assigned another one to a component, and the bench %s (#2048)",
      async (_, takeDown) => {
        const bench = addWorktree({ db: docker("db"), cache: docker("cache") });
        await start("db").expect(200);
        await start("cache").expect(200);
        await assign({ containerId: "0123456789ab", component: "db" }).expect(200);

        await takeDown(bench);
        expect(containers()).toEqual([]);
        expect(containers("other")).toEqual(["db-1"]);
      },
    );

    it.each(takedowns)("run the hooks of a file when the bench %s (#2049)", async (_, takeDown) => {
      const bench = addWorktree({ db: docker("db"), cache: docker("cache") });
      await start("db").expect(200);
      await start("cache").expect(200);

      await takeDown(bench);
      expect(hooks().sort()).toEqual(["cache", "db"]);
    });

    describe("when the user assigned another one to a component (#2061)", () => {
      const stop = () => request(app).post(`${url}/stop`);

      beforeEach(async () => {
        addWorktree({ db: docker("db"), cache: docker("cache") });
        await start("db").expect(200);
        await start("cache").expect(200);
      });

      it("stop with their bench", async () => {
        await assign({ containerId: "0123456789ab", component: "db" }).expect(200);
        await stop().expect(200);
        expect(running()).toEqual([]);
      });

      it("stop with their bench after each component was stopped", async () => {
        await assign({ containerId: "0123456789ab", component: "db" }).expect(200);
        for (const name of ["db", "cache"]) {
          await request(app).post(`${url}/components/${name}/stop`).expect(200);
        }
        expect(running()).toEqual(["db"]);

        await stop().expect(200);
        expect(running()).toEqual([]);
      });

      it("need no Docker for a second Stop", async () => {
        await stop().expect(200);
        fs.writeFileSync(inDocker("off"), "");
        const res = await stop();
        expect(res.status).toBe(200);
      });

      it("leave the assigned one when it is of the same compose project", async () => {
        fs.writeFileSync(inDocker(`${getComposeProjectName("p1", 1)}/of-the-user`), "up");
        await assign({ containerId: "of-the-user", component: "db" }).expect(200);
        await stop().expect(200);
        expect(running()).toEqual(["of-the-user"]);
      });

      it("stay in the ledger when they start again before the Stop ends", async () => {
        await assign({ containerId: "0123456789ab", component: "db" }).expect(200);
        fs.writeFileSync(inDocker("slow-stop"), "");
        const stopped = stop().then((res) => res);
        await waitFor(() => fs.existsSync(inDocker("stopping")));
        await start("cache").expect(200);
        fs.rmSync(inDocker("slow-stop"));

        expect((await stopped).status).toBe(200);
        expect(running()).toEqual(["cache"]);
        expect(ledger.getAllEntries()).toMatchObject([
          { composeProjects: [getComposeProjectName("p1", 1)] },
        ]);
      });

      it("do not start after a Stop, when it comes during their start", async () => {
        await stop().expect(200);
        fs.writeFileSync(inDocker("pulling-db"), "");
        const started = start("db").then((res) => res);
        await waitFor(() => isStartingContainers(getComposeProjectName("p1", 1)));
        await stop().expect(200);

        fs.rmSync(inDocker("pulling-db"));
        expect((await started).body.error).toContain("The start was ended");
        expect(running()).toEqual([]);
      });

      it.each([
        ["", []],
        [", after each component was stopped", ["cache", "db"]],
      ])("say why they do not stop, and stop with the next Stop%s", async (_, stopped) => {
        await assign({ containerId: "0123456789ab", component: "cache" }).expect(200);
        for (const name of stopped) {
          await request(app).post(`${url}/components/${name}/stop`).expect(200);
        }
        fs.writeFileSync(inDocker("no-stop"), "");
        const res = await stop().expect(500);
        expect(res.body.error).toBe(noDocker);
        expect(ledger.getAllEntries()).toMatchObject([
          { composeProjects: [getComposeProjectName("p1", 1)] },
        ]);

        fs.rmSync(inDocker("no-stop"));
        await stop().expect(200);
        expect(running()).toEqual([]);
      });
    });

    describe("while Docker does not run (#2052)", () => {
      const composeProjects = () => ledger.getAllEntries().flatMap((row) => row.composeProjects);
      const stopDocker = () => fs.writeFileSync(inDocker("off"), "");
      const startDocker = () => fs.rmSync(inDocker("off"));
      let bench: Bench;

      beforeEach(async () => {
        bench = addWorktree({ backend: runs(), db: docker("db") });
        await start("backend").expect(200);
        await start("db").expect(200);
        stopDocker();
      });

      it("say why they do not stop, and stop once Docker runs", async () => {
        const res = await request(app).post(`${url}/components/db/stop`).expect(500);
        expect(res.body.error).toBe(noDocker);
        expect(bench.components.db.status).toBe("running");

        startDocker();
        await request(app).post(`${url}/components/db/stop`).expect(200);
        expect(running()).toEqual([]);
      });

      it("hold up no other component when the bench stops", async () => {
        const res = await request(app).post(`${url}/stop`).expect(500);
        expect(res.body.error).toBe(noDocker);
        expect(bench.components).toMatchObject({
          backend: { status: "stopped" },
          db: { status: "running" },
        });

        startDocker();
        await request(app).post(`${url}/stop`).expect(200);
        expect(running()).toEqual([]);
        expect(composeProjects()).toEqual([]);
      });

      it("make the bench say so, also when the user assigned another one", async () => {
        startDocker();
        await assign({ containerId: "0123456789ab", component: "db" }).expect(200);
        stopDocker();
        const res = await request(app).post(`${url}/stop`).expect(500);
        expect(res.body.error).toBe(noDocker);
        expect(composeProjects()).toEqual([getComposeProjectName("p1", 1)]);
      });

      it("keep the bench when it is cleared, until Docker runs", async () => {
        const clear = () => request(app).delete(`${url}?removeWorkspace=true&force=true`);
        await clear().expect(202);
        await waitFor(() => bench.status === "error");
        expect(bench.error).toBe(
          `Teardown failed: ${noDocker}\nThe workspace was not removed.\n` +
            "The bench was kept, so you can clear it again to retry.",
        );
        expect(bench.teardownSteps).toContainEqual(
          expect.objectContaining({ id: "docker-down", status: "error", error: noDocker }),
        );
        expect(fs.existsSync(workspacePath)).toBe(true);

        startDocker();
        await clear().expect(202);
        await waitFor(() => benchManager.getBench("p1", 1) === undefined);
        expect(containers()).toEqual([]);
        expect(composeProjects()).toEqual([]);
        expect(fs.existsSync(workspacePath)).toBe(false);
      });

      it("go with the next clear after a cleanup and retry", async () => {
        expectConsole("warn", `left its containers: ${noDocker}`);
        projectRegistry.updateProjectSettings("p1", {
          worktreeSource: { branchFromDefault: false, pullLatest: false },
        });
        bench.error = "Component 'backend' failed to start";
        await request(app).post(`${url}/cleanup-and-retry`).expect(200);
        await benchManager.whenWorkspaceProvisioned("p1", 1);

        startDocker();
        await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
        await cleared("p1", 1);
        expect(containers()).toEqual([]);
      });

      it.each([
        ["stop", "a start of Roubo", () => benchManager.sweepOrphanedComposeProjects()],
        ["go", "the project is removed by force", removeByForceWithoutDocker],
        [
          "stop",
          "their plugin restarts after a crash (CP-TC-073)",
          () => benchManager.handleComponentPluginPreRestart("runner"),
        ],
      ])("%s at the next start of Roubo with Docker, after %s", async (then, _, takeDown) => {
        expectConsole("warn", new RegExp(`failed for .*${noDocker}`));
        await takeDown();
        expect(ledger.getAllEntries()).toMatchObject([
          { processIds: [], composeProjects: [getComposeProjectName("p1", 1)] },
        ]);

        startDocker();
        await benchManager.sweepOrphanedComposeProjects();
        expect(running()).toEqual([]);
        expect(containers()).toEqual(then === "go" ? [] : ["db"]);
        expect(composeProjects()).toEqual([]);
      });
    });

    describe("that are stopped (#2052)", () => {
      let bench: Bench;

      beforeEach(async () => {
        bench = addWorktree({ db: docker("db") });
        await start("db").expect(200);
      });

      const stop = async (path = "stop") => {
        await request(app).post(`${url}/${path}`).expect(200);
      };

      it.each([
        ["a stop of the component", () => stop("components/db/stop")],
        ["a stop of the bench", () => stop()],
        [
          "a stop of the bench with another container for the component",
          async () => {
            await assign({ containerId: "0123456789ab", component: "db" }).expect(200);
            await stop();
          },
        ],
      ])(
        "keep the bench when it is cleared while Docker does not run, after %s",
        async (_, stopIt) => {
          await stopIt();
          fs.writeFileSync(inDocker("off"), "");
          await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
          await waitFor(() => bench.status === "error");
          expect(bench.error).toContain(noDocker);

          fs.rmSync(inDocker("off"));
          await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
          await cleared("p1", 1);
          expect(containers()).toEqual([]);
          expect(ledger.getAllEntries()).toEqual([]);
        },
      );

      // A new version of the plugin drops what Roubo knows of a stopped component, as
      // a restart of Roubo does.
      it.each(takedowns)(
        "go when only the ledger names them and the bench %s",
        async (_, takeDown) => {
          await stop();
          await benchManager.handleComponentPluginSwapped("runner");
          expect(containers()).toEqual(["db"]);

          await takeDown(bench);
          expect(containers()).toEqual([]);
        },
      );

      it.each([
        ["Roubo starts", () => benchManager.sweepOrphanedComposeProjects()],
        ["their plugin crashes", () => benchManager.handleComponentPluginPreRestart("runner")],
      ])("stay with their bench when %s", async (_, happens) => {
        await stop();
        await happens();
        expect(containers()).toEqual(["db"]);
      });

      it("go at the next start of Roubo with Docker, after the project is removed by force", async () => {
        await stop();
        fs.writeFileSync(inDocker("off"), "");
        expectConsole("warn", new RegExp(`failed for .*${noDocker}`));
        await removeByForceWithoutDocker();

        fs.rmSync(inDocker("off"));
        await benchManager.sweepOrphanedComposeProjects();
        expect(containers()).toEqual([]);
        expect(ledger.getAllEntries()).toEqual([]);
      });
    });

    describe("that run (#2065)", () => {
      const project = getComposeProjectName("p1", 1);
      const startRoubo = () => benchManager.sweepOrphanedComposeProjects();

      beforeEach(async () => {
        addWorktree({ db: docker("db"), cache: docker("cache") });
        await start("db").expect(200);
      });

      it.each([
        ["Roubo starts", startRoubo],
        ["their plugin crashes", () => benchManager.handleComponentPluginPreRestart("runner")],
        [
          "Roubo starts, with the ledger of v0.4.5, which names no project",
          async () => {
            ledger.clearEntry("runner", "p1", 1);
            ledger.recordComposeProject("runner", undefined as unknown as string, 1, project);
            await startRoubo();
          },
        ],
      ])("stop with their data, and go with a Clear, when %s", async (_, happens) => {
        allowConsole("info", "pre-restart cleanup: stopped the containers of roubo-p1-bench-1");
        await happens();
        expect(running()).toEqual([]);
        expect(containers()).toEqual(["db"]);
        expect(ledger.getAllEntries()).toMatchObject([
          { projectId: "p1", composeProjects: [], stoppedComposeProjects: [project] },
        ]);

        // As after a start of Roubo, only the ledger names them.
        await benchManager.handleComponentPluginSwapped("runner");
        await clear();
        expect(containers()).toEqual([]);
        expect(ledger.getAllEntries()).toEqual([]);
      });

      it("are listed as stopped for each plugin when one of the plugins crashes", async () => {
        expectConsole("info", "pre-restart cleanup: stopped the containers of roubo-p1-bench-1");
        ledger.recordComposeProject("another", "p1", 1, project);
        await benchManager.handleComponentPluginPreRestart("runner");
        const stopped = { composeProjects: [], stoppedComposeProjects: [project] };
        expect(ledger.getAllEntries()).toMatchObject([stopped, stopped]);
      });

      it("stay in the ledger when one starts before Roubo stopped the others", async () => {
        fs.writeFileSync(inDocker("slow-stop"), "");
        const swept = startRoubo();
        await waitFor(() => fs.existsSync(inDocker("stopping")));
        await start("cache").expect(200);
        fs.rmSync(inDocker("slow-stop"));
        await swept;

        expect(running()).toEqual(["cache"]);
        expect(ledger.getAllEntries()).toMatchObject([{ composeProjects: [project] }]);
      });

      it("run on when the user assigned them to a component", async () => {
        await start("cache").expect(200);
        await assign({ containerId: "cache", component: "db" }).expect(200);
        await startRoubo();
        expect(running()).toEqual(["cache"]);
      });
    });

    describe("whose start fails (#2059)", () => {
      const project = getComposeProjectName("p1", 1);
      /** `docker compose up` creates the container, and then its port is in use. */
      const failToStart = async (cause = "port-in-use", error = portInUse) => {
        fs.writeFileSync(inDocker(cause), "");
        const res = await start("db");
        expect(res.body.error).toContain(error);
        fs.rmSync(inDocker(cause));
      };

      beforeEach(() => {
        addWorktree({ db: docker("db"), cache: docker("cache") });
      });

      it("go with a Clear after a restart of Roubo", async () => {
        await failToStart();
        // After the restart, only the ledger names them.
        await benchManager.sweepOrphanedComposeProjects();
        await benchManager.handleComponentPluginSwapped("runner");
        await clear();
        expect(containers()).toEqual([]);
        expect(ledger.getAllEntries()).toEqual([]);
      });

      it("leave the ones that run in the ledger as up", async () => {
        await start("cache").expect(200);
        ledger.recordComposeProject("another", "p1", 1, project);
        await failToStart();
        expect(ledger.getEntry("runner", "p1", 1)).toMatchObject({ composeProjects: [project] });
      });

      // An update of the plugin swaps it.
      it("do not make their bench stale when their plugin is swapped", async () => {
        await failToStart();
        await benchManager.handleComponentPluginSwapped("runner");
        expect((await request(app).get("/p1/benches")).body[0]).toMatchObject({ stale: false });
      });

      it("stay in the ledger while another component starts", async () => {
        fs.writeFileSync(inDocker("pulling-cache"), "");
        const started = start("cache").then((res) => res);
        await waitFor(() => isStartingContainers(getComposeProjectName("p1", 1)));
        await failToStart("no-image", noImage);
        expect(ledger.getAllEntries()).toMatchObject([
          { composeProjects: [getComposeProjectName("p1", 1)] },
        ]);
        await benchManager.handleComponentPluginSwapped("runner");
        expect((await request(app).get("/p1/benches")).body[0]).toMatchObject({ stale: false });

        fs.rmSync(inDocker("pulling-cache"));
        await started;
        expect(running()).toEqual(["cache"]);
      });

      it.each([
        ["up", "runs", [project], []],
        ["stopped", "does not run", [], [project]],
      ])(
        "leave the ledger of another plugin as %s when its container %s",
        async (state, _, composeProjects, stoppedComposeProjects) => {
          ledger.recordComposeProject("another", "p1", 1, project);
          fs.mkdirSync(inDocker(project));
          fs.writeFileSync(inDocker(`${project}/of-another`), state);
          await failToStart();

          const row = (id: string) => ledger.getEntry(id, "p1", 1);
          expect(row("runner")).toMatchObject({
            composeProjects: [],
            stoppedComposeProjects: [project],
          });
          expect(row("another")).toMatchObject({ composeProjects });
          expect(row("another")?.stoppedComposeProjects ?? []).toEqual(stoppedComposeProjects);
        },
      );

      it("stay as up in the ledger when a container that they need runs", async () => {
        fs.mkdirSync(inDocker(project));
        fs.writeFileSync(inDocker(`${project}/dependency`), "up");
        await failToStart();
        expect(ledger.getAllEntries()).toMatchObject([{ composeProjects: [project] }]);
      });

      it("need no Docker for a Clear when Docker made none", async () => {
        await failToStart("no-image", noImage);
        fs.writeFileSync(inDocker("off"), "");
        expectConsole("warn", "failed for a bench that started no container");
        await clear();
      });
    });

    it("hold up neither Stop nor Clear when Docker did not run at their start (#2052)", async () => {
      expectConsole("warn", "failed for a bench that started no container");
      fs.writeFileSync(inDocker("off"), "");
      const bench = addWorktree({ db: docker("db") });
      const res = await start("db");
      expect(res.body.error).toContain(noDocker);

      await request(app).post(`${url}/stop`).expect(200);
      expect(bench.components.db.status).toBe("stopped");
      await request(app).delete(`${url}?removeWorkspace=false`).expect(202);
      await cleared("p1", 1);
    });
  });

  it("show as stopped when they end while their plugin is disabled", async () => {
    addProject();
    addBench();
    await start().expect(200);
    await pluginManager.disable("runner");
    try {
      const backend = () => benchManager.getBench("p1", 1)?.components.backend;
      process.kill(Number(backend()?.pid), "SIGKILL");
      await vi.waitFor(async () => {
        await benchManager.refreshComponentStatuses();
        expect(backend()?.status).toBe("stopped");
      });
    } finally {
      await pluginManager.enable("runner");
    }
  });

  it("do not start in a bench with no workspace", async () => {
    const lines = expectConsole("warn", "unsafe persisted workspace path");
    addProject();
    addBench({ workspacePath: "" });

    const res = await request(app).post(`${url}/start`).expect(400);

    expect(res.body.code).toBe("INVALID_STATE");
    expect(lines).toHaveLength(1);
  });

  it.each(["start", "stop"])("answer 400 to %s for a name that is not theirs", async (action) => {
    addProject();
    addBench();

    const res = await request(app).post(`${url}/components/frontend/${action}`).expect(400);

    expect(res.body.code).toBe("COMPONENT_NOT_FOUND");
    expect(res.body).not.toHaveProperty("resolution");
    expect(res.body).not.toHaveProperty("consent");
  });

  // The start and the stop each write to the state file what runs.
  it.each([
    ["/components/backend/start", () => {}],
    ["/components/backend/stop", () => start().expect(200)],
    ["/stop", () => start().expect(200)],
  ])("answer 500 when the state file cannot be written at %s", async (action, prepare) => {
    addProject();
    addBench();
    await prepare();

    const res = await whileWriteFails(path.join(state.getRouboDir(), "state.json"), async () =>
      request(app).post(`${url}${action}`),
    );

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/state\.json/);
  });

  // #978 (CPHMTP-FR-008): the client offers the install from what the answer says.
  it("name the source that has the plugin when it is not installed", async () => {
    addProject({ components: { backend: runs("google-clasp") } });
    addBench();
    const sourceId = await addCatalog([catalogEntry("google-clasp")]);

    const res = await start().expect(400);

    expect(res.body).toEqual({
      error: expect.stringMatching(/not installed; it is available from acme\.example.*registered/),
      code: "COMPONENT_NOT_BOUND",
      resolution: {
        pluginId: "google-clasp",
        state: "single-source",
        source: { sourceId, label: "acme.example", registered: true },
      },
    });
  });

  // #991: the bench page asks for the consent that the answer names.
  it("name the plugin that waits for the consent of the user", async () => {
    addProject();
    addBench();
    removeConsent("runner");
    try {
      const res = await start().expect(400);
      expect(res.body).toEqual({
        error: expect.stringContaining("has not been consented"),
        code: "COMPONENT_NOT_BOUND",
        consent: { pluginId: "runner" },
      });
      expect(statusOf()).toBe("stopped");
    } finally {
      upsertConsent("runner", []);
    }
  });

  it("give the last 200 lines of their log, or as many as the request asks for", async () => {
    addProject({ components: { backend: runs("runner", 250) } });
    addBench();
    await start().expect(200);
    const logs = async (query = "") =>
      (await request(app).get(`${url}/components/backend/logs${query}`).expect(200)).body.logs;
    await vi.waitFor(async () => {
      expect(await logs("?tail=1")).toMatchObject([{ text: "line 250" }]);
    });

    const last = await logs();
    expect(last).toHaveLength(200);
    expect(last[0]).toEqual({
      source: "stdout",
      text: "line 51",
      ts: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect(await logs("?tail=2")).toMatchObject([{ text: "line 249" }, { text: "line 250" }]);
  });

  describe("restart with a new config", () => {
    it("run with the ports of the new config", async () => {
      addProject();
      addBench({
        componentSnapshot: takeComponentSnapshot(makeConfig({ components: { backend: runs() } })),
      });
      live.saveConfig("p1", {
        components: { backend: runs(), worker: runs() },
        ports: { backend: { base: 6000 } },
      });

      const res = await request(app).post(`${url}/restart-with-config`).expect(200);

      expect(res.body).toMatchObject({
        status: "preparing",
        stale: false,
        ports: { backend: 6000 },
      });
      await waitFor(() => benchManager.getBench("p1", 1)?.status === "active");
      expect(statusOf("worker")).toBe("running");
    });

    it("do not restart while the bench is cleared", async () => {
      addProject();
      addBench({}, { status: "clearing" });

      const res = await request(app).post(`${url}/restart-with-config`).expect(409);

      expect(res.body.code).toBe("INVALID_STATE");
    });
  });
});

describe("GET /:projectId/benches/:id/audit-log", () => {
  it("gives what the plugins asked of the host, in order, for all or for one", async () => {
    addProject();
    addBench();
    const entry = (pluginId: string, outcome: "allowed" | "denied") => ({
      ts: "2026-06-21T00:00:00.000Z",
      pluginId,
      benchId: 1,
      method: "host.docker.composeUp",
      params: {},
      outcome,
    });
    const list = async (query = "") => (await request(app).get(`${url}/audit-log${query}`)).body;
    expect(await list()).toEqual([]);
    const entries = [entry("runner", "allowed"), entry("other", "denied")];
    for (const each of entries) benchManager.recordAuditEntry("p1", 1, each);

    expect(await list()).toEqual(entries);
    expect(await list("?pluginId=other")).toEqual([entries[1]]);
  });
});

describe("the tools of a bench", () => {
  const tools: RouboConfig["tools"] = [
    { name: "Web Tool", icon: "globe", type: "browser", url: "http://localhost:{{ports.backend}}" },
    { name: "Note", icon: "pen", type: "shell", command: "echo done > {{workspace}}/note.txt" },
    { name: "Shell", icon: "gear", type: "shell", command: "true", requires: "backend" },
  ];

  it("are listed with the port of the bench, and with what they wait for", async () => {
    addProject({ tools });
    addBench();

    const res = await request(app).get(`${url}/tools`).expect(200);

    expect(res.body).toMatchObject([
      { name: "Web Tool", icon: "globe", type: "browser", url: "http://localhost:5000" },
      { name: "Note", type: "shell", enabled: true },
      { name: "Shell", type: "shell", enabled: false, requires: "backend" },
    ]);
  });

  it("run in the workspace", async () => {
    addProject({ tools });
    addBench();

    await request(app).post(`${url}/tools/1/execute`).expect(200, { success: true });

    expect(fs.readFileSync(path.join(workspacePath, "note.txt"), "utf8")).toBe("done\n");
  });

  it("do not run before the component that they need", async () => {
    addProject({ tools });
    addBench();

    const res = await request(app).post(`${url}/tools/2/execute`).expect(400);

    expect(res.body).toEqual({ success: false, error: expect.stringContaining("is disabled") });
  });
});

describe("GET /:projectId/agent-presets", () => {
  const builtin = [
    { id: "__builtin_agent__", name: "Agent", source: "builtin", bindsDefaultAgent: true },
    { id: "__builtin_agent_plan__", name: "Agent (Plan)", source: "builtin" },
    { id: "__builtin_agent_auto__", name: "Agent (Auto)", source: "builtin" },
  ];

  it("gives the built-in presets, then the agent tools of roubo.yaml", async () => {
    addProject({
      tools: [
        { name: "Web Tool", icon: "globe", type: "browser", url: "https://localhost:5174" },
        { name: "Ship it", icon: "rocket", type: "agent", agent: "claude-code" },
      ],
    });

    const res = await request(app).get("/p1/agent-presets").expect(200);

    expect(res.body.presets).toMatchObject([
      ...builtin,
      { id: "project:Ship it", name: "Ship it", icon: "rocket", source: "project" },
    ]);
  });

  // A preset says how to launch an agent. It is not state of a project.
  it("gives the built-in presets for a project that is not there", async () => {
    const res = await request(app).get("/no-such-project/agent-presets").expect(200);
    expect(res.body.presets).toMatchObject(builtin);
  });
});

describe("the container of a component", () => {
  beforeEach(() => {
    listContainers.mockResolvedValue([container]);
    addProject();
    addBench();
  });

  it("gives the bench its port until it is taken away", async () => {
    const body = { containerId: "0123456789ab", component: "backend" };

    const assigned = await assign(body).expect(200);

    const assignedContainers = {
      backend: { containerId: "0123456789ab", containerName: "db-1", port: 15432 },
    };
    expect(assigned.body).toMatchObject({ ports: { backend: 15432 }, assignedContainers });
    expect(live.persisted("p1", 1)).toMatchObject({ assignedContainers });

    const removed = await request(app).delete(`${url}/assign-container/backend`).expect(200);
    expect(removed.body.ports).toEqual({ backend: 5000 });
    expect(removed.body).not.toHaveProperty("assignedContainers");
  });

  it.each([
    [{ containerId: "0123456789ab" }, 400, { error: "containerId and component are required" }],
    [{ component: "backend" }, 400, { error: "containerId and component are required" }],
    [{ containerId: "gone", component: "backend" }, 404, { code: "CONTAINER_NOT_FOUND" }],
    [{ containerId: "0123456789ab", component: "db" }, 400, { code: "COMPONENT_NOT_FOUND" }],
  ])("is not changed by %j", async (body, status, answer) => {
    const res = await assign(body);

    expect(res.status).toBe(status);
    expect(res.body).toMatchObject(answer);
    expect(live.persisted("p1", 1)?.ports).toEqual({ backend: 5000 });
  });

  describe("that the user assigned", () => {
    const assignIt = () => assign({ containerId: "0123456789ab", component: "backend" });
    const component = () => benchManager.getBench("p1", 1)?.components.backend;
    const refreshed = async () => {
      await benchManager.refreshComponentStatuses();
      return component();
    };
    /** Docker answers this for the container, and for no other. */
    const containerIs = (state: object) =>
      inspectContainer.mockImplementation(async (id: string) => {
        if (id !== "0123456789ab") throw new Error(`no such container: ${id}`);
        return { State: state };
      });

    beforeEach(async () => {
      live.saveConfig("p1", {
        components: {
          backend: {
            plugin: { id: "runner" },
            config: { kind: "docker", composeFile: "docker-compose.yml", service: "db" },
          },
        },
      });
      containerIs({ Running: true });
      await assignIt().expect(200);
    });

    it("keeps the component running, with its id (#2041)", async () => {
      expect(await refreshed()).toMatchObject({ status: "running", containerId: "0123456789ab" });
    });

    it("stops the component when it stops, and runs it when it runs again (#2041)", async () => {
      await refreshed();

      containerIs({ Running: false });
      expect(await refreshed()).toMatchObject({ status: "stopped", containerId: undefined });

      containerIs({ Running: true });
      expect(await refreshed()).toMatchObject({ status: "running" });
    });

    it("shows a failed health check until the container is healthy (#2041)", async () => {
      containerIs({ Running: true, Health: { Status: "unhealthy" } });
      expect(await refreshed()).toMatchObject({
        status: "stopped",
        error: "Container health check failed",
      });

      containerIs({ Running: true, Health: { Status: "healthy" } });
      expect(await refreshed()).toMatchObject({ status: "running", error: undefined });
    });

    it("stops the component when it stops before its health check ends (#2041)", async () => {
      containerIs({ Running: true, Health: { Status: "starting" } });
      expect(await refreshed()).toMatchObject({ status: "starting" });

      containerIs({ Running: false });
      expect(await refreshed()).toMatchObject({ status: "stopped" });
    });

    it.each([
      ["a status refresh", () => benchManager.refreshComponentStatuses()],
      ["the start of Roubo", () => benchManager.reconcile()],
    ])(
      "does not stop a component that gets another container during %s (#2041)",
      async (_, read) => {
        let answer: (container: object) => void = () => {};
        const asked = new Promise<void>((resolve) => {
          inspectContainer.mockImplementation(() => {
            resolve();
            return new Promise((answered) => {
              answer = answered;
            });
          });
        });
        const reading = read();
        await asked;
        listContainers.mockResolvedValue([{ ...container, Id: "fedcba9876543210" }]);
        await assign({ containerId: "fedcba987654", component: "backend" }).expect(200);

        answer({ State: { Running: false } });
        await reading;

        expect(component()).toMatchObject({ status: "running" });
      },
    );

    it("runs the component after a restart of Roubo (#2041)", async () => {
      live.reload("p1", 1);
      expect(component()?.status).toBe("stopped");

      await benchManager.reconcile();

      expect(component()).toMatchObject({ status: "running", containerId: "0123456789ab" });
    });

    it("runs on when the component is stopped, which then stays stopped until its start (#2041)", async () => {
      await request(app).post(`${url}/components/backend/stop`).expect(200);
      expect(await refreshed()).toMatchObject({ status: "stopped", containerId: undefined });

      await request(app).post(`${url}/components/backend/start`).expect(200);
      expect(await refreshed()).toMatchObject({ status: "running" });
      containerIs({ Running: false });
      expect(await refreshed()).toMatchObject({ status: "stopped" });
    });

    it("runs a stopped component when the user assigns it again (#2041)", async () => {
      await request(app).post(`${url}/components/backend/stop`).expect(200);

      await assignIt().expect(200);

      expect(await refreshed()).toMatchObject({ status: "running" });
      containerIs({ Running: false });
      expect(await refreshed()).toMatchObject({ status: "stopped" });
    });

    it("runs a stopped component when the state file names another container (#2041)", async () => {
      inspectContainer.mockResolvedValue({ State: { Running: true } });
      const editState = (branch: string, containerId: string) => {
        const edited = structuredClone(state.loadState());
        edited.benches[0].branch = branch;
        const assigned = { containerId, containerName: "db-1", port: 15432 };
        edited.benches[0].assignedContainers = { backend: assigned };
        benchManager.applyStateFileEdit(edited);
      };
      await request(app).post(`${url}/components/backend/stop`).expect(200);

      editState("another-branch", "0123456789ab");
      expect(await refreshed()).toMatchObject({ status: "stopped" });

      editState("another-branch", "fedcba987654");
      expect(await refreshed()).toMatchObject({ status: "running", containerId: "fedcba987654" });
    });

    it("gives the component back to the container of the bench when it is taken away (#2041)", async () => {
      await request(app).post(`${url}/components/backend/stop`).expect(200);
      const Labels = {
        "com.docker.compose.project": getComposeProjectName("p1", 1),
        "com.docker.compose.service": "db",
      };
      const own = { ...container, Id: "fedcba", Labels, Status: "Up 2 minutes" };
      listContainers.mockResolvedValue([container, own]);

      await request(app).delete(`${url}/assign-container/backend`).expect(200);

      expect(await refreshed()).toMatchObject({ status: "running", containerId: "fedcba" });
    });

    // #2030: with no plugin there is no descriptor, and no process of its own.
    it("runs on when the plugin of the component is disabled", async () => {
      await pluginManager.disable("runner");
      try {
        expect(await refreshed()).toMatchObject({ status: "running" });
      } finally {
        await pluginManager.enable("runner");
      }
    });
  });

  it("is not taken away twice", async () => {
    const res = await request(app).delete(`${url}/assign-container/backend`).expect(400);
    expect(res.body.code).toBe("NOT_ASSIGNED");
  });
});

describe("the notifications of a bench", () => {
  const notification = (id: string, rest: Partial<BenchNotification> = {}): BenchNotification => ({
    id,
    type: "component-error",
    priority: "action-needed",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...rest,
  });
  const ofBench = notification("n1");
  const ofSession = notification("n2", { type: "agent-waiting", sourceSessionId: "s1" });
  const dismiss = (rest = "") => request(app).delete(`${url}/notifications${rest}`).expect(200);

  beforeEach(() => {
    addProject();
    addBench({ notifications: [ofBench, ofSession] });
  });

  it("go when the user opens the bench, but not the ones of a session", async () => {
    const res = await dismiss();
    expect(res.body).toEqual([ofSession]);
    expect(live.persisted("p1", 1)?.notifications).toEqual([ofSession]);
  });

  it("go one at a time, and a second time changes nothing", async () => {
    const drops = expectConsole("info", /stack-drop .* session=s1 reason=dismissed$/);
    expect((await dismiss("/n2")).body).toEqual([ofBench]);
    expect((await dismiss("/n2")).body).toEqual([ofBench]);
    expect(drops).toHaveLength(1);
    expect(live.persisted("p1", 1)?.notifications).toEqual([ofBench]);
  });

  it("stay for a wait that the user has seen, and take no mark on another one", async () => {
    const see = (id: string) => request(app).post(`${url}/notifications/${id}/seen`).expect(200);
    const seen = { ...ofSession, seenAt: expect.any(String) };
    expect((await see("n2")).body).toEqual([ofBench, seen]);
    expect((await see("n1")).body).toEqual([ofBench, seen]);
    expect(live.persisted("p1", 1)?.notifications).toEqual([ofBench, seen]);
  });
});
