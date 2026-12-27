// Clear, and a config that loads, for a bench whose project moved since the bench
// was set up (HR-FR-014). Git, the registry and the bench manager are the real ones.
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { git } from "../../shared/test/git.js";
import { allowConsole, expectConsole } from "../../shared/test/console.js";
import { cleared } from "../test/benches.js";
import { useLiveProjects } from "../test/live-projects.js";
import { initRepository, useRepository } from "../test/repository.js";
import * as benchManager from "./bench-manager.js";
import * as registry from "./project-registry.js";
import { isBenchStaleFromRepath, resetForTests } from "./project-repath-state.js";

const live = useLiveProjects();
const copyRepository = useRepository(initRepository);

let repo: string;
let workspace: string;

/** Put the project at another path, as a hand edit of projects.json does. */
const repath = (repoPath: string) =>
  registry.applyProjectsFileEdit({ projects: [{ id: "lantern", repoPath }] });
const branches = (dir: string) =>
  git(dir, "branch", "--format=%(refname:short)").trim().split("\n");

beforeEach(() => {
  resetForTests();
  allowConsole("info", "[cut-list-cache] discard project-evicted");
  repo = path.join(live.dir, "lantern");
  workspace = path.join(live.dir, "bench-1");
  copyRepository(repo);
  live.addProject("lantern", {}, repo);
  git(repo, "worktree", "add", "-q", "-b", "bench-1", workspace);
  live.addBench({ id: 1, projectId: "lantern", branch: "bench-1", workspacePath: workspace });
});

describe("Clear of a bench by the repository of its workspace", () => {
  it("removes the workspace and the branch after the folder of the project was renamed", async () => {
    const moved = path.join(live.dir, "lantern-moved");
    fs.renameSync(repo, moved);
    await repath(moved);

    benchManager.teardownBench("lantern", 1);
    await cleared("lantern", 1);

    expect(fs.existsSync(workspace)).toBe(false);
    expect(branches(moved)).toEqual(["main"]);
    expect(isBenchStaleFromRepath("lantern", 1)).toBe(false);
  });

  it("removes them from the clone of the bench, and leaves a branch of that name in the new clone", async () => {
    const clone = path.join(live.dir, "lantern-clone");
    fs.mkdirSync(clone);
    initRepository(clone);
    git(clone, "branch", "bench-1");
    fs.cpSync(path.join(repo, ".roubo"), path.join(clone, ".roubo"), { recursive: true });
    await repath(clone);

    benchManager.teardownBench("lantern", 1);
    await cleared("lantern", 1);

    expect(fs.existsSync(workspace)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
    expect(branches(clone)).toEqual(["bench-1", "main"]);
  });

  it("leaves the branch of the new clone also when the clone of the bench is gone", async () => {
    const clone = path.join(live.dir, "lantern-clone");
    fs.mkdirSync(clone);
    initRepository(clone);
    git(clone, "branch", "bench-1");
    fs.renameSync(path.join(repo, ".roubo"), path.join(clone, ".roubo"));
    fs.rmSync(repo, { recursive: true });
    await repath(clone);

    benchManager.teardownBench("lantern", 1);
    await cleared("lantern", 1);

    expect(fs.existsSync(workspace)).toBe(false);
    expect(branches(clone)).toEqual(["bench-1", "main"]);
  });

  it("deletes the branch when a removal that failed part-way left only the workspace", async () => {
    fs.rmSync(path.join(repo, ".git", "worktrees"), { recursive: true });

    benchManager.teardownBench("lantern", 1);
    await cleared("lantern", 1);

    expect(fs.existsSync(workspace)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
  });

  it("keeps the bench stale when the Clear fails", async () => {
    expectConsole("error", "Git command failed for bench 1");
    const moved = path.join(live.dir, "lantern-moved");
    fs.renameSync(repo, moved);
    await repath(moved);
    git(moved, "worktree", "lock", workspace);

    benchManager.teardownBench("lantern", 1);

    await vi.waitFor(() => expect(benchManager.getBench("lantern", 1)?.status).toBe("error"));
    expect(isBenchStaleFromRepath("lantern", 1)).toBe(true);
  });
});

it("gives a bench its components when a re-path gives the project its first valid config", async () => {
  const names = Object.keys(benchManager.getBench("lantern", 1)?.components ?? {});
  // The folder was renamed while the server was off.
  const moved = path.join(live.dir, "lantern-moved");
  fs.renameSync(repo, moved);
  registry.__test.reset();
  registry.initialize();
  expect(live.reload("lantern", 1).components).toEqual({});
  registry.registerLiveBenchSource({
    listBenchIds: benchManager.getLiveBenchIds,
    dropBenches: benchManager.dropProjectBenches,
    removeWorkspaces: benchManager.removeProjectBenchWorkspaces,
    loadMissingComponents: benchManager.loadMissingComponents,
  });

  try {
    await repath(moved);
  } finally {
    registry.registerLiveBenchSource(null);
  }

  expect(names.length).toBeGreaterThan(0);
  expect(Object.keys(benchManager.getBench("lantern", 1)?.components ?? {})).toEqual(names);
});
