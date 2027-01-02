import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  dockerService,
  processManager,
  ledgerService,
  componentLogStore,
  notificationService,
  sseService,
  pluginManager,
  componentRegistry,
  imperativeRecord,
  setupProcessMocks,
  setupExistingBench,
} from "../test/bench-manager.js";
import type { ComponentStatus, ResourceOwnershipEntry } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { oneTurn } from "../test/waits.js";
import { expectConsole } from "../../shared/test/console.js";

useBenchManager();

describe("buildReportStatus / buildReportLog (plugin-backed parity sinks)", () => {
  afterEach(() => {
    componentLogStore._resetForTest();
  });

  function seedBench() {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { backend: 5000 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();
  }

  it("merges a pushed ComponentStatus into the bench and broadcasts via the built-in SSE path", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "running",
      pid: 4242,
      startedAt: "2026-06-21T00:00:00.000Z",
      statusDetail: "Starting process",
      phases: [{ label: "Starting process", status: "done" }],
      setupComplete: true,
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend).toMatchObject({
      name: "backend",
      status: "running",
      pid: 4242,
      startedAt: "2026-06-21T00:00:00.000Z",
      statusDetail: "Starting process",
      setupComplete: true,
    });
    expect(bench?.components.backend.phases).toEqual([
      { label: "Starting process", status: "done" },
    ]);
    // Same broadcast path the built-in Start flow uses (FR-014, NFR-004): one
    // event per push, same shape, no separate plugin SSE channel.
    expect(sseService.broadcastBenchStatus).toHaveBeenCalledWith(bench);
  });

  it("merges partial pushes without dropping previously-set fields", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "running", pid: 99, setupComplete: true });
    report({ name: "backend", status: "stopping", setupComplete: true });

    const bench = benchManager.getBench("test-project", 1);
    // pid from the first push survives the second partial push.
    expect(bench?.components.backend).toMatchObject({ status: "stopping", pid: 99 });
  });

  it("emits exactly one broadcast per status push (no duplicates)", () => {
    seedBench();
    vi.mocked(sseService.broadcastBenchStatus).mockClear();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "starting", setupComplete: true });
    report({ name: "backend", status: "running", setupComplete: true });

    expect(sseService.broadcastBenchStatus).toHaveBeenCalledTimes(2);
  });

  it("also emits the per-component status-change event with the merged status (#886)", () => {
    seedBench();
    vi.mocked(sseService.broadcastComponentStatusChange).mockClear();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "starting", setupComplete: true });
    report({ name: "backend", status: "running", setupComplete: true });

    expect(sseService.broadcastComponentStatusChange).toHaveBeenNthCalledWith(
      1,
      "test-project",
      1,
      "backend",
      "starting",
    );
    expect(sseService.broadcastComponentStatusChange).toHaveBeenNthCalledWith(
      2,
      "test-project",
      1,
      "backend",
      "running",
    );
  });

  // Runtime-reported URLs (#1206).
  it("keeps a reported http(s) url and persists it so it survives a restart", () => {
    seedBench();
    vi.mocked(stateService.updateBench).mockClear();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://docs.google.com/spreadsheets/d/abc123/edit",
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.url).toBe(
      "https://docs.google.com/spreadsheets/d/abc123/edit",
    );
    expect(vi.mocked(stateService.updateBench)).toHaveBeenCalled();
  });

  it("keeps a previously reported url across a later push that omits one", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://example.test/sheet",
    });
    report({ name: "backend", status: "stopped", setupComplete: true });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBe(
      "https://example.test/sheet",
    );
  });

  it("drops a reported url whose scheme is not http or https", () => {
    expectConsole("warn", "ignoring reported URL for component 'backend'");
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "file:///etc/passwd",
    });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBeUndefined();
  });

  it("drops a malformed reported url without dropping the rest of the push", () => {
    expectConsole("warn", "ignoring reported URL for component 'backend'");
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "completed", setupComplete: true, url: "not a url" });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.url).toBeUndefined();
    expect(bench?.components.backend.status).toBe("completed");
  });

  // The resolved value can be substituted into a shell tool's command, which
  // tool-launcher hands to /bin/sh, so a plugin must not be able to reach a
  // shell by reporting a URL (it may never have declared permissions.processes).
  it.each([
    ["a newline", "https://example.test/x\ntouch /tmp/pwned"],
    ["a carriage return", "https://example.test/x\r\nid"],
    ["a tab", "https://example.test/x\tid"],
    ["a command separator", "https://example.test/x;id"],
    ["a background operator", "https://example.test/?a=1&id"],
    ["a pipe", "https://example.test/x|id"],
    ["command substitution", "https://example.test/$(id)"],
    ["backtick substitution", "https://example.test/`id`"],
    ["a redirect", "https://example.test/x>out"],
    ["a quote", "https://example.test/x'id'"],
  ])("drops a reported url carrying %s", (_label, url) => {
    expectConsole("warn", "ignoring reported URL for component 'backend'");
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({ name: "backend", status: "completed", setupComplete: true, url });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.url).toBeUndefined();
    expect(bench?.components.backend.status).toBe("completed");
  });

  it("keeps the previously reported url when a later push is rejected", () => {
    expectConsole("warn", "ignoring reported URL for component 'backend'");
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://example.test/sheet",
    });
    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "https://example.test/x;id",
    });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBe(
      "https://example.test/sheet",
    );
  });

  it("stores the normalised href rather than the raw reported string", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    report({
      name: "backend",
      status: "completed",
      setupComplete: true,
      url: "HTTPS://Example.test/sheet",
    });

    expect(benchManager.getBench("test-project", 1)?.components.backend.url).toBe(
      "https://example.test/sheet",
    );
  });

  it("ignores a status push for a bench that no longer exists", () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 999);
    expect(() => report({ name: "backend", status: "running", setupComplete: true })).not.toThrow();
  });

  it("appends pushed logs into the structured store read by getComponentLogs", () => {
    seedBench();
    const log = benchManager.buildReportLog("test-project", 1);

    log("backend", { source: "stdout", text: "listening on 5000", ts: "2026-06-21T00:00:00.000Z" });
    log("backend", { source: "stderr", text: "warn: slow", ts: "2026-06-21T00:00:01.000Z" });

    expect(benchManager.getComponentLogs("test-project", 1, "backend")).toEqual([
      { source: "stdout", text: "listening on 5000", ts: "2026-06-21T00:00:00.000Z" },
      { source: "stderr", text: "warn: slow", ts: "2026-06-21T00:00:01.000Z" },
    ]);
  });

  it("routes each component's logs to its own store when two components share a bench (#687)", () => {
    seedBench();
    // One sink for the whole bench (as registerBrokerContextForBench builds it),
    // driven by two components that share the bench's plugin connection.
    const log = benchManager.buildReportLog("test-project", 1);

    log("backend", { source: "stdout", text: "backend up", ts: "2026-06-21T00:00:00.000Z" });
    log("frontend", { source: "stdout", text: "frontend up", ts: "2026-06-21T00:00:01.000Z" });

    expect(benchManager.getComponentLogs("test-project", 1, "backend")).toEqual([
      { source: "stdout", text: "backend up", ts: "2026-06-21T00:00:00.000Z" },
    ]);
    expect(benchManager.getComponentLogs("test-project", 1, "frontend")).toEqual([
      { source: "stdout", text: "frontend up", ts: "2026-06-21T00:00:01.000Z" },
    ]);
  });

  // Closes the CP-TC-033 S005-O03 gap (#892) that the hermetic responda e2e
  // guard could not assert through the integrated surface: in the real journey
  // the broker resolves a database component's containerId via
  // dockerService.getContainerId(projectName, service) and the plugin surfaces
  // it on a host.component.reportStatus push. This asserts that a containerId on
  // a pushed ComponentStatus lands on the merged bench.components[db] entry,
  // which needs buildReportStatus + a registered bench (out of scope for the
  // hermetic guard).
  it("populates containerId on the merged ComponentStatus from a broker-resolved push", async () => {
    seedBench();
    const report = benchManager.buildReportStatus("test-project", 1);

    // Resolve the containerId through the same docker seam the broker uses, then
    // surface it on the running status push (component-broker.ts resolves via
    // dockerService.getContainerId(projectName, service)).
    const resolvedContainerId = await dockerService.getContainerId(
      "roubo-test-project-bench-1",
      "db",
    );
    expect(dockerService.getContainerId).toHaveBeenCalledWith("roubo-test-project-bench-1", "db");
    expect(resolvedContainerId).toBeTruthy();

    report({
      name: "db",
      status: "running",
      startedAt: "2026-06-21T00:00:00.000Z",
      containerId: resolvedContainerId ?? undefined,
      setupComplete: true,
    });

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.db).toMatchObject({
      name: "db",
      status: "running",
      containerId: resolvedContainerId,
    });
  });
});

describe("refreshComponentStatuses", () => {
  it("updates docker service status from container status", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );
    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
    // The live refresh carries the container id from the same batched call while
    // the container runs (#892).
    expect(bench.components.db.containerId).toBe("db-container-xyz");
  });

  it("updates process service status when process dies", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.status = "running";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: 1,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.components.backend.status).toBe("stopped");
    expect(bench.components.backend.error).toBe("Exited with code 1");
  });

  it("respects stopping status (does not override to running)", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "stopping";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );
    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("stopping");
  });

  it("does not override error status with running for docker services", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "error";
    bench.components.db.error = "Container did not become healthy within timeout";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toBe("Container did not become healthy within timeout");
  });

  it("does not override status while startService is actively managing it", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "starting";
    bench.components.db.startedAt = new Date().toISOString();

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "running", id: "db-container-xyz" }]]),
    );

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("starting");
  });

  it("does not override error status for process services", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.status = "error";
    bench.components.backend.error = "process failed";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: true,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.components.backend.status).toBe("error");
    expect(bench.components.backend.error).toBe("process failed");
  });

  it("sets stopped with error when container is unhealthy", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
    });
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench({ ports: { db: 5432 } })],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.db.status = "running";
    bench.components.db.containerId = "db-container-xyz";

    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.getContainerStatuses).mockResolvedValue(
      new Map([["roubo-test-project-bench-1/db", { status: "unhealthy", id: "db-container-xyz" }]]),
    );

    await benchManager.refreshComponentStatuses();

    expect(bench.components.db.status).toBe("stopped");
    expect(bench.components.db.error).toBe("Container health check failed");
    // An unhealthy container is no longer running, so the stale id is dropped
    // (#892).
    expect(bench.components.db.containerId).toBeUndefined();
  });

  it("does not override provisioning status", async () => {
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench()],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "preparing";

    vi.mocked(processManager.getProcessStatus).mockReturnValue({
      alive: false,
      exitCode: null,
    });

    await benchManager.refreshComponentStatuses();

    expect(bench.status).toBe("preparing");
  });
});

// Crash cleanup, graceful degradation, auto-recovery, startup sweep (#657,
// FR-015 / FR-016 / NFR-003). These exercise the ledger-driven hooks the
// supervisor fires when a component plugin crashes, and the boot-time orphan sweep.
describe("handleComponentPluginPreRestart", () => {
  it("stops every owned process and compose project, then clears the ledger entry (AC1, AC2)", async () => {
    expectConsole(
      "info",
      "pre-restart cleanup: took down roubo-test-project-bench-1 with its volumes",
    );
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.stopProcess).mockResolvedValue(undefined);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.handleComponentPluginPreRestart("process");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
    // The row keeps the project until Docker took it down.
    expect(ledgerService.keepComposeProjects).toHaveBeenCalledWith("process", "test-project", 1, [
      "roubo-test-project-bench-1",
    ]);
    expect(ledgerService.removeComposeProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
  });

  it("logs at a normal level which project it cleaned up (CP-TC-073, #894)", async () => {
    // A successful pre-restart teardown is observable at a normal level.
    expectConsole(
      "info",
      "[bench-manager] pre-restart cleanup: took down roubo-test-project-bench-1 with its volumes " +
        "for plugin 'process' project 'test-project' bench 1",
    );
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.handleComponentPluginPreRestart("process");
  });

  it("touches only the crashed plugin's entries, leaving a sibling plugin's resources alone (AC3)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend"],
        composeProjects: [],
      },
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 1,
        processIds: ["database:test-project:1:db"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.stopProcess).mockResolvedValue(undefined);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.handleComponentPluginPreRestart("process");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
    expect(processManager.stopProcess).not.toHaveBeenCalledWith("database:test-project:1:db");
    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(ledgerService.clearEntry).not.toHaveBeenCalledWith("database", "test-project", 1);
  });

  it("clears the ledger entry even when a stop fails (best-effort)", async () => {
    expectConsole(
      "warn",
      "pre-restart cleanup: stopProcess(process:test-project:1:backend) failed",
    );
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend"],
        composeProjects: [],
      },
    ]);
    vi.mocked(processManager.stopProcess).mockRejectedValue(new Error("already dead"));

    await benchManager.handleComponentPluginPreRestart("process");

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });

  it("pushes the crashing component to error and broadcasts it (AC2, #886)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginPreRestart("process");

    // The crash is observable as a pushed error transition, not lost to the poll.
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("error");
    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "error",
    );
  });

  it("captures the crashed component so recovery still re-provisions it despite the error push (AC2, #886)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginPreRestart("process");
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("error");

    // Even though the pre-restart hook moved the status off `running`, the
    // recovery hook still brings the component back (the pre-restart hook
    // captured it as pending), so auto-recovery is preserved.
    await benchManager.handleComponentPluginRestarted("process");
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("recovers no stopped component of the same bench number in another project (#2032)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [makePersistedBench(), makePersistedBench({ projectId: "other-project" })],
    });
    benchManager.initialize();
    for (const [projectId, status] of [
      ["test-project", "running"],
      ["other-project", "stopped"],
    ] as const) {
      const bench = benchManager.getBench(projectId, 1);
      if (!bench) throw new Error(`expected the bench of ${projectId}`);
      bench.components.backend = { name: "backend", status, setupComplete: true };
    }

    await benchManager.handleComponentPluginPreRestart("process");
    await benchManager.handleComponentPluginRestarted("process");

    expect(vi.mocked(processManager.startProcess).mock.calls.map(([id]) => id)).toEqual([
      "process:test-project:1:backend",
    ]);
  });

  it("leaves a stopped component untouched (no spurious error push)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = { name: "backend", status: "stopped", setupComplete: true };

    await benchManager.handleComponentPluginPreRestart("process");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
  });
});

describe("handleComponentPluginBudgetExhausted (#886)", () => {
  it("marks a live bound component error with a budget statusDetail, notifies, and broadcasts (AC4)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginBudgetExhausted("process");

    const updated = benchManager.getBench("test-project", 1)?.components.backend;
    expect(updated?.status).toBe("error");
    expect(updated?.statusDetail).toMatch(/restart budget/i);
    expect(notificationService.createNotification).toHaveBeenCalledWith(bench, "component-error");
    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "error",
    );
  });

  it("surfaces exhaustion on an already-errored component (adds the statusDetail)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = {
      name: "backend",
      status: "error",
      error: "plugin crashed",
      setupComplete: true,
    };

    await benchManager.handleComponentPluginBudgetExhausted("process");

    const updated = benchManager.getBench("test-project", 1)?.components.backend;
    expect(updated?.status).toBe("error");
    expect(updated?.statusDetail).toMatch(/restart budget/i);
  });

  it("leaves a user-stopped component alone (AC4 scope)", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = { name: "backend", status: "stopped", setupComplete: true };

    await benchManager.handleComponentPluginBudgetExhausted("process");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("does not touch components bound to a different plugin", async () => {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginBudgetExhausted("some-other-plugin");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("running");
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });
});

describe("handleComponentPluginRestarted", () => {
  it("re-provisions a running component bound to the restarted plugin (AC4)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Recovery is scoped to components that were actually up: an active bench
    // whose backend was running when the plugin crashed.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    await benchManager.handleComponentPluginRestarted("process");

    // The default fixture binds `backend` to plugin `process`, so re-provision
    // drives the process launch path.
    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("does not re-launch a stopped component the user never started (AC4 scope)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Active bench, but the backend was stopped (or never started): recovery
    // must not spin it up on an unrelated plugin restart.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "stopped", setupComplete: false };

    await benchManager.handleComponentPluginRestarted("process");

    expect(processManager.startProcess).not.toHaveBeenCalled();
  });

  it("re-launches a running component in a degraded (non-active) bench (AC3/AC4)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // Degraded bench: the crashed plugin's backend was running, but a sibling is
    // stopped, so the bench is `idle` (active requires every component running).
    // The running backend must still auto-recover; recovery is per-component, not
    // gated on the whole bench being active.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "idle";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };
    bench.components.worker = { name: "worker", status: "stopped", setupComplete: false };

    await benchManager.handleComponentPluginRestarted("process");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("skips components bound to a different plugin (graceful degradation, AC3)", async () => {
    const config = makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "dotnet run --project src/Api/Api.csproj" },
          type: "process",
          command: "dotnet run --project src/Api/Api.csproj",
        },
      },
    });
    setupExistingBench({ config });
    setupProcessMocks();
    // Active bench with a running backend: the only reason not to re-launch is
    // that the restarted plugin does not own this component.
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };

    // A different plugin restarted: this bench's process component must not be
    // re-launched.
    await benchManager.handleComponentPluginRestarted("some-other-plugin");

    expect(processManager.startProcess).not.toHaveBeenCalled();
  });
});

// A plugin swap (HR-FR-009) re-binds the bench resources to the new process by
// their deterministic handles and never stops one.
describe("handleComponentPluginSwapped", () => {
  beforeEach(async () => {
    const swapState = await import("./plugin-swap-state.js");
    swapState.resetForTests();
  });

  afterEach(async () => {
    const swapState = await import("./plugin-swap-state.js");
    swapState.resetForTests();
  });

  function useLedger(entries: ResourceOwnershipEntry[]) {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue(entries);
    vi.mocked(ledgerService.getEntry).mockImplementation((pluginId, projectId, benchId) =>
      entries.find(
        (e) => e.pluginId === pluginId && e.projectId === projectId && e.benchId === benchId,
      ),
    );
    vi.mocked(dockerService.getComposeProjectName).mockImplementation(
      (projectId, benchNumber) => `roubo-${projectId}-bench-${benchNumber}`,
    );
  }

  function setupSwappedBench() {
    setupExistingBench();
    setupProcessMocks();
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.status = "active";
    bench.components.backend = { name: "backend", status: "running", setupComplete: true };
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: true, exitCode: null });
    vi.mocked(dockerService.isComposeProjectRunning).mockResolvedValue(true);
    return bench;
  }

  // Projects 'lantern' and 'harbour' each hold a bench 2; only lantern's binds
  // its 'backend' to the 'process' plugin, and the one ledger entry of a bench
  // 2 under 'process' is lantern's.
  function setupTwoProjectsWithBenchTwo() {
    setupProcessMocks();
    const bound = makeConfig({
      components: {
        backend: {
          plugin: { id: "process" },
          config: { command: "run" },
          type: "process",
          command: "run",
        },
      },
    });
    const unbound = makeConfig({
      components: {
        backend: {
          plugin: { id: "other" },
          config: { command: "run" },
          type: "process",
          command: "run",
        },
      },
    });
    const projects: Record<string, ReturnType<typeof makeProject>> = {
      lantern: makeProject({ id: "lantern", config: bound }),
      harbour: makeProject({ id: "harbour", config: unbound }),
    };
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [
        makePersistedBench({
          id: 2,
          projectId: "lantern",
          branch: "bench-2",
          workspacePath: "/home/.roubo/workspaces/lantern/bench-2",
        }),
        makePersistedBench({
          id: 2,
          projectId: "harbour",
          branch: "bench-2",
          workspacePath: "/home/.roubo/workspaces/harbour/bench-2",
        }),
      ],
    });
    vi.mocked(projectRegistry.getProject).mockImplementation((id: string) => projects[id]);
    benchManager.initialize();
    const lantern = benchManager.getBench("lantern", 2);
    const harbour = benchManager.getBench("harbour", 2);
    if (!lantern || !harbour) throw new Error("expected both benches");
    useLedger([
      {
        pluginId: "process",
        projectId: "lantern",
        benchId: 2,
        processIds: ["process:lantern:2:backend"],
        composeProjects: ["roubo-lantern-bench-2"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: true, exitCode: null });
    return { lantern, harbour };
  }

  it("HR-TC-056 marks only the project's own bench when two projects each hold a bench 2", async () => {
    expectConsole(
      "warn",
      "plugin swap: 'process' did not re-bind bench 2 of 'lantern'; marked stale",
    );
    const { lantern, harbour } = setupTwoProjectsWithBenchTwo();
    vi.mocked(dockerService.isComposeProjectRunning).mockResolvedValue(false);
    const swapState = await import("./plugin-swap-state.js");
    const { serializeBench } = await import("./bench-serializer.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(dockerService.isComposeProjectRunning).toHaveBeenCalledWith("roubo-lantern-bench-2");
    expect(swapState.isBenchStaleFromSwap("lantern", 2)).toBe(true);
    expect(swapState.isBenchStaleFromSwap("harbour", 2)).toBe(false);
    expect(serializeBench(lantern)).toMatchObject({ stale: true, staleFromSwap: true });
    expect(serializeBench(harbour).stale).toBe(false);
    expect(serializeBench(harbour).staleFromSwap).toBeUndefined();
  });

  it("names only the project's own bench as using the plugin", () => {
    setupTwoProjectsWithBenchTwo();
    expect(benchManager.findBenchesUsingPlugin("process")).toEqual([
      { projectId: "lantern", benchId: 2 },
    ]);
    expect(benchManager.findBenchesUsingPlugin("other")).toEqual([]);
  });

  it("HR-TC-056 drops a bench from the swap stale marks when it is restarted with new config", async () => {
    const bench = setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.markPluginStale("process", [{ projectId: "test-project", benchId: 1 }]);
    vi.mocked(pluginManager.invoke).mockResolvedValue({ kind: "process", command: "run" });

    await benchManager.restartBenchWithConfig("test-project", 1);

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
    // The plugin keeps its own mark until it is up and re-bound again.
    expect(swapState.isPluginStale("process")).toBe(true);
    const { serializeBench } = await import("./bench-serializer.js");
    expect(serializeBench(bench).staleFromSwap).toBeUndefined();
  });

  it("HR-TC-056 drops a bench from the swap stale marks when all its components stop", async () => {
    setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.markPluginStale("process", [{ projectId: "test-project", benchId: 1 }]);

    await benchManager.stopAllComponents("test-project", 1);

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
  });

  it("HR-TC-056 drops a cleared bench from the swap stale marks, so a new bench with its number is not stale", async () => {
    setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.markPluginStale("process", [{ projectId: "test-project", benchId: 1 }]);

    benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => expect(benchManager.isBenchLive("test-project", 1)).toBe(false));

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
  });

  function translateCalls(): unknown[] {
    return vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter(([, method]) => method === "translate");
  }

  it("HR-TC-021 keeps the ledger, re-binds each resource by handle and translates on the new process", async () => {
    const bench = setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");
    expect(translateCalls()).toHaveLength(1);
    // The cached descriptor is dropped on the next swap, so the new process is
    // asked again rather than the old process's answer reused.
    await benchManager.handleComponentPluginSwapped("process");
    expect(translateCalls()).toHaveLength(2);

    expect(processManager.getProcessStatus).toHaveBeenCalledWith("process:test-project:1:backend");
    expect(dockerService.isComposeProjectRunning).toHaveBeenCalledWith(
      "roubo-test-project-bench-1",
    );
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
    expect(processManager.stopProcess).not.toHaveBeenCalled();
    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(swapState.isPluginStale("process")).toBe(false);
    expect(bench.status).toBe("active");
    expect(bench.components.backend.status).toBe("running");
  });

  it("HR-TC-056 marks the plugin and the bench stale when a resource does not re-bind, and leaves it running", async () => {
    expectConsole(
      "warn",
      "plugin swap: 'process' did not re-bind bench 1 of 'test-project'; marked stale",
    );
    const bench = setupSwappedBench();
    vi.mocked(dockerService.isComposeProjectRunning).mockResolvedValue(false);
    const swapState = await import("./plugin-swap-state.js");
    const { serializeBench } = await import("./bench-serializer.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isPluginStale("process")).toBe(true);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(true);
    expect(serializeBench(bench)).toMatchObject({ stale: true, staleFromSwap: true });
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
    expect(processManager.stopProcess).not.toHaveBeenCalled();
    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(bench.status).toBe("active");
  });

  it("HR-TC-021 does not mark the bench stale for a setup phase process that has exited", async () => {
    const bench = setupSwappedBench();
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend:setup", "process:test-project:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockImplementation((id: string) =>
      id === "process:test-project:1:backend:setup"
        ? { alive: false, exitCode: 0 }
        : { alive: true, exitCode: null },
    );
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(processManager.getProcessStatus).not.toHaveBeenCalledWith(
      "process:test-project:1:backend:setup",
    );
    expect(processManager.getProcessStatus).toHaveBeenCalledWith("process:test-project:1:backend");
    expect(swapState.isPluginStale("process")).toBe(false);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
    expect(bench.status).toBe("active");
  });

  it("HR-TC-021 does not mark the bench stale for a migration phase process or a completed one-shot", async () => {
    const bench = setupSwappedBench();
    bench.components.backend = { name: "backend", status: "completed", setupComplete: true };
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend:migration", "process:test-project:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: false, exitCode: 0 });
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isPluginStale("process")).toBe(false);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(false);
  });

  it("HR-TC-056 still marks the bench stale when its long-running process has exited", async () => {
    expectConsole(
      "warn",
      "plugin swap: 'process' did not re-bind bench 1 of 'test-project'; marked stale",
    );
    setupSwappedBench();
    useLedger([
      {
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        processIds: ["process:test-project:1:backend:setup", "process:test-project:1:backend"],
        composeProjects: ["roubo-test-project-bench-1"],
      },
    ]);
    vi.mocked(processManager.getProcessStatus).mockReturnValue({ alive: false, exitCode: 1 });
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isPluginStale("process")).toBe(true);
    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(true);
  });

  it("marks the bench stale when the new process does not translate a bound component", async () => {
    expectConsole(
      "warn",
      "plugin swap: 'process' did not re-bind bench 1 of 'test-project'; marked stale",
    );
    setupSwappedBench();
    vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("translate failed"));
    const swapState = await import("./plugin-swap-state.js");

    await benchManager.handleComponentPluginSwapped("process");

    expect(swapState.isBenchStaleFromSwap("test-project", 1)).toBe(true);
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });

  it("names a bound component whose config the next manifest no longer accepts", () => {
    setupSwappedBench();
    const base = {
      id: "process",
      name: "Process",
      version: "2.0.0",
      description: "Runs a host process",
      kind: "component" as const,
      roubo: "^1.3.0",
      entry: "index.js",
      permissions: {
        network: { hosts: [] },
        credentials: { slots: [] },
        filesystem: { paths: [] },
        processes: { executables: ["node"] },
      },
    };

    expect(
      benchManager.findBindingsBrokenBySwap("process", {
        ...base,
        configSchema: { type: "object", properties: {}, required: ["image"] },
      }),
    ).toEqual(["component 'backend' of bench 1 in project 'test-project'"]);
    expect(
      benchManager.findBindingsBrokenBySwap("process", {
        ...base,
        configSchema: { type: "object", properties: {} },
      }),
    ).toEqual([]);
  });

  it("queues a component stop that lands in the swap gap until the gap closes", async () => {
    setupSwappedBench();
    const swapState = await import("./plugin-swap-state.js");
    swapState.openSwapGap("process");
    try {
      let settled = false;
      const stop = benchManager.stopComponent("test-project", 1, "backend").finally(() => {
        settled = true;
      });
      await oneTurn();
      expect(settled).toBe(false);
      expect(componentRegistry.resolveBinding).not.toHaveBeenCalled();

      swapState.closeSwapGap("process");
      await stop;
      expect(componentRegistry.resolveBinding).toHaveBeenCalled();
    } finally {
      swapState.closeSwapGap("process");
    }
  });
});

describe("sweepOrphanedComposeProjects", () => {
  it("downs each ledger-recorded roubo-* project whose bench is gone and clears the entries (AC5)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
        projectId: "test-project",
        benchId: 2,
        processIds: ["test-project-bench-2-db"],
        composeProjects: ["roubo-test-project-bench-2"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-2");
    expect(ledgerService.removeComposeProject).toHaveBeenCalledWith("roubo-test-project-bench-2");
  });

  it("leaves a non-roubo compose project untouched (AC5)", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "rogue",
        projectId: "test-project",
        benchId: 3,
        processIds: [],
        composeProjects: ["someone-elses-stack"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);
    expectConsole("warn", "its bench is gone");

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    // The entry is still cleared so the corrupt record does not persist.
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("rogue", "test-project", 3);
  });

  // #1499: a state.json written before the project id existed has rows with no
  // projectId. The sweep still downs their compose projects and takes them from the
  // ledger, so the rows do not outlive the first boot.
  it("reaps and clears a row written before #1499, which has no projectId", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([
      {
        pluginId: "database",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-test-project-bench-1"],
      },
      {
        pluginId: "database",
        projectId: "other-project",
        benchId: 1,
        processIds: [],
        composeProjects: ["roubo-other-project-bench-1"],
      },
    ]);
    vi.mocked(dockerService.composeDownByProject).mockResolvedValue(undefined);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-test-project-bench-1");
    expect(dockerService.composeDownByProject).toHaveBeenCalledWith("roubo-other-project-bench-1");
    expect(vi.mocked(ledgerService.removeComposeProject).mock.calls).toEqual([
      ["roubo-test-project-bench-1"],
      ["roubo-other-project-bench-1"],
    ]);
  });

  it("is a no-op when the ledger is empty", async () => {
    vi.mocked(ledgerService.getAllEntries).mockReturnValue([]);

    await benchManager.sweepOrphanedComposeProjects();

    expect(dockerService.composeDownByProject).not.toHaveBeenCalled();
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });
});

// The host must dispatch a translate-less (imperative) component plugin's
// start/stop/health/cleanup hooks, not just translate (#887).
describe("imperative component dispatch (#887)", () => {
  it("drives the plugin start hook with a BenchContext instead of translate (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");

    expect(pluginManager.invoke).toHaveBeenCalledWith(
      "process",
      "start",
      expect.objectContaining({
        projectId: "test-project",
        benchId: 1,
        componentName: "backend",
        workspacePath: expect.any(String),
        ports: expect.any(Object),
        env: expect.any(Object),
      }),
    );
    // The declarative translate path is never taken for an imperative plugin.
    expect(pluginManager.invoke).not.toHaveBeenCalledWith(
      "process",
      "translate",
      expect.anything(),
    );
  });

  it("registers the per-bench BrokerContext with the componentName before start (AC3)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");

    expect(pluginManager.registerBrokerContext).toHaveBeenCalledWith(
      "process",
      expect.objectContaining({
        pluginId: "process",
        projectId: "test-project",
        benchId: 1,
        componentName: "backend",
      }),
    );
  });

  it("drives the component to error when the start hook throws", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("boom"));

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.status).toBe("error");
    expect(bench?.components.backend.error).toBe("boom");
    expect(notificationService.createNotification).toHaveBeenCalled();
  });

  it("counts a bench as using the plugin from the start of its component to the stop (#2156)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);
    const using = () => benchManager.findBenchesRunningImperativePlugin("process");
    expect(using()).toEqual([]);

    await benchManager.startComponent("test-project", 1, "backend");
    expect(using()).toEqual([1]);
    expect(benchManager.findBenchesRunningImperativePlugin("other")).toEqual([]);

    await benchManager.stopComponent("test-project", 1, "backend");
    expect(using()).toEqual([]);
  });

  it("does not count a bench whose component failed to start, since nothing there can be stopped (#2156)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("spawn echo ENOENT"));

    await benchManager.startComponent("test-project", 1, "backend");

    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("error");
    expect(benchManager.findBenchesRunningImperativePlugin("process")).toEqual([]);
  });

  it("counts no bench as using a plugin whose components the host runs (#2156)", async () => {
    setupExistingBench();
    setupProcessMocks();
    await benchManager.startComponent("test-project", 1, "backend");

    expect(benchManager.findBenchesRunningImperativePlugin("process")).toEqual([]);
  });

  // Each pushed status replaces the component's entry, so the failure has to
  // land on the entry that is live when the hook throws.
  it("drives the component to error when the start hook throws after it reported a status (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation(async () => {
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "starting" } as ComponentStatus);
      throw new Error("spawn echo ENOENT");
    });

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend).toMatchObject({
      status: "error",
      error: "spawn echo ENOENT",
    });
    expect(bench?.components.backend.startedAt).toBeUndefined();
    expect(bench?.status).toBe("error");
    expect(bench?.provisioningSteps).toMatchObject([
      { id: "component:backend", status: "error", error: "spawn echo ENOENT" },
    ]);
  });

  it("stops the component when the stop hook throws after it reported a status (#1922)", async () => {
    expectConsole("warn", "imperative stop hook failed for 'backend'");
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method !== "stop") return undefined;
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "stopping", error: "stop failed" } as ComponentStatus);
      throw new Error("stop failed");
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.stopComponent("test-project", 1, "backend");

    const component = benchManager.getBench("test-project", 1)?.components.backend;
    expect(component?.status).toBe("stopped");
    expect(component?.error).toBeUndefined();
  });

  it("keeps an error that the plugin reports while the health query runs (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method !== "health") return undefined;
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "error", error: "Exited with code 1" } as ComponentStatus);
      return { status: "running" };
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.refreshComponentStatuses();

    expect(benchManager.getBench("test-project", 1)?.components.backend).toMatchObject({
      status: "error",
      error: "Exited with code 1",
    });
  });

  it("preserves an imperative plugin's error statusDetail rather than clearing it (#898, CP-TC-068 S004-O01)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    // Simulate the plugin's start hook pushing a terminal error with a timeout
    // statusDetail via host.component.reportStatus (which replaces/mutates the
    // live component). The tail marker-clear must NOT wipe that detail on error.
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method === "start") {
        const live = benchManager.getBench("test-project", 1)?.components.backend;
        if (live) {
          live.status = "error";
          live.error = "deploy command timed out after 5000ms";
          live.statusDetail = "Timed out after 5000ms";
        }
      }
      return undefined;
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.status).toBe("error");
    expect(bench?.components.backend.statusDetail).toBe("Timed out after 5000ms");
    expect(notificationService.createNotification).toHaveBeenCalled();
  });

  it("drives stop then cleanup and clears the ledger on stop (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");
    vi.mocked(pluginManager.invoke).mockClear();

    await benchManager.stopComponent("test-project", 1, "backend");

    const methods = vi.mocked(pluginManager.invoke).mock.calls.map((c) => c[1]);
    expect(methods).toEqual(["stop", "cleanup"]);
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
  });

  it("completes stop even when the stop hook throws (best-effort teardown)", async () => {
    expectConsole("warn", "imperative stop hook failed for 'backend'");
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method === "stop") throw new Error("stop failed");
      return undefined;
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.stopComponent("test-project", 1, "backend");

    // cleanup still runs and the ledger is still cleared despite the stop failure.
    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "cleanup", expect.anything());
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("stopped");
  });

  it("pulls status from the plugin health hook on refresh (AC1)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockImplementation((async (_p: string, method: string) => {
      if (method === "health") return { status: "completed" };
      return undefined;
    }) as typeof pluginManager.invoke);

    await benchManager.startComponent("test-project", 1, "backend");
    await benchManager.refreshComponentStatuses();

    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "health", expect.anything());
    expect(benchManager.getBench("test-project", 1)?.components.backend.status).toBe("completed");
  });

  it("bench-level Start launches a sibling when another component's plugin is unavailable", async () => {
    // Mirror the CP-TC-028 fixture shape: `app` bound to an unavailable plugin,
    // `deploy` bound to an available imperative plugin. Bench Start must launch
    // `deploy` even though `app` cannot be dispatched (graceful degradation, #887).
    const config = makeConfig({
      components: {
        app: { plugin: { id: "process" }, config: {} },
        deploy: { plugin: { id: "clasp-deploy-stub" }, config: {} },
      },
      ports: { app: { base: 5000 } },
    });
    setupExistingBench({ config, ports: { app: 5000 } });
    setupProcessMocks();
    vi.mocked(componentRegistry.resolveBinding).mockImplementation((_p: string, name: string) =>
      name === "app"
        ? { reason: "plugin-unavailable", pluginId: "process" }
        : { pluginId: "clasp-deploy-stub", connection: {} as never },
    );
    vi.mocked(pluginManager.getRecord).mockImplementation((id: string) =>
      id === "clasp-deploy-stub" ? imperativeRecord("clasp-deploy-stub") : undefined,
    );
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    benchManager.startAllComponents("test-project", 1);
    // The launch loop runs in the background: app throws, and deploy starts.
    await vi.waitFor(() =>
      expect(pluginManager.invoke).toHaveBeenCalledWith(
        "clasp-deploy-stub",
        "start",
        expect.objectContaining({ componentName: "deploy" }),
      ),
    );
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.app.status).toBe("error");
  });

  it("per-component Start still throws when the plugin is unavailable (contract preserved)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
      reason: "plugin-unavailable",
      pluginId: "process",
    });

    await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject({
      code: "COMPONENT_NOT_BOUND",
    });
  });

  // The ResourceOwnershipLedger keys entries on (pluginId, projectId, benchId) with no
  // per-component attribution, so a per-component stop must NOT clear the shared
  // entry while a sibling bound to the same imperative plugin is still live, or
  // the sibling's tracked processes would be orphaned from crash cleanup (#887,
  // AC4).
  const twoProcessComponents = () =>
    makeConfig({
      components: {
        backend: { plugin: { id: "process" }, config: {} },
        worker: { plugin: { id: "process" }, config: {} },
      },
    });

  it("does not ask a plugin to start when Clear comes right after Start (#2030)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    benchManager.startAllComponents("test-project", 1);
    benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

    expect(pluginManager.invoke).not.toHaveBeenCalledWith("process", "start", expect.anything());
  });

  /** The brokers that a plugin got and that can start something now. */
  const brokersThatStart = () =>
    vi
      .mocked(pluginManager.registerBrokerContext)
      .mock.calls.filter(([, context]) => context.canStart?.() !== false);

  // Clear ends the command that the start hook waits for, so the hook goes on.
  it.each([
    ["ends", () => Promise.resolve()],
    ["throws", () => Promise.reject(new Error("the command was ended"))],
  ])(
    "takes the broker from the plugin before Clear stops what runs, and reports no fault when its start hook %s (#2030)",
    async (_, settle) => {
      setupExistingBench({
        config: twoProcessComponents(),
        ports: { backend: 5001, worker: 5002 },
      });
      setupProcessMocks();
      vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
      const components = benchManager.getBench("test-project", 1)?.components;
      if (!components) throw new Error("expected bench");
      components.backend.setupComplete = false;
      components.worker.status = "running";
      let endHook: () => void = () => {};
      const hook = new Promise<void>((resolve) => {
        endHook = resolve;
      });
      vi.mocked(pluginManager.invoke).mockImplementation((_plugin, method) =>
        method === "start" ? hook.then(settle) : Promise.resolve(undefined),
      );
      const started = benchManager.startComponent("test-project", 1, "backend");
      await vi.waitFor(() =>
        expect(pluginManager.invoke).toHaveBeenCalledWith("process", "start", expect.anything()),
      );
      vi.mocked(stateService.updateBench).mockClear();
      const row = { pluginId: "process", projectId: "test-project", benchId: 1 };
      vi.mocked(ledgerService.getAllEntries).mockReturnValue([
        { ...row, processIds: ["process:test-project:1:backend"], composeProjects: [] },
      ]);
      vi.mocked(processManager.stopProcess).mockImplementationOnce(async () => {
        expect(pluginManager.unregisterBrokerContextsOfBench).toHaveBeenCalledWith(
          "test-project",
          1,
        );
        await benchManager.refreshComponentStatuses();
        expect(pluginManager.registerBrokerContext).toHaveBeenCalledTimes(1);
        endHook();
        await started;
      });

      const bench = benchManager.teardownBench("test-project", 1);
      await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

      expect(bench.teardownSteps.map((step) => step.status)).not.toContain("error");
      expect(brokersThatStart()).toEqual([]);
      expect(notificationService.createNotification).not.toHaveBeenCalled();
      expect(stateService.updateBench).not.toHaveBeenCalled();
    },
  );

  it("does not give a plugin its broker back when Clear comes during a status refresh (#2030)", async () => {
    setupExistingBench({
      config: twoProcessComponents(),
      ports: { backend: 5001, worker: 5002 },
    });
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    let answer: () => void = () => {};
    vi.mocked(pluginManager.invoke).mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ status: "running" });
      }),
    );
    const refresh = benchManager.refreshComponentStatuses();
    await vi.waitFor(() => expect(pluginManager.invoke).toHaveBeenCalledTimes(1));

    benchManager.teardownBench("test-project", 1);
    answer();
    await refresh;

    const asked = vi
      .mocked(pluginManager.invoke)
      .mock.calls.filter(([, hook]) => hook === "health");
    expect(asked).toHaveLength(1);
    expect(brokersThatStart()).toEqual([]);
  });

  it("does not ask a plugin to start when Clear comes while the start waits for a plugin swap (#2030)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);
    const swapState = await import("./plugin-swap-state.js");
    swapState.openSwapGap("process");
    const started = benchManager.startComponent("test-project", 1, "backend");

    benchManager.teardownBench("test-project", 1);
    swapState.closeSwapGap("process");
    await started;

    expect(pluginManager.invoke).not.toHaveBeenCalledWith("process", "start", expect.anything());
    expect(brokersThatStart()).toEqual([]);
  });

  it.each([
    ["answers", () => Promise.resolve({ schemaVersion: 1, kind: "process", command: "true" })],
    ["throws", () => Promise.reject(new Error("the plugin was stopped"))],
  ])("keeps nothing of a translate that %s after Clear (#2030)", async (_, settle) => {
    setupExistingBench();
    setupProcessMocks();
    let endTranslate: () => void = () => {};
    vi.mocked(pluginManager.invoke).mockReturnValue(
      new Promise<void>((resolve) => {
        endTranslate = resolve;
      }).then(settle),
    );
    const started = benchManager.startComponent("test-project", 1, "backend");
    await vi.waitFor(() => expect(pluginManager.invoke).toHaveBeenCalled());
    benchManager.teardownBench("test-project", 1);
    await vi.waitFor(() => expect(benchManager.getBench("test-project", 1)).toBeUndefined());

    endTranslate();
    await started;

    expect(notificationService.createNotification).not.toHaveBeenCalled();
    // A new bench takes the id, and its plugin is asked again.
    setupExistingBench();
    vi.mocked(pluginManager.invoke).mockClear();
    await benchManager.startComponent("test-project", 1, "backend");
    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "translate", expect.anything());
  });

  it("keeps the shared ledger entry when a sibling on the same plugin is still live (AC4)", async () => {
    setupExistingBench({ config: twoProcessComponents(), ports: { backend: 5001, worker: 5002 } });
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");
    // `worker` is still running (its broker-spawned processes are tracked under
    // the shared (process, bench) ledger entry) when we stop `backend`.
    const bench = benchManager.getBench("test-project", 1);
    if (bench) bench.components.worker.status = "running";
    vi.mocked(ledgerService.getEntry).mockReturnValue({
      pluginId: "process",
      projectId: "test-project",
      benchId: 1,
      processIds: ["process:test-project:1:worker"],
      composeProjects: [],
    });

    await benchManager.stopComponent("test-project", 1, "backend");

    // backend's stop + cleanup still ran, but the shared entry must survive.
    expect(pluginManager.invoke).toHaveBeenCalledWith("process", "cleanup", expect.anything());
    expect(processManager.stopProcess).not.toHaveBeenCalled();
    expect(ledgerService.clearEntry).not.toHaveBeenCalled();
  });

  it("clears the shared ledger entry once the last sibling on the plugin is stopped (AC4)", async () => {
    setupExistingBench({ config: twoProcessComponents(), ports: { backend: 5001, worker: 5002 } });
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);

    await benchManager.startComponent("test-project", 1, "backend");
    // `worker` is already stopped, so no sibling relies on the shared entry.
    const bench = benchManager.getBench("test-project", 1);
    if (bench) bench.components.worker.status = "stopped";

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });

  it("stops what the plugin started itself when the plugin cannot be asked to (#2030)", async () => {
    expectConsole("warn", "imperative stop hook failed for 'backend' (plugin 'process', bench 1)");
    expectConsole(
      "warn",
      "imperative cleanup hook failed for 'backend' (plugin 'process', bench 1)",
    );
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
    vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("the plugin does not run"));
    vi.mocked(ledgerService.getEntry).mockReturnValue({
      pluginId: "process",
      projectId: "test-project",
      benchId: 1,
      processIds: ["process:test-project:1:tunnel"],
      composeProjects: [],
    });

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:tunnel");
    expect(ledgerService.clearEntry).toHaveBeenCalledWith("process", "test-project", 1);
  });
});
