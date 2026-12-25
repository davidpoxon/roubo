import { describe, it, expect, vi, afterEach } from "vitest";
import {
  useBenchManager,
  benchManager,
  projectRegistry,
  stateService,
  dockerService,
  processManager,
  configParser,
  execModule,
  notificationService,
  sseService,
  pluginManager,
  componentRegistry,
  marketplace,
  setupDockerServiceMocks,
  setupProcessMocks,
  setupExistingBench,
  setupBenchWithSetupState,
} from "../test/bench-manager.js";
import type { ComponentStatus, RouboConfig } from "@roubo/shared";
import { COMPONENT_STEP_PREFIX, FIRST_PARTY_SOURCE_ID } from "@roubo/shared";
import { makeConfig, makeProject, makePersistedBench } from "../test/fixtures.js";
import { thrownBy } from "../test/thrown.js";
import { expectConsole } from "../../shared/test/console.js";

useBenchManager();

describe("startComponent", () => {
  it("throws INVALID_STATE for a blank-workspace-path bench (allowlist-rejected)", async () => {
    expectConsole(
      "warn",
      "Bench test-project:1 loaded in error state: unsafe persisted workspace path",
    );
    const config = makeConfig();
    const project = makeProject({ config });
    vi.mocked(stateService.loadState).mockReturnValue({
      benches: [
        makePersistedBench({
          id: 1,
          workspacePath: "/home/.roubo/workspaces/test-project/bench-1; rm -rf x",
        }),
      ],
    });
    vi.mocked(projectRegistry.getProject).mockReturnValue(project);
    benchManager.initialize();

    await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    expect(benchManager.getBench("test-project", 1)?.error).toBeTruthy();
  });

  it("starts docker service via composeUp + waitForHealthy", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        composeFile: "docker-compose.yml",
        service: "db",
        projectName: "roubo-test-project-bench-1",
      }),
    );
    expect(dockerService.waitForHealthy).toHaveBeenCalledWith("roubo-test-project-bench-1", "db");
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
  });

  it("starts process service via process-manager", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "dotnet",
      ["run", "--project", "src/Api/Api.csproj"],
      expect.any(Object),
      expect.any(String),
    );
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.status).toBe("running");
  });

  it("delegates to the bound plugin's translate then the LifecycleEngine (#663)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    // The component is launched by asking its bound plugin to translate, never
    // by a core type/docker dispatch.
    expect(pluginManager.invoke).toHaveBeenCalledWith(
      "process",
      "translate",
      expect.objectContaining({
        context: expect.objectContaining({ componentName: "backend", benchId: 1 }),
      }),
    );
  });

  it("drives the component to error when translate throws after it reported a status (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    vi.mocked(pluginManager.invoke).mockImplementation(async () => {
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "starting" } as ComponentStatus);
      throw new Error("no such command");
    });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(vi.mocked(pluginManager.invoke).mock.calls.map((call) => call[1])).toEqual([
      "translate",
    ]);
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend).toMatchObject({ status: "error", error: "no such command" });
    expect(bench?.components.backend.startedAt).toBeUndefined();
    expect(bench?.status).toBe("error");
  });

  it("stops a declarative component whose plugin reports a status during the stop (#1922)", async () => {
    setupExistingBench();
    setupProcessMocks();
    await benchManager.startComponent("test-project", 1, "backend");
    vi.mocked(processManager.stopProcess).mockImplementation(async () => {
      benchManager.buildReportStatus(
        "test-project",
        1,
      )({ name: "backend", status: "stopping", error: "exited" } as ComponentStatus);
    });

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(processManager.stopProcess).toHaveBeenCalled();
    const component = benchManager.getBench("test-project", 1)?.components.backend;
    expect(component?.status).toBe("stopped");
    expect(component?.error).toBeUndefined();
  });

  it("surfaces a clear error when a component has no plugin binding (#663)", async () => {
    setupExistingBench();
    setupProcessMocks();
    // A component that resolves to not-bound (config migration #664 is out of
    // scope) is reported as an actionable error, not silently skipped.
    vi.mocked(componentRegistry.resolveBinding).mockReturnValue({ reason: "not-bound" });

    await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject({
      code: "COMPONENT_NOT_BOUND",
    });
  });

  // #978 (CPHMTP-FR-008 / CPHMTP-US-002): a bound-but-uninstalled plugin id
  // is resolved against the merged catalog so the missing-plugin error can be
  // actionable. The three states are the three honest outcomes of the FR-005
  // no-precedence rule, and each fixes what the error may offer.
  describe("missing-plugin install-from-source resolution (#978)", () => {
    const ACME_ID = "marketplace-acme-example-1a2b3c4d";

    function source(id: string, label: string) {
      return {
        id,
        label,
        url: `https://${label}/catalog.json`,
        source: "network" as const,
        fetchedAt: "2026-07-02T00:00:00.000Z",
        unavailable: false,
      };
    }

    /** The bound plugin for `backend` is not installed. */
    function bindUninstalled(pluginId = "google-clasp") {
      vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
        reason: "not-installed",
        pluginId,
      });
    }

    // CPHMTP-TC-077 S001-O01 (AC1): the error names the id, the component, and the
    // one source it can be installed from, marked as registered.
    it("names the single serving source in the error and payload", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled();
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([
        source(ACME_ID, "marketplace.acme.example"),
      ]);

      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        {
          code: "COMPONENT_NOT_BOUND",
          message: expect.stringContaining(
            "'google-clasp' for component 'backend' is not installed; it is available from marketplace.acme.example (registered)",
          ),
          resolution: {
            pluginId: "google-clasp",
            state: "single-source",
            source: { sourceId: ACME_ID, label: "marketplace.acme.example", registered: true },
          },
        },
      );
    });

    // The first-party catalog is built in, not registered, so it carries no
    // "(registered)" marker: `registered` is derived from the source id.
    it("does not mark the first-party catalog as registered", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("process");
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([
        source(FIRST_PARTY_SOURCE_ID, "Roubo first-party"),
      ]);

      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        {
          resolution: {
            state: "single-source",
            source: { sourceId: FIRST_PARTY_SOURCE_ID, registered: false },
          },
        },
      );
      const err = (await thrownBy(() =>
        benchManager.startComponent("test-project", 1, "backend"),
      )) as Error;
      expect(err.message).toContain("available from Roubo first-party.");
      expect(err.message).not.toContain("(registered)");
    });

    // CPHMTP-TC-081 S001-O01 (AC2): two sources means NO single install action. The
    // error marks the ambiguity and names every source instead of picking one.
    it("reports an id served by two sources as ambiguous, naming both", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("process");
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([
        source(FIRST_PARTY_SOURCE_ID, "Roubo first-party"),
        source(ACME_ID, "marketplace.acme.example"),
      ]);

      const err = (await thrownBy(() =>
        benchManager.startComponent("test-project", 1, "backend"),
      )) as Error & { resolution?: unknown };
      expect(err.message).toContain("is served by 2 sources");
      expect(err.message).toContain("Roubo first-party, marketplace.acme.example (registered)");
      expect(err.resolution).toMatchObject({
        pluginId: "process",
        state: "ambiguous",
        sources: [
          { sourceId: FIRST_PARTY_SOURCE_ID, registered: false },
          { sourceId: ACME_ID, registered: true },
        ],
      });
    });

    // CPHMTP-TC-082 S001-O01 (AC3): an id no source serves keeps the plain dead-end
    // message, and the payload offers nothing to install.
    it("keeps the plain dead-end message when no source serves the id", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("nowhere");
      vi.mocked(marketplace.resolveServingSources).mockResolvedValue([]);

      const err = (await thrownBy(() =>
        benchManager.startComponent("test-project", 1, "backend"),
      )) as Error & { resolution?: { state?: string } };
      expect(err.message).toBe(
        "Component plugin 'nowhere' for component 'backend' is not installed; install it before starting 'backend'",
      );
      expect(err.message).not.toContain("available from");
      expect(err.resolution?.state).toBe("unresolvable");
    });

    // The error surface must not depend on a reachable catalog: a resolution
    // failure degrades to the dead end the consumer would have seen anyway, rather
    // than replacing the real blocker with a marketplace error.
    it("degrades to the plain dead end when source resolution itself fails", async () => {
      setupExistingBench();
      setupProcessMocks();
      bindUninstalled("google-clasp");
      vi.mocked(marketplace.resolveServingSources).mockRejectedValue(
        new Error("catalog signature verification failed"),
      );

      const err = (await thrownBy(() =>
        benchManager.startComponent("test-project", 1, "backend"),
      )) as Error & { resolution?: { state?: string } };
      expect(err.message).toContain("is not installed; install it before starting");
      expect(err.message).not.toContain("signature");
      expect(err.resolution?.state).toBe("unresolvable");
    });

    // Only not-installed is enrichable: a consent or compatibility blocker is not
    // something a marketplace install fixes, so those carry no install affordance.
    // The consent blocker still carries its own `consent.pluginId` payload so the
    // bench page can open an actionable consent prompt (#991, AC3).
    it("does not resolve sources for a reason an install cannot fix", async () => {
      setupExistingBench();
      setupProcessMocks();
      vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
        reason: "not-consented",
        pluginId: "process",
      });

      const err = (await thrownBy(() =>
        benchManager.startComponent("test-project", 1, "backend"),
      )) as Error & { resolution?: unknown; consent?: unknown };
      expect(err.message).toContain("has not been consented");
      expect(err.resolution).toBeUndefined();
      expect(err.consent).toEqual({ pluginId: "process" });
      expect(marketplace.resolveServingSources).not.toHaveBeenCalled();
    });

    // #991 (AC4): a per-component Start rejected at the consent gate must not
    // strand the bench in the busy `preparing` state with the component's
    // provisioning step stuck `running` (which disables the bench page Start
    // controls). The step is marked `error`, the bench settles back to a non-busy
    // state, and the component stays in its non-busy `stopped` state so Start stays
    // usable after the 400.
    it("leaves the bench non-busy and the step not running after a consent-gate rejection (#991, AC4)", async () => {
      setupExistingBench();
      setupProcessMocks();
      vi.mocked(componentRegistry.resolveBinding).mockReturnValue({
        reason: "not-consented",
        pluginId: "process",
      });

      await expect(benchManager.startComponent("test-project", 1, "backend")).rejects.toMatchObject(
        {
          code: "COMPONENT_NOT_BOUND",
          consent: { pluginId: "process" },
        },
      );

      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      // Not stuck `preparing`: the busy state that disables Start is cleared.
      expect(bench.status).not.toBe("preparing");
      expect(bench.status).toBe("idle");
      // The provisioning step is `error`, never left stuck `running`.
      const step = bench.provisioningSteps.find((s) => s.id === `${COMPONENT_STEP_PREFIX}backend`);
      expect(step?.status).toBe("error");
      // The component never launched (the gate rejects before `starting`), so it
      // stays in its non-busy `stopped` state: the Start control is usable again.
      expect(bench.components.backend.status).toBe("stopped");
    });
  });

  it("starts process service with directory as cwd", async () => {
    const config = makeConfig({
      components: {
        frontend: {
          type: "process",
          command: "npm run dev",
          directory: "client",
        },
      },
      ports: { frontend: { base: 3000 } },
    });
    setupExistingBench({ config, ports: { frontend: 3000 } });
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "frontend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:frontend",
      "npm",
      ["run", "dev"],
      {},
      expect.stringContaining("client"),
    );
  });

  it("injects env into the spawned process (plugin env model, #663)", async () => {
    // #663: env reaches the process via direct injection (the engine's process
    // descriptor env), not by core writing a .env file. The user-visible parity
    // is the variable landing in the spawned process environment.
    const config = makeConfig({
      components: {
        frontend: {
          plugin: { id: "process" },
          config: { command: "npm run dev", directory: "client" },
          type: "process",
          command: "npm run dev",
          directory: "client",
          env: { VITE_API_URL: "http://localhost:5000" },
        },
      },
      ports: { frontend: { base: 3000 } },
    });
    setupExistingBench({ config, ports: { frontend: 3000 } });
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "frontend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:frontend",
      "npm",
      ["run", "dev"],
      expect.objectContaining({ VITE_API_URL: "http://localhost:5000" }),
      expect.stringContaining("client"),
    );
  });

  it("resolves template variables in process command", async () => {
    const config = makeConfig({
      components: {
        backend: {
          type: "process",
          command: "dotnet run --urls={{urls.backend}}",
        },
      },
      ports: { backend: { base: 5000 } },
    });
    setupExistingBench({ config, ports: { backend: 5000 } });
    setupProcessMocks();
    vi.mocked(configParser.resolveTemplate).mockImplementation((s: string) =>
      s.replace("{{urls.backend}}", "http://localhost:5000"),
    );

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.startProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend",
      "dotnet",
      ["run", "--urls=http://localhost:5000"],
      expect.any(Object),
      expect.any(String),
    );
  });

  it("runs migrations after docker service starts", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(processManager.runProcess).toHaveBeenCalledWith(
      "database:test-project:1:db:migration",
      "dotnet",
      ["ef", "database", "update"],
      expect.objectContaining({ HOST_PORT: "5432" }),
      "/home/.roubo/workspaces/test-project/bench-1",
      300_000,
    );
  });

  it("splits multi-word migration command into executable and args", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: {
            command: "dotnet run --project responda-service/Seeder",
            args: ["connection-string"],
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(processManager.runProcess).toHaveBeenCalledWith(
      "database:test-project:1:db:migration",
      "dotnet",
      ["run", "--project", "responda-service/Seeder", "connection-string"],
      expect.objectContaining({ HOST_PORT: "5432" }),
      "/home/.roubo/workspaces/test-project/bench-1",
      300_000,
    );
  });

  it("passes service env to docker compose and migration commands", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: { command: "dotnet ef", args: ["database", "update"] },
          env: { GITHUB_PAT: "my-pat", DB_NAME: "mydb" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        portOverrides: expect.objectContaining({
          GITHUB_PAT: "my-pat",
          DB_NAME: "mydb",
        }),
      }),
    );
    expect(processManager.runProcess).toHaveBeenCalledWith(
      "database:test-project:1:db:migration",
      "dotnet",
      ["ef", "database", "update"],
      expect.objectContaining({ GITHUB_PAT: "my-pat", DB_NAME: "mydb" }),
      "/home/.roubo/workspaces/test-project/bench-1",
      300_000,
    );
  });

  it("sets service status to error on failure", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: false,
      error: "compose failed",
      stdout: "",
      stderr: "compose failed",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
  });

  it("sets error status when waitForHealthy returns false", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(false);
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toContain("did not become healthy");
  });

  it("runs init service after health check passes", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeRunInit).toHaveBeenCalledWith(
      expect.objectContaining({
        composeFile: "docker-compose.yml",
        initService: "db-init",
        projectName: "roubo-test-project-bench-1",
        timeoutMs: 120_000,
      }),
    );
    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
  });

  it("does not call composeRunInit when no initService configured", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeRunInit).not.toHaveBeenCalled();
  });

  it("sets error status when init service fails", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);
    vi.mocked(dockerService.composeRunInit).mockResolvedValue({
      success: false,
      error: "Init service failed: seed error",
      stdout: "",
      stderr: "seed error",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toContain("Init service failed");
  });

  it("throws NOT_FOUND for unknown bench", async () => {
    await expect(benchManager.startComponent("test-project", 99, "backend")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("throws COMPONENT_NOT_FOUND for unknown component", async () => {
    setupExistingBench();

    await expect(
      benchManager.startComponent("test-project", 1, "nonexistent"),
    ).rejects.toMatchObject({
      code: "COMPONENT_NOT_FOUND",
    });
  });

  it("sets statusDetail phases during docker service startup", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    const phases: (string | undefined)[] = [];
    const getPhase = () => {
      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      return bench.components.db.statusDetail;
    };
    vi.mocked(dockerService.composeUp).mockImplementation(async () => {
      phases.push(getPhase());
      return { success: true, stdout: "", stderr: "" };
    });
    vi.mocked(dockerService.waitForHealthy).mockImplementation(async () => {
      phases.push(getPhase());
      return true;
    });
    vi.mocked(dockerService.composeRunInit).mockImplementation(async () => {
      phases.push(getPhase());
      return { success: true, stdout: "", stderr: "" };
    });
    vi.mocked(processManager.runProcess).mockImplementation(async () => {
      phases.push(getPhase());
      return { exitCode: 0, timedOut: false };
    });

    await benchManager.startComponent("test-project", 1, "db");

    expect(phases).toEqual([
      "Starting container",
      "Waiting for healthy",
      "Running init component",
      "Running migrations",
    ]);
  });

  it("surfaces compose and init output on a plugin-backed docker component's logs (AC1, #886)", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "Creating postgres ... done",
      stderr: "",
    });
    vi.mocked(dockerService.composeRunInit).mockResolvedValue({
      success: true,
      stdout: "db-init: schema bootstrap complete",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);

    await benchManager.startComponent("test-project", 1, "db");

    // The declarative database plugin never calls reportLog; the host forwards
    // the compose/init output it drove, so the logs route is no longer empty.
    const texts = benchManager.getComponentLogs("test-project", 1, "db").map((l) => l.text);
    expect(texts).toContain("Creating postgres ... done");
    expect(texts).toContain("db-init: schema bootstrap complete");
  });

  it("sets startedAt when entering starting state", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });

    let capturedStartedAt: string | undefined;
    vi.mocked(dockerService.composeUp).mockImplementation(async () => {
      const bench = benchManager.getBench("test-project", 1);
      if (!bench) throw new Error("expected bench");
      capturedStartedAt = bench.components.db.startedAt;
      return { success: true, stdout: "", stderr: "" };
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(true);
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    expect(capturedStartedAt).toBeDefined();
    expect(new Date(capturedStartedAt as string).getTime()).not.toBeNaN();
  });

  it("clears statusDetail and timestamps on successful start", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("running");
    expect(bench.components.db.statusDetail).toBeUndefined();
    expect(bench.components.db.statusDetailStartedAt).toBeUndefined();
    expect(bench.components.db.startedAt).toBeUndefined();
  });

  it("clears statusDetail and timestamps on error", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: false,
      error: "compose failed",
      stdout: "",
      stderr: "compose failed",
    });
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.statusDetail).toBeUndefined();
    expect(bench.components.db.statusDetailStartedAt).toBeUndefined();
    expect(bench.components.db.startedAt).toBeUndefined();
  });

  it("uses custom portEnvVar from docker config", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            portEnvVar: "DB_HOST_PORT",
          },
        },
      },
      ports: { db: { base: 1433 } },
    });
    setupExistingBench({ config, ports: { db: 1433 } });
    vi.mocked(configParser.buildTemplateContext).mockReturnValue({
      ports: { db: 1433 },
      workspace: "/home/.roubo/workspaces/test-project/bench-1",
      components: {},
      portHttps: {},
    });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        portOverrides: { DB_HOST_PORT: "1433" },
      }),
    );
  });

  it("defaults to HOST_PORT when portEnvVar not specified", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(configParser.buildTemplateContext).mockReturnValue({
      ports: { db: 5432 },
      workspace: "/home/.roubo/workspaces/test-project/bench-1",
      components: {},
      portHttps: {},
    });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    expect(dockerService.composeUp).toHaveBeenCalledWith(
      expect.objectContaining({
        portOverrides: { HOST_PORT: "5432" },
      }),
    );
  });

  it("builds phases for docker service with all lifecycle steps", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: {
            composeFile: "docker-compose.yml",
            service: "db",
            initService: "db-init",
          },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({
      code: 0,
      stdout: "",
      stderr: "",
    });

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.phases).toEqual([
      { label: "Starting container", status: "done" },
      { label: "Waiting for healthy", status: "done" },
      { label: "Running init component", status: "done" },
      { label: "Running migrations", status: "done" },
    ]);
  });

  it("builds phases for docker service without optional steps", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.db.phases).toEqual([
      { label: "Starting container", status: "done" },
      { label: "Waiting for healthy", status: "done" },
    ]);
  });

  it("marks current phase as error on failure", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
          migration: { command: "dotnet", args: ["ef", "database", "update"] },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    vi.mocked(dockerService.composeUp).mockResolvedValue({
      success: true,
      stdout: "",
      stderr: "",
    });
    vi.mocked(dockerService.waitForHealthy).mockResolvedValue(false);
    vi.mocked(dockerService.getComposeProjectName).mockReturnValue("roubo-test-project-bench-1");

    await benchManager.startComponent("test-project", 1, "db");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    // The LifecycleEngine drives phases now (#663); a docker failure surfaces as
    // an error status with the failing-phase message, the user-visible contract.
    expect(bench.components.db.status).toBe("error");
    expect(bench.components.db.error).toContain("healthy");
  });

  it("creates a single process phase for a non-docker component (#663)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    // The engine's process phase machine emits one "Starting process" phase,
    // marked done on success.
    expect(bench.components.backend.phases).toEqual([
      { label: "Starting process", status: "done" },
    ]);
  });

  it("creates a component-error notification when a process component fails to start", async () => {
    setupExistingBench();
    setupProcessMocks();

    vi.mocked(processManager.startProcess).mockImplementation(() => {
      throw new Error("process failed to start");
    });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, projectId: "test-project" }),
      "component-error",
    );
  });

  it("creates a component-error notification when a docker component fails to start", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();

    vi.mocked(dockerService.composeUp).mockRejectedValue(new Error("docker failed"));

    await benchManager.startComponent("test-project", 1, "db");

    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, projectId: "test-project" }),
      "component-error",
    );
  });

  it("does not create a component-error notification when component starts successfully", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  // Guard against CodeQL js/prototype-polluting-assignment (alert #66): the
  // component name is user-controlled and indexes plain bench objects.
  describe("prototype-polluting component names", () => {
    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>).status;
    });

    it.each(["__proto__", "constructor", "prototype"])(
      "rejects %s with INVALID_COMPONENT and does not pollute Object.prototype",
      async (componentName) => {
        setupExistingBench();

        await expect(
          benchManager.startComponent("test-project", 1, componentName),
        ).rejects.toMatchObject({ code: "INVALID_COMPONENT" });

        expect(({} as Record<string, unknown>).status).toBeUndefined();
      },
    );
  });
});

describe("runComponentsInOrder prototype-polluting component names", () => {
  // Guard against CodeQL js/prototype-polluting-assignment (alert #4): the
  // component loop indexes bench.components[name] and assigns componentStatus.*.
  // startComponent guards its single user-supplied name before wrapping it in an
  // array, but the loop re-asserts the guard so a polluting name reaching it via
  // any path (here: a config-sourced bench-level Start) can't mutate
  // Object.prototype.
  afterEach(() => {
    delete (Object.prototype as Record<string, unknown>).phases;
    delete (Object.prototype as Record<string, unknown>).status;
  });

  it.each(["__proto__", "constructor", "prototype"])(
    "aborts bench-level start for a '%s' component without polluting Object.prototype",
    async (name) => {
      // Build the config with a genuine own (polluting) key. An object literal
      // can't create an own '__proto__' key, so define it explicitly; the same
      // form works uniformly for constructor/prototype.
      const components: Record<string, unknown> = {};
      const ports: Record<string, unknown> = {};
      Object.defineProperty(components, name, {
        value: { type: "process", command: "echo hi" },
        enumerable: true,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(ports, name, {
        value: { base: 5000 },
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const config = makeConfig({
        components: components as RouboConfig["components"],
        ports: ports as RouboConfig["ports"],
      });
      setupExistingBench({ config });

      benchManager.startAllComponents("test-project", 1);

      await vi.waitFor(() => {
        const bench = benchManager.getBench("test-project", 1);
        expect(bench?.status).toBe("error");
      });

      expect(({} as Record<string, unknown>).phases).toBeUndefined();
      expect(({} as Record<string, unknown>).status).toBeUndefined();
    },
  );
});

describe("stopComponent", () => {
  it("stops docker service via composeStop", async () => {
    const config = makeConfig({
      components: {
        db: {
          type: "database",
          docker: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { db: { base: 5432 } },
    });
    setupExistingBench({ config, ports: { db: 5432 } });
    setupDockerServiceMocks();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "db");

    expect(dockerService.composeStop).toHaveBeenCalledWith(
      "roubo-test-project-bench-1",
      "docker-compose.yml",
      "/home/.roubo/workspaces/test-project/bench-1",
      "db",
    );
  });

  it("stops process via processManager", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:backend");
  });

  it("updates status to stopped", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    expect(bench.components.backend.status).toBe("stopped");
  });

  it("clears statusDetail and timestamps on stop", async () => {
    setupExistingBench();
    setupProcessMocks();

    const bench = benchManager.getBench("test-project", 1);
    if (!bench) throw new Error("expected bench");
    bench.components.backend.statusDetail = "Starting container";
    bench.components.backend.statusDetailStartedAt = new Date().toISOString();
    bench.components.backend.startedAt = new Date().toISOString();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(bench.components.backend.statusDetail).toBeUndefined();
    expect(bench.components.backend.statusDetailStartedAt).toBeUndefined();
    expect(bench.components.backend.startedAt).toBeUndefined();
  });

  it("broadcasts the stopping and stopped component-status-change events (#886, CP-TC-074)", async () => {
    setupExistingBench();
    setupProcessMocks();

    await benchManager.stopComponent("test-project", 1, "backend");

    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "stopping",
    );
    expect(sseService.broadcastComponentStatusChange).toHaveBeenCalledWith(
      "test-project",
      1,
      "backend",
      "stopped",
    );
  });

  it("throws COMPONENT_NOT_FOUND for unknown component", async () => {
    setupExistingBench();

    await expect(
      benchManager.stopComponent("test-project", 1, "nonexistent"),
    ).rejects.toMatchObject({
      code: "COMPONENT_NOT_FOUND",
    });
  });

  // Guard against CodeQL js/prototype-polluting-assignment (alert #66): the
  // component name is user-controlled and indexes plain bench objects.
  describe("prototype-polluting component names", () => {
    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>).status;
    });

    it.each(["__proto__", "constructor", "prototype"])(
      "rejects %s with INVALID_COMPONENT and does not pollute Object.prototype",
      async (componentName) => {
        setupExistingBench();

        await expect(
          benchManager.stopComponent("test-project", 1, componentName),
        ).rejects.toMatchObject({ code: "INVALID_COMPONENT" });

        expect(({} as Record<string, unknown>).status).toBeUndefined();
      },
    );
  });
});

describe("startComponent (per-component Start setup gating)", () => {
  it("first per-component Start runs setup then launches and persists setupComplete", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: false });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(processManager.runProcess).toHaveBeenCalledWith(
      "process:test-project:1:backend:setup",
      "npm",
      ["ci"],
      expect.any(Object),
      "/home/.roubo/workspaces/test-project/bench-1",
      0,
    );
    expect(stateService.updateBench).toHaveBeenCalledWith(
      expect.objectContaining({ componentSetupState: { backend: true } }),
    );
    expect(processManager.startProcess).toHaveBeenCalled();
    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.components.backend.setupComplete).toBe(true);
    expect(bench?.components.backend.status).toBe("running");
  });

  it("second per-component Start skips setup", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(processManager.startProcess).toHaveBeenCalled();
  });

  it("does not run bench-level setup even when configured", async () => {
    const config = makeConfig({
      benches: { max: 5, setup: "npm ci" },
      components: {
        backend: { type: "process", command: "npm start" },
      },
    });
    setupBenchWithSetupState(config, { backend: true });
    setupProcessMocks();
    vi.mocked(execModule.runCommand).mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await benchManager.startComponent("test-project", 1, "backend");

    expect(execModule.runCommand).not.toHaveBeenCalled();
    expect(processManager.startProcess).toHaveBeenCalled();
  });

  it("setup failure leaves setupComplete: false and bench in error", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start", setup: "npm ci" },
      },
    });
    setupBenchWithSetupState(config, { backend: false });
    setupProcessMocks();
    // Setup runs through the engine's process-manager now (#663); a non-zero
    // setup exit drives the component to error before the process starts.
    vi.mocked(processManager.runProcess).mockResolvedValue({ exitCode: 1, timedOut: false });

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.status).toBe("error");
    expect(bench?.components.backend.setupComplete).toBe(false);
    expect(processManager.startProcess).not.toHaveBeenCalled();
  });

  it("seeds a single-component provisioning step", async () => {
    const config = makeConfig({
      components: {
        backend: { type: "process", command: "npm start" },
        worker: { type: "process", command: "npm run worker" },
      },
      ports: { backend: { base: 5000 }, worker: { base: 5001 } },
    });
    setupBenchWithSetupState(
      config,
      { backend: true, worker: true },
      { backend: 5001, worker: 5002 },
    );
    setupProcessMocks();

    await benchManager.startComponent("test-project", 1, "backend");

    const bench = benchManager.getBench("test-project", 1);
    expect(bench?.provisioningSteps).toHaveLength(1);
    expect(bench?.provisioningSteps[0].id).toBe(`${COMPONENT_STEP_PREFIX}backend`);
    expect(bench?.provisioningSteps[0].status).toBe("done");
  });
});
