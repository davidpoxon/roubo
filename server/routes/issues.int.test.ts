// The issue routes over real projects, a tracker plugin that runs as a process,
// and the real caches. An issue goes to a bench in a real git workspace, and only
// the terminal of the agent is a stand-in.
import { lastSpawn } from "../test/fake-pty.js";
import { useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RouboConfig } from "@roubo/shared";
import { git } from "../../shared/test/git.js";
import { makeIssue } from "../../shared/test/issues.js";
import router from "./issues.js";
import { initializeIntegrationMigrations } from "../services/integration-migrations.js";
import * as issueSnapshotCache from "../services/issue-snapshot-cache.js";
import { createAppJig } from "../services/jig-manager.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { JIG, useNoJigs } from "../test/jigs.js";
import { useScriptedAgent } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import { initRepository, useRepository } from "../test/repository.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

const app = appWith("/", router);
const live = useLiveProjects();
const tracker = useLiveTracker("github-com", { name: "GitHub.com" });
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useNoJigs();
useLiveTerminal();

const repo = { kind: "repo", externalId: "org/a" };
const integration = { plugin: "github-com", sources: { Repository: ["org/a"] } };
let routine: string[];

beforeEach(() => {
  fs.rmSync(path.join(state.getRouboDir(), "issue-snapshots"), { recursive: true, force: true });
  issueSnapshotCache.clearAll();
  // Each read of the cut list says in the log which cache answered it.
  routine = allowConsole("info", "[cut-list-cache] cache ");
});

/** A project whose issues come from the tracker, with this in its `roubo.yaml` too. */
function addProject(config: Partial<RouboConfig> = {}): void {
  live.addProject("p1", { integration, ...config });
}

/** Let the tracker list these issues, all on its first page. */
function list(ids: string[], rest: object = {}): void {
  const items = ids.map((externalId) => makeIssue({ externalId }));
  tracker.answer("listIssues", { items, nextCursor: null, ...rest });
}

const read = (rest: string) => request(app).get(`/p1/${rest}`);
const idsOf = (body: { items: { externalId: string }[] }) => body.items.map((i) => i.externalId);
const failed = (message: string) => ({
  error: expect.stringContaining(message),
  code: "rpc-error",
  params: {},
});

describe("a project with no plugin", () => {
  it.each([
    ["get", "issues"],
    ["get", "issues/sort-fields"],
    ["get", "issues/42"],
    ["get", "issues/42/comments"],
    ["get", "labels"],
    ["post", "issues/42/transitions", { transitionName: "close" }],
    ["post", "issues/42/assign", { assigneeExternalId: "jane" }],
    ["delete", "issues/42/assign", { assigneeExternalId: "jane" }],
    ["post", "benches/1/assign-issue", { externalId: "42" }],
  ] as const)("answers 503 to %s %s", async (method, route, body?: object) => {
    live.addProject("p1");

    const res = await request(app)[method](`/p1/${route}`).send(body);

    expect(res.status).toBe(503);
    expect(res.body.error).toBe("no-active-integration");
  });
});

describe("the requests that the plugin answers", () => {
  // IP-TC-063: the user reads the reason of the plugin.
  it.each([
    ["get", "issues", undefined, "listIssues"],
    ["get", "issues/sort-fields", undefined, "getSortFields"],
    ["get", "issues/42", undefined, "getIssue"],
    ["get", "issues/42/comments", undefined, "getComments"],
    ["get", "labels", undefined, "listLabels"],
    ["post", "issues/42/transitions", { transitionName: "close" }, "applyTransition"],
    ["post", "issues/42/assign", { assigneeExternalId: "jane" }, "assignIssue"],
    ["delete", "issues/42/assign", { assigneeExternalId: "jane" }, "unassignIssue"],
  ] as const)("answers 502 with the reason when %s %s fails", async (method, route, body, rpc) => {
    addProject();
    tracker.refuse(rpc, "your token lacks permission");

    const res = await request(app)[method](`/p1/${route}`).send(body);

    expect(res.status).toBe(502);
    expect(res.body).toEqual(failed("your token lacks permission"));
  });
});

describe("GET /:projectId/issues", () => {
  it("answers with the issues of the sources, and says what it asked for", async () => {
    addProject();
    list(["1", "2"]);

    const res = await read("issues");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [makeIssue({ externalId: "1" }), makeIssue({ externalId: "2" })],
      nextCursor: null,
      cacheStatus: "miss",
    });
    expect(tracker.callsOf("listIssues")).toEqual([
      {
        sources: [repo],
        cursor: null,
        pageSize: 50,
        excludedStatusCategories: [],
        excludedStatuses: [],
      },
    ]);
  });

  it.each([
    [
      "labels=bug,%20feature,&search=login",
      { filters: { labels: ["bug", "feature"], search: "login" } },
    ],
    ["pageSize=25", { pageSize: 25 }],
    ["pageSize=none", { pageSize: 50 }],
    // CLI-FR-009, CLI-FR-010: the direction is up unless the request says down.
    ["sortBy=created&sortDir=desc", { sortBy: "created", sortDir: "desc" }],
    ["sortBy=created&sortDir=sideways", { sortBy: "created", sortDir: "asc" }],
  ])("asks the plugin with the query %s", async (query, params) => {
    addProject();
    list([]);

    await read(`issues?${query}`).expect(200);

    expect(tracker.callsOf("listIssues")).toEqual([expect.objectContaining(params)]);
  });

  // CLI-FR-017: with no sort in the request, the one of the project holds.
  it("sorts as the project says when the request does not", async () => {
    addProject({ integration: { ...integration, sortBy: "updated", sortDir: "desc" } });
    tracker.answer("getSortFields", [{ id: "updated", label: "Updated", defaultDir: "desc" }]);
    list([]);

    await read("issues").expect(200);

    expect(tracker.callsOf("listIssues")).toEqual([
      expect.objectContaining({ sortBy: "updated", sortDir: "desc" }),
    ]);
    expect(tracker.callsOf("getSortFields")).toHaveLength(1);
  });

  // CLI-FR-002: only the first page has a cache, so only it names the cache.
  it("cuts the list into pages, and names the cache on the first one only", async () => {
    addProject();
    list(["1", "2", "3"]);

    const first = await read("issues?pageSize=2");
    const second = await read(`issues?pageSize=2&cursor=${first.body.nextCursor}`);

    expect(idsOf(first.body)).toEqual(["1", "2"]);
    expect(first.body.cacheStatus).toBe("miss");
    expect(second.body).toEqual({ items: [makeIssue({ externalId: "3" })], nextCursor: null });
  });

  it("answers from the saved page, and reads again for refresh=true only (#654)", async () => {
    addProject();
    list(["old"]);
    await read("issues").expect(200);
    list(["new"]);

    const saved = await read("issues?refresh=1");
    const fresh = await read("issues?refresh=true");

    expect(idsOf(saved.body)).toEqual(["old"]);
    expect(saved.body).toMatchObject({
      cacheStatus: "revalidating",
      snapshotCapturedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect(idsOf(fresh.body)).toEqual(["new"]);
    expect(fresh.body.cacheStatus).toBe("miss");
    expect(fresh.body).not.toHaveProperty("snapshotCapturedAt");
  });

  it("passes on that the plugin stalled, what it could not read, and what it left out", async () => {
    addProject();
    const warning = {
      category: "code-scanning",
      sourceExternalId: "org/a",
      cause: "Code Scanning unavailable: GHAS not enabled on this repo.",
      detail: { status: 404 },
    };
    // The second page gives the cursor that it got, so the walk ends there.
    list(["1"], { nextCursor: "again", warnings: [warning], excludedCount: 3 });

    const res = await read("issues");

    expect(res.body).toMatchObject({ stalled: true, warnings: [warning], excludedCount: 6 });
    expect(idsOf(res.body)).toEqual(["1"]);
  });

  // The backfill of the sources of a project runs in the background at start.
  it("waits for the sources that the server is still working out", async () => {
    live.addProject("p1", { integration: { plugin: "github-com" } });
    tracker.answer("listSourceCandidates", {
      shape: "categorized-multi-list",
      categories: [
        { id: "Repository", label: "Repositories", items: [{ externalId: "org/test-project" }] },
      ],
    });
    list([]);

    initializeIntegrationMigrations();
    await read("issues").expect(200);

    expect(tracker.callsOf("listIssues")).toEqual([
      expect.objectContaining({
        sources: [expect.objectContaining({ externalId: "org/test-project" })],
      }),
    ]);
  });

  describe("a plugin that has config of its own", () => {
    beforeEach(() => {
      addProject({ integration: { ...integration, instance: "https://ghe.example" } });
      list(["1"]);
    });

    it("gets the config before the first request", async () => {
      tracker.answer("setActiveConfig", { ok: true });

      await read("issues").expect(200);

      expect(tracker.calls().map((call) => call.method)).toEqual(["setActiveConfig", "listIssues"]);
      expect(tracker.callsOf("setActiveConfig")).toEqual([
        { config: { instance: "https://ghe.example" } },
      ]);
    });

    it("gets no request when it refuses the config", async () => {
      live.saveConfig("p1", {
        integration: { ...integration, instance: "https://refused.example" },
      });
      tracker.answer("setActiveConfig", { ok: false, errors: [{ message: "bad config" }] });

      const res = await read("issues");

      expect(res.status).toBe(502);
      expect(res.body).toEqual({
        error: "plugin-activation-failed",
        message: "[github-com] setActiveConfig rejected: bad config",
      });
      expect(tracker.callsOf("listIssues")).toEqual([]);
    });
  });

  // IP-FR-014 (IP-TC-163, IP-TC-016): the cut list keeps its last good page
  // while the plugin does not run. #1874: each other answer has the status, so
  // that the client can say what to do.
  describe.each(["disabled", "errored"] as const)("with a plugin that is %s", (pluginStatus) => {
    afterEach(() => tracker.start());

    it("answers with the last good first page, and with the status for all else", async () => {
      addProject();
      list(["1", "2"]);
      const { body: good } = await read("issues?pageSize=1").expect(200);
      const discarded = allowConsole("info", "[cut-list-cache] discard plugin-evicted");
      await tracker.stop(pluginStatus);
      routine.length = 0;
      const served = expectConsole("warn", "[cut-list-cache] stale-serve");

      const first = await read("issues?pageSize=1");
      const second = await read(`issues?pageSize=1&cursor=${good.nextCursor}&refresh=true`);
      const filtered = await read("issues?search=other");

      expect(first.status).toBe(200);
      expect(first.body).toEqual({
        ...good,
        stale: true,
        snapshotCapturedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      });
      // The stop drops the saved page of a disabled plugin, and the reads drop nothing.
      expect(discarded).toHaveLength(pluginStatus === "disabled" ? 1 : 0);
      // NFR-009: the log names the plugin, the project, the status and the age,
      // and nothing of an issue.
      expect(routine).toEqual([]);
      expect(served).toEqual([
        `[cut-list-cache] stale-serve plugin=github-com project=p1 status=${pluginStatus} capturedAt=${first.body.snapshotCapturedAt}`,
      ]);
      const notRunning = {
        error: `Plugin "github-com" is not running (status=${pluginStatus})`,
        code: "plugin-not-enabled",
        params: { pluginStatus },
      };
      expect([second.status, second.body]).toEqual([503, notRunning]);
      expect([filtered.status, filtered.body]).toEqual([503, notRunning]);
      // The config of a plugin goes to it before the request, and fails first.
      live.saveConfig("p1", { integration: { ...integration, instance: "https://a.example" } });
      const configured = await read("issues?search=other");
      expect([configured.status, configured.body]).toEqual([503, notRunning]);
    });

    // The plugin is the one that knows if it has the saved sort (#1884).
    it("answers the same in a project with a saved sort", async () => {
      addProject({ integration: { ...integration, sortBy: "updated", sortDir: "desc" } });
      tracker.answer("getSortFields", [{ id: "updated", label: "Updated", defaultDir: "desc" }]);
      list(["1", "2"]);
      const { body: good } = await read("issues").expect(200);
      allowConsole("info", "[cut-list-cache] discard plugin-evicted");
      expectConsole("warn", "[cut-list-cache] stale-serve");
      await tracker.stop(pluginStatus);

      const first = await read("issues").expect(200);
      const filtered = await read("issues?search=other").expect(503);

      expect(first.body).toMatchObject({ items: good.items, stale: true });
      expect(filtered.body).toMatchObject({ code: "plugin-not-enabled", params: { pluginStatus } });
    });
  });

  it.each([{}, { instance: "https://a.example" }, { sortBy: "updated" }])(
    "answers that the plugin is not installed, with a config of %o (#1884)",
    async (config) => {
      addProject();
      live.saveConfig("p1", { integration: { ...integration, plugin: "ghost", ...config } });

      const { body } = await read("issues").expect(503);

      expect(body).toEqual({ error: "Unknown plugin: ghost", code: "unknown-plugin", params: {} });
    },
  );

  it("answers with the error of a plugin that runs, although it has a good page", async () => {
    addProject();
    list(["1"]);
    await read("issues").expect(200);
    tracker.refuse("listIssues", "rate limited");

    const res = await read("issues?refresh=true");

    expect(res.status).toBe(502);
    expect(res.body).toEqual(failed("rate limited"));
  });
});

describe("GET /:projectId/issues/sort-fields (CLI-FR-009, CLI-FR-011)", () => {
  it("answers with the fields of the plugin", async () => {
    addProject();
    const fields = [
      { id: "created", label: "Created", defaultDir: "desc" },
      { id: "updated", label: "Updated", defaultDir: "desc" },
    ];
    tracker.answer("getSortFields", fields);

    const res = await read("issues/sort-fields");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(fields);
  });

  it("answers with no field for a plugin that has none", async () => {
    const lines = expectConsole("info", "[cut-list-sort]");
    addProject();

    const res = await read("issues/sort-fields");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
    expect(lines).toEqual(["[cut-list-sort] degrade getSortFields-unsupported plugin=github-com"]);
  });
});

describe("one issue", () => {
  beforeEach(() => {
    addProject();
    tracker.addWithComment(
      { externalId: "42", title: "Detail", allowedTransitions: ["close"] },
      "looks good",
    );
  });

  it("is read with its comments", async () => {
    const issue = await read("issues/42").expect(200);
    const comments = await read("issues/42/comments").expect(200);

    expect(issue.body).toEqual(tracker.issue("42"));
    expect(comments.body).toEqual([
      expect.objectContaining({
        author: { externalId: "octocat", displayName: "octocat" },
        body: "looks good",
      }),
    ]);
  });

  it("changes its state, and answers with the issue as it is then (IP-TC-054)", async () => {
    const res = await request(app)
      .post("/p1/issues/42/transitions")
      .send({ transitionName: "close" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      externalId: "42",
      currentState: "closed",
      allowedTransitions: ["reopen"],
    });
    expect(tracker.issue("42")).toEqual(res.body);
  });

  it.each([
    ["post", "assignIssue"], // IP-TC-040
    ["delete", "unassignIssue"],
  ] as const)("is given to a user by %s with %s", async (method, rpc) => {
    tracker.answer(rpc, null);

    const res = await request(app)
      [method]("/p1/issues/42/assign")
      .send({ assigneeExternalId: "jane.doe@acme.com" });

    expect(res.status).toBe(204);
    expect(tracker.callsOf(rpc)).toEqual([
      { externalId: "42", assigneeExternalId: "jane.doe@acme.com" },
    ]);
  });

  it.each([
    ["post", "transitions", "transitionName"],
    ["post", "assign", "assigneeExternalId"],
    ["delete", "assign", "assigneeExternalId"],
  ] as const)("is not changed by %s %s with no good %s", async (method, route, field) => {
    for (const body of [{}, { [field]: 123 }, { [field]: "" }]) {
      const res = await request(app)[method](`/p1/issues/42/${route}`).send(body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: `${field} is required and must be a non-empty string` });
    }
    expect(tracker.calls()).toEqual([]);
  });
});

describe("GET /:projectId/labels", () => {
  it("answers with the labels of the sources", async () => {
    addProject();
    tracker.answer("listLabels", ["bug", "feature"]);

    const res = await read("labels");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(["bug", "feature"]);
    expect(tracker.callsOf("listLabels")).toEqual([{ sources: [repo] }]);
  });
});

describe("the issue of a bench", () => {
  const url = "/p1/benches/1/assign-issue";
  const copyRepository = useRepository(initRepository);
  let workspacePath: string;

  const assign = (body: object = { externalId: "42" }) => request(app).post(url).send(body);
  const branch = () => git(workspacePath, "branch", "--show-current");

  /** The project and its bench, with the start gate on or off (#722). */
  function addBench(enforceIssueDependencies: boolean): void {
    addProject({ benches: { max: 5, enforceIssueDependencies } });
    live.addBench({ id: 1, projectId: "p1", branch: "main", workspacePath });
  }

  beforeEach(() => {
    workspacePath = path.join(live.dir, "workspace");
    copyRepository(workspacePath);
    agent.launchWith({ initialPrompt: { mode: "argv-positional" } });
    createAppJig({ ...JIG, content: "{{issueTitle}}: {{comments}}" });
    state.saveSettings({
      theme: "system",
      jigs: { autoInject: true, autoExecute: true, defaultJigId: "my-jig" },
    });
    tracker.addWithComment({ externalId: "42", title: "Detail" }, "looks good");
  });

  it("goes to its branch and to an agent, with its comments and the theme (#1383)", async () => {
    addBench(false);

    const res = await assign({ externalId: "42", appTheme: "light" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      bench: { id: 1, branch: "issue-42-detail", assignedIssue: { number: 42, title: "Detail" } },
      terminalSessionId: expect.any(String),
    });
    expect(branch()).toBe("issue-42-detail");
    expect(live.persisted("p1", 1)?.assignedIssue).toMatchObject({ externalId: "42" });
    expect(lastSpawn().args.at(-1)).toMatch(/^Detail: [^]*octocat[^]*looks good/);
    expect(agent.requests()).toMatchObject([{ context: { appTheme: "light" } }]);
  });

  it("is removed from the bench", async () => {
    addBench(false);
    await assign().expect(200);

    const res = await request(app).delete(url);

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("assignedIssue");
    expect(live.persisted("p1", 1)).toMatchObject({ id: 1 });
    expect(live.persisted("p1", 1)).not.toHaveProperty("assignedIssue");
  });

  it.each([
    ["post", "/p1/benches/1/assign-issue", {}, 400, /externalId is required/],
    ["post", "/p1/benches/abc/assign-issue", { externalId: "42" }, 400, /Invalid bench id/],
    ["post", "/p1/benches/9/assign-issue", { externalId: "42" }, 404, /Bench not found/],
    ["delete", "/p1/benches/abc/assign-issue", undefined, 400, /Invalid bench id/],
    ["delete", "/p1/benches/9/assign-issue", undefined, 404, /Bench not found/],
    ["delete", "/p1/benches/1/assign-issue", undefined, 400, /No issue assigned/],
  ] as const)("is not changed by %s %s with %j", async (method, route, body, status, error) => {
    addBench(false);

    const res = await request(app)[method](route).send(body);

    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(error);
    expect(branch()).toBe("main");
  });

  // #722, #917: the gate is the one of create-and-assign. It stands before the
  // checkout, so a refused issue leaves no branch.
  describe("behind the start gate", () => {
    const block = () =>
      tracker.addWithComment({ externalId: "42", title: "Detail", blockedBy: ["10"] }, "");

    it.each([
      ["the gate is off and the issue is blocked", false, block],
      ["the gate is on and the issue is not blocked", true, () => {}],
    ])("goes to the bench when %s", async (_when, enforce, prepare) => {
      addBench(enforce);
      prepare();

      await assign().expect(200);

      expect(branch()).toBe("issue-42-detail");
      expect(tracker.callsOf("getIssue")).toHaveLength(1);
    });

    it.each([
      [
        "it is blocked",
        true,
        block,
        409,
        {
          code: "GATE_BLOCKED",
          blockedBy: ["10"],
          error: "Issue 42 is blocked by an unresolved upstream gate: 10",
        },
      ],
      [
        "the gate cannot read it",
        true,
        () => tracker.refuse("getIssue", "the tracker is down"),
        409,
        { code: "GATE_INDETERMINATE", error: expect.stringMatching(/refusing to start/) },
      ],
      [
        "there is no gate and the tracker fails",
        false,
        () => tracker.refuse("getIssue", "the tracker is down"),
        502,
        failed("the tracker is down"),
      ],
    ])("does not go to the bench when %s", async (_when, enforce, prepare, status, body) => {
      addBench(enforce);
      prepare();

      const res = await assign();

      expect(res.status).toBe(status);
      expect(res.body).toEqual(body);
      expect(branch()).toBe("main");
      expect(live.persisted("p1", 1)).toMatchObject({ id: 1 });
      expect(live.persisted("p1", 1)).not.toHaveProperty("assignedIssue");
    });
  });
});
