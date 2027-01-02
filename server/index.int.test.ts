import { requests } from "./test/fake-network.js";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./services/env.js", () => ({
  // terminal.ts branches on this class to word the missing-binary failure, so a
  // mocked env module must still carry it.
  AgentCommandNotFoundError: class AgentCommandNotFoundError extends Error {
    constructor(
      public readonly command: string,
      public readonly tried: string[],
    ) {
      super(`Agent CLI "${command}" was not found. Tried: ${tried.join(", ")}`);
      this.name = "AgentCommandNotFoundError";
    }
  },
  loadEnvFile: vi.fn(),
  importLoginShellEnv: vi.fn(),
  getLoginShellImportStatus: vi.fn(() => ({ state: "ok" })),
  cleanEnv: vi.fn(() => ({})),
  getEnvFileKeys: vi.fn(() => []),
  getContextWindow: vi.fn(() => 200000),
  resolveAgentCommand: vi.fn((command: string) => command),
}));
vi.mock("./services/project-registry.js", () => ({
  initialize: vi.fn(),
  getProjects: vi.fn(() => []),
  getProject: vi.fn(),
  onProjectConfigLoaded: vi.fn(),
  // #1204: startServer injects the in-memory bench accessor into the registry.
  registerLiveBenchSource: vi.fn(),
  // #884: startServer re-runs the component-binding second pass after the
  // plugin manager initializes.
  revalidateComponentBindings: vi.fn(),
  // HR-FR-001: startServer arms each project's roubo.yaml watch and disposes
  // them at shutdown.
  watchProjectConfigs: vi.fn(),
  unwatchProjectConfigs: vi.fn(() => Promise.resolve()),
}));
vi.mock("./services/integration-migrations.js", () => ({
  initializeIntegrationMigrations: vi.fn(),
  awaitPendingIntegrationSetup: vi.fn(() => Promise.resolve()),
}));
vi.mock("./services/bench-manager.js", () => ({
  initialize: vi.fn(),
  reconcile: vi.fn(() => Promise.resolve()),
  getBenches: vi.fn(() => []),
  getLiveBenchIds: vi.fn(() => []),
  getStaleBenchIds: vi.fn(() => []),
  loadMissingComponents: vi.fn(),
  dropProjectBenches: vi.fn(() => 0),
  removeProjectBenchWorkspaces: vi.fn(async () => ({ leftovers: [] })),
  refreshComponentStatuses: vi.fn(() => Promise.resolve()),
  sweepOrphanedComposeProjects: vi.fn(() => Promise.resolve()),
  stopSetups: vi.fn(() => Promise.resolve()),
  handleComponentPluginPreRestart: vi.fn(() => Promise.resolve()),
  handleComponentPluginRestarted: vi.fn(() => Promise.resolve()),
  handleComponentPluginBudgetExhausted: vi.fn(() => Promise.resolve()),
  handleComponentPluginSwapped: vi.fn(() => Promise.resolve()),
  findBindingsBrokenBySwap: vi.fn(() => []),
  findBenchesUsingPlugin: vi.fn(() => []),
  findBenchesRunningImperativePlugin: vi.fn(),
}));
vi.mock("./services/process-manager.js", () => ({
  stopAllProcesses: vi.fn(() => Promise.resolve()),
}));
vi.mock("./services/terminal.js", () => ({
  loadPersistedSessions: vi.fn(),
  destroyAllSessions: vi.fn(),
  hasSession: vi.fn(() => false),
  handleWebSocket: vi.fn(),
  setLiveDeliveryHostCheck: vi.fn(),
}));
vi.mock("./services/jig-manager.js", () => ({
  startAppJigsWatcher: vi.fn(),
  startWatchers: vi.fn(),
  watchProjectJigs: vi.fn(() => () => undefined),
  stopAllWatchers: vi.fn(),
  listGlobalJigs: vi.fn(() => []),
}));
vi.mock("./services/plugin-manager.js", () => ({
  initialize: vi.fn(() => Promise.resolve()),
  shutdown: vi.fn(() => Promise.resolve()),
  listInstalled: vi.fn(() => []),
  registerComponentPluginHooks: vi.fn(),
  // Read at boot to warm each agent plugin's declared version probe. No agents
  // installed here, so the warm loop is a no-op.
  getAgentManifests: vi.fn(() => []),
}));
// HR-FR-006: startServer arms the ~/.roubo/plugins watch and disposes it at
// shutdown.
vi.mock("./services/plugin-dir-watch.js", () => ({
  onPluginSetChanged: vi.fn(() => () => {}),
  startPluginDirWatch: vi.fn(() => Promise.resolve()),
  stopPluginDirWatch: vi.fn(() => Promise.resolve()),
}));
// HR-FR-012: startServer arms the state dir watch and disposes it at shutdown.
vi.mock("./services/state-dir-watch.js", () => ({
  noteStateFilesAtLaunch: vi.fn(),
  startStateDirWatch: vi.fn(() => Promise.resolve()),
  stopStateDirWatch: vi.fn(() => Promise.resolve()),
}));
vi.mock("./services/catalog-client.js", () => ({
  prefetch: vi.fn(() => Promise.resolve()),
}));
vi.mock("./services/migrate.js", () => ({
  run: vi.fn(() => Promise.resolve({ status: "noop" as const })),
}));

import * as benchManager from "./services/bench-manager.js";
import { broadcast } from "./services/sse.js";
import * as terminal from "./services/terminal.js";
import { freshly } from "./test/modules.js";
import { startServer } from "./index.js";
import { allowConsole } from "../shared/test/console.js";

describe("startServer", { concurrent: false }, () => {
  beforeEach(() => {
    // The server names each step of its start.
    allowConsole(
      "log",
      /^(Initializing|Running migration check|Sweeping|Reconciling|Loading persisted|Starting|Roubo running on)/,
    );
  });

  it("records the state files before it reads the first of them (#2143)", async () => {
    const stateDirWatch = await import("./services/state-dir-watch.js");
    const projectRegistry = await import("./services/project-registry.js");
    vi.mocked(stateDirWatch.noteStateFilesAtLaunch).mockClear();
    vi.mocked(projectRegistry.initialize).mockClear();

    const handle = await startServer({ port: 0 });
    await handle.shutdown();

    expect(stateDirWatch.noteStateFilesAtLaunch).toHaveBeenCalledBefore(
      vi.mocked(projectRegistry.initialize),
    );
  });

  it("HR-FR-008 starts the plugin manager with the launch consent hold", async () => {
    // Whatever the shell running the tests exports, this is not the e2e harness.
    vi.stubEnv("ROUBO_E2E", "");
    try {
      const pluginManager = await import("./services/plugin-manager.js");
      vi.mocked(pluginManager.initialize).mockClear();

      const handle = await startServer({ port: 0 });

      expect(pluginManager.initialize).toHaveBeenCalledTimes(1);
      expect(pluginManager.initialize).toHaveBeenCalledWith({ holdUnconsented: true });
      await handle.shutdown();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("PU-TC-020 does not ask the npm registry for a version", async () => {
    // The old check asked only when this key was set.
    vi.stubEnv("ROUBO_VERSION", "0.0.1");
    // Only the timers: the start of the server uses real sockets.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
    try {
      const handle = await startServer({ port: 0 });
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      await handle.shutdown();

      // The server has two ways to send a request: the global fetch, and the one of undici.
      const urls = [...fetchSpy.mock.calls.map(([input]) => new Request(input).url), ...requests];
      expect(urls.filter((url) => new URL(url).host === "registry.npmjs.org")).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("port 0: OS assigns a free port and handle.port reflects it", async () => {
    const handle = await startServer({ port: 0 });
    expect(handle.port).toBeGreaterThan(0);
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/benches`);
    expect(res.status).toBe(200);
    await handle.shutdown();
  });

  it("runs the startup orphan sweep before reconcile and registers the crash hooks (#657)", async () => {
    const pluginManager = await import("./services/plugin-manager.js");
    const sweep = vi.mocked(benchManager.sweepOrphanedComposeProjects);
    const reconcile = vi.mocked(benchManager.reconcile);
    sweep.mockClear();
    reconcile.mockClear();

    const handle = await startServer({ port: 0 });

    expect(sweep).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    // Sweep must reap escaped projects before reconcile rebuilds the live view.
    expect(sweep.mock.invocationCallOrder[0]).toBeLessThan(reconcile.mock.invocationCallOrder[0]);
    expect(pluginManager.registerComponentPluginHooks).toHaveBeenCalledWith(
      expect.objectContaining({
        onComponentPluginPreRestart: benchManager.handleComponentPluginPreRestart,
        onComponentPluginRestarted: benchManager.handleComponentPluginRestarted,
        findBenchesRunningImperativePlugin: benchManager.findBenchesRunningImperativePlugin,
      }),
    );

    await handle.shutdown();
  });

  it("dcb_tc_101 tells the terminal service which session hosts a live v3 delivery (DCB-FR-055)", async () => {
    const terminal = await import("./services/terminal.js");
    const { isLiveV3DeliveryHost } = await import("./services/delivery-v3/record-service.js");
    vi.mocked(terminal.setLiveDeliveryHostCheck).mockClear();

    const handle = await startServer({ port: 0 });

    expect(terminal.setLiveDeliveryHostCheck).toHaveBeenCalledWith(isLiveV3DeliveryHost);
    await handle.shutdown();
  });

  it("refuses to start when ROUBO_E2E=1 and ROUBO_PRODUCTION are both set (issue #877)", async () => {
    vi.stubEnv("ROUBO_E2E", "1");
    vi.stubEnv("ROUBO_PRODUCTION", "1");
    try {
      // The e2e harness must never run against the production ~/.roubo state
      // (bench terminals inherit ROUBO_PRODUCTION from the app), so the
      // contradictory combination fails fast instead of half-working.
      await expect(startServer({ port: 0 })).rejects.toThrow(/ROUBO_E2E.*ROUBO_PRODUCTION/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    // The home of this test file, as if it were the one of the account.
    ["on the ~/.roubo of the account", () => ({ ...os.userInfo(), homedir: os.homedir() })],
    ["when the home of the account is not known", () => ({ ...os.userInfo(), homedir: "" })],
  ])("refuses the e2e run of the packaged app %s", async (_when, account) => {
    vi.stubEnv("ROUBO_E2E", "1");
    vi.stubEnv("ROUBO_PRODUCTION", "1");
    vi.stubEnv("ROUBO_E2E_PACKAGED", "1");
    const userInfo = vi.spyOn(os, "userInfo").mockReturnValue(account());
    try {
      // The server finds its state directory when it loads.
      const { getRouboDir } = await freshly(() => import("./services/state.js"));
      expect(getRouboDir()).toBe(path.join(os.homedir(), ".roubo"));
      const packaged = await import("./index.js");
      await expect(packaged.startServer({ port: 0 })).rejects.toThrow(
        /ROUBO_E2E.*ROUBO_PRODUCTION/,
      );
    } finally {
      userInfo.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("specific port: binds to the requested port", async () => {
    const first = await startServer({ port: 0 });
    const knownFreePort = first.port;
    await first.shutdown();
    const second = await startServer({ port: knownFreePort });
    expect(second.port).toBe(knownFreePort);
    await second.shutdown();
  });

  it("shutdown: resolves cleanly and closes the listener", async () => {
    const handle = await startServer({ port: 0 });
    await expect(handle.shutdown()).resolves.toBeUndefined();
    await expect(fetch(`http://127.0.0.1:${handle.port}/api/benches`)).rejects.toThrow();
  });

  it("GET /api/benches?issue=N excludes alert-backed benches that collide on the alert number (#297)", async () => {
    vi.mocked(benchManager.getBenches).mockReturnValue([
      { id: 1, assignedIssue: { number: 42, externalId: "42" } },
      { id: 2, assignedIssue: { number: 42, externalId: "owner/repo#code-scanning-42" } },
    ] as any);
    const handle = await startServer({ port: 0 });
    try {
      const res = await fetch(`http://127.0.0.1:${handle.port}/api/benches?issue=42`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Array<{ id: number }>;
      expect(body).toHaveLength(1);
      expect(body[0].id).toBe(1);
    } finally {
      await handle.shutdown();
      vi.mocked(benchManager.getBenches).mockReturnValue([]);
    }
  });

  // #2082: Express gives a listen error to the callback of `listen`.
  it("port already in use: names the port, and stops the plugins that it started", async () => {
    const pluginManager = await import("./services/plugin-manager.js");
    const handle = await startServer({ port: 0 });
    vi.mocked(pluginManager.shutdown).mockClear();

    await expect(startServer({ port: handle.port })).rejects.toThrow(
      `Port ${handle.port} is already in use on 127.0.0.1`,
    );
    expect(pluginManager.shutdown).toHaveBeenCalledTimes(1);

    await handle.shutdown();
  });

  it("port already in use on ::1 only: names the address, and frees 127.0.0.1 (#2337)", async () => {
    const other = net.createServer();
    await new Promise<void>((resolve) => other.listen(0, "::1", resolve));
    const { port } = other.address() as net.AddressInfo;
    try {
      await expect(startServer({ port })).rejects.toThrow(`Port ${port} is already in use on ::1`);
      await expect(fetch(`http://127.0.0.1:${port}/api/benches`)).rejects.toThrow();
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it.each(["127.0.0.1", "[::1]"])(
    "answers a request, a terminal socket and a stream of events on %s (#2337)",
    async (host) => {
      vi.mocked(terminal.hasSession).mockReturnValueOnce(true);
      vi.mocked(terminal.handleWebSocket).mockImplementationOnce((id, ws) => ws.send(id));
      const handle = await startServer({ port: 0 });
      try {
        const origin = `${host}:${handle.port}`;
        expect((await fetch(`http://${origin}/api/benches`)).status).toBe(200);

        const socket = new WebSocket(`ws://${origin}/ws/terminal/session-1`);
        const [message] = (await once(socket, "message")) as [MessageEvent];
        expect(message.data).toBe("session-1");

        const stream = await fetch(`http://${origin}/api/notifications/stream`);
        broadcast({ type: "bench-status", projectId: "demo", benchId: 7, status: "active" });
        let text = "";
        for await (const chunk of stream.body ?? []) {
          text += Buffer.from(chunk).toString();
          if (text.includes('"benchId":7')) break;
        }
        expect(text).toContain('"benchId":7');
        socket.close();
      } finally {
        await handle.shutdown();
      }
    },
  );

  it("any other listen error keeps its own reason (#2082)", async () => {
    const denied = Object.assign(new Error("listen EACCES: permission denied 127.0.0.1:80"), {
      code: "EACCES",
    });
    const listen = vi.spyOn(net.Server.prototype, "listen").mockImplementationOnce(function (
      this: net.Server,
    ) {
      queueMicrotask(() => this.emit("error", denied));
      return this;
    });
    try {
      await expect(startServer({ port: 80 })).rejects.toBe(denied);
    } finally {
      listen.mockRestore();
    }
  });

  it("shutdown: is idempotent (double call is a no-op)", async () => {
    const handle = await startServer({ port: 0 });
    await handle.shutdown();
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });

  it("publishes the bound port to process.env.ROUBO_PORT so the agent hook URL can resolve it", async () => {
    // Downstream concern: an agent plugin's descriptor templates the notification
    // hook URL from `{{port}}`, which core resolves from process.env.ROUBO_PORT.
    // With port: 0 the OS assigns the port, so startServer must publish it back
    // into the environment.
    const originalPort = process.env.ROUBO_PORT;
    delete process.env.ROUBO_PORT;
    try {
      const handle = await startServer({ port: 0 });
      expect(process.env.ROUBO_PORT).toBe(String(handle.port));
      await handle.shutdown();
    } finally {
      if (originalPort !== undefined) {
        process.env.ROUBO_PORT = originalPort;
      } else {
        delete process.env.ROUBO_PORT;
      }
    }
  });

  it("snapshots ROUBO_PORT after loadEnvFile() so a value populated from $ROUBO_DIR/.env is honored as the default", async () => {
    // The snapshot must be captured AFTER loadEnvFile() runs (so .env-supplied
    // values land in process.env first) but BEFORE startServer publishes the
    // bound port back. Reset module state so the first-call init block runs
    // again, and have loadEnvFile populate ROUBO_PORT to simulate a .env file.
    const originalPort = process.env.ROUBO_PORT;
    delete process.env.ROUBO_PORT;
    try {
      // Pre-pick a free port by binding 0, capturing the OS-chosen port, releasing.
      const probe = await startServer({ port: 0 });
      const freePort = probe.port;
      await probe.shutdown();

      vi.resetModules();
      vi.doMock("./services/env.js", () => ({
        loadEnvFile: vi.fn(() => {
          process.env.ROUBO_PORT = String(freePort);
        }),
        importLoginShellEnv: vi.fn(),
        getLoginShellImportStatus: vi.fn(() => ({ state: "ok" })),
        cleanEnv: vi.fn(() => ({})),
        getEnvFileKeys: vi.fn(() => []),
        getContextWindow: vi.fn(() => 200000),
        resolveAgentCommand: vi.fn((command: string) => command),
      }));
      vi.doMock("./services/project-registry.js", () => ({
        initialize: vi.fn(),
        getProjects: vi.fn(() => []),
        revalidateComponentBindings: vi.fn(),
        registerLiveBenchSource: vi.fn(),
        watchProjectConfigs: vi.fn(),
        unwatchProjectConfigs: vi.fn(() => Promise.resolve()),
      }));
      vi.doMock("./services/bench-manager.js", () => ({
        initialize: vi.fn(),
        reconcile: vi.fn(() => Promise.resolve()),
        getBenches: vi.fn(() => []),
        getLiveBenchIds: vi.fn(() => []),
        getStaleBenchIds: vi.fn(() => []),
        loadMissingComponents: vi.fn(),
        dropProjectBenches: vi.fn(() => 0),
        removeProjectBenchWorkspaces: vi.fn(async () => ({ leftovers: [] })),
        refreshComponentStatuses: vi.fn(() => Promise.resolve()),
        sweepOrphanedComposeProjects: vi.fn(() => Promise.resolve()),
        stopSetups: vi.fn(() => Promise.resolve()),
        handleComponentPluginPreRestart: vi.fn(() => Promise.resolve()),
        handleComponentPluginRestarted: vi.fn(() => Promise.resolve()),
        handleComponentPluginBudgetExhausted: vi.fn(() => Promise.resolve()),
        handleComponentPluginSwapped: vi.fn(() => Promise.resolve()),
        findBindingsBrokenBySwap: vi.fn(() => []),
        findBenchesUsingPlugin: vi.fn(() => []),
        findBenchesRunningImperativePlugin: vi.fn(),
      }));
      vi.doMock("./services/process-manager.js", () => ({
        stopAllProcesses: vi.fn(() => Promise.resolve()),
      }));
      vi.doMock("./services/terminal.js", () => ({
        loadPersistedSessions: vi.fn(),
        destroyAllSessions: vi.fn(),
        hasSession: vi.fn(() => false),
        handleWebSocket: vi.fn(),
        setLiveDeliveryHostCheck: vi.fn(),
      }));
      vi.doMock("./services/jig-manager.js", () => ({
        startAppJigsWatcher: vi.fn(),
        startWatchers: vi.fn(),
        watchProjectJigs: vi.fn(() => () => undefined),
        stopAllWatchers: vi.fn(),
        listGlobalJigs: vi.fn(() => []),
      }));
      vi.doMock("./services/plugin-manager.js", () => ({
        initialize: vi.fn(() => Promise.resolve()),
        shutdown: vi.fn(() => Promise.resolve()),
        listInstalled: vi.fn(() => []),
        registerComponentPluginHooks: vi.fn(),
        getAgentManifests: vi.fn(() => []),
      }));
      vi.doMock("./services/plugin-dir-watch.js", () => ({
        onPluginSetChanged: vi.fn(() => () => {}),
        startPluginDirWatch: vi.fn(() => Promise.resolve()),
        stopPluginDirWatch: vi.fn(() => Promise.resolve()),
      }));
      vi.doMock("./services/state-dir-watch.js", () => ({
        noteStateFilesAtLaunch: vi.fn(),
        startStateDirWatch: vi.fn(() => Promise.resolve()),
        stopStateDirWatch: vi.fn(() => Promise.resolve()),
      }));
      vi.doMock("./services/catalog-client.js", () => ({
        prefetch: vi.fn(() => Promise.resolve()),
      }));
      vi.doMock("./services/migrate.js", () => ({
        run: vi.fn(() => Promise.resolve({ status: "noop" as const })),
      }));

      delete process.env.ROUBO_PORT;
      const fresh = (await import("./index.js")) as typeof import("./index.js");
      const handle = await fresh.startServer();
      expect(handle.port).toBe(freePort);
      expect(process.env.ROUBO_PORT).toBe(String(freePort));
      await handle.shutdown();
    } finally {
      vi.doUnmock("./services/env.js");
      vi.doUnmock("./services/project-registry.js");
      vi.doUnmock("./services/bench-manager.js");
      vi.doUnmock("./services/process-manager.js");
      vi.doUnmock("./services/terminal.js");
      vi.doUnmock("./services/jig-manager.js");
      vi.doUnmock("./services/plugin-manager.js");
      vi.doUnmock("./services/catalog-client.js");
      vi.doUnmock("./services/migrate.js");
      vi.resetModules();
      if (originalPort !== undefined) {
        process.env.ROUBO_PORT = originalPort;
      } else {
        delete process.env.ROUBO_PORT;
      }
    }
  });
});
