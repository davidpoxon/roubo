import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import type { NormalizedIssue } from "@roubo/shared";
import { ServiceError } from "../services/service-error.js";

vi.mock("../services/plugin-manager.js", () => ({
  invoke: vi.fn(),
  getRecord: vi.fn(),
}));

vi.mock("../services/issue-snapshot-cache.js", () => ({
  getSnapshot: vi.fn(),
  recordSnapshot: vi.fn(),
}));

vi.mock("../services/cut-list-query-service.js", () => ({
  cutListQueryService: {
    queryFirstOrPage: vi.fn(),
    buildListParams: vi.fn(),
    resolvePersistedSort: vi.fn(),
  },
}));

vi.mock("../services/active-plugin.js", () => ({
  resolveActivePlugin: vi.fn(),
}));

vi.mock("../services/plugin-sort-fields.js", () => ({
  getPluginSortFields: vi.fn(),
}));

vi.mock("../services/plugin-activation.js", () => ({
  ensurePluginActivated: vi.fn().mockResolvedValue(undefined),
  forgetProjectActivation: vi.fn(),
  forgetPluginActivation: vi.fn(),
  resolveSources: vi.fn().mockReturnValue([{ kind: "repo", externalId: "foo/bar" }]),
  resolveExclusion: vi.fn().mockReturnValue({ excludedStatusCategories: [], excludedStatuses: [] }),
  resolveInstanceEndpoint: vi.fn().mockReturnValue(null),
}));

vi.mock("../services/integration-migrations.js", () => ({
  awaitPendingIntegrationSetup: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../services/issue-assignment.js", () => ({
  assignIssue: vi.fn(),
  unassignIssue: vi.fn(),
}));

// Keep fetchIssueForStart real so the route's actual prefetch-and-bound path is
// exercised (it calls the mocked pluginManager.invoke / resolveEnforceIssueDependencies);
// only assertGateOpen is stubbed to drive the gate outcomes.
vi.mock("../services/start-gate.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/start-gate.js")>();
  return {
    ...actual,
    assertGateOpen: vi.fn(),
  };
});

vi.mock("../services/project-registry.js", () => ({
  resolveEnforceIssueDependencies: vi.fn(),
}));

import router from "./issues.js";
import { assertGateOpen } from "../services/start-gate.js";
import * as projectRegistry from "../services/project-registry.js";
import * as pluginManager from "../services/plugin-manager.js";
import * as activePlugin from "../services/active-plugin.js";
import * as pluginActivation from "../services/plugin-activation.js";
import * as issueAssignment from "../services/issue-assignment.js";
import * as issueSnapshotCache from "../services/issue-snapshot-cache.js";
import * as integrationMigrations from "../services/integration-migrations.js";
import { cutListQueryService } from "../services/cut-list-query-service.js";
import { getPluginSortFields } from "../services/plugin-sort-fields.js";

const app = express();
app.use(express.json());
app.use("/", router);

function makeIssue(overrides: Partial<NormalizedIssue>): NormalizedIssue {
  return {
    integrationId: "github-com",
    externalId: "1",
    externalUrl: "https://github.com/org/repo/issues/1",
    title: "Test issue",
    body: null,
    currentState: "open",
    allowedTransitions: [],
    assignees: [],
    labels: [],
    issueType: null,
    blocks: [],
    blockedBy: [],
    updatedAt: "2024-01-01T00:00:00Z",
    raw: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue({
    pluginId: "github-com",
    integrationId: "github-com",
    pageSize: 50,
  });
  vi.mocked(pluginActivation.ensurePluginActivated).mockResolvedValue(undefined);
  vi.mocked(pluginActivation.resolveSources).mockReturnValue([
    { kind: "repo", externalId: "foo/bar" },
  ]);
  vi.mocked(pluginActivation.resolveExclusion).mockReturnValue({
    excludedStatusCategories: [],
    excludedStatuses: [],
  });
  vi.mocked(integrationMigrations.awaitPendingIntegrationSetup).mockResolvedValue(undefined);
  // Default: the cut-list service returns an empty first page. The route's
  // in-memory fallback path calls buildListParams to re-derive the cache key.
  vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
    items: [],
    nextCursor: null,
    cacheStatus: "miss",
  });
  vi.mocked(cutListQueryService.buildListParams).mockReturnValue({
    sources: [{ kind: "repo", externalId: "foo/bar" }],
    cursor: null,
    pageSize: 50,
    filters: undefined,
    excludedStatusCategories: [],
    excludedStatuses: [],
  });
  vi.mocked(cutListQueryService.resolvePersistedSort).mockResolvedValue({
    sortBy: undefined,
    sortDir: undefined,
  });
});

describe("GET /:projectId/issues", () => {
  it("returns 503 when no active integration plugin is configured", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("no-active-integration");
  });

  it("returns 502 plugin-activation-failed when ensurePluginActivated rejects", async () => {
    vi.mocked(pluginActivation.ensurePluginActivated).mockRejectedValueOnce(
      new Error("bad config"),
    );
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: "plugin-activation-failed",
      message: "bad config",
    });
    expect(cutListQueryService.queryFirstOrPage).not.toHaveBeenCalled();
  });

  // #1874: a plugin that has config of its own is activated before each call.
  // When the plugin does not run, the activation is what fails. The answer
  // must say that the plugin does not run, with its status, and not that the
  // activation failed, so that the cut list can give the right advice.
  it.each(["errored", "disabled"])(
    "answers plugin-not-enabled with the status when the activation finds that the plugin does not run (%s)",
    async (pluginStatus) => {
      vi.mocked(pluginActivation.ensurePluginActivated).mockRejectedValueOnce(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled", pluginStatus }),
      );

      const res = await request(app).get("/p1/issues");

      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        error: "not running",
        code: "plugin-not-enabled",
        params: { pluginStatus },
      });
      expect(cutListQueryService.queryFirstOrPage).not.toHaveBeenCalled();
    },
  );

  it("parses the query string and delegates to the cut-list service", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    await request(app).get("/p1/issues?cursor=c1&labels=bug,feature&search=login&pageSize=25");
    expect(cutListQueryService.queryFirstOrPage).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ pluginId: "github-com" }),
      {
        cursor: "c1",
        pageSize: 25,
        filters: { labels: ["bug", "feature"], search: "login" },
        sortBy: undefined,
        sortDir: undefined,
        refresh: false,
      },
      // No live sort, so the route resolves the persisted sort once and threads
      // it in (a single getSortFields RPC serves both this and the snapshot key).
      { sortBy: undefined, sortDir: undefined },
    );
  });

  it("defaults to the active plugin pageSize and a null cursor when unspecified", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    await request(app).get("/p1/issues");
    expect(cutListQueryService.queryFirstOrPage).toHaveBeenCalledWith(
      "p1",
      expect.anything(),
      {
        cursor: null,
        pageSize: 50,
        filters: {},
        sortBy: undefined,
        sortDir: undefined,
        refresh: false,
      },
      // No live sort: the route's resolved persisted sort is threaded through.
      { sortBy: undefined, sortDir: undefined },
    );
  });

  it("parses sortBy/sortDir and forwards them to the cut-list service (CLI-FR-009)", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    await request(app).get("/p1/issues?sortBy=created&sortDir=asc");
    expect(cutListQueryService.queryFirstOrPage).toHaveBeenCalledWith(
      "p1",
      expect.anything(),
      {
        cursor: null,
        pageSize: 50,
        filters: {},
        sortBy: "created",
        sortDir: "asc",
        refresh: false,
      },
      // A live sort wins, so the route passes no resolved persisted sort.
      undefined,
    );
  });

  it("ignores an unrecognised sortDir value, leaving the direction unset", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    await request(app).get("/p1/issues?sortBy=created&sortDir=sideways");
    expect(cutListQueryService.queryFirstOrPage).toHaveBeenCalledWith(
      "p1",
      expect.anything(),
      {
        cursor: null,
        pageSize: 50,
        filters: {},
        sortBy: "created",
        sortDir: undefined,
        refresh: false,
      },
      // A live sortBy is present (only the direction was unrecognised), so the
      // route passes no resolved persisted sort.
      undefined,
    );
  });

  it("parses refresh=true and folds it into the query input (#654)", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    await request(app).get("/p1/issues?refresh=true");
    expect(cutListQueryService.queryFirstOrPage).toHaveBeenCalledWith(
      "p1",
      expect.anything(),
      expect.objectContaining({ refresh: true }),
      { sortBy: undefined, sortDir: undefined },
    );
  });

  it("treats any non-'true' refresh value as false (#654)", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    await request(app).get("/p1/issues?refresh=1");
    expect(cutListQueryService.queryFirstOrPage).toHaveBeenCalledWith(
      "p1",
      expect.anything(),
      expect.objectContaining({ refresh: false }),
      { sortBy: undefined, sortDir: undefined },
    );
  });

  it("awaits any pending integration setup before delegating", async () => {
    let releaseSetup!: () => void;
    let delegatedDuringWait = false;
    vi.mocked(integrationMigrations.awaitPendingIntegrationSetup).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        releaseSetup = () => resolve();
      }),
    );
    vi.mocked(cutListQueryService.queryFirstOrPage).mockImplementation(async () => {
      delegatedDuringWait = true;
      return { items: [], nextCursor: null, cacheStatus: "miss" };
    });

    const pending = request(app).get("/p1/issues");
    await new Promise((r) => setImmediate(r));
    expect(delegatedDuringWait).toBe(false);

    releaseSetup();
    await pending;
    expect(delegatedDuringWait).toBe(true);
    expect(integrationMigrations.awaitPendingIntegrationSetup).toHaveBeenCalledWith("p1");
  });

  it("serialises the service result into the response body", async () => {
    const issues = [makeIssue({ externalId: "1" }), makeIssue({ externalId: "2" })];
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: issues,
      nextCursor: "next",
      cacheStatus: "miss",
    });
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.nextCursor).toBe("next");
    expect(res.body.stalled).toBeUndefined();
  });

  it("serialises cacheStatus and snapshotCapturedAt onto the body for a warm (revalidating) serve (CLI-FR-002)", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [makeIssue({ externalId: "warm" })],
      nextCursor: null,
      snapshotCapturedAt: "2026-06-01T12:00:00.000Z",
      cacheStatus: "revalidating",
    });
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(200);
    expect(res.body.cacheStatus).toBe("revalidating");
    expect(res.body.snapshotCapturedAt).toBe("2026-06-01T12:00:00.000Z");
  });

  it("serialises cacheStatus 'miss' without a snapshotCapturedAt on a cold load", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
      cacheStatus: "miss",
    });
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(200);
    expect(res.body.cacheStatus).toBe("miss");
    expect(res.body.snapshotCapturedAt).toBeUndefined();
  });

  it("omits cacheStatus and snapshotCapturedAt on a paginated (cursor > 0) response, even when the service returns them (CLI-FR-002, first-page-only contract)", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [makeIssue({ externalId: "2" })],
      nextCursor: null,
      snapshotCapturedAt: "2026-06-01T12:00:00.000Z",
      cacheStatus: "revalidating",
    });
    const res = await request(app).get("/p1/issues?cursor=page-2");
    expect(res.status).toBe(200);
    expect(res.body.cacheStatus).toBeUndefined();
    expect(res.body.snapshotCapturedAt).toBeUndefined();
  });

  it("serialises stalled, warnings, and excludedCount when present", async () => {
    const warning = {
      category: "code-scanning",
      sourceExternalId: "foo/bar",
      cause: "Code Scanning unavailable: GHAS not enabled on this repo.",
      detail: { status: 404 },
    };
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [makeIssue({ externalId: "1" })],
      nextCursor: null,
      stalled: true,
      warnings: [warning],
      excludedCount: 3,
      cacheStatus: "miss",
    });
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(200);
    expect(res.body.stalled).toBe(true);
    expect(res.body.warnings).toEqual([warning]);
    expect(res.body.excludedCount).toBe(3);
  });

  it("omits warnings and excludedCount when the service does not report them", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
      items: [],
      nextCursor: null,
      cacheStatus: "miss",
    });
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(200);
    expect(res.body.warnings).toBeUndefined();
    expect(res.body.excludedCount).toBeUndefined();
  });

  it("maps plugin-not-enabled to 503 when no in-memory fallback applies", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
      Object.assign(new Error("disabled"), { code: "plugin-not-enabled" }),
    );
    vi.mocked(pluginManager.getRecord).mockReturnValue({
      id: "github-com",
      status: "enabled",
    } as unknown as ReturnType<typeof pluginManager.getRecord>);
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("plugin-not-enabled");
    expect(res.body.error).toBe("disabled");
  });

  // #1874: the cut list has one text for a plugin that the user turned off and
  // another for a plugin that has an error, so it needs the status.
  it.each(["errored", "disabled"])(
    "sends the status of a plugin that is not running (%s)",
    async (pluginStatus) => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled", pluginStatus }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "enabled",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);

      const res = await request(app).get("/p1/issues");

      expect(res.status).toBe(503);
      expect(res.body.params).toEqual({ pluginStatus });
    },
  );

  it("sends no status with an error of a plugin that gives none", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
      Object.assign(new Error("boom"), { code: "rpc-error" }),
    );
    vi.mocked(pluginManager.getRecord).mockReturnValue({
      id: "github-com",
      status: "enabled",
    } as unknown as ReturnType<typeof pluginManager.getRecord>);

    const res = await request(app).get("/p1/issues");

    expect(res.body.params).toEqual({});
  });

  it("maps timeout to 504", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
      Object.assign(new Error("timed out"), { code: "timeout" }),
    );
    vi.mocked(pluginManager.getRecord).mockReturnValue({
      id: "github-com",
      status: "enabled",
    } as unknown as ReturnType<typeof pluginManager.getRecord>);
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(504);
  });

  it("maps unknown rpc errors to 502", async () => {
    vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(new Error("boom"));
    vi.mocked(pluginManager.getRecord).mockReturnValue({
      id: "github-com",
      status: "enabled",
    } as unknown as ReturnType<typeof pluginManager.getRecord>);
    const res = await request(app).get("/p1/issues");
    expect(res.status).toBe(502);
  });

  describe("IP-FR-014: last-good in-memory snapshot fallback (IP-TC-163, IP-TC-016)", () => {
    // The stale-serve path logs an NFR-009 console.warn line. Spy on it for the
    // whole block so the intentional log never leaks into test stdout (repo
    // testing rule); the dedicated NFR-009 test below asserts against this spy.
    let warnSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      warnSpy.mockRestore();
    });

    it("records the first page in-memory on success so a later errored fallback has something to serve", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
        items: [makeIssue({ externalId: "1" })],
        nextCursor: null,
        cacheStatus: "miss",
      });
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        manifest: { name: "GitHub.com", version: "1.0.0" },
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      await request(app).get("/p1/issues");
      expect(issueSnapshotCache.recordSnapshot).toHaveBeenCalledWith(
        "github-com",
        "p1",
        expect.objectContaining({ sources: [{ kind: "repo", externalId: "foo/bar" }] }),
        expect.objectContaining({
          items: expect.arrayContaining([expect.objectContaining({ externalId: "1" })]),
        }),
        "GitHub.com",
        true,
      );
    });

    it("does not record an in-memory snapshot for paginated requests (cursor != null)", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockResolvedValue({
        items: [makeIssue({ externalId: "2" })],
        nextCursor: null,
        cacheStatus: "miss",
      });
      await request(app).get("/p1/issues?cursor=page-2");
      expect(issueSnapshotCache.recordSnapshot).not.toHaveBeenCalled();
    });

    it("serves the cached snapshot with stale: true when the plugin is errored and the first page is cached", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled" }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "errored",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      const cachedItems = [makeIssue({ externalId: "cached-1", title: "from cache" })];
      vi.mocked(issueSnapshotCache.getSnapshot).mockReturnValue({
        response: { items: cachedItems, nextCursor: null },
        capturedAt: "2026-05-27T09:00:00.000Z",
        pluginName: "GitHub.com",
      });
      const res = await request(app).get("/p1/issues");
      expect(res.status).toBe(200);
      expect(res.body.stale).toBe(true);
      expect(res.body.snapshotCapturedAt).toBe("2026-05-27T09:00:00.000Z");
      expect(res.body.items[0].externalId).toBe("cached-1");
    });

    // NFR-009: the stale serve is logged with diagnostic context (plugin,
    // project, status, snapshot age) and no credential material. The route
    // intentionally calls console.warn here, so spy + assert rather than emit
    // into test stdout.
    it("logs the stale serve with diagnostic context and no credential material (NFR-009)", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled" }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "errored",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      vi.mocked(issueSnapshotCache.getSnapshot).mockReturnValue({
        response: { items: [], nextCursor: null },
        capturedAt: "2026-05-27T09:00:00.000Z",
        pluginName: "GitHub.com",
      });
      const res = await request(app).get("/p1/issues");
      expect(res.status).toBe(200);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("stale-serve"));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("plugin=github-com"));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("project=p1"));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("status=errored"));
      const lines = warnSpy.mock.calls.map((c) => String(c[0]));
      for (const line of lines) {
        expect(line).not.toMatch(/token|secret|credential|password/i);
      }
    });

    it("also serves the cached snapshot while the plugin is disabled", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled" }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "disabled",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      vi.mocked(issueSnapshotCache.getSnapshot).mockReturnValue({
        response: { items: [], nextCursor: null },
        capturedAt: "2026-05-27T09:00:00.000Z",
        pluginName: "GitHub.com",
      });
      const res = await request(app).get("/p1/issues");
      expect(res.status).toBe(200);
      expect(res.body.stale).toBe(true);
    });

    it("falls through to the existing 503 when the plugin is errored but no snapshot is cached", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled" }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "errored",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      vi.mocked(issueSnapshotCache.getSnapshot).mockReturnValue(undefined);
      const res = await request(app).get("/p1/issues");
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("plugin-not-enabled");
    });

    it("does not serve the cached snapshot on paginated requests (cursor > 0)", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("not running"), { code: "plugin-not-enabled" }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "errored",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      vi.mocked(issueSnapshotCache.getSnapshot).mockReturnValue({
        response: { items: [makeIssue({ externalId: "cached-1" })], nextCursor: null },
        capturedAt: "2026-05-27T09:00:00.000Z",
        pluginName: "GitHub.com",
      });
      const res = await request(app).get("/p1/issues?cursor=page-2");
      expect(res.status).toBe(503);
      expect(issueSnapshotCache.getSnapshot).not.toHaveBeenCalled();
    });

    it("does not serve the snapshot when the plugin is enabled (real error should surface)", async () => {
      vi.mocked(cutListQueryService.queryFirstOrPage).mockRejectedValue(
        Object.assign(new Error("rpc broke"), { code: "rpc-error" }),
      );
      vi.mocked(pluginManager.getRecord).mockReturnValue({
        id: "github-com",
        status: "enabled",
      } as unknown as ReturnType<typeof pluginManager.getRecord>);
      vi.mocked(issueSnapshotCache.getSnapshot).mockReturnValue({
        response: { items: [makeIssue({ externalId: "cached-1" })], nextCursor: null },
        capturedAt: "2026-05-27T09:00:00.000Z",
        pluginName: "GitHub.com",
      });
      const res = await request(app).get("/p1/issues");
      expect(res.status).toBe(502);
      expect(issueSnapshotCache.getSnapshot).not.toHaveBeenCalled();
    });
  });
});

describe("GET /:projectId/issues/sort-fields (CLI-FR-009/CLI-FR-011)", () => {
  it("returns the plugin's declared sort fields", async () => {
    const fields = [
      { id: "created", label: "Created", defaultDir: "desc" },
      { id: "updated", label: "Updated", defaultDir: "desc" },
    ];
    vi.mocked(getPluginSortFields).mockResolvedValue(fields);

    const res = await request(app).get("/p1/issues/sort-fields");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(fields);
    expect(getPluginSortFields).toHaveBeenCalledWith("github-com");
  });

  it("returns an empty array when the plugin declares no sort fields (no picker)", async () => {
    vi.mocked(getPluginSortFields).mockResolvedValue([]);

    const res = await request(app).get("/p1/issues/sort-fields");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("returns 503 when no active integration plugin is configured", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);

    const res = await request(app).get("/p1/issues/sort-fields");

    expect(res.status).toBe(503);
    expect(getPluginSortFields).not.toHaveBeenCalled();
  });

  it("is not captured by the :externalId issue route (literal segment wins)", async () => {
    vi.mocked(getPluginSortFields).mockResolvedValue([]);

    await request(app).get("/p1/issues/sort-fields");

    // The single-issue getIssue RPC must not fire for the literal sort-fields path.
    expect(pluginManager.invoke).not.toHaveBeenCalled();
  });
});

describe("GET /:projectId/issues/:externalId", () => {
  it("returns 503 when no active integration", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app).get("/p1/issues/42");
    expect(res.status).toBe(503);
  });

  it("invokes getIssue with the URL externalId and returns the NormalizedIssue", async () => {
    const issue = makeIssue({ externalId: "ROUBO-42", title: "Detail" });
    vi.mocked(pluginManager.invoke).mockResolvedValue(issue);
    const res = await request(app).get("/p1/issues/ROUBO-42");
    expect(res.status).toBe(200);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "getIssue", {
      externalId: "ROUBO-42",
    });
    expect(res.body).toEqual(issue);
  });
});

describe("POST /:projectId/issues/:externalId/transitions", () => {
  it("returns 503 when no active integration", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/transitions")
      .send({ transitionName: "Done" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("no-active-integration");
  });

  it("returns 400 when transitionName is missing", async () => {
    const res = await request(app).post("/p1/issues/ROUBO-42/transitions").send({});
    expect(res.status).toBe(400);
  });

  it("returns 400 when transitionName is not a string", async () => {
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/transitions")
      .send({ transitionName: 123 });
    expect(res.status).toBe(400);
  });

  it("returns 400 when transitionName is an empty string", async () => {
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/transitions")
      .send({ transitionName: "" });
    expect(res.status).toBe(400);
  });

  it("invokes applyTransition with externalId + transition and returns the refreshed issue (IP-TC-054)", async () => {
    const refreshed = makeIssue({
      externalId: "ROUBO-42",
      currentState: "In Review",
      allowedTransitions: ["Done"],
    });
    // Faithful to the plugin's declared contract (#1047): applyTransition
    // reads `params.transition`, so a host that puts the value on any other key
    // is rejected here instead of being waved through by a permissive mock.
    vi.mocked(pluginManager.invoke).mockImplementation(async (_pluginId, method, params) => {
      const { transition } = (params ?? {}) as { transition?: unknown };
      if (method === "applyTransition" && typeof transition !== "string") {
        throw new Error(
          `[github-com] Unknown transition "${String(transition)}". Expected "close" or "reopen".`,
        );
      }
      return refreshed as never;
    });
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/transitions")
      .send({ transitionName: "In Review" });
    expect(res.status).toBe(200);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "applyTransition", {
      externalId: "ROUBO-42",
      transition: "In Review",
    });
    expect(res.body).toEqual(refreshed);
  });

  it("forwards a structured plugin error verbatim with 502 (IP-TC-063)", async () => {
    vi.mocked(pluginManager.invoke).mockRejectedValue(
      Object.assign(new Error("Your token lacks permission to transition this workflow."), {
        code: "rpc-error",
      }),
    );
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/transitions")
      .send({ transitionName: "Done" });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: "Your token lacks permission to transition this workflow.",
      code: "rpc-error",
      params: {},
    });
  });

  it("maps timeout to 504", async () => {
    vi.mocked(pluginManager.invoke).mockRejectedValue(
      Object.assign(new Error("timed out"), { code: "timeout" }),
    );
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/transitions")
      .send({ transitionName: "Done" });
    expect(res.status).toBe(504);
  });
});

describe("POST /:projectId/issues/:externalId/assign", () => {
  it("returns 503 when no active integration", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("no-active-integration");
  });

  it("returns 400 when assigneeExternalId is missing", async () => {
    const res = await request(app).post("/p1/issues/ROUBO-42/assign").send({});
    expect(res.status).toBe(400);
  });

  it("returns 400 when assigneeExternalId is not a string", async () => {
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: 123 });
    expect(res.status).toBe(400);
  });

  it("returns 400 when assigneeExternalId is an empty string", async () => {
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "" });
    expect(res.status).toBe(400);
  });

  it("invokes plugin.assignIssue with externalId + assigneeExternalId and returns 204 (IP-TC-040)", async () => {
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });
    expect(res.status).toBe(204);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "assignIssue", {
      externalId: "ROUBO-42",
      assigneeExternalId: "jane.doe@acme.com",
    });
    expect(res.text).toBe("");
  });

  it("forwards a structured plugin error verbatim with 502", async () => {
    vi.mocked(pluginManager.invoke).mockRejectedValue(
      Object.assign(new Error("Your token lacks permission to assign issues."), {
        code: "rpc-error",
      }),
    );
    const res = await request(app)
      .post("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: "Your token lacks permission to assign issues.",
      code: "rpc-error",
      params: {},
    });
  });
});

describe("DELETE /:projectId/issues/:externalId/assign", () => {
  it("returns 503 when no active integration", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app)
      .delete("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });
    expect(res.status).toBe(503);
  });

  it("returns 400 when assigneeExternalId is missing", async () => {
    const res = await request(app).delete("/p1/issues/ROUBO-42/assign").send({});
    expect(res.status).toBe(400);
  });

  it("invokes plugin.unassignIssue with externalId + assigneeExternalId and returns 204", async () => {
    vi.mocked(pluginManager.invoke).mockResolvedValue(undefined);
    const res = await request(app)
      .delete("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });
    expect(res.status).toBe(204);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "unassignIssue", {
      externalId: "ROUBO-42",
      assigneeExternalId: "jane.doe@acme.com",
    });
  });

  it("forwards a structured plugin error verbatim with 502", async () => {
    vi.mocked(pluginManager.invoke).mockRejectedValue(
      Object.assign(new Error("Plugin refused unassign"), { code: "rpc-error" }),
    );
    const res = await request(app)
      .delete("/p1/issues/ROUBO-42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: "Plugin refused unassign",
      code: "rpc-error",
      params: {},
    });
  });
});

describe("GET /:projectId/issues/:externalId/comments", () => {
  it("invokes getComments and returns NormalizedComment[]", async () => {
    const comments = [
      {
        externalId: "c-1",
        author: { externalId: "u-1", displayName: "Alice" },
        body: "hi",
        createdAt: "2024-01-01T00:00:00Z",
        updatedAt: "2024-01-01T00:00:00Z",
      },
    ];
    vi.mocked(pluginManager.invoke).mockResolvedValue(comments);
    const res = await request(app).get("/p1/issues/1/comments");
    expect(res.status).toBe(200);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "getComments", {
      externalId: "1",
    });
    expect(res.body).toEqual(comments);
  });

  it("returns 503 when no active integration", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app).get("/p1/issues/1/comments");
    expect(res.status).toBe(503);
  });
});

describe("GET /:projectId/labels", () => {
  it("invokes listLabels and returns the string list", async () => {
    vi.mocked(pluginManager.invoke).mockResolvedValue(["bug", "feature"]);
    const res = await request(app).get("/p1/labels");
    expect(res.status).toBe(200);
    expect(res.body).toEqual(["bug", "feature"]);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "listLabels", {
      sources: [{ kind: "repo", externalId: "foo/bar" }],
    });
  });

  it("returns 503 when no active integration", async () => {
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
    const res = await request(app).get("/p1/labels");
    expect(res.status).toBe(503);
  });
});

describe("POST /:projectId/benches/:id/assign-issue", () => {
  it("resolves the issue + comments via the plugin and assigns it to a bench", async () => {
    const issue = makeIssue({ externalId: "ROUBO-42", title: "Detail" });
    vi.mocked(pluginManager.invoke).mockImplementation(((_id: string, method: string) =>
      method === "getComments"
        ? Promise.resolve([
            { author: { externalId: "alice", displayName: "Alice" }, body: "looks good" },
          ])
        : Promise.resolve(issue)) as never);
    vi.mocked(issueAssignment.assignIssue).mockResolvedValue({
      bench: { id: 1 },
      terminalSessionId: "term-1",
    } as never);

    const res = await request(app)
      .post("/p1/benches/1/assign-issue")
      .send({ externalId: "ROUBO-42", appTheme: "dark" });

    expect(res.status).toBe(200);
    expect(pluginManager.invoke).toHaveBeenCalledWith("github-com", "getIssue", {
      externalId: "ROUBO-42",
    });
    // The client's theme reaches the agent the assignment starts (#1383).
    expect(issueAssignment.assignIssue).toHaveBeenCalledWith(
      "p1",
      1,
      issue,
      [{ user: "Alice", body: "looks good" }],
      "dark",
    );
  });

  it("returns 400 when externalId is missing", async () => {
    const res = await request(app).post("/p1/benches/1/assign-issue").send({});
    expect(res.status).toBe(400);
    expect(issueAssignment.assignIssue).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-numeric bench id", async () => {
    const res = await request(app)
      .post("/p1/benches/abc/assign-issue")
      .send({ externalId: "ROUBO-1" });
    expect(res.status).toBe(400);
  });

  it("forwards ServiceError status from the assignment service", async () => {
    vi.mocked(pluginManager.invoke).mockImplementation(((_id: string, method: string) =>
      method === "getComments" ? Promise.resolve([]) : Promise.resolve(makeIssue({}))) as never);
    vi.mocked(issueAssignment.assignIssue).mockRejectedValue(
      new ServiceError(404, "Bench not found"),
    );
    const res = await request(app)
      .post("/p1/benches/1/assign-issue")
      .send({ externalId: "ROUBO-1" });
    expect(res.status).toBe(404);
  });

  // Hard start-gate (#722): the same enforcement as create-and-assign applies on
  // the direct assign path (AC6). The gate runs after getIssue, reusing the
  // fetched issue, and before issueAssignment.assignIssue.
  describe("hard start-gate (#722)", () => {
    beforeEach(() => {
      vi.mocked(pluginManager.invoke).mockImplementation(((_id: string, method: string) =>
        method === "getComments"
          ? Promise.resolve([])
          : Promise.resolve(makeIssue({ externalId: "ROUBO-42" }))) as never);
    });

    it("ON + blocked: returns 409 GATE_BLOCKED and never assigns", async () => {
      vi.mocked(assertGateOpen).mockRejectedValue(
        new ServiceError(
          409,
          "Issue ROUBO-42 is blocked by an unresolved upstream gate: ROUBO-10",
          {
            code: "GATE_BLOCKED",
            blockedBy: ["ROUBO-10"],
          },
        ),
      );

      const res = await request(app)
        .post("/p1/benches/1/assign-issue")
        .send({ externalId: "ROUBO-42" });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("GATE_BLOCKED");
      expect(res.body.error).toContain("ROUBO-10");
      expect(assertGateOpen).toHaveBeenCalledWith(
        "p1",
        "ROUBO-42",
        "github-com",
        expect.objectContaining({
          prefetchedIssue: expect.objectContaining({ externalId: "ROUBO-42" }),
        }),
      );
      expect(issueAssignment.assignIssue).not.toHaveBeenCalled();
    });

    it("ON + passed: gate resolves and the assignment proceeds (200)", async () => {
      vi.mocked(assertGateOpen).mockResolvedValue(undefined);
      vi.mocked(issueAssignment.assignIssue).mockResolvedValue({
        bench: { id: 1 },
        terminalSessionId: "term-1",
      } as never);

      const res = await request(app)
        .post("/p1/benches/1/assign-issue")
        .send({ externalId: "ROUBO-42" });

      expect(res.status).toBe(200);
      expect(assertGateOpen).toHaveBeenCalledOnce();
      expect(issueAssignment.assignIssue).toHaveBeenCalled();
    });

    it("OFF: gate is a no-op (resolves) and the assignment proceeds (200)", async () => {
      vi.mocked(assertGateOpen).mockResolvedValue(undefined);
      vi.mocked(issueAssignment.assignIssue).mockResolvedValue({
        bench: { id: 1 },
        terminalSessionId: "term-1",
      } as never);

      const res = await request(app)
        .post("/p1/benches/1/assign-issue")
        .send({ externalId: "ROUBO-42" });

      expect(res.status).toBe(200);
      expect(issueAssignment.assignIssue).toHaveBeenCalled();
    });

    it("ON + indeterminate: fails closed with 409 GATE_INDETERMINATE and never assigns", async () => {
      vi.mocked(assertGateOpen).mockRejectedValue(
        new ServiceError(
          409,
          "Cannot determine the gate state for issue ROUBO-42 (blocking-read failed); refusing to start (fail-closed)",
          {
            code: "GATE_INDETERMINATE",
          },
        ),
      );

      const res = await request(app)
        .post("/p1/benches/1/assign-issue")
        .send({ externalId: "ROUBO-42" });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("GATE_INDETERMINATE");
      expect(issueAssignment.assignIssue).not.toHaveBeenCalled();
    });

    it("ON + prefetch fails: the bounded read fails closed with 409 GATE_INDETERMINATE before the gate runs (#917)", async () => {
      // Enforcement ON: fetchIssueForStart bounds the getIssue prefetch and, on a
      // hung or failing read, throws GATE_INDETERMINATE. That must surface as a
      // clean 409, not be remapped as a 502/504 plugin RPC error, and the gate
      // proper is never reached.
      vi.mocked(projectRegistry.resolveEnforceIssueDependencies).mockReturnValue(true);
      vi.mocked(pluginManager.invoke).mockRejectedValue(new Error("plugin hung"));

      const res = await request(app)
        .post("/p1/benches/1/assign-issue")
        .send({ externalId: "ROUBO-42" });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("GATE_INDETERMINATE");
      expect(assertGateOpen).not.toHaveBeenCalled();
      expect(issueAssignment.assignIssue).not.toHaveBeenCalled();
    });
  });
});

describe("DELETE /:projectId/benches/:id/assign-issue", () => {
  it("unassigns the issue", async () => {
    vi.mocked(issueAssignment.unassignIssue).mockResolvedValue({ id: 1 } as never);
    const res = await request(app).delete("/p1/benches/1/assign-issue");
    expect(res.status).toBe(200);
  });

  it("returns 400 for a non-numeric bench id", async () => {
    const res = await request(app).delete("/p1/benches/abc/assign-issue");
    expect(res.status).toBe(400);
  });
});
