import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import router from "./project-settings.js";
import { DEFAULT_BRANCH_RESOLUTION_ERROR } from "../services/git-helpers.js";
import * as projectRegistry from "../services/project-registry.js";
import * as state from "../services/state.js";
import { appWith } from "../test/app.js";
import { useLiveProjects } from "../test/live-projects.js";

const live = useLiveProjects();
const app = appWith("/", router);
const url = "/test-project/settings";
const BOTH_ON = { worktreeSource: { branchFromDefault: true, pullLatest: true } };
let repoPath: string;

const savedSettings = () => state.loadProjects().projects[0].settings;

/** Give the repository an origin whose default branch is `trunk`. */
function setOriginHead(): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoPath });
  git("init", "--quiet");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
}

beforeEach(() => {
  repoPath = live.addProject("test-project").repoPath;
});

describe("GET /:projectId/settings", () => {
  it("returns the default settings and the default branch of the origin", async () => {
    setOriginHead();
    const res = await request(app).get(url).expect(200);
    expect(res.body).toEqual({ ...BOTH_ON, defaultBranch: "trunk" });
  });

  it("returns the settings with defaultBranchError when git gives no default branch", async () => {
    const res = await request(app).get(url).expect(200);
    expect(res.body).toEqual({ ...BOTH_ON, defaultBranchError: DEFAULT_BRANCH_RESOLUTION_ERROR });
  });

  it("returns the settings with defaultBranchError when git cannot run", async () => {
    fs.rmSync(repoPath, { recursive: true });
    const res = await request(app).get(url).expect(200);
    expect(res.body).toEqual({ ...BOTH_ON, defaultBranchError: expect.any(String) });
  });

  it("returns 404 for unknown project", async () => {
    const res = await request(app).get("/unknown-project/settings").expect(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });
});

describe("PUT /:projectId/settings", () => {
  it("saves the settings, and the next read and a restart give them", async () => {
    const body = { worktreeSource: { branchFromDefault: false, pullLatest: false } };
    const res = await request(app).put(url).send(body).expect(200);
    expect(res.body).toEqual(body);
    expect((await request(app).get(url)).body).toMatchObject(body);

    projectRegistry.__test.reset();
    projectRegistry.initialize();
    expect((await request(app).get(url)).body).toMatchObject(body);
  });

  it.each([
    ["an unknown top-level field", { ...BOTH_ON, bogus: true }, /unknown field/i],
    [
      "an unknown nested field",
      { worktreeSource: { ...BOTH_ON.worktreeSource, rogue: 1 } },
      /worktreeSource\.rogue/i,
    ],
    [
      "a branchFromDefault that is no boolean",
      { worktreeSource: { branchFromDefault: "yes", pullLatest: true } },
      /branchFromDefault.*boolean/i,
    ],
    [
      "a pullLatest that is no boolean",
      { worktreeSource: { branchFromDefault: true, pullLatest: "yes" } },
      /pullLatest.*boolean/i,
    ],
    ["no worktreeSource", {}, /worktreeSource/i],
    ["an array", [], /must be an object/],
  ])("returns 400 for %s", async (_case, body, error) => {
    const before = savedSettings();
    const res = await request(app).put(url).send(body).expect(400);
    expect(res.body.error).toMatch(error);
    expect(savedSettings()).toEqual(before);
  });

  it("returns 404 for unknown project", async () => {
    const res = await request(app).put("/unknown-project/settings").send(BOTH_ON).expect(404);
    expect(res.body).toEqual({ error: "Project not found" });
  });

  it("returns 500 when the state file cannot be written", async () => {
    const file = path.join(state.getRouboDir(), "projects.json.tmp");
    fs.mkdirSync(file);
    try {
      const res = await request(app).put(url).send(BOTH_ON).expect(500);
      expect(res.body.error).toMatch(/projects\.json/);
    } finally {
      fs.rmdirSync(file);
    }
  });
});
