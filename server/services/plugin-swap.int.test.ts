import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginEnableState, PluginManifest, ResourceOwnershipEntry } from "@roubo/shared";
import { quiet, waitFor } from "../test/waits.js";

// Plugin process swap (HR-FR-009) and removal while in use (HR-FR-010), driven
// through the real plugin-manager with real child processes. The ownership
// ledger is an in-memory fake, so the tests can read it before and after a swap
// without touching a state.json; the Docker daemon and host processes are out
// of scope here (bench-manager's re-bind tests cover them).

const ledgerFake = vi.hoisted(() => ({ entries: [] as ResourceOwnershipEntry[] }));

vi.mock("./resource-ownership-ledger.js", () => ({
  getAllEntries: vi.fn(() => ledgerFake.entries),
  getEntry: vi.fn((pluginId: string, projectId: string, benchId: number) =>
    ledgerFake.entries.find(
      (e) => e.pluginId === pluginId && e.projectId === projectId && e.benchId === benchId,
    ),
  ),
  clearEntry: vi.fn((pluginId: string, projectId: string | undefined, benchId: number) => {
    ledgerFake.entries = ledgerFake.entries.filter(
      (e) => !(e.pluginId === pluginId && e.projectId === projectId && e.benchId === benchId),
    );
  }),
  recordProcess: vi.fn(),
  recordComposeProject: vi.fn(),
  removeProcess: vi.fn(),
  removeComposeProject: vi.fn(),
  stopComposeProject: vi.fn(),
  keepComposeProjects: vi.fn(),
}));

vi.mock("./project-registry.js", () => ({ getProjects: vi.fn(() => []) }));
vi.mock("./active-plugin.js", () => ({ resolveActivePlugin: vi.fn(() => null) }));

vi.mock("./cut-list-query-service.js", () => ({
  cutListQueryService: { evictPlugin: vi.fn(), evictProject: vi.fn() },
}));

vi.mock("./plugin-enable-state.js", () => ({
  loadEnableState: vi.fn<() => PluginEnableState | null>(() => null),
  saveEnableState: vi.fn(),
  setPluginEnabled: vi.fn(),
  removePlugin: vi.fn(),
}));

const consentFake = vi.hoisted(() => ({ acknowledged: ["ports"] as string[] }));

vi.mock("./plugin-consent-state.js", () => ({
  getConsent: vi.fn((pluginId: string) => ({
    pluginId,
    acknowledgedCategories: consentFake.acknowledged,
    consentedAt: "2026-11-01T00:00:00.000Z",
  })),
  hasConsent: vi.fn(() => true),
  removeConsent: vi.fn(),
}));

vi.mock("./plugin-provenance-state.js", () => ({
  getProvenance: vi.fn(() => null),
  recordProvenance: vi.fn(),
  removeProvenance: vi.fn(),
  markOrphanedBySource: vi.fn(() => 0),
}));

import * as pluginManager from "./plugin-manager.js";
import { setPluginEnabled } from "./plugin-enable-state.js";
import * as swapState from "./plugin-swap-state.js";
import { addOwnedWatchRoot } from "./input-watcher.js";
import { PluginInUseError } from "./plugin-in-use.js";
import { isAlive } from "../test/process.js";

const JSONRPC_PATH = createRequire(import.meta.url).resolve("vscode-jsonrpc/node");

// A component plugin that answers `translate` and a per-bench `componentStatus`
// with its own pid, so a test can tell which process answered.
const ENTRY_SOURCE = `"use strict";
const rpc = require(${JSON.stringify(JSONRPC_PATH)});
const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);
connection.onRequest("ping", () => "pong");
connection.onRequest("translate", (p) => ({ kind: "process", command: "run", benchId: p.context.benchId }));
connection.onRequest("componentStatus", (p) => ({ benchId: p.benchId, status: "running", pid: process.pid }));
connection.listen();
`;

// Its exit comes late, as on a computer that starts a process slowly.
const EXITS_AT_START = `"use strict";
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
process.exit(1);
`;

// Starts and passes the start check, then exits with code 1 on its first
// `translate`: a real crash of the new process during the swap's re-bind.
const EXITS_ON_TRANSLATE = `"use strict";
const rpc = require(${JSON.stringify(JSONRPC_PATH)});
const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);
connection.onRequest("ping", () => "pong");
connection.onRequest("translate", () => { process.exit(1); });
connection.listen();
`;

// Puts a symlink to `outside` in the place of the plugin directory as it stops.
const linksDirAsItStops = (outside: string) => `${ENTRY_SOURCE}
process.on("SIGTERM", () => {
  const fs = require("node:fs");
  fs.rmSync(__dirname, { recursive: true });
  fs.symlinkSync(${JSON.stringify(outside)}, __dirname);
  process.exit(0);
});
`;

interface ManifestOptions {
  kind?: string;
  version?: string;
  contractVersion?: number;
  componentMode?: "imperative";
  docker?: boolean;
}

function manifestYaml(opts: ManifestOptions = {}): string {
  return [
    "id: database",
    "name: Database",
    `version: ${opts.version ?? "1.0.0"}`,
    "description: A component fixture for the swap tests",
    `kind: ${opts.kind ?? "component"}`,
    "roubo: ^1.3.0",
    "entry: ./index.cjs",
    `contractVersion: ${opts.contractVersion ?? 1}`,
    ...(opts.componentMode ? [`componentMode: ${opts.componentMode}`] : []),
    "permissions:",
    "  network:",
    "    hosts: []",
    "  credentials:",
    "    slots: []",
    "  filesystem:",
    "    paths: []",
    "  processes: false",
    "  ports:",
    "    names:",
    "      - db",
    `  docker: ${opts.docker ? "{}" : "false"}`,
    "",
  ].join("\n");
}

let root: string | null = null;
let pluginDir = "";
let dropWatchRoot: () => void = () => {};

async function writePlugin(opts: ManifestOptions = {}, entry = ENTRY_SOURCE): Promise<void> {
  await mkdir(pluginDir, { recursive: true });
  await writeFile(path.join(pluginDir, "roubo-plugin.yaml"), manifestYaml(opts));
  await writeFile(path.join(pluginDir, "index.cjs"), entry);
}

function record() {
  const r = pluginManager.getRecord("database");
  if (!r) throw new Error("expected the database plugin record");
  return r;
}

// A short restart backoff (#1910). The default, which a user gets, is 0.5 s,
// 1 s and 2 s. The tests below assert that an exit was not read as a crash, so
// they wait past the first delay, and with the default that wait is 1 s a test.
const RESTART_BACKOFF_MS = [20, 40, 80] as const;

/**
 * Waits past the first restart backoff. A crash read of an exit would have
 * fired the pre-restart teardown and landed its respawn by then.
 */
function pastFirstRestartBackoff(): Promise<void> {
  return quiet({ settleMs: RESTART_BACKOFF_MS[0] });
}

async function startDatabase(opts: ManifestOptions = {}, entry?: string): Promise<number> {
  await writePlugin(opts, entry);
  await pluginManager.initialize({ restartBackoffMs: RESTART_BACKOFF_MS });
  await waitFor(() => record().status === "enabled" && record().pid !== null);
  expect(await pluginManager.invoke("database", "ping", {})).toBe("pong");
  return record().pid as number;
}

const twoBenches = (): ResourceOwnershipEntry[] => [
  {
    pluginId: "database",
    projectId: "lantern",
    benchId: 2,
    processIds: ["process:lantern:2:api"],
    composeProjects: ["roubo-lantern-bench-2"],
  },
  {
    pluginId: "database",
    projectId: "lantern",
    benchId: 3,
    processIds: [],
    composeProjects: ["roubo-lantern-bench-3"],
  },
];

const preRestart = vi.fn();
const restarted = vi.fn();
const swapped = vi.fn();

// The host's answer to "which benches, by project, use this plugin": here each
// ledger entry with a resource is a bench of project 'lantern'.
const benchesUsing = vi.fn((pluginId: string) =>
  ledgerFake.entries
    .filter((e) => e.pluginId === pluginId)
    .filter((e) => e.processIds.length > 0 || e.composeProjects.length > 0)
    .map((e) => ({ projectId: "lantern", benchId: e.benchId })),
);

beforeEach(async () => {
  pluginManager.__test.reset();
  root = await mkdtemp(path.join(tmpdir(), "roubo-plugin-swap-"));
  pluginDir = path.join(root, "database");
  process.env.ROUBO_USER_PLUGINS_DIR = root;
  // The watch of the plugins root allows it, and a swap comes only from that watch.
  dropWatchRoot = addOwnedWatchRoot(root);
  ledgerFake.entries = [];
  consentFake.acknowledged = ["ports"];
  preRestart.mockReset();
  restarted.mockReset();
  swapped.mockReset();
  pluginManager.registerComponentPluginHooks({
    onComponentPluginPreRestart: preRestart,
    onComponentPluginRestarted: restarted,
    onComponentPluginSwapped: swapped,
    findBenchesUsingPlugin: benchesUsing,
  });
});

afterEach(async () => {
  await pluginManager.shutdown();
  pluginManager.registerComponentPluginHooks(null);
  pluginManager.__test.reset();
  await pluginManager.__test.flushLogs();
  delete process.env.ROUBO_USER_PLUGINS_DIR;
  dropWatchRoot();
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

// The re-bind hook as the host runs it: a translate round trip on the new
// process, then a component status per bench. Records how each call ended.
function rebindThatTranslates(calls: string[]) {
  return async (pluginId: string) => {
    await pluginManager
      .invoke(pluginId, "translate", { context: { benchId: 2 } })
      .then(() => calls.push("translate ok"))
      .catch((err: { code?: string }) => calls.push(`translate ${err.code}`));
    await waitFor(() => record().pid === null);
    const started = Date.now();
    await pluginManager
      .invoke(pluginId, "componentStatus", { benchId: 2 })
      .then(() => calls.push("status ok"))
      .catch((err: { code?: string }) => calls.push(`status ${err.code}`));
    calls.push(Date.now() - started < 5_000 ? "status answered at once" : "status waited");
    throw new Error("the new process is gone");
  };
}

describe("swapProcess (HR-FR-009)", () => {
  it("HR-TC-021 re-binds every ledger entry to the new plugin process", async () => {
    ledgerFake.entries = twoBenches();
    const before = structuredClone(ledgerFake.entries);
    const answers: unknown[] = [];
    swapped.mockImplementation(async (pluginId: string) => {
      for (const benchId of pluginManager.benchesUsingPlugin(pluginId)) {
        answers.push(await pluginManager.invoke(pluginId, "componentStatus", { benchId }));
      }
    });
    const oldPid = await startDatabase();

    await writePlugin({ version: "1.0.1" });
    await pluginManager.swapProcess("database");

    const newPid = record().pid as number;
    expect(newPid).not.toBe(oldPid);
    expect(record().manifest?.version).toBe("1.0.1");
    expect(record().status).toBe("enabled");
    expect(record().stale).toBe(false);
    // The ledger entries, compose projects included, are unchanged.
    expect(ledgerFake.entries).toEqual(before);
    expect(swapped).toHaveBeenCalledWith("database");
    // The new process answers a component status request for both benches.
    expect(answers).toEqual([
      { benchId: 2, status: "running", pid: newPid },
      { benchId: 3, status: "running", pid: newPid },
    ]);
    // The old process's exit was the swap's own stop, not a crash.
    await waitFor(() => !isAlive(oldPid));
    await pastFirstRestartBackoff();
    expect(preRestart).not.toHaveBeenCalled();
    expect(restarted).not.toHaveBeenCalled();
    expect(record().restartHistory).toEqual([]);
    expect(record().pid).toBe(newPid);
  }, 30_000);

  it.each([
    {
      when: "runs",
      start: async () => {
        const enabling = pluginManager.enable("database");
        await waitFor(() => record().pid !== null);
        return [enabling, pluginManager.swapProcess("database")];
      },
    },
    {
      when: "comes while the swap reads the new manifest",
      start: async () => {
        const swapping = pluginManager.swapProcess("database");
        await new Promise((done) => setImmediate(done));
        return [pluginManager.enable("database"), swapping];
      },
    },
  ])(
    "waits for an enable() that $when, and then starts the new process (#2389)",
    async (by) => {
      await startDatabase();
      await pluginManager.disable("database");
      await writePlugin({ version: "1.0.1" });

      await Promise.all(await by.start());

      expect(setPluginEnabled).toHaveBeenLastCalledWith("database", true);
      expect(record()).toMatchObject({ status: "enabled", pid: expect.any(Number) as number });
      expect(record().manifest?.version).toBe("1.0.1");
    },
    30_000,
  );

  it("HR-TC-056 keeps the bench resources and marks the plugin stale when the new process does not start", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    const before = structuredClone(ledgerFake.entries);
    const oldPid = await startDatabase();

    await writePlugin({}, EXITS_AT_START);
    await expect(pluginManager.swapProcess("database")).resolves.toBeUndefined();

    await pastFirstRestartBackoff();
    expect(preRestart).not.toHaveBeenCalled();
    expect(restarted).not.toHaveBeenCalled();
    expect(swapped).not.toHaveBeenCalled();
    expect(ledgerFake.entries).toEqual(before);
    expect(isAlive(oldPid)).toBe(false);

    const r = record();
    expect(r.stale).toBe(true);
    // Stale sits beside status: no new PluginStatus value.
    expect(r.status).toBe("errored");
    expect(r.lastError?.code).toBe("swap-start-failed");
    expect(r.lastError?.message).toMatch(/still running/);
    expect(r.restartHistory).toEqual([]);
    expect(r.pid).toBeNull();
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);
    expect(swapState.isBenchStaleFromSwap("lantern", 3)).toBe(false);
    // Bench numbers are per project: bench 2 of another project is not marked.
    expect(swapState.isBenchStaleFromSwap("harbour", 2)).toBe(false);
  }, 30_000);

  it("HR-TC-056 marks the plugin errored and stale, and keeps the bench resources, when the new process exits during the re-bind", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    const before = structuredClone(ledgerFake.entries);
    const calls: string[] = [];
    swapped.mockImplementation(rebindThatTranslates(calls));
    await startDatabase();

    await writePlugin({ version: "1.0.1" }, EXITS_ON_TRANSLATE);
    await pluginManager.swapProcess("database");

    // The exit closed the swap gap, so the re-bind's next call failed at once
    // rather than waiting for the gap's timeout.
    expect(calls).toEqual([
      "translate rpc-error",
      "status plugin-not-enabled",
      "status answered at once",
    ]);
    expect(swapState.isInSwapGap("database")).toBe(false);
    await pastFirstRestartBackoff();
    expect(preRestart).not.toHaveBeenCalled();
    expect(restarted).not.toHaveBeenCalled();
    expect(ledgerFake.entries).toEqual(before);

    const r = record();
    expect(r.status).toBe("errored");
    expect(r.lastError?.code).toBe("swap-process-exited");
    expect(r.lastError?.message).toMatch(/still running/);
    expect(r.restartHistory).toEqual([]);
    expect(r.pid).toBeNull();
    expect(r.stale).toBe(true);
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);
  }, 30_000);

  it("HR-TC-056 does not end the swap as a success for a plugin no bench uses when the new process exits during the re-bind", async () => {
    const calls: string[] = [];
    swapped.mockImplementation(async (pluginId: string) => {
      await pluginManager
        .invoke(pluginId, "translate", { context: { benchId: 0 } })
        .catch((err: { code?: string }) => calls.push(`translate ${err.code}`));
      await waitFor(() => record().pid === null);
    });
    await startDatabase();

    await writePlugin({ version: "1.0.1" }, EXITS_ON_TRANSLATE);
    await pluginManager.swapProcess("database");

    expect(calls).toEqual(["translate rpc-error"]);
    const r = record();
    expect(r.status).toBe("errored");
    expect(r.lastError?.code).toBe("swap-process-exited");
    expect(r.stale).toBe(true);
    await pastFirstRestartBackoff();
    expect(preRestart).not.toHaveBeenCalled();
    expect(record().restartHistory).toEqual([]);
  }, 30_000);

  it("HR-TC-056 clears the stale mark and re-binds when restart() brings the plugin up", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();
    await writePlugin({}, EXITS_AT_START);
    await pluginManager.swapProcess("database");
    expect(record().stale).toBe(true);
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);

    // The user fixes the entry and restarts the plugin: it comes up, its bench
    // resources re-bind to it, and the stale marks go.
    await writePlugin({ version: "1.0.2" });
    await pluginManager.restart("database");
    expect(record().status).toBe("enabled");
    expect(swapped).toHaveBeenCalledWith("database");
    expect(record().stale).toBe(false);
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(false);
    expect(preRestart).not.toHaveBeenCalled();
  }, 30_000);

  it("HR-TC-056 keeps a bench stale after restart() when its resource still does not re-bind", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();
    await writePlugin({}, EXITS_AT_START);
    await pluginManager.swapProcess("database");

    // The re-bind finds bench 2's resource gone and marks it again.
    swapped.mockImplementation(async (pluginId: string) => {
      swapState.markPluginStale(pluginId, [{ projectId: "lantern", benchId: 2 }]);
    });
    await writePlugin({ version: "1.0.2" });
    await pluginManager.restart("database");
    expect(record().status).toBe("enabled");
    expect(record().stale).toBe(true);
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);
  }, 30_000);

  it("HR-TC-056 clears the stale mark and re-binds when enable() brings the plugin up", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();
    await writePlugin({}, EXITS_AT_START);
    await pluginManager.swapProcess("database");
    expect(record().stale).toBe(true);

    await pluginManager.disable("database");
    await writePlugin({ version: "1.0.2" });
    await pluginManager.enable("database");
    expect(record().status).toBe("enabled");
    expect(swapped).toHaveBeenCalledWith("database");
    expect(record().stale).toBe(false);
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(false);
  }, 30_000);

  it("starts the plugin again for an enable() that follows a disable() during the re-bind (#2389)", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();
    await writePlugin({}, EXITS_AT_START);
    await pluginManager.swapProcess("database");
    await pluginManager.disable("database");
    await writePlugin({ version: "1.0.2" });

    let endRebind = () => {};
    swapped.mockImplementation(() => new Promise<void>((done) => (endRebind = done)));
    const first = pluginManager.enable("database");
    await waitFor(() => swapped.mock.calls.length === 1);
    await pluginManager.disable("database");
    const second = pluginManager.enable("database");
    endRebind();
    await Promise.all([first, second]);

    expect(setPluginEnabled).toHaveBeenLastCalledWith("database", true);
    expect(record()).toMatchObject({ status: "enabled", pid: expect.any(Number) as number });
  }, 30_000);

  it("leaves a plugin that is not stale alone when restart() brings it up", async () => {
    await startDatabase();
    await pluginManager.restart("database");
    expect(record().status).toBe("enabled");
    expect(swapped).not.toHaveBeenCalled();
    expect(record().stale).toBe(false);
  }, 30_000);

  it.each(["component", "integration"])(
    "HR-NFR-001 starts nothing from the directory of a %s plugin that became a symlink out of every root during the stop (#2148)",
    async (kind) => {
      ledgerFake.entries = kind === "component" ? [twoBenches()[0]] : [];
      const outside = await mkdtemp(path.join(tmpdir(), "roubo-plugin-swap-outside-"));
      const marker = path.join(outside, "started");
      await writeFile(path.join(outside, "roubo-plugin.yaml"), manifestYaml({ kind }));
      await writeFile(
        path.join(outside, "index.cjs"),
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n${ENTRY_SOURCE}`,
      );
      // The old process puts the symlink there while it stops, after the swap's
      // own checks and before the start of the new process.
      await startDatabase({ kind }, linksDirAsItStops(outside));

      await pluginManager.swapProcess("database");

      expect((await lstat(pluginDir)).isSymbolicLink()).toBe(true);
      expect(record()).toMatchObject({ status: "errored", pid: null, stale: true });
      expect(record().lastError?.message).toContain("resolves outside every allowed root");
      expect(existsSync(marker)).toBe(false);
      expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(kind === "component");
      await rm(outside, { recursive: true, force: true });
    },
    30_000,
  );

  it("refuses an imperative plugin before the stop", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    const pid = await startDatabase({ componentMode: "imperative" });

    await expect(pluginManager.swapProcess("database")).rejects.toMatchObject({
      code: "plugin-swap-refused",
      reason: "imperative",
      benchIds: [2],
    });
    expect(record().pid).toBe(pid);
    expect(isAlive(pid)).toBe(true);
    expect(await pluginManager.invoke("database", "ping", {})).toBe("pong");
  }, 30_000);

  it("refuses an imperative plugin that a bench begins to use during its start (#2389)", async () => {
    await startDatabase({ componentMode: "imperative" });
    await pluginManager.disable("database");
    const refused = expect(pluginManager.swapProcess("database")).rejects.toMatchObject({
      reason: "imperative",
      benchIds: [2],
    });
    await new Promise((done) => setImmediate(done));
    const enabling = pluginManager.enable("database");
    await waitFor(() => record().pid !== null);
    const { pid } = record();
    // The swap read the directory before the process answers.
    await pluginManager.invoke("database", "ping", {});
    ledgerFake.entries = [twoBenches()[0]];

    await Promise.all([enabling, refused]);
    expect(record().pid).toBe(pid);
  }, 30_000);

  it("refuses a contractVersion change before the stop", async () => {
    const pid = await startDatabase();
    await writePlugin({ contractVersion: 2 });

    await expect(pluginManager.swapProcess("database")).rejects.toMatchObject({
      code: "plugin-swap-refused",
      reason: "contract-version",
    });
    expect(record().pid).toBe(pid);
    expect(record().manifest?.contractVersion).toBe(1);
  }, 30_000);

  it("refuses a kind change before the stop", async () => {
    const pid = await startDatabase();
    await writePlugin({ kind: "agent" });

    await expect(pluginManager.swapProcess("database")).rejects.toMatchObject({
      code: "plugin-swap-refused",
      reason: "kind",
      message: expect.stringContaining("its kind changed from component to agent"),
    });
    expect(record().pid).toBe(pid);
    expect(record().manifest?.kind).toBe("component");
  }, 30_000);

  it("refuses a permission that needs consent before the stop", async () => {
    const pid = await startDatabase();
    await writePlugin({ docker: true });

    await expect(pluginManager.swapProcess("database")).rejects.toMatchObject({
      code: "plugin-swap-refused",
      reason: "permission",
    });
    expect(record().pid).toBe(pid);
  }, 30_000);

  it("refuses a manifest that breaks a component a bench uses before the stop", async () => {
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginSwapped: swapped,
      findBindingsBrokenBySwap: () => ["component 'db' of bench 2"],
    });
    const pid = await startDatabase();
    await writePlugin({ version: "2.0.0" });

    await expect(pluginManager.swapProcess("database")).rejects.toMatchObject({
      code: "plugin-swap-refused",
      reason: "component-type",
      message: expect.stringContaining("component 'db' of bench 2"),
    });
    expect(record().pid).toBe(pid);
    expect(swapped).not.toHaveBeenCalled();
  }, 30_000);
});

describe("updateRefusal: an installer update takes the swap's refusals while a bench uses the plugin (HR-FR-009)", () => {
  function current(): PluginManifest {
    const manifest = record().manifest;
    if (!manifest) throw new Error("expected the database manifest");
    return manifest;
  }

  it("refuses an imperative plugin that a bench uses, with no swap remedy in its detail", async () => {
    ledgerFake.entries = twoBenches();
    await startDatabase({ componentMode: "imperative" });

    expect(pluginManager.updateRefusal("database", current())).toEqual({
      reason: "imperative",
      detail: "an imperative component plugin owns its resources in its process",
      benchIds: [2, 3],
    });
  }, 30_000);

  it("refuses an imperative plugin whose own process id the swap's bench lookup does not match", async () => {
    // An imperative plugin names its processes itself, so its ledger row holds
    // "deploy-1", not an engine id. The host's findBenchesUsingPlugin keeps only
    // engine ids and compose projects, so here it finds no bench; the ledger
    // still records the process, and the update is refused on it.
    ledgerFake.entries = [
      {
        pluginId: "database",
        projectId: "lantern",
        benchId: 4,
        processIds: ["deploy-1"],
        composeProjects: [],
      },
    ];
    const lookup = benchesUsing.getMockImplementation();
    benchesUsing.mockImplementation(() => []);
    try {
      await startDatabase({ componentMode: "imperative" });

      expect(pluginManager.updateRefusal("database", current())).toMatchObject({
        reason: "imperative",
        benchIds: [4],
      });
    } finally {
      if (lookup) benchesUsing.mockImplementation(lookup);
    }
  }, 30_000);

  it("refuses a contractVersion change while a bench uses the plugin", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();

    expect(
      pluginManager.updateRefusal("database", { ...current(), contractVersion: 2 }),
    ).toMatchObject({ reason: "contract-version" });
  }, 30_000);

  it("lets the update through when no bench uses the plugin", async () => {
    await startDatabase({ componentMode: "imperative" });

    expect(
      pluginManager.updateRefusal("database", { ...current(), contractVersion: 2 }),
    ).toBeNull();
  }, 30_000);

  it("refuses a manifest that breaks a component a bench uses", async () => {
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginSwapped: swapped,
      findBenchesUsingPlugin: benchesUsing,
      findBindingsBrokenBySwap: () => ["component 'db' of bench 2"],
    });
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();

    expect(pluginManager.updateRefusal("database", { ...current(), version: "2.0.0" })).toEqual({
      reason: "component-type",
      detail: expect.stringContaining("component 'db' of bench 2"),
      benchIds: [2],
    });
  }, 30_000);

  it("does not refuse a new permission, whose consent the update's confirm records", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();
    const next = { ...current(), permissions: { ...current().permissions, docker: {} } };

    expect(pluginManager.updateRefusal("database", next)).toBeNull();
  }, 30_000);
});

describe("a plugin that is not a component plugin keeps crash restart through a swap or an update", () => {
  // Only a component plugin holds bench resources, so only its swap stays off
  // the crash path. For any other kind, a new process that exits at start is a
  // crash: it is restarted under the restart budget and is not marked stale.
  async function expectCrashRestart(): Promise<void> {
    await waitFor(() => record().restartHistory.length > 0);
    const r = record();
    expect(r.lastError?.code).not.toBe("swap-start-failed");
    expect(r.stale).toBe(false);
    expect(swapState.isInSwapGap("database")).toBe(false);
    expect(swapped).not.toHaveBeenCalled();
  }

  it("a swap restarts an integration plugin whose new process exits at start", async () => {
    await startDatabase({ kind: "integration" });
    await writePlugin({ kind: "integration", version: "1.1.0" }, EXITS_AT_START);

    await pluginManager.swapProcess("database").catch(() => {});

    await expectCrashRestart();
  }, 30_000);

  it("an installer update restarts an integration plugin whose new process exits at start", async () => {
    await startDatabase({ kind: "integration" });

    await pluginManager.uninstallForUpdate("database");
    expect(swapState.isInSwapGap("database")).toBe(false);
    await writePlugin({ kind: "integration", version: "1.1.0" }, EXITS_AT_START);
    await pluginManager.registerInstalled(pluginDir).catch(() => {});

    await expectCrashRestart();
  }, 30_000);
});

describe("an in-place update keeps the ledger (HR-FR-009)", () => {
  it("HR-TC-021 re-attaches the ledger to the re-registered entry and queues a call made in the gap", async () => {
    ledgerFake.entries = twoBenches();
    const before = structuredClone(ledgerFake.entries);
    await startDatabase();

    await pluginManager.uninstallForUpdate("database");
    expect(swapState.isInSwapGap("database")).toBe(true);
    // A call that lands in the gap waits for the new process instead of
    // failing with plugin-not-enabled.
    const queued = pluginManager.invoke("database", "componentStatus", { benchId: 2 });

    await writePlugin({ version: "1.1.0" });
    await pluginManager.registerInstalled(pluginDir);

    const newPid = record().pid as number;
    await expect(queued).resolves.toEqual({ benchId: 2, status: "running", pid: newPid });
    expect(swapState.isInSwapGap("database")).toBe(false);
    expect(swapped).toHaveBeenCalledWith("database");
    expect(ledgerFake.entries).toEqual(before);
    await pastFirstRestartBackoff();
    expect(preRestart).not.toHaveBeenCalled();
  }, 30_000);

  it("HR-TC-056 marks the updated plugin errored and stale when its new process exits during the re-bind", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    const before = structuredClone(ledgerFake.entries);
    const calls: string[] = [];
    swapped.mockImplementation(rebindThatTranslates(calls));
    await startDatabase();

    await pluginManager.uninstallForUpdate("database");
    await writePlugin({ version: "1.1.0" }, EXITS_ON_TRANSLATE);
    await pluginManager.registerInstalled(pluginDir);

    expect(calls).toEqual([
      "translate rpc-error",
      "status plugin-not-enabled",
      "status answered at once",
    ]);
    expect(swapState.isInSwapGap("database")).toBe(false);
    await pastFirstRestartBackoff();
    expect(preRestart).not.toHaveBeenCalled();
    expect(ledgerFake.entries).toEqual(before);
    const r = record();
    expect(r.status).toBe("errored");
    expect(r.lastError?.code).toBe("swap-process-exited");
    expect(r.restartHistory).toEqual([]);
    expect(r.stale).toBe(true);
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);
  }, 30_000);
});

describe("removal while a bench uses the plugin (HR-FR-010)", () => {
  it("benchesUsingPlugin reads the bench ids from the ledger", async () => {
    ledgerFake.entries = [
      ...twoBenches(),
      { pluginId: "database", benchId: 4, processIds: [], composeProjects: [] },
      { pluginId: "process", benchId: 5, processIds: ["process:5:api"], composeProjects: [] },
    ];
    expect(pluginManager.benchesUsingPlugin("database")).toEqual([2, 3]);
    expect(pluginManager.benchesUsingPlugin("process")).toEqual([5]);
    expect(pluginManager.benchesUsingPlugin("nothing")).toEqual([]);
  });

  it("HR-TC-017 refuses removal naming each bench, and removes the plugin once they are cleared", async () => {
    ledgerFake.entries = twoBenches();
    const pid = await startDatabase();

    const refusal = pluginManager.uninstall("database");
    await expect(refusal).rejects.toBeInstanceOf(PluginInUseError);
    await expect(refusal).rejects.toMatchObject({
      code: "plugin-in-use",
      benchIds: [2, 3],
      message: "Plugin database is in use by benches 2 and 3",
      notice: "Plugin database not removed. Benches 2 and 3 use it. Clear those benches first.",
    });
    expect(record().pid).toBe(pid);

    ledgerFake.entries = [];
    await pluginManager.uninstall("database");
    expect(pluginManager.getRecord("database")).toBeUndefined();
  }, 30_000);

  it("HR-TC-017 names the plugin by id and the single bench that uses it", async () => {
    ledgerFake.entries = [twoBenches()[0]];
    await startDatabase();

    await expect(pluginManager.uninstall("database")).rejects.toMatchObject({
      code: "plugin-in-use",
      benchIds: [2],
      message: "Plugin database is in use by bench 2",
      notice: "Plugin database not removed. Bench 2 uses it. Clear that bench first.",
    });
  }, 30_000);

  it("HR-TC-017 gives the refusal copy of the spec for benches 2 and 5", () => {
    const err = new PluginInUseError("database", [2, 5]);
    expect(err.message).toBe("Plugin database is in use by benches 2 and 5");
    expect(err.notice).toBe(
      "Plugin database not removed. Benches 2 and 5 use it. Clear those benches first.",
    );
    expect(new PluginInUseError("database", [2, 3, 5]).message).toBe(
      "Plugin database is in use by benches 2, 3 and 5",
    );
  });
});
