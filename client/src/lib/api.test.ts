import { assert, describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { DirtyReason } from "@roubo/shared";
import {
  ApiError,
  isDirtyBenchError,
  isMissingPluginError,
  isConsentError,
  fetchProjects,
  registerProject,
  unregisterProject,
  fetchProjectConfig,
  fetchAllBenches,
  fetchBenches,
  fetchBench,
  createBench,
  teardownBench,
  cleanupAndRetryBench,
  restartBenchWithConfig,
  startBench,
  stopBench,
  startComponent,
  stopComponent,
  fetchComponentLogs,
  browseDirectory,
  checkConfig,
  scanRepo,
  validateConfig,
  saveConfig,
  fetchRawConfig,
  fetchTools,
  executeTool,
  assignContainer,
  unassignContainer,
  fetchContainers,
  createTerminal,
  fetchTerminals,
  destroyTerminal,
  fetchIssuesPage,
  fetchIssueComments,
  fetchDerivedGithubSources,
  applyTransition,
  fetchLabels,
  assignIssue,
  unassignIssue,
  fetchGlobalJigs,
  fetchJigs,
  fetchJig,
  createProjectJig,
  updateProjectJig,
  deleteProjectJig,
  injectJig,
  fetchSettings,
  updateSettings,
  fetchEnvKeys,
  startGithubDeviceFlow,
  pollGithubDeviceFlow,
  fetchSourceOptions,
  fetchTestbenchPlan,
  fetchGates,
  fetchGate,
  reconcileTestbench,
  fetchPluginConsent,
  grantPluginConsent,
  fetchMarketplaceCatalog,
  fetchInstalledPlugins,
  registerMarketplaceSource,
} from "./api";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function jsonResponse(body: unknown, status = 200, statusText = "OK") {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: () => Promise.resolve(body),
  };
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe("request helper (tested through exported functions)", () => {
  it("sets Content-Type: application/json", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchProjects();
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects",
      expect.objectContaining({
        headers: { "Content-Type": "application/json" },
      }),
    );
  });

  it("returns parsed JSON on success", async () => {
    const projects = [{ id: "p1", repoPath: "/path" }];
    mockFetch.mockResolvedValue(jsonResponse(projects));
    const result = await fetchProjects();
    expect(result).toEqual(projects);
  });

  it("returns void on 204 (via requestVoid)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 204,
      statusText: "No Content",
      json: () => Promise.resolve(null),
    });
    const result = await unregisterProject("p1");
    expect(result).toBeUndefined();
  });

  it("throws with error message from body.error", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ error: "Project not found" }, 404, "Not Found"));
    await expect(fetchProjects()).rejects.toThrow("Project not found");
  });

  it("throws ApiError with status and code when body has code", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({ error: "Duplicate", code: "ALREADY_REGISTERED" }, 409, "Conflict"),
    );
    const err = await registerProject("/some/path").catch((thrown: unknown) => thrown);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).code).toBe("ALREADY_REGISTERED");
  });

  it("isDirtyBenchError identifies 409 bench-dirty errors", async () => {
    const reasons: DirtyReason[] = [
      { kind: "dirty-worktree", location: "workspace", detail: "1 modified" },
    ];
    mockFetch.mockResolvedValue(
      jsonResponse(
        { error: "Bench has uncommitted work", code: "bench-dirty", reasons },
        409,
        "Conflict",
      ),
    );
    const err = await teardownBench("p1", 2).catch((thrown: unknown) => thrown);
    expect(isDirtyBenchError(err)).toBe(true);
    assert(isDirtyBenchError(err));
    expect(err.status).toBe(409);
    expect(err.code).toBe("bench-dirty");
    expect(err.details.reasons).toEqual(reasons);
  });

  // #978 (CPHMTP-FR-008): the guard gates whether the missing-plugin dialog
  // opens at all, so it must match ONLY an actionable resolution.
  describe("isMissingPluginError", () => {
    function notBound(resolution?: unknown) {
      return new ApiError("not installed", 400, "COMPONENT_NOT_BOUND", {
        error: "not installed",
        code: "COMPONENT_NOT_BOUND",
        ...(resolution ? { resolution } : {}),
      });
    }

    it("identifies a single-source resolution", () => {
      const err = notBound({
        pluginId: "google-clasp",
        state: "single-source",
        source: { sourceId: "acme-1a2b", label: "ACME", registered: true },
      });
      expect(isMissingPluginError(err)).toBe(true);
      assert(isMissingPluginError(err));
      expect(err.details.resolution.pluginId).toBe("google-clasp");
    });

    it("identifies an ambiguous resolution", () => {
      expect(isMissingPluginError(notBound({ pluginId: "process", state: "ambiguous" }))).toBe(
        true,
      );
    });

    // CPHMTP-TC-082: an id no source serves must NOT open an install affordance,
    // so the guard rejects it even though the error itself is COMPONENT_NOT_BOUND.
    it("rejects an unresolvable resolution", () => {
      expect(isMissingPluginError(notBound({ pluginId: "nope", state: "unresolvable" }))).toBe(
        false,
      );
    });

    it("rejects a COMPONENT_NOT_BOUND error carrying no resolution", () => {
      expect(isMissingPluginError(notBound())).toBe(false);
    });

    it("rejects an unrelated error", () => {
      expect(isMissingPluginError(new ApiError("nope", 500, "OTHER"))).toBe(false);
      expect(isMissingPluginError(new Error("plain"))).toBe(false);
    });
  });

  // #991 (AC3): a bound-but-unconsented plugin carries `consent.pluginId` on
  // the COMPONENT_NOT_BOUND body so the bench page can open an actionable consent
  // prompt.
  describe("isConsentError", () => {
    function notConsented(consent?: unknown) {
      return new ApiError("has not been consented", 400, "COMPONENT_NOT_BOUND", {
        error: "has not been consented",
        code: "COMPONENT_NOT_BOUND",
        ...(consent ? { consent } : {}),
      });
    }

    it("identifies a consent-gate error and narrows to the plugin id", () => {
      const err = notConsented({ pluginId: "google-clasp" });
      expect(isConsentError(err)).toBe(true);
      assert(isConsentError(err));
      expect(err.details.consent.pluginId).toBe("google-clasp");
    });

    it("rejects a COMPONENT_NOT_BOUND error carrying no consent payload", () => {
      expect(isConsentError(notConsented())).toBe(false);
    });

    it("rejects a consent payload with no plugin id", () => {
      expect(isConsentError(notConsented({}))).toBe(false);
    });

    // The missing-plugin resolution and the consent payload are disjoint: an
    // install-affordance error must not be mistaken for a consent one.
    it("rejects a missing-plugin resolution error", () => {
      const err = new ApiError("not installed", 400, "COMPONENT_NOT_BOUND", {
        code: "COMPONENT_NOT_BOUND",
        resolution: { pluginId: "google-clasp", state: "single-source" },
      });
      expect(isConsentError(err)).toBe(false);
    });

    it("rejects an unrelated error", () => {
      expect(isConsentError(new ApiError("nope", 500, "OTHER"))).toBe(false);
      expect(isConsentError(new Error("plain"))).toBe(false);
    });
  });

  it("falls back to statusText when JSON parse fails", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: () => Promise.reject(new Error("bad json")),
    });
    await expect(fetchProjects()).rejects.toThrow("Internal Server Error");
  });
});

describe("fetchProjects", () => {
  it("sends GET to /api/projects", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchProjects();
    expect(mockFetch).toHaveBeenCalledWith("/api/projects", expect.objectContaining({}));
  });
});

describe("registerProject", () => {
  it("sends POST to /api/projects with repoPath", async () => {
    const project = { id: "p1", repoPath: "/path" };
    mockFetch.mockResolvedValue(jsonResponse(project));
    const result = await registerProject("/path");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ repoPath: "/path" }),
      }),
    );
    expect(result).toEqual(project);
  });
});

describe("unregisterProject", () => {
  it("sends DELETE to /api/projects/:projectId", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 204,
      statusText: "No Content",
      json: () => Promise.resolve(null),
    });
    await unregisterProject("my-project");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/my-project",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("createBench", () => {
  it("sends POST without branch when not provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await createBench("p1");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  });

  it("sends POST with branch when provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await createBench("p1", { branch: "feature/x" });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ branch: "feature/x" }),
      }),
    );
  });

  // #1383: creating from an issue starts an agent, so it carries the theme.
  it("sends the resolved app theme with an externalId", async () => {
    vi.stubGlobal("document", {
      documentElement: { classList: { contains: (c: string) => c === "dark" } },
    });
    try {
      mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
      await createBench("p1", { externalId: "owner/repo#42" });
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/projects/p1/benches",
        expect.objectContaining({
          body: JSON.stringify({ externalId: "owner/repo#42", appTheme: "dark" }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal("fetch", mockFetch);
    }
  });

  // DCB-WU-008: the kernel and the model and effort chosen at set-up.
  it("dcb_tc_110 dcb_tc_113 sends the kernel and the model of a Spec Bench launch", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await createBench("p1", {
      variant: "specbench",
      deliveryMode: "launch",
      kernel: "next",
      agentParams: { model: "model-b" },
    });
    const body = JSON.parse(String(mockFetch.mock.calls.at(-1)?.[1]?.body));
    expect(body.delivery).toEqual({
      mode: "launch",
      kernel: "next",
      agentParams: { model: "model-b" },
    });
  });

  it("dcb_tc_113 sends no agentParams when the operator made no choice", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await createBench("p1", {
      variant: "specbench",
      deliveryMode: "launch",
      kernel: "current",
      agentParams: {},
    });
    const body = JSON.parse(String(mockFetch.mock.calls.at(-1)?.[1]?.body));
    expect(body.delivery).toEqual({ mode: "launch", kernel: "current" });
  });

  it("dcb_tc_110 sends no kernel and no agentParams in attach mode", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await createBench("p1", {
      variant: "specbench",
      deliveryMode: "attach",
      kernel: "next",
      agentParams: { model: "model-b" },
    });
    const body = JSON.parse(String(mockFetch.mock.calls.at(-1)?.[1]?.body));
    expect(body.delivery).toEqual({ mode: "attach" });
  });
});

describe("teardownBench", () => {
  it("sends DELETE with removeWorkspace=true by default", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 204,
      statusText: "No Content",
      json: () => Promise.resolve(null),
    });
    await teardownBench("p1", 2);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/2?removeWorkspace=true",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("sends DELETE with removeWorkspace=false when specified", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 204,
      statusText: "No Content",
      json: () => Promise.resolve(null),
    });
    await teardownBench("p1", 2, false);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/2?removeWorkspace=false",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("sends DELETE with force=true when specified", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 202,
      statusText: "Accepted",
      json: () => Promise.resolve({}),
    });
    await teardownBench("p1", 2, true, true);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/2?removeWorkspace=true&force=true",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("browseDirectory", () => {
  it("sends request with path and showHidden params", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ path: "/home", entries: [] }));
    await browseDirectory("/home", true);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/filesystem/browse?path=%2Fhome&showHidden=true",
      expect.objectContaining({}),
    );
  });

  it("omits path param when not provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ path: "~", entries: [] }));
    await browseDirectory();
    expect(mockFetch).toHaveBeenCalledWith("/api/filesystem/browse?", expect.objectContaining({}));
  });

  it("omits showHidden param when false", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ path: "/tmp", entries: [] }));
    await browseDirectory("/tmp", false);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/filesystem/browse?path=%2Ftmp",
      expect.objectContaining({}),
    );
  });
});

describe("fetchAllBenches", () => {
  it("sends GET to /api/benches", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchAllBenches();
    expect(mockFetch).toHaveBeenCalledWith("/api/benches", expect.objectContaining({}));
  });
});

describe("fetchBenches", () => {
  it("sends GET to /api/projects/:projectId/benches", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchBenches("p1");
    expect(mockFetch).toHaveBeenCalledWith("/api/projects/p1/benches", expect.objectContaining({}));
  });
});

describe("fetchBench", () => {
  it("sends GET to /api/projects/:projectId/benches/:benchId", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await fetchBench("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1",
      expect.objectContaining({}),
    );
  });
});

describe("startBench", () => {
  it("sends POST to /api/projects/:projectId/benches/:benchId/start", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await startBench("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/start",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("stopBench", () => {
  it("sends POST to /api/projects/:projectId/benches/:benchId/stop", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await stopBench("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/stop",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("checkConfig", () => {
  it("sends POST to /api/projects/check-config", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ hasConfig: true }));
    await checkConfig("/repo");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/check-config",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ repoPath: "/repo" }),
      }),
    );
  });
});

describe("scanRepo", () => {
  it("sends POST to /api/projects/scan", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ detected: {} }));
    await scanRepo("/repo");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/scan",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ repoPath: "/repo" }),
      }),
    );
  });
});

describe("saveConfig", () => {
  it("sends POST to /api/projects/save-config", async () => {
    const config = { project: { name: "test" } } as never;
    mockFetch.mockResolvedValue(jsonResponse({ path: "/repo/roubo.yaml" }));
    await saveConfig("/repo", config);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/save-config",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ repoPath: "/repo", config }),
      }),
    );
  });
});

describe("fetchProjectConfig", () => {
  it("sends GET to /api/projects/:projectId/config", async () => {
    const configResult = {
      config: { project: { name: "test" } },
      configValid: true,
    };
    mockFetch.mockResolvedValue(jsonResponse(configResult));
    const result = await fetchProjectConfig("p1");
    expect(mockFetch).toHaveBeenCalledWith("/api/projects/p1/config", expect.objectContaining({}));
    expect(result).toEqual(configResult);
  });
});

describe("startComponent", () => {
  it("sends POST to /api/projects/:projectId/benches/:benchId/components/:name/start", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await startComponent("p1", 1, "backend");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/components/backend/start",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("stopComponent", () => {
  it("sends POST to /api/projects/:projectId/benches/:benchId/components/:name/stop", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await stopComponent("p1", 1, "backend");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/components/backend/stop",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("fetchComponentLogs", () => {
  it("sends GET with tail param", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ logs: ["line 1"] }));
    await fetchComponentLogs("p1", 1, "backend", 50);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/components/backend/logs?tail=50",
      expect.objectContaining({}),
    );
  });

  it("uses default tail of 200 when not specified", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ logs: [] }));
    await fetchComponentLogs("p1", 1, "backend");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/components/backend/logs?tail=200",
      expect.objectContaining({}),
    );
  });
});

describe("validateConfig", () => {
  it("includes currentProjectId in body when provided", async () => {
    const config = { project: { name: "test" } } as never;
    mockFetch.mockResolvedValue(jsonResponse({ valid: true, errors: [], portConflicts: [] }));
    await validateConfig(config, "existing-project");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/validate-config",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ config, currentProjectId: "existing-project" }),
      }),
    );
  });
});

describe("fetchContainers", () => {
  it("sends GET to /api/containers", async () => {
    const containers = [{ id: "c1", name: "postgres", image: "postgres:15", status: "running" }];
    mockFetch.mockResolvedValue(jsonResponse(containers));
    const result = await fetchContainers();
    expect(mockFetch).toHaveBeenCalledWith("/api/containers", expect.objectContaining({}));
    expect(result).toEqual(containers);
  });
});

describe("fetchRawConfig", () => {
  it("sends GET to /api/projects/:projectId/config/raw", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ yaml: "project:\n  name: test" }));
    await fetchRawConfig("p1");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/config/raw",
      expect.objectContaining({}),
    );
  });
});

describe("startGithubDeviceFlow", () => {
  it("POSTs to /api/plugins/github-com/oauth/device and returns the flow", async () => {
    const flow = {
      flowId: "abc",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresIn: 900,
      interval: 5,
    };
    mockFetch.mockResolvedValue(jsonResponse(flow));
    const result = await startGithubDeviceFlow();
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/plugins/github-com/oauth/device",
      expect.objectContaining({ method: "POST" }),
    );
    expect(result).toEqual(flow);
  });
});

describe("pollGithubDeviceFlow", () => {
  it("POSTs the flowId to /api/plugins/github-com/oauth/device/poll", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ status: "pending", interval: 5 }));
    const result = await pollGithubDeviceFlow("abc");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/plugins/github-com/oauth/device/poll",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ flowId: "abc" }) }),
    );
    expect(result).toEqual({ status: "pending", interval: 5 });
  });
});

describe("cleanupAndRetryBench", () => {
  it("sends POST to /api/projects/:id/benches/:id/cleanup-and-retry", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await cleanupAndRetryBench("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/cleanup-and-retry",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("restartBenchWithConfig", () => {
  it("sends POST to /api/projects/:id/benches/:id/restart-with-config", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await restartBenchWithConfig("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/restart-with-config",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("fetchTools", () => {
  it("sends GET to /api/projects/:id/benches/:id/tools", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchTools("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/tools",
      expect.objectContaining({}),
    );
  });
});

describe("executeTool", () => {
  it("sends POST with userName in body", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ success: true }));
    await executeTool("p1", 1, 0, "alice");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/tools/0/execute",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ userName: "alice" }),
      }),
    );
  });
});

describe("assignContainer", () => {
  it("sends POST to /api/projects/:id/benches/:id/assign-container", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await assignContainer("p1", 1, "container-1", "db");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/assign-container",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ containerId: "container-1", component: "db" }),
      }),
    );
  });
});

describe("unassignContainer", () => {
  it("sends DELETE to /api/projects/:id/benches/:id/assign-container/:component", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    await unassignContainer("p1", 1, "db");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/assign-container/db",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("createTerminal", () => {
  // This file runs without a DOM, so each case stands in the `<html>` class
  // list the theme is read from.
  function stubHtmlClass(dark: boolean) {
    vi.stubGlobal("document", {
      documentElement: { classList: { contains: (c: string) => dark && c === "dark" } },
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", mockFetch);
  });

  it("sends POST to /api/projects/:id/benches/:id/terminals", async () => {
    stubHtmlClass(true);
    mockFetch.mockResolvedValue(jsonResponse({ sessionId: "s1" }));
    await createTerminal("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/terminals",
      expect.objectContaining({ method: "POST" }),
    );
  });

  // #1383: the host hints the theme the app shows at spawn to the session.
  it.each([
    [true, "dark"],
    [false, "light"],
  ])("sends the resolved app theme (dark class %s) as appTheme %s", async (dark, theme) => {
    stubHtmlClass(dark);
    mockFetch.mockResolvedValue(jsonResponse({ sessionId: "s1" }));
    await createTerminal("p1", 1, undefined, undefined, { agentPluginId: "agent-a" });
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ agentPluginId: "agent-a", appTheme: theme });
  });
});

describe("fetchTerminals", () => {
  it("sends GET to /api/projects/:id/benches/:id/terminals", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchTerminals("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/terminals",
      expect.objectContaining({}),
    );
  });
});

describe("destroyTerminal", () => {
  it("sends DELETE to /api/projects/:id/benches/:id/terminals/:sessionId", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    await destroyTerminal("p1", 1, "sess-1");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/terminals/sess-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("fetchIssuesPage", () => {
  it("fetches without params when none provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }));
    await fetchIssuesPage("p1", {});
    expect(mockFetch).toHaveBeenCalledWith("/api/projects/p1/issues", expect.objectContaining({}));
  });

  it("includes cursor, pageSize, labels, and search params when provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }));
    await fetchIssuesPage("p1", {
      cursor: "abc",
      pageSize: 25,
      labels: "bug",
      search: "login",
    });
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain("cursor=abc");
    expect(url).toContain("pageSize=25");
    expect(url).toContain("labels=bug");
    expect(url).toContain("search=login");
  });

  it("omits the cursor param when null", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }));
    await fetchIssuesPage("p1", { cursor: null, pageSize: 50 });
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).not.toContain("cursor=");
    expect(url).toContain("pageSize=50");
  });
});

describe("applyTransition", () => {
  it("sends POST to /api/projects/:id/issues/:externalId/transitions with transitionName in body", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await applyTransition("p1", "ROUBO-42", "In Review");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/issues/ROUBO-42/transitions",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ transitionName: "In Review" }),
      }),
    );
  });

  it("URI-encodes the externalId", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await applyTransition("p1", "a/b", "Done");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/issues/a%2Fb/transitions",
      expect.anything(),
    );
  });
});

describe("fetchDerivedGithubSources", () => {
  const preview = { repos: [], projects: [], alertsRequested: [] };

  it("asks for the sources of the saved repository when it is given none", async () => {
    mockFetch.mockResolvedValue(jsonResponse(preview));
    await fetchDerivedGithubSources("p1");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/integration/derived-sources",
      expect.objectContaining({}),
    );
  });

  it("sends the repository that it is given, which may not be saved yet (#1878)", async () => {
    mockFetch.mockResolvedValue(jsonResponse(preview));
    await fetchDerivedGithubSources("p1", "acme/new");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/integration/derived-sources?repo=acme%2Fnew",
      expect.objectContaining({}),
    );
  });
});

describe("fetchIssueComments", () => {
  it("sends GET to /api/projects/:id/issues/:externalId/comments", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchIssueComments("p1", "5");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/issues/5/comments",
      expect.objectContaining({}),
    );
  });
});

describe("fetchLabels", () => {
  it("sends GET to /api/projects/:id/labels", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchLabels("p1");
    expect(mockFetch).toHaveBeenCalledWith("/api/projects/p1/labels", expect.objectContaining({}));
  });
});

describe("assignIssue", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", mockFetch);
  });

  it("sends POST with externalId and the resolved app theme in body", async () => {
    // No DOM here: stand in the `<html>` class list the theme is read from.
    vi.stubGlobal("document", {
      documentElement: { classList: { contains: () => false } },
    });
    mockFetch.mockResolvedValue(jsonResponse({}));
    await assignIssue("p1", 1, "owner/repo#42");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/assign-issue",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ externalId: "owner/repo#42", appTheme: "light" }),
      }),
    );
  });
});

describe("unassignIssue", () => {
  it("sends DELETE to /api/projects/:id/benches/:id/assign-issue", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await unassignIssue("p1", 1);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/1/assign-issue",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("fetchGlobalJigs", () => {
  it("sends GET to /api/jigs", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchGlobalJigs();
    expect(mockFetch).toHaveBeenCalledWith("/api/jigs", expect.objectContaining({}));
  });
});

describe("fetchJigs", () => {
  it("sends GET to /api/projects/:id/jigs", async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));
    await fetchJigs("p1");
    expect(mockFetch).toHaveBeenCalledWith("/api/projects/p1/jigs", expect.objectContaining({}));
  });
});

describe("fetchJig", () => {
  it("sends GET to /api/projects/:id/jigs/:jigId", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await fetchJig("p1", "bp-1");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/jigs/bp-1",
      expect.objectContaining({}),
    );
  });
});

describe("createProjectJig", () => {
  it("sends POST to /api/projects/:id/jigs with the body", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await createProjectJig("p1", {
      name: "n",
      description: "d",
      content: "c",
    });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/jigs",
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
    expect(body).toEqual({ name: "n", description: "d", content: "c" });
  });
});

describe("updateProjectJig", () => {
  it("sends PUT to /api/projects/:id/jigs/:jigId with the body", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await updateProjectJig("p1", "bp-1", { name: "renamed" });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/jigs/bp-1",
      expect.objectContaining({ method: "PUT" }),
    );
    const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
    expect(body).toEqual({ name: "renamed" });
  });
});

describe("deleteProjectJig", () => {
  it("sends DELETE to /api/projects/:id/jigs/:jigId", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 204,
      statusText: "No Content",
      json: () => Promise.resolve(null),
    });
    await deleteProjectJig("p1", "bp-1");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/jigs/bp-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("injectJig", () => {
  it("includes sessionId in body when provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ success: true }));
    await injectJig("p1", 1, "bp-1", "sess-1");
    const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
    expect(body.sessionId).toBe("sess-1");
  });

  it("omits sessionId from body when not provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ success: true }));
    await injectJig("p1", 1, "bp-1");
    const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
    expect(body.sessionId).toBeUndefined();
  });
});

describe("fetchSettings", () => {
  it("sends GET to /api/settings", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ maxBenches: 3 }));
    await fetchSettings();
    expect(mockFetch).toHaveBeenCalledWith("/api/settings", expect.objectContaining({}));
  });
});

describe("updateSettings", () => {
  it("sends PUT to /api/settings", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ maxBenches: 5 }));
    await updateSettings({ maxBenches: 5 } as never);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({ method: "PUT" }),
    );
  });
});

describe("fetchEnvKeys", () => {
  it("sends GET to /api/settings/env-keys", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ keys: [] }));
    await fetchEnvKeys();
    expect(mockFetch).toHaveBeenCalledWith("/api/settings/env-keys", expect.objectContaining({}));
  });
});

describe("fetchSourceOptions", () => {
  it("encodes category, scope (JSON), search, and cursor into the query string", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }));
    await fetchSourceOptions("p1", {
      category: "board",
      scope: { project: ["PLAT"] },
      search: "back",
      cursor: "c1",
    });
    const url = mockFetch.mock.calls[0][0] as string;
    const parsed = new URL(url, "http://localhost");
    expect(parsed.pathname).toBe("/api/projects/p1/integration/source-options");
    expect(parsed.searchParams.get("category")).toBe("board");
    expect(parsed.searchParams.get("scope")).toBe(JSON.stringify({ project: ["PLAT"] }));
    expect(parsed.searchParams.get("search")).toBe("back");
    expect(parsed.searchParams.get("cursor")).toBe("c1");
  });

  it("omits scope, search, and cursor when not provided", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ items: [], nextCursor: null }));
    await fetchSourceOptions("p1", { category: "project" });
    const url = mockFetch.mock.calls[0][0] as string;
    const parsed = new URL(url, "http://localhost");
    expect(parsed.searchParams.get("category")).toBe("project");
    expect(parsed.searchParams.has("scope")).toBe(false);
    expect(parsed.searchParams.has("search")).toBe(false);
    expect(parsed.searchParams.has("cursor")).toBe(false);
  });
});

describe("fetchTestbenchPlan", () => {
  it("sends GET to /api/projects/:id/benches/:id/testbench/plan and returns the staleness view", async () => {
    const response = {
      plan: { $schema: "x", schemaVersion: "1.0.0", specSlug: "demo", cases: [] },
      results: null,
      stale: true,
      planHash: "abc123",
      recovered: false,
    };
    mockFetch.mockResolvedValue(jsonResponse(response));
    const result = await fetchTestbenchPlan("p1", 3);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/3/testbench/plan",
      expect.objectContaining({}),
    );
    expect(result).toEqual(response);
  });

  it("appends a ?gateIds= filter when gate ids are supplied (#726)", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        plan: { $schema: "x", schemaVersion: "1.0.0", specSlug: "demo", cases: [] },
        results: null,
        stale: false,
        planHash: "h",
        recovered: false,
        filteredToGateIds: ["WU-099"],
      }),
    );
    await fetchTestbenchPlan("p1", 3, ["WU-099", "WU-100"]);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/3/testbench/plan?gateIds=WU-099%2CWU-100",
      expect.objectContaining({}),
    );
  });
});

describe("fetchGates / fetchGate (#726)", () => {
  it("GETs the project's gates and invalidSpecs (#874)", async () => {
    const body = {
      gates: [
        {
          gateId: "WU-099",
          status: "pending",
          unresolvedCaseIds: ["TC-1"],
          coveringUnitIds: ["WU-1"],
        },
      ],
      invalidSpecs: [{ slug: "broken", errors: ["work-units.json is not valid JSON"] }],
    };
    mockFetch.mockResolvedValue(jsonResponse(body));
    const result = await fetchGates("p1");
    expect(mockFetch).toHaveBeenCalledWith("/api/projects/p1/gates", expect.objectContaining({}));
    expect(result).toEqual(body);
  });

  // #952: scope the list to the bench's focused spec via ?slug=, url-encoded.
  it("appends the focused-spec slug as ?slug= when given (#952)", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ gates: [], invalidSpecs: [] }));
    await fetchGates("p1", "brigade-activity-report");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/gates?slug=brigade-activity-report",
      expect.objectContaining({}),
    );
  });

  it("GETs one gate by id, url-encoding the id", async () => {
    const gate = { gateId: "WU-099", status: "passed", unresolvedCaseIds: [], coveringUnitIds: [] };
    mockFetch.mockResolvedValue(jsonResponse(gate));
    const result = await fetchGate("p1", "WU-099");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/gates/WU-099",
      expect.objectContaining({}),
    );
    expect(result).toEqual(gate);
  });
});

describe("reconcileTestbench", () => {
  it("POSTs an empty body for a preview (no confirm)", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        classification: { added: [], unchanged: [], changed: [], removed: [] },
        applied: false,
      }),
    );
    await reconcileTestbench("p1", 3);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/3/testbench/reconcile",
      expect.objectContaining({ method: "POST", body: JSON.stringify({}) }),
    );
  });

  it("POSTs confirm:true to apply while keeping orphans", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        classification: { added: [], unchanged: [], changed: [], removed: ["TC-9"] },
        applied: true,
      }),
    );
    const result = await reconcileTestbench("p1", 3, { confirm: true });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/3/testbench/reconcile",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ confirm: true }) }),
    );
    expect(result.applied).toBe(true);
  });

  it("POSTs confirm + purgeOrphans to physically drop orphans", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        classification: { added: [], unchanged: [], changed: [], removed: ["TC-9"] },
        applied: true,
      }),
    );
    await reconcileTestbench("p1", 3, { confirm: true, purgeOrphans: true });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/projects/p1/benches/3/testbench/reconcile",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ confirm: true, purgeOrphans: true }),
      }),
    );
  });
});

describe("fetchInstalledPlugins", () => {
  function record(id: string, name: string, kind: string) {
    return { id, status: "enabled", manifest: { id, name, kind } };
  }

  // #1868: a list that is for one kind of plugin reads the kind from here.
  it("gives the kind of each plugin, and leaves out a plugin with no manifest", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        hostApiVersion: "1.0.0",
        plugins: [
          record("github-com", "GitHub.com", "integration"),
          record("process", "Process", "component"),
          record("claude-code", "Claude Code", "agent"),
          { id: "broken", status: "invalid", manifest: null },
        ],
      }),
    );

    await expect(fetchInstalledPlugins()).resolves.toEqual([
      { id: "github-com", name: "GitHub.com", status: "enabled", kind: "integration" },
      { id: "process", name: "Process", status: "enabled", kind: "component" },
      { id: "claude-code", name: "Claude Code", status: "enabled", kind: "agent" },
    ]);
  });
});

describe("fetchPluginConsent (#656)", () => {
  it("GETs the consent endpoint and returns the parsed status", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({ declared: { network: { hosts: [] } }, firstParty: true }),
    );
    const result = await fetchPluginConsent("db-plugin");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/plugins/db-plugin/consent",
      expect.objectContaining({}),
    );
    expect(result.firstParty).toBe(true);
  });
});

describe("grantPluginConsent (#656)", () => {
  it("POSTs the acknowledged categories", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        pluginId: "db-plugin",
        acknowledgedCategories: ["docker"],
        consentedAt: "2026-06-21T00:00:00.000Z",
      }),
    );
    const result = await grantPluginConsent("db-plugin", ["docker"]);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/plugins/db-plugin/consent",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ acknowledgedCategories: ["docker"] }),
      }),
    );
    expect(result.pluginId).toBe("db-plugin");
  });
});

// #962: the merged multi-source catalog. `sourceId` is the source filter
// chip's scoping param and rides alongside the existing q / kind params.
describe("fetchMarketplaceCatalog", () => {
  it("requests the bare catalog when no params are given", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ curated: true, listings: [] }));
    await fetchMarketplaceCatalog();
    expect(mockFetch).toHaveBeenCalledWith("/api/marketplace/plugins", expect.anything());
  });

  it("threads q, kind, and sourceId into the query string", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ curated: true, listings: [] }));
    await fetchMarketplaceCatalog({ q: "ghe", kind: "integration", sourceId: "acme-1a2b3c4d" });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/marketplace/plugins?q=ghe&kind=integration&sourceId=acme-1a2b3c4d",
      expect.anything(),
    );
  });

  it("omits sourceId entirely when the list is not scoped to one source", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ curated: true, listings: [] }));
    await fetchMarketplaceCatalog({ kind: "component" });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/marketplace/plugins?kind=component",
      expect.anything(),
    );
  });
});

// #975: the consent dialog's write. The endpoint is a pure write (no call
// to the candidate URL), so this POST is the whole of "registering" a source, and
// the row it returns is the consent record (CPHMTP-FR-002 / CPHMTP-NFR-003).
describe("registerMarketplaceSource", () => {
  const created = {
    id: "marketplace-acme-example-1a2b3c4d",
    url: "https://marketplace.acme.example/catalog.json",
    hasCredential: false,
    registeredAt: "2026-07-02T00:00:00.000Z",
  };

  it("posts the acknowledged URL and returns the registered row", async () => {
    mockFetch.mockResolvedValue(jsonResponse(created, 201, "Created"));
    const result = await registerMarketplaceSource({ url: created.url });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/marketplace/sources",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ url: created.url }),
      }),
    );
    expect(result).toEqual(created);
  });

  it("carries the credential and the allow-http opt-in when they are supplied", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ...created, hasCredential: true }, 201, "Created"));
    await registerMarketplaceSource({
      url: "http://marketplace.intranet/catalog.json",
      credential: "tok-abc",
      allowHttp: true,
    });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/marketplace/sources",
      expect.objectContaining({
        body: JSON.stringify({
          url: "http://marketplace.intranet/catalog.json",
          credential: "tok-abc",
          allowHttp: true,
        }),
      }),
    );
  });

  it("surfaces the invalid-url refusal as an ApiError with its code", async () => {
    // The shape an http URL registered without the opt-in comes back as
    // (CPHMTP-TC-104 S001): http is never permitted silently.
    mockFetch.mockResolvedValue(
      jsonResponse({ error: "Invalid source URL", code: "invalid-url" }, 400, "Bad Request"),
    );
    await expect(
      registerMarketplaceSource({ url: "http://marketplace.intranet/catalog.json" }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      code: "invalid-url",
      message: "Invalid source URL",
    });
  });

  it("surfaces an already-registered URL as a 409 ApiError", async () => {
    mockFetch.mockResolvedValue(jsonResponse(created, 409, "Conflict"));
    await expect(registerMarketplaceSource({ url: created.url })).rejects.toBeInstanceOf(ApiError);
  });
});
