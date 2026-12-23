/**
 * The roubo.yaml watch of each registered project, against real temp
 * directories, the real config parser and real chokidar. Only the state dir,
 * the persisted project list and the plugin manager are redirected; the
 * notification stream is read through a fake client.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Response } from "express";
import type { InputChangedEvent } from "@roubo/shared";

const hoisted = vi.hoisted(() => ({
  rouboDir: "",
  projects: [] as { id: string; repoPath: string }[],
}));
vi.mock("./state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./state.js")>();
  return {
    ...actual,
    getRouboDir: () => hoisted.rouboDir,
    loadProjects: () => ({ projects: hoisted.projects }),
    addProject: (entry: { id: string; repoPath: string }) => {
      hoisted.projects = [...hoisted.projects.filter((p) => p.id !== entry.id), entry];
    },
    removeProject: (id: string) => {
      hoisted.projects = hoisted.projects.filter((p) => p.id !== id);
    },
    getPersistedBenches: () => [],
    removeBench: () => undefined,
  };
});
vi.mock("./plugin-manager.js", () => ({ getComponentManifests: () => [] }));
vi.mock("./cut-list-query-service.js", () => ({
  cutListQueryService: { evictProject: () => undefined, evictPlugin: () => undefined },
}));

import * as registry from "./project-registry.js";
import { atomicWrite } from "./state.js";
import { resetSelfWriteTokens } from "./self-write-tokens.js";
import { addClient, _resetClientsForTest } from "./sse.js";
import { makeWaitFor, quiet } from "../test/watch-waits.js";

let base: string;
let lanternDir: string;
let configFile: string;
let lines: string[];
let streamed: unknown[];

// The timings of the watches under test. The poll backs up a file event that
// the system dropped, so with the poll of one second that a user gets, a test
// that lost an event waited that second. A quiet follows the settle window
// (see ../test/watch-waits.ts).
const WATCH = { settleMs: 50, rearmPollMs: 100 };
const QUIET = { settleMs: WATCH.settleMs };

const waitFor = makeWaitFor(() => `log so far:\n${lines.join("\n")}`, 4_000);

function configLines(outcome: string): string[] {
  return lines.filter(
    (l) =>
      l.startsWith("[input-watcher] surface=project-config ") && l.includes(` outcome=${outcome} `),
  );
}

function inputEvents(): InputChangedEvent[] {
  return streamed.filter(
    (e): e is InputChangedEvent => (e as { type?: string }).type === "input-changed",
  );
}

function roubo(name: string, opts: { webBase?: number; worker?: boolean } = {}): string {
  const worker = opts.worker
    ? "  worker:\n    plugin:\n      id: process\n    config:\n      command: npm run worker\n"
    : "";
  const workerPort = opts.worker ? "  worker:\n    base: 4300\n" : "";
  return (
    `project:\n  name: ${name}\n  displayName: ${name}\nlayout:\n  type: single-repo\n` +
    `components:\n  web:\n    plugin:\n      id: process\n    config:\n      command: npm start\n` +
    worker +
    `ports:\n  web:\n    base: ${opts.webBase ?? 4100}\n` +
    workerPort +
    `benches:\n  max: 3\n`
  );
}

function makeProjectDir(name: string, yaml: string): string {
  const dir = path.join(base, name);
  fs.mkdirSync(path.join(dir, ".roubo"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".roubo", "roubo.yaml"), yaml);
  return dir;
}

async function armed(projectId: string): Promise<void> {
  const watch = registry.__test.configWatch(projectId);
  if (!watch) throw new Error(`no roubo.yaml watch for ${projectId}`);
  await watch.ready;
}

beforeEach(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-config-watch-")));
  hoisted.rouboDir = path.join(base, "state");
  fs.mkdirSync(hoisted.rouboDir, { recursive: true });
  lanternDir = makeProjectDir("lantern", roubo("lantern"));
  configFile = path.join(lanternDir, ".roubo", "roubo.yaml");
  hoisted.projects = [{ id: "lantern", repoPath: lanternDir }];
  resetSelfWriteTokens();
  lines = [];
  streamed = [];
  const capture = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(capture);
  }
  _resetClientsForTest();
  addClient({
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    on: vi.fn(),
    write: vi.fn((chunk: string) => {
      const match = /^data: (.*)\n\n$/s.exec(chunk);
      if (match) streamed.push(JSON.parse(match[1]));
      return true;
    }),
  } as unknown as Response);

  registry.__test.reset();
  registry.registerLiveBenchSource(null);
  registry.initialize();
  registry.watchProjectConfigs(WATCH);
  await armed("lantern");
});

afterEach(async () => {
  await registry.unwatchProjectConfigs();
  registry.__test.reset();
  _resetClientsForTest();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("roubo.yaml watch", () => {
  it("HR-TC-001: a saved roubo.yaml applies with no relaunch, with one applied log line and one notice", async () => {
    fs.writeFileSync(configFile, roubo("lantern", { worker: true }));
    await waitFor(() => configLines("applied").length === 1);
    await quiet(QUIET);

    expect(configLines("applied")).toHaveLength(1);
    expect(Object.keys(registry.getProject("lantern")?.config?.components ?? {})).toEqual([
      "web",
      "worker",
    ]);
    expect(inputEvents()).toEqual([
      {
        type: "input-changed",
        surface: "project-config",
        outcome: "applied",
        projectId: "lantern",
        summary: "Project lantern: roubo.yaml applied.",
      },
    ]);
  });

  it("HR-TC-002: an apply under a running bench names the stale bench in the notice", async () => {
    registry.registerLiveBenchSource({
      listBenchIds: () => [2],
      dropBenches: () => 0,
      removeWorkspaces: async () => ({ leftovers: [] }),
      listStaleBenchIds: () => [2],
    });

    fs.writeFileSync(configFile, roubo("lantern", { webBase: 4200 }));
    await waitFor(() => inputEvents().length === 1);

    expect(inputEvents()[0]).toMatchObject({
      outcome: "applied",
      projectId: "lantern",
      benchIds: [2],
      summary: "Project lantern: roubo.yaml applied. 1 bench is stale.",
    });
  });

  it("HR-TC-004: a half-typed roubo.yaml keeps the last good config live and sends the path and first error", async () => {
    const lastGood = registry.getProject("lantern");
    fs.writeFileSync(
      configFile,
      roubo("lantern").replace(
        "      command: npm start\n",
        "      command: npm start\n    command: 42\n",
      ),
    );
    await waitFor(() => configLines("rejected").length === 1);
    await quiet(QUIET);

    const events = inputEvents();
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.outcome).toBe("rejected");
    expect(event.error?.path).toBe(".roubo/roubo.yaml");
    expect(event.error?.first).toMatch(/^components\.web/);
    expect(event.summary).toBe(
      `Project lantern: roubo.yaml not applied. .roubo/roubo.yaml: ${event.error?.first}. Last good config is still live.`,
    );
    // GET /api/projects reads getProjects: the previous valid config.
    expect(registry.getProjects()).toEqual([lastGood]);
    expect(registry.getProject("lantern")?.configValid).toBe(true);
  });

  it("HR-TC-038: a notice with two errors carries the path and the first error only", async () => {
    fs.writeFileSync(configFile, roubo("lantern").replace("max: 3", "max: many\n  extra: 1"));
    await waitFor(() => inputEvents().length === 1);

    const [event] = inputEvents();
    expect(event.outcome).toBe("rejected");
    expect(event.error?.path).toBe(".roubo/roubo.yaml");
    expect(event.error?.first).not.toContain(";");
    expect(event.summary).toContain(".roubo/roubo.yaml");
    expect(event.summary.endsWith("Last good config is still live.")).toBe(true);
  });

  it("HR-TC-005: the next valid save sends an applied event with no error or path field, even when it restores the last good content", async () => {
    const good = fs.readFileSync(configFile, "utf-8");
    fs.writeFileSync(configFile, "project: [\n");
    await waitFor(() => inputEvents().length === 1);
    expect(inputEvents()[0].outcome).toBe("rejected");

    fs.writeFileSync(configFile, good);
    await waitFor(() => inputEvents().length === 2);

    const applied = inputEvents()[1];
    expect(applied).toEqual({
      type: "input-changed",
      surface: "project-config",
      outcome: "applied",
      projectId: "lantern",
      summary: "Project lantern: roubo.yaml applied.",
    });
    expect(applied).not.toHaveProperty("error");
    expect(applied).not.toHaveProperty("path");
  });

  it("HR-TC-005: an app write of valid content after a rejected hand save sends one applied event that clears the notice, and the next app write sends none", async () => {
    fs.writeFileSync(configFile, "project: [\n");
    await waitFor(() => inputEvents().length === 1);
    expect(inputEvents()[0]).toMatchObject({ outcome: "rejected", projectId: "lantern" });

    // The app writes roubo.yaml through atomicWrite, then reloads it itself.
    atomicWrite(configFile, roubo("lantern", { webBase: 4700 }));
    registry.reloadConfig("lantern");

    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4700);
    expect(inputEvents()).toHaveLength(2);
    expect(inputEvents()[1]).toEqual({
      type: "input-changed",
      surface: "project-config",
      outcome: "applied",
      projectId: "lantern",
      summary: "Project lantern: roubo.yaml applied.",
    });
    expect(configLines("applied")).toHaveLength(1);
    await waitFor(() => configLines("self-write").length === 1);

    // An ordinary applied app write sends nothing (HR-TC-041).
    atomicWrite(configFile, roubo("lantern", { webBase: 4800 }));
    registry.reloadConfig("lantern");
    await waitFor(() => configLines("self-write").length === 2);
    await quiet(QUIET);
    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4800);
    expect(inputEvents()).toHaveLength(2);
    expect(configLines("applied")).toHaveLength(1);
  });

  it("HR-TC-001: a save made after the registry parsed roubo.yaml and before the watch armed still applies", async () => {
    await registry.unwatchProjectConfigs();
    registry.__test.reset();
    registry.initialize();
    // At boot the plugin manager initializes between the parse and the arm.
    fs.writeFileSync(configFile, roubo("lantern", { webBase: 4200 }));
    const harborDir = makeProjectDir("harbor", roubo("harbor", { webBase: 4900 }));
    registry.registerProject(harborDir);
    fs.writeFileSync(
      path.join(harborDir, ".roubo", "roubo.yaml"),
      roubo("harbor", { webBase: 5000 }),
    );
    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4100);

    registry.watchProjectConfigs(WATCH);
    await armed("lantern");
    await armed("harbor");

    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4200);
    expect(registry.getProject("harbor")?.config?.ports.web.base).toBe(5000);
    expect(
      inputEvents()
        .map((e) => [e.projectId, e.outcome])
        .sort(),
    ).toEqual([
      ["harbor", "applied"],
      ["lantern", "applied"],
    ]);

    // A later save of the same content is deduped, and sends nothing more.
    fs.writeFileSync(configFile, roubo("lantern", { webBase: 4200 }));
    await waitFor(() => configLines("deduped").length === 1);
    expect(inputEvents()).toHaveLength(2);
  });

  // A save arms one timer for the length of the settle window, so the window
  // shows here with no wait for it (#1911).
  async function timerDelaysOfSave(): Promise<unknown[]> {
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      fs.writeFileSync(configFile, roubo("lantern", { worker: true }));
      await waitFor(() => configLines("applied").length === 1);
      return timers.mock.calls.map(([, delay]) => delay);
    } finally {
      timers.mockRestore();
    }
  }

  it("settles a saved roubo.yaml for 150 ms when the watches are armed with no settle time", async () => {
    await registry.unwatchProjectConfigs();
    registry.__test.reset();
    registry.initialize();
    registry.watchProjectConfigs();
    await armed("lantern");

    expect(await timerDelaysOfSave()).toContain(150);
  });

  it("settles a saved roubo.yaml for the settle time that the watches are armed with", async () => {
    const delays = await timerDelaysOfSave();

    expect(delays).toContain(WATCH.settleMs);
    expect(delays).not.toContain(150);
  });

  // A watch arms one interval for its poll, so the poll time shows here with
  // no wait for it.
  async function pollTimesOfArm(options?: { rearmPollMs?: number }): Promise<unknown[]> {
    await registry.unwatchProjectConfigs();
    registry.__test.reset();
    registry.initialize();
    const intervals = vi.spyOn(globalThis, "setInterval");
    try {
      registry.watchProjectConfigs(options);
      await armed("lantern");
      return intervals.mock.calls.map(([, delay]) => delay);
    } finally {
      intervals.mockRestore();
    }
  }

  it("polls a roubo.yaml watch each second when the watches are armed with no poll time", async () => {
    expect(await pollTimesOfArm()).toEqual([1_000]);
  });

  it("polls a roubo.yaml watch at the poll time that the watches are armed with", async () => {
    expect(await pollTimesOfArm({ rearmPollMs: 250 })).toEqual([250]);
  });

  it("HR-TC-041: a watch armed over an unchanged roubo.yaml runs nothing", async () => {
    await registry.unwatchProjectConfigs();
    registry.__test.reset();
    registry.initialize();
    registry.watchProjectConfigs(WATCH);
    await armed("lantern");
    await quiet(QUIET);

    expect(configLines("applied")).toHaveLength(0);
    expect(inputEvents()).toHaveLength(0);
  });

  it("HR-TC-010: an atomic-rename save (write to temp, rename) is detected", async () => {
    const tmp = path.join(lanternDir, ".roubo", ".roubo.yaml.swp");
    fs.writeFileSync(tmp, roubo("lantern", { webBase: 4400 }));
    fs.renameSync(tmp, configFile);
    await waitFor(() => configLines("applied").length === 1);

    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4400);
    expect(inputEvents()).toHaveLength(1);
  });

  it("HR-TC-041: an unchanged save logs deduped and an app write logs self-write, and neither sends an event", async () => {
    fs.writeFileSync(configFile, fs.readFileSync(configFile, "utf-8"));
    await waitFor(() => configLines("deduped").length === 1);

    // The app writes roubo.yaml through atomicWrite, then reloads it itself.
    atomicWrite(configFile, roubo("lantern", { webBase: 4500 }));
    registry.reloadConfig("lantern");
    await waitFor(() => configLines("self-write").length === 1);
    await quiet(QUIET);

    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4500);
    expect(configLines("applied")).toHaveLength(0);
    expect(inputEvents()).toHaveLength(0);
  });

  it("HR-TC-041: a guided save that renames project.name re-parses the project registered at that repo, with no event", async () => {
    const { default: express } = await import("express");
    const { default: request } = await import("supertest");
    const YAML = await import("yaml");
    const { default: router } = await import("../routes/projects.js");
    const app = express();
    app.use(express.json());
    app.use("/", router);

    const config = YAML.parse(roubo("beacon", { webBase: 4900 }));
    const res = await request(app).post("/save-config").send({ repoPath: lanternDir, config });
    expect(res.status).toBe(200);

    const live = registry.getProject("lantern");
    expect(live?.config?.project.name).toBe("beacon");
    expect(live?.config?.ports.web.base).toBe(4900);
    expect(registry.getProject("beacon")).toBeUndefined();

    await waitFor(() => configLines("self-write").length === 1);
    await quiet(QUIET);
    expect(configLines("applied")).toHaveLength(0);
    expect(inputEvents()).toHaveLength(0);
  });

  it("HR-TC-004: a rejected app write keeps the last good config, sends one rejected event, and a hand save of the same content runs again", async () => {
    const lastGood = registry.getProject("lantern");
    const invalid = roubo("lantern").replace("max: 3", "max: many");

    // The app writes roubo.yaml through atomicWrite, then reloads it itself.
    atomicWrite(configFile, invalid);
    const live = registry.reloadConfig("lantern");

    expect(live).toBe(lastGood);
    expect(registry.getProject("lantern")?.configValid).toBe(true);
    expect(configLines("rejected")).toHaveLength(1);
    expect(inputEvents()).toHaveLength(1);
    const [event] = inputEvents();
    expect(event).toMatchObject({ outcome: "rejected", projectId: "lantern" });
    expect(event.error?.path).toBe(".roubo/roubo.yaml");
    expect(event.summary.endsWith("Last good config is still live.")).toBe(true);

    // The watch takes the write as the app's own and sends nothing more.
    await waitFor(() => configLines("self-write").length === 1);
    await quiet(QUIET);
    expect(inputEvents()).toHaveLength(1);

    // The same content saved by hand is re-parsed, not deduped.
    fs.writeFileSync(configFile, invalid);
    await waitFor(() => configLines("rejected").length === 2);
    expect(configLines("deduped")).toHaveLength(0);
    expect(inputEvents()).toHaveLength(2);
    expect(inputEvents()[1].outcome).toBe("rejected");
  });

  it("HR-TC-009: the manual reload applies unchanged content with no dedupe and writes one applied line and one event", async () => {
    fs.writeFileSync(configFile, fs.readFileSync(configFile, "utf-8"));
    await waitFor(() => configLines("deduped").length === 1);
    expect(inputEvents()).toHaveLength(0);

    const project = registry.reloadConfigManually("lantern");

    expect(project.configValid).toBe(true);
    expect(configLines("applied")).toHaveLength(1);
    expect(configLines("applied")[0]).toContain(`path=${configFile} `);
    expect(inputEvents()).toEqual([
      {
        type: "input-changed",
        surface: "project-config",
        outcome: "applied",
        projectId: "lantern",
        summary: "Project lantern: roubo.yaml applied.",
      },
    ]);
  });

  it("HR-TC-041: after a rejected hand save, a manual reload that applies the same content makes the next unchanged save deduped with no event", async () => {
    // A second project holds the port base the hand save asks for.
    const harborDir = makeProjectDir("harbor", roubo("harbor", { webBase: 4900 }));
    registry.registerProject(harborDir);
    await armed("harbor");
    const lanternEvents = () => inputEvents().filter((e) => e.projectId === "lantern");

    const conflicting = roubo("lantern", { webBase: 4900 });
    fs.writeFileSync(configFile, conflicting);
    await waitFor(() => configLines("rejected").length === 1);
    expect(lanternEvents()).toHaveLength(1);
    expect(lanternEvents()[0].outcome).toBe("rejected");

    // The cause is fixed elsewhere, then the user presses manual reload.
    await registry.unregisterProject("harbor");
    const project = registry.reloadConfigManually("lantern");
    expect(project.config?.ports.web.base).toBe(4900);
    expect(configLines("applied")).toHaveLength(1);
    expect(lanternEvents()).toHaveLength(2);
    expect(lanternEvents()[1].outcome).toBe("applied");

    // The same content saved again is the applied content: deduped, no event.
    fs.writeFileSync(configFile, conflicting);
    await waitFor(() => configLines("deduped").length === 1);
    await quiet(QUIET);
    expect(configLines("applied")).toHaveLength(1);
    expect(lanternEvents()).toHaveLength(2);
  });

  it("HR-TC-041: after a rejected hand save, an app write that applies the same content makes the next unchanged save deduped with no event", async () => {
    const harborDir = makeProjectDir("harbor", roubo("harbor", { webBase: 4900 }));
    registry.registerProject(harborDir);
    await armed("harbor");
    const lanternEvents = () => inputEvents().filter((e) => e.projectId === "lantern");

    const conflicting = roubo("lantern", { webBase: 4900 });
    fs.writeFileSync(configFile, conflicting);
    await waitFor(() => configLines("rejected").length === 1);
    expect(lanternEvents()).toHaveLength(1);

    await registry.unregisterProject("harbor");
    // The app writes the same content through atomicWrite, then reloads it.
    atomicWrite(configFile, conflicting);
    registry.reloadConfig("lantern");
    expect(registry.getProject("lantern")?.config?.ports.web.base).toBe(4900);
    // The applied event clears the open error notice (HR-TC-005).
    expect(lanternEvents()).toHaveLength(2);
    expect(lanternEvents()[1].outcome).toBe("applied");
    await waitFor(() => configLines("self-write").length === 1);

    fs.writeFileSync(configFile, conflicting);
    await waitFor(() => configLines("deduped").length === 1);
    await quiet(QUIET);
    expect(configLines("applied")).toHaveLength(1);
    expect(lanternEvents()).toHaveLength(2);
  });

  it("HR-TC-045: a save reaches one log line and one event well within the 2 s budget", async () => {
    const start = Date.now();
    fs.writeFileSync(configFile, roubo("lantern", { webBase: 4600 }));
    await waitFor(() => inputEvents().length === 1, 2_000);

    expect(Date.now() - start).toBeLessThan(2_000);
    expect(configLines("applied")).toHaveLength(1);
  });

  it("arms a watch for a project registered after boot and disposes it at unregister", async () => {
    const harborDir = makeProjectDir("harbor", roubo("harbor", { webBase: 4800 }));
    registry.registerProject(harborDir);
    await armed("harbor");

    fs.writeFileSync(
      path.join(harborDir, ".roubo", "roubo.yaml"),
      roubo("harbor", { webBase: 4900 }),
    );
    await waitFor(() => inputEvents().some((e) => e.projectId === "harbor"));
    expect(registry.getProject("harbor")?.config?.ports.web.base).toBe(4900);

    await registry.unregisterProject("harbor");
    expect(registry.__test.configWatch("harbor")).toBeUndefined();
  });
});
