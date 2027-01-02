import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  processManager,
  pluginManager,
  portAllocator,
  configParser,
  execModule,
  setupCreateBenchMocks,
  setupProcessMocks,
} from "../test/bench-manager.js";
import type { PersistedBench, PersistedState } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { getLoginShell, loginShellScriptArgs } from "./env.js";
import { benchRefusedNotice } from "./state-dir-watch.js";
import { hashDefinitions, takeComponentSnapshot } from "../lib/bench-config.js";

useBenchManager();

// ── Component snapshot, stale marker and Restart with new config ──

function snapshotProcessConfig(
  command: string,
  extra: Partial<ReturnType<typeof makeConfig>> = {},
): ReturnType<typeof makeConfig> {
  return makeConfig({
    components: {
      backend: {
        plugin: { id: "process" },
        config: { command },
        type: "process",
        command,
      },
    },
    ports: { backend: { base: 5000 } },
    ...extra,
  });
}

/**
 * Set up an existing bench through initialize() whose persisted record holds a
 * snapshot of `snapshotOf` while the project's live config is `live`. Without
 * `snapshotOf` the record is a legacy one, with no snapshot.
 */
function benchOne() {
  const bench = benchManager.getBench("test-project", 1);
  if (!bench) throw new Error("expected bench 1");
  return bench;
}

function setupSnapshotBench(
  live: ReturnType<typeof makeConfig>,
  snapshotOf?: ReturnType<typeof makeConfig>,
  benchSetupComplete = true,
) {
  const project = makeProject({ config: live });
  const ports = { backend: 5001 };
  vi.mocked(stateService.loadState).mockReturnValue({
    benches: [
      makePersistedBench({
        ports,
        componentSetupState: { backend: true },
        benchSetupComplete,
        ...(snapshotOf && { componentSnapshot: takeComponentSnapshot(snapshotOf) }),
      }),
    ],
  });
  vi.mocked(projectRegistry.getProject).mockReturnValue(project);
  vi.mocked(portAllocator.allocatePorts).mockReturnValue(ports);
  vi.mocked(stateService.getWorkspacePath).mockReturnValue(
    "/home/.roubo/workspaces/test-project/bench-1",
  );
  vi.mocked(configParser.buildTemplateContext).mockReturnValue({
    ports,
    portHttps: {},
    workspace: "/home/.roubo/workspaces/test-project/bench-1",
    components: {},
  });
  vi.mocked(configParser.resolveTemplate).mockImplementation((s) => s);
  vi.mocked(configParser.resolveServiceEnv).mockImplementation((env) => env);
  benchManager.initialize();
  return project;
}

// The bench serialiser, imported after the module reset of each test so it
// reads the same project-registry mock the test configures.
let serializeBench: typeof import("./bench-serializer.js").serializeBench;

async function resetSnapshotTestState() {
  serializeBench = (await import("./bench-serializer.js")).serializeBench;
}

describe("component snapshot (HR-FR-003, HR-FR-004)", () => {
  beforeEach(resetSnapshotTestState);

  it("HR-TC-007: a bench set up now stores componentSnapshot on its persisted record, with no stale key", async () => {
    const project = setupCreateBenchMocks();
    project.config = makeConfig({ benches: { max: 5, setup: "npm ci", shell: "bash -lc" } });
    setupProcessMocks();

    const bench = benchManager.createBench("test-project", "feature-branch");

    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });
    const persisted = vi.mocked(stateService.addBench).mock.calls[0][0];
    expect(persisted.componentSnapshot).toEqual({
      components: project.config.components,
      ports: project.config.ports,
      benches: { setup: "npm ci", shell: "bash -lc" },
      configHash: hashDefinitions(project.config),
      takenAt: expect.any(String),
    });
    expect(persisted).not.toHaveProperty("stale");
    expect(bench.componentSnapshot?.configHash).toBe(hashDefinitions(project.config));
    expect(serializeBench(bench).stale).toBe(false);
  });

  it("HR-TC-007: a roubo.yaml change marks the bench stale, a revert clears it, and a tools-only change does not mark it", async () => {
    const project = setupCreateBenchMocks();
    setupProcessMocks();
    const original = project.config;
    if (!original) throw new Error("expected a config");
    const bench = benchManager.createBench("test-project", "feature-branch");
    await vi.waitFor(() => {
      expect(stateService.addBench).toHaveBeenCalled();
    });

    // 1. Change and save roubo.yaml: the bench reports stale=true.
    project.config = {
      ...original,
      components: {
        backend: { plugin: { id: "process" }, config: { command: "npm run start:new" } },
      },
    };
    expect(serializeBench(bench).stale).toBe(true);

    // 2. The record that would be written has the snapshot and no 'stale' key.
    const record = stateService.toPersistedBench(serializeBench(bench));
    expect(record.componentSnapshot?.components).toEqual(original.components);
    expect(record).not.toHaveProperty("stale");
    // The in-memory bench never holds the flag either: only the serialiser adds it.
    expect(benchManager.getBench("test-project", 1)).not.toHaveProperty("stale");

    // 3. Revert roubo.yaml to the snapshotted content: stale=false.
    project.config = structuredClone(original);
    expect(serializeBench(bench).stale).toBe(false);

    // 4. Change only the tools section: stale=false.
    project.config = {
      ...structuredClone(original),
      tools: [{ type: "browser", name: "App", icon: "globe", url: "http://localhost" }],
    };
    expect(serializeBench(bench).stale).toBe(false);
  });

  it("HR-TC-007: a setup-command change marks a bench stale even after its setup completed", () => {
    const set = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "npm ci" } });
    const live = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "pnpm i" } });
    setupSnapshotBench(live, set, true);

    const bench = benchOne();
    expect(bench.benchSetupComplete).toBe(true);
    expect(serializeBench(bench).stale).toBe(true);
  });

  it("HR-TC-006: a legacy bench record without a snapshot loads, reads the live config, and is never marked stale", async () => {
    const live = snapshotProcessConfig("npm start");
    const project = setupSnapshotBench(live);
    setupProcessMocks();

    // 1. The bench loads without error.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.status).toBe("idle");
    expect(bench.error).toBeUndefined();
    expect(bench.componentSnapshot).toBeUndefined();

    // 2. A roubo.yaml save for the project: the bench is not marked stale, and
    // its next start reads the live definition.
    project.config = snapshotProcessConfig("npm run start:new");
    expect(serializeBench(bench).stale).toBe(false);

    await benchManager.startComponent("test-project", 1, "backend");
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "npm",
      ["run", "start:new"],
      expect.any(Object),
      expect.any(String),
    );
    // Its record gains no snapshot key until it takes one.
    expect(stateService.toPersistedBench(bench)).not.toHaveProperty("componentSnapshot");
  });

  it("a single-component start after a roubo.yaml change keeps the snapshotted definition", async () => {
    setupSnapshotBench(
      snapshotProcessConfig("npm run start:new"),
      snapshotProcessConfig("npm start"),
    );
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "npm",
      ["start"],
      expect.any(Object),
      expect.any(String),
    );
    const bench = benchOne();
    // The start read the snapshot and took no new one.
    expect(bench.componentSnapshot?.components.backend.config).toEqual({ command: "npm start" });
    expect(serializeBench(bench).stale).toBe(true);
  });

  it("a bench reloaded at boot keeps the component definitions of its snapshot", () => {
    const set = snapshotProcessConfig("npm start");
    const live = makeConfig({
      components: {
        backend: { plugin: { id: "process" }, config: { command: "npm start" } },
        worker: { plugin: { id: "process" }, config: { command: "npm run worker" } },
      },
    });
    setupSnapshotBench(live, set);

    const bench = benchOne();
    expect(Object.keys(bench.components)).toEqual(["backend"]);
  });
});

describe("restartBenchWithConfig (HR-FR-005)", () => {
  beforeEach(resetSnapshotTestState);

  it("re-snapshots from the live config, starts the components under it, and clears the stale marker", async () => {
    const live = snapshotProcessConfig("npm run start:new");
    setupSnapshotBench(live, snapshotProcessConfig("npm start"));
    setupProcessMocks();
    const before = benchOne();
    expect(serializeBench(before).stale).toBe(true);

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    expect(bench.componentSnapshot?.configHash).toBe(hashDefinitions(live));
    expect(serializeBench(bench).stale).toBe(false);
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({
        componentSnapshot: expect.objectContaining({ configHash: hashDefinitions(live) }),
      }),
    );
    // The setup command did not change, so bench setup does not run again.
    expect(bench.benchSetupComplete).toBe(true);
    expect(bench.provisioningSteps.some((s) => s.id === "bench-setup")).toBe(false);

    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "npm",
      ["run", "start:new"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("resets benchSetupComplete when the setup command changed, so the new setup runs on the restart", async () => {
    const set = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "npm ci" } });
    const live = snapshotProcessConfig("npm start", { benches: { max: 5, setup: "pnpm i" } });
    setupSnapshotBench(live, set, true);
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    // The returned bench is the live record and the setup step starts at once, so
    // only its presence is asserted here; the run itself is checked below.
    expect(bench.provisioningSteps[0]).toMatchObject({ id: "bench-setup" });
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(execModule.runCommand).toHaveBeenCalledWith(
      getLoginShell(),
      loginShellScriptArgs("pnpm i"),
      "/home/.roubo/workspaces/test-project/bench-1",
      undefined,
      600_000,
      undefined,
      { signal: expect.any(AbortSignal) },
    );
    expect(benchManager.getBench("test-project", 1)?.benchSetupComplete).toBe(true);
  });

  it("runs a component setup command that the live config adds, on the restart", async () => {
    const set = snapshotProcessConfig("npm start");
    const live = makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "npm start", setup: "npm ci" },
          type: "process",
          command: "npm start",
          setup: "npm ci",
        },
      },
      ports: { backend: { base: 5000 } },
    });
    // The bench was set up with no component setup, so its flag reads complete.
    setupSnapshotBench(live, set);
    setupProcessMocks();
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 0, timedOut: false });
    expect(benchOne().components.backend.setupComplete).toBe(true);

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    expect(bench.components.backend.setupComplete).toBe(false);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(processManager.runProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend:setup",
      "npm",
      ["ci"],
      expect.any(Object),
      "/home/.roubo/workspaces/test-project/bench-1",
      0,
    );
    expect(benchManager.getBench("test-project", 1)?.components.backend.setupComplete).toBe(true);
  });

  it("keeps a component's setup flag when its setup command did not change", async () => {
    const withSetup = (command: string) =>
      makeConfig({
        components: {
          backend: {
            plugin: { id: "process" },
            config: { command, setup: "npm ci" },
            type: "process",
            command,
            setup: "npm ci",
          },
        },
        ports: { backend: { base: 5000 } },
      });
    setupSnapshotBench(withSetup("npm run start:new"), withSetup("npm start"));
    setupProcessMocks();
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 0, timedOut: false });

    const bench = await benchManager.restartBenchWithConfig("test-project", 1);

    expect(bench.components.backend.setupComplete).toBe(true);
    await vi.waitFor(() => {
      expect(benchManager.getBench("test-project", 1)?.status).toBe("active");
    });
    expect(processManager.runProcess).not.toHaveBeenCalledWith(
      "process:test-project:1:backend:setup",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("rejects a bench that is clearing", async () => {
    setupSnapshotBench(snapshotProcessConfig("npm start"), snapshotProcessConfig("npm start"));
    benchOne().status = "clearing";

    await expect(benchManager.restartBenchWithConfig("test-project", 1)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
  });

  it("rejects an unknown bench", async () => {
    setupSnapshotBench(snapshotProcessConfig("npm start"));

    await expect(benchManager.restartBenchWithConfig("test-project", 9)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("applyStateFileEdit (HR-FR-013)", () => {
  // state.json as these tests hold it: the boot read, then each hand edit and
  // each write the app makes. The state service's read and write of the file
  // are backed by it, and the content the app last knew follows its writes.
  let stateFile = "";
  let known: PersistedState | null = null;

  beforeEach(() => {
    stateFile = "";
    known = null;
    vi.mocked(stateService.rememberState).mockImplementation((data) => {
      known = structuredClone(data);
    });
    vi.mocked(stateService.getKnownState).mockImplementation(() =>
      known === null ? null : structuredClone(known),
    );
    vi.mocked(stateService.saveState).mockImplementation((data) => {
      stateFile = JSON.stringify(data, null, 2);
      known = structuredClone(data);
    });
  });

  function readStateFile(): PersistedState {
    return JSON.parse(stateFile) as PersistedState;
  }

  // The benches of a state.json written before the setup-state fields existed:
  // the records carry no benchSetupComplete and no componentSetupState, which
  // initialize() fills in memory with defaults it never writes.
  function bootRecords(): PersistedBench[] {
    return [
      makePersistedBench({ id: 2, branch: "bench-2", ports: { backend: 5002 } }),
      makePersistedBench({ id: 3, branch: "bench-3", ports: { backend: 5003 } }),
    ];
  }

  function loadBenches() {
    const project = makeProject({ config: makeConfig() });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    const boot = { benches: bootRecords() };
    stateFile = JSON.stringify(boot, null, 2);
    vi.mocked(stateService.loadState).mockReturnValue(boot);
    benchManager.initialize();
    const two = benchManager.getBench("test-project", 2);
    if (!two) throw new Error("expected bench 2");
    two.status = "active";
  }

  // The record that state.json holds for a bench now, with the fields a hand
  // edit changed.
  function record(id: number, edits: Partial<PersistedBench>): PersistedBench {
    const current = readStateFile().benches.find((b) => b.id === id);
    if (!current) throw new Error(`expected a record of bench ${id}`);
    return { ...current, ...edits };
  }

  // Save the records to state.json by hand, and hand what was saved to the reconcile.
  function handEdit(benches: PersistedBench[]) {
    stateFile = JSON.stringify({ benches }, null, 2);
    return benchManager.applyStateFileEdit(readStateFile());
  }

  const none = { applied: [], refused: [], reverted: [], unmatched: [], removed: [] };

  it("HR-TC-029 merges an edited branch into an idle bench", () => {
    loadBenches();

    const edit = handEdit([record(2, {}), record(3, { branch: "feature/new" })]);

    expect(edit).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
    expect(benchManager.getBench("test-project", 3)?.branch).toBe("feature/new");
    expect(stateService.saveState).not.toHaveBeenCalled();
    expect(readStateFile().benches.find((b) => b.id === 3)?.branch).toBe("feature/new");
  });

  it("HR-TC-029 applies a hand edit of one bench after boot with legacy records and reports nothing of untouched fields", () => {
    loadBenches();
    // The legacy records lack the setup-state fields that memory holds.
    const three = benchManager.getBench("test-project", 3);
    expect(three?.benchSetupComplete).toBe(true);
    expect(readStateFile().benches[1]).not.toHaveProperty("benchSetupComplete");
    expect(readStateFile().benches[1]).not.toHaveProperty("componentSetupState");

    const edit = handEdit([record(2, {}), record(3, { branch: "feature/legacy" })]);

    expect(edit).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
    expect(three?.branch).toBe("feature/legacy");
    expect(stateService.saveState).not.toHaveBeenCalled();

    // A second edit is diffed against the first, not against memory.
    const again = handEdit([record(2, {}), record(3, { ports: { backend: 7003 } })]);
    expect(again).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
    expect(three?.ports).toEqual({ backend: 7003 });
    expect(three?.branch).toBe("feature/legacy");
  });

  it("asks the plugin again at the next start after a hand edit assigned a container", async () => {
    loadBenches();
    setupProcessMocks();
    vi.mocked(configParser.buildTemplateContext).mockReturnValue({
      ports: { backend: 5003 },
      portHttps: {},
      workspace: "/home/.roubo/workspaces/test-project/bench-3",
      components: {},
    });
    await benchManager.startComponent("test-project", 3, "backend");
    await benchManager.stopComponent("test-project", 3, "backend");
    const assignedContainers = {
      backend: { containerId: "container-xyz", containerName: "ext", port: 5999 },
    };

    handEdit([record(2, {}), record(3, { assignedContainers })]);
    await benchManager.startComponent("test-project", 3, "backend");

    const translated = vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter(([, method]) => method === "translate");
    expect(translated.at(-1)?.[2]).toMatchObject({
      config: { assignedContainerId: "container-xyz" },
    });
  });

  it("HR-TC-029 refuses an edit of an active bench, which keeps its ports and stays active", () => {
    loadBenches();

    const edit = handEdit([record(2, { ports: { backend: 6002 } }), record(3, {})]);

    expect(edit).toEqual({
      ...none,
      refused: [{ projectId: "test-project", benchId: 2, status: "active" }],
    });
    const two = benchManager.getBench("test-project", 2);
    expect(two?.ports).toEqual({ backend: 5002 });
    expect(two?.status).toBe("active");
  });

  it("HR-TC-029 writes a refused bench back to state.json, so the refused ports never load at the next launch", () => {
    loadBenches();

    handEdit([record(2, { ports: { backend: 6002 } }), record(3, {})]);

    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    const after = readStateFile().benches;
    expect(after.map((b) => b.id)).toEqual([2, 3]);
    expect(after[0]).toMatchObject({ projectId: "test-project", id: 2, ports: { backend: 5002 } });
    // The untouched legacy record is kept as the file held it.
    expect(after[1]).toEqual(bootRecords()[1]);
  });

  it("HR-TC-029 writes an applied bench back when the edit also changed a field that is not hand-editable", () => {
    loadBenches();

    const edit = handEdit([
      record(2, {}),
      record(3, { branch: "feature/new", workspacePath: "/somewhere/else" }),
    ]);

    expect(edit).toEqual({
      ...none,
      applied: [{ projectId: "test-project", benchId: 3 }],
      reverted: [{ projectId: "test-project", benchId: 3, fields: ["workspacePath"] }],
    });
    const three = benchManager.getBench("test-project", 3);
    expect(three?.branch).toBe("feature/new");
    expect(three?.workspacePath).not.toBe("/somewhere/else");
    expect(readStateFile().benches.find((b) => b.id === 3)).toMatchObject({
      branch: "feature/new",
      workspacePath: three?.workspacePath,
    });
  });

  it("HR-TC-029 writes a bench back when the edit changed only its setup state, which is not hand-editable", () => {
    loadBenches();

    const edit = handEdit([record(2, {}), record(3, { benchSetupComplete: false })]);

    expect(edit).toEqual({
      ...none,
      reverted: [{ projectId: "test-project", benchId: 3, fields: ["benchSetupComplete"] }],
    });
    expect(readStateFile().benches.find((b) => b.id === 3)?.benchSetupComplete).toBe(true);
  });

  it.each(["idle", "error"] as const)(
    "HR-TC-029 refuses an edit of an %s bench with one running component, which keeps its ports",
    (status) => {
      loadBenches();
      const three = benchManager.getBench("test-project", 3);
      if (!three) throw new Error("expected bench 3");
      three.status = status;
      three.components = {
        web: { name: "web", status: "running", setupComplete: true },
        worker: {
          name: "worker",
          status: status === "error" ? "error" : "stopped",
          setupComplete: true,
        },
      };

      const edit = handEdit([record(2, {}), record(3, { ports: { backend: 6003 } })]);

      expect(edit).toEqual({
        ...none,
        refused: [{ projectId: "test-project", benchId: 3, status: "active" }],
      });
      expect(benchManager.getBench("test-project", 3)?.ports).toEqual({ backend: 5003 });
      expect(readStateFile().benches.find((b) => b.id === 3)?.ports).toEqual({ backend: 5003 });
      expect(benchRefusedNotice(edit.refused).summary).toBe(
        "Bench state not applied: bench 3 on test-project is active. Stop it first.",
      );
    },
  );

  it("leaves benches whose records did not change as they are and reports nothing", () => {
    loadBenches();

    const edit = handEdit([record(2, {}), record(3, {})]);

    expect(edit).toEqual(none);
    expect(stateService.saveState).not.toHaveBeenCalled();
  });

  it("reports a record with no bench in memory as unmatched, creates no bench, and drops the record from state.json", () => {
    loadBenches();

    const edit = handEdit([
      record(2, {}),
      record(3, {}),
      makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } }),
    ]);

    expect(edit).toEqual({ ...none, unmatched: [{ projectId: "test-project", benchId: 9 }] });
    expect(benchManager.getBench("test-project", 9)).toBeUndefined();
    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    // The file matches memory again, so the next launch loads no bench 9.
    expect(readStateFile()).toEqual({ benches: bootRecords() });
  });

  it("keeps the corrected record of a bench that the start left out", () => {
    loadBenches();
    vi.mocked(stateService.isLeftOutBench).mockImplementation(
      (each) => (each as { id: number }).id === 9,
    );
    const corrected = makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } });

    // The refused edit of the active bench 2 writes the file back.
    handEdit([record(2, { ports: { backend: 6002 } }), record(3, {}), corrected]);

    expect(readStateFile().benches).toContainEqual(corrected);
    expect(benchManager.getBench("test-project", 9)).toBeUndefined();
    vi.mocked(stateService.isLeftOutBench).mockReset();
  });

  it("reports a bench whose record the edit removed, keeps the bench, and puts its record back in state.json", () => {
    loadBenches();

    const edit = handEdit([record(2, {})]);

    expect(edit).toEqual({ ...none, removed: [{ projectId: "test-project", benchId: 3 }] });
    expect(benchManager.getBench("test-project", 3)).toBeDefined();
    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    expect(readStateFile()).toEqual({ benches: bootRecords() });

    // The restored record is there for the next edit, which applies cleanly.
    const again = handEdit([record(2, {}), record(3, { branch: "feature/back" })]);
    expect(again).toEqual({ ...none, applied: [{ projectId: "test-project", benchId: 3 }] });
  });

  it("restores a removed record and drops an added one in the same write, and reports both", () => {
    loadBenches();

    const edit = handEdit([
      record(2, {}),
      makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } }),
    ]);

    expect(edit).toEqual({
      ...none,
      unmatched: [{ projectId: "test-project", benchId: 9 }],
      removed: [{ projectId: "test-project", benchId: 3 }],
    });
    expect(readStateFile()).toEqual({ benches: bootRecords() });
  });

  it.each(["preparing", "clearing"] as const)(
    "does not report a %s bench with no record as removed, since the app writes or removes it",
    (status) => {
      loadBenches();
      const three = benchManager.getBench("test-project", 3);
      if (!three) throw new Error("expected bench 3");
      three.status = status;

      const edit = handEdit([record(2, {})]);

      expect(edit).toEqual(none);
      expect(stateService.saveState).not.toHaveBeenCalled();
    },
  );

  it("does not report a bench that state.json never held as removed, and never writes a record of it", () => {
    loadBenches();
    // Bench 3 failed before its record was written: it is in memory with
    // status error, and neither the file nor the known content holds it.
    const three = benchManager.getBench("test-project", 3);
    if (!three) throw new Error("expected bench 3");
    three.status = "error";
    const onlyTwo = { benches: [bootRecords()[0]] };
    stateFile = JSON.stringify(onlyTwo, null, 2);
    known = structuredClone(onlyTwo);

    // An edit that changes no bench reports nothing and writes nothing.
    const edit = handEdit([record(2, {})]);
    expect(edit).toEqual(none);
    expect(stateService.saveState).not.toHaveBeenCalled();

    // An unrelated edit that is written back writes no record of bench 3.
    const added = handEdit([
      record(2, {}),
      makePersistedBench({ id: 9, branch: "bench-9", ports: { backend: 5009 } }),
    ]);
    expect(added).toEqual({ ...none, unmatched: [{ projectId: "test-project", benchId: 9 }] });
    expect(stateService.saveState).toHaveBeenCalledTimes(1);
    expect(readStateFile()).toEqual(onlyTwo);
    expect(benchManager.getBench("test-project", 3)).toBeDefined();
  });
});
