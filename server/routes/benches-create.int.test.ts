// How a bench comes to be: a real git worktree of the repository of a project, and
// an issue of a tracker plugin that runs as a process. Only the terminal of the
// agent is a stand-in. `benches.int.test.ts` has the routes of a bench that is there.
import { lastSpawn, spawnMock } from "../test/fake-pty.js";
import { useLiveTerminal } from "../test/live-terminal.js";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BENCH_SETTINGS } from "@roubo/shared";
import type { CreateBenchRequest, NormalizedIssue, RouboConfig } from "@roubo/shared";
import { git } from "../../shared/test/git.js";
import router from "./benches.js";
import * as benchManager from "../services/bench-manager.js";
import { createAppJig } from "../services/jig-manager.js";
import { updateProjectSettings } from "../services/project-registry.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { JIG, useNoJigs } from "../test/jigs.js";
import { useScriptedAgent } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";
import { initRepository, useRepository } from "../test/repository.js";
import { useLiveTracker } from "../test/live-tracker.js";
import { whileWriteFails } from "../test/write-fails.js";

const app = appWith("/", router);
const live = useLiveProjects();
const tracker = useLiveTracker("github-com");
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useNoJigs();
useLiveTerminal();

const SPEC = ".specifications/demo/test-cases.json";
let repoPath: string;

/** The project `p1` over the repository, with this in its `roubo.yaml` too. */
function addProject(config: Partial<RouboConfig> = {}): void {
  live.addProject("p1", { integration: { plugin: tracker.id }, ...config }, repoPath);
  // The repository has no remote to take the last commits from.
  updateProjectSettings("p1", {
    worktreeSource: { branchFromDefault: false, pullLatest: false },
  });
}

const create = (body: object) => request(app).post("/p1/benches").send(body);
const branches = () => git(repoPath, "branch", "--format=%(refname:short)").split("\n");
const benchCount = () => benchManager.getBenches("p1").length;

/** Wait for the workspace of the bench, and answer the branch that it is on. */
async function workspaceBranch(benchId = 1): Promise<string> {
  await benchManager.whenWorkspaceProvisioned("p1", benchId);
  const { workspacePath, error } = benchManager.getBench("p1", benchId) ?? {};
  if (!workspacePath || error) throw new Error(`the bench has no workspace: ${error}`);
  return git(workspacePath, "branch", "--show-current");
}

const copyRepository = useRepository(initRepository);

beforeEach(() => {
  repoPath = path.join(live.dir, "repo");
  copyRepository(repoPath);
});

afterEach(async () => {
  for (const { id } of benchManager.getBenches("p1")) {
    await benchManager.whenWorkspaceProvisioned("p1", id);
  }
  fs.rmSync(path.join(state.getRouboDir(), "workspaces"), { recursive: true, force: true });
});

describe("a bench with no issue", () => {
  it("gets a workspace on the branch of the request", async () => {
    addProject();

    const res = await create({ branch: "feature/one" }).expect(201);

    expect(res.body).toMatchObject({
      id: 1,
      projectId: "p1",
      branch: "feature/one",
      status: "preparing",
      stale: false,
    });
    expect(await workspaceBranch()).toBe("feature/one");
    expect(live.persisted("p1", 1)).toMatchObject({ branch: "feature/one" });
  });

  it("HR-TC-008 has only old port bases when roubo.yaml is saved during its set-up, and the next bench has only new ones", async () => {
    addProject({ ports: { frontend: { base: 4100 }, backend: { base: 4200 } } });
    const saved = { frontend: { base: 5100 }, backend: { base: 5200 } };

    const first = await create({ branch: "first" }).expect(201);
    expect(first.body.status).toBe("preparing");
    live.saveConfig("p1", { ports: saved });
    await workspaceBranch(1);
    await create({ branch: "second" }).expect(201);
    await workspaceBranch(2);

    expect(live.persisted("p1", 1)).toMatchObject({
      componentSnapshot: { ports: { frontend: { base: 4100 }, backend: { base: 4200 } } },
      ports: { frontend: 4100, backend: 4200 },
    });
    expect(live.persisted("p1", 2)).toMatchObject({
      componentSnapshot: { ports: saved },
      ports: { frontend: 5101, backend: 5201 },
    });
  });

  it.each(["..invalid", "", 5])("is not made for the branch name %j", async (branch) => {
    addProject();
    const res = await create({ branch }).expect(400);
    expect(res.body.error).toMatch(/invalid branch/i);
    expect(benchCount()).toBe(0);
  });

  it.each([
    [404, "there is no such project", "PROJECT_NOT_FOUND", () => {}],
    [
      409,
      "the project has all its benches",
      "NO_BENCHES",
      () => addProject({ benches: { max: 1 } }),
    ],
    [
      409,
      "the app has all its benches",
      "GLOBAL_CAP_REACHED",
      () => {
        addProject();
        const benches = { ...DEFAULT_BENCH_SETTINGS, maxGlobal: 1 };
        state.saveSettings({ theme: "dark", benches });
      },
    ],
  ])("answers %i when %s", async (status, _when, code, prepare) => {
    prepare();
    if (code !== "PROJECT_NOT_FOUND") live.addBench({ id: 1, projectId: "p1" });

    const res = await create({});

    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: expect.any(String), code });
    expect(benchCount()).toBe(status === 404 ? 0 : 1);
  });
});

describe("a TestBench", () => {
  beforeEach(() => {
    fs.mkdirSync(path.dirname(path.join(repoPath, SPEC)), { recursive: true });
    fs.writeFileSync(path.join(repoPath, SPEC), "{}");
    addProject();
  });

  it("has the test cases that it looks at", async () => {
    const focusedSpecPath = path.join(repoPath, SPEC);

    const res = await create({ variant: "testbench", focusedSpecPath }).expect(201);

    expect(res.body).toMatchObject({ id: 1, variant: "testbench", focusedSpecPath });
    await workspaceBranch();
    expect(live.persisted("p1", 1)).toMatchObject({ variant: "testbench", focusedSpecPath });
  });

  it.each([
    [undefined, { error: expect.stringContaining("non-empty string") }],
    ["", { error: expect.stringContaining("non-empty string") }],
    ["/etc/passwd", { error: expect.any(String), code: "INVALID_FOCUS" }],
  ])("is not made for the test cases %j", async (focusedSpecPath, body) => {
    const res = await create({ variant: "testbench", focusedSpecPath }).expect(400);
    expect(res.body).toEqual(body);
    expect(benchCount()).toBe(0);
  });
});

describe("a bench for an issue", () => {
  const ALERT: Partial<NormalizedIssue> = {
    externalId: "org/repo#code-scanning-117",
    issueType: "security-code-scanning",
    title: "Bad thing",
    raw: { most_recent_instance: { location: { path: "src/db.ts", start_line: 12 } } },
  };
  const KEY: Partial<NormalizedIssue> = { externalId: "PROJ-3782", title: "Add billing" };
  const ISSUE: Partial<NormalizedIssue> = { externalId: "org/repo#42", title: "Detail" };

  const createFor = ({ externalId }: Partial<NormalizedIssue>, rest: CreateBenchRequest = {}) =>
    create({ externalId, ...rest });
  const prompt = () => String(lastSpawn().args.at(-1));

  beforeEach(() => {
    agent.launchWith({ initialPrompt: { mode: "argv-positional" } });
    createAppJig({ ...JIG, content: "{{issueTitle}}: {{issueBody}} {{comments}}" });
    state.saveSettings({
      theme: "system",
      jigs: { autoInject: true, autoExecute: true, defaultJigId: "my-jig" },
    });
  });

  it("starts the agent on a key of a tracker, with its comments and the theme (#1383)", async () => {
    addProject();
    tracker.addWithComment(KEY, "looks good");

    const res = await createFor(KEY, { appTheme: "light" }).expect(201);

    expect(res.body).toMatchObject({
      status: "success",
      bench: { id: 1, branch: "proj-3782-add-billing", assignedIssue: { title: "Add billing" } },
      terminalSessionId: expect.any(String),
    });
    expect(await workspaceBranch()).toBe("proj-3782-add-billing");
    expect(live.persisted("p1", 1)?.assignedIssue).toMatchObject({ externalId: "PROJ-3782" });
    expect(prompt()).toMatch(/^Add billing: [^]*octocat[^]*looks good/);
    expect(agent.requests()).toMatchObject([{ context: { appTheme: "light" } }]);
  });

  it("starts the agent on a security alert, with the place that the alert names", async () => {
    addProject();
    tracker.addWithComment(ALERT, "");

    const res = await createFor(ALERT).expect(201);

    expect(res.body.bench).toMatchObject({
      branch: "code-scanning-117-bad-thing",
      assignedIssue: { number: 117, externalId: ALERT.externalId },
    });
    expect(prompt()).toContain("src/db.ts:12");
  });

  it("starts the agent when the comments cannot be read", async () => {
    addProject();
    tracker.addWithComment(KEY, "looks good");
    tracker.refuse("getComments", "down");

    await createFor(KEY).expect(201);

    expect(prompt()).toMatch(/^Add billing: /);
    expect(prompt()).not.toContain("looks good");
  });

  it.each([
    ["resume", "issue-42-detail"],
    ["new", "issue-42-detail-2"],
  ] as const)("asks about a branch that is there, and with %s takes %s", async (choice, branch) => {
    addProject();
    tracker.addWithComment(ISSUE, "");
    git(repoPath, "branch", "issue-42-detail");

    const asked = await createFor(ISSUE).expect(409);

    expect(asked.body).toEqual({
      status: "conflict",
      branchConflict: {
        branchExists: true,
        workspaceExists: false,
        branchName: "issue-42-detail",
      },
    });
    expect(benchCount()).toBe(0);
    await createFor(ISSUE, { branchConflictResolution: choice }).expect(201);
    expect(await workspaceBranch()).toBe(branch);
  });

  it.each(["", 42])("is not made for the id %j", async (externalId) => {
    addProject();
    const res = await create({ externalId }).expect(400);
    expect(res.body.error).toBe("externalId must be a non-empty string");
  });

  // #722: a unit does not start before the gate that it waits on.
  describe("behind the start gate", () => {
    const [id, down] = ["org/repo#42", "the tracker is down"];
    const given = (enforceIssueDependencies: boolean, config: Partial<RouboConfig> = {}) =>
      addProject({ benches: { max: 5, enforceIssueDependencies }, ...config });
    const blockedBy = (blockers: string[]) => () =>
      tracker.addWithComment({ ...ISSUE, blockedBy: blockers }, "");

    it.each([
      ["the gate is off and the issue is blocked", false, blockedBy(["org/repo#10"])],
      ["the gate is on and the issue is not blocked", true, blockedBy([])],
    ])("is made when %s", async (_when, enforce, prepare) => {
      given(enforce);
      prepare();

      await createFor(ISSUE).expect(201);

      expect(await workspaceBranch()).toBe("issue-42-detail");
      expect(tracker.callsOf("getIssue")).toHaveLength(1);
    });

    it.each([
      [
        "the issue is blocked",
        () => {
          given(true);
          blockedBy(["org/repo#10"])();
        },
        409,
        {
          code: "GATE_BLOCKED",
          blockedBy: ["org/repo#10"],
          error: `Issue ${id} is blocked by an unresolved upstream gate: org/repo#10`,
        },
      ],
      [
        // #917
        "the gate cannot read the issue",
        () => {
          given(true);
          tracker.refuse("getIssue", down);
        },
        409,
        { code: "GATE_INDETERMINATE", error: expect.stringContaining("blocking-read failed") },
      ],
      [
        // #915: the answer names the gate, and not only the plugin that is not there.
        "the gate has no plugin to ask",
        () => given(true, { integration: undefined }),
        409,
        {
          code: "GATE_INDETERMINATE",
          error: expect.stringContaining("no active integration plugin"),
        },
      ],
      [
        "there is no gate and no plugin",
        () => given(false, { integration: undefined }),
        503,
        { error: "no-active-integration", message: expect.any(String) },
      ],
      [
        "there is no gate and the tracker fails",
        () => {
          given(false);
          tracker.refuse("getIssue", down);
        },
        502,
        { error: expect.stringContaining(down), code: "rpc-error", params: {} },
      ],
    ])("is not made when %s", async (_when, prepare, status, body) => {
      prepare();

      const res = await createFor(ISSUE);

      expect(res.status).toBe(status);
      expect(res.body).toEqual(body);
      expect(benchCount()).toBe(0);
      expect(branches()).toEqual(["main"]);
      expect(spawnMock).not.toHaveBeenCalled();
    });
  });
});

describe("POST /:projectId/benches/:id/cleanup-and-retry", () => {
  const retry = () => request(app).post("/p1/benches/1/cleanup-and-retry");
  /** A bench whose workspace git did not make, with a file that was left there. */
  function addFailedBench(): string {
    const workspacePath = path.join(live.dir, "workspace");
    fs.mkdirSync(workspacePath);
    fs.writeFileSync(path.join(workspacePath, "left.txt"), "");
    live.addBench(
      { id: 1, projectId: "p1", branch: "one", workspacePath },
      { status: "error", error: "Failed to create workspace" },
    );
    return workspacePath;
  }

  it("makes the workspace again from the start", async () => {
    addProject();
    const workspacePath = addFailedBench();

    const res = await retry().expect(200);

    expect(res.body).toMatchObject({ id: 1, status: "preparing" });
    expect(res.body).not.toHaveProperty("error");
    expect(await workspaceBranch()).toBe("one");
    expect(fs.existsSync(path.join(workspacePath, "left.txt"))).toBe(false);
  });

  it("answers 409 for a bench that did not fail", async () => {
    addProject();
    live.addBench({ id: 1, projectId: "p1" });
    const res = await retry().expect(409);
    expect(res.body.code).toBe("INVALID_STATE");
  });

  it("answers 500 when the state file cannot be written", async () => {
    addProject();
    addFailedBench();
    const res = await whileWriteFails(path.join(state.getRouboDir(), "state.json"), async () =>
      retry().expect(500),
    );
    expect(res.body.error).toMatch(/state\.json/);
  });
});
