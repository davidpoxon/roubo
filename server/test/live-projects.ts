// Real projects and benches for a route test: the state files, the project
// registry and the bench manager run as in the app, over the home directory that
// `setup-home.ts` gives each test file. Only what leaves the process needs a
// stand-in, and the test file names it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { stringify } from "yaml";
import type { Bench, PersistedBench, RegisteredProject, RouboConfig } from "@roubo/shared";
import * as benchManager from "../services/bench-manager.js";
import * as projectRegistry from "../services/project-registry.js";
import * as state from "../services/state.js";
import { makeConfig, makePersistedBench } from "./fixtures.js";

export interface LiveProjects {
  /** A folder that each test gets new. */
  dir: string;
  /**
   * Register a repository with this `roubo.yaml`, and answer its project. The
   * name of the project is its id. The repository is a new folder when
   * `repoPath` does not name one.
   */
  addProject(id: string, config?: Partial<RouboConfig>, repoPath?: string): RegisteredProject;
  /** Save another `roubo.yaml` in the repository of the project, and load it. */
  saveConfig(id: string, config: Partial<RouboConfig>): RegisteredProject;
  /**
   * Load a bench of the state file, with `live` as what the app knows of it
   * since. It takes the place of a bench with the same id.
   */
  addBench(record: Partial<PersistedBench>, live?: Partial<Bench>): Bench;
  /** Load the benches of the state file again, as a restart of the server does. */
  reload(projectId: string, benchId: number): Bench;
  /** The record of the bench in the state file. */
  persisted(projectId: string, benchId: number): PersistedBench | undefined;
}

function clear(): void {
  state.saveProjects({ projects: [] });
  state.saveState({ benches: [] });
  projectRegistry.__test.reset();
  benchManager.__test.reloadFromState();
}

/** Write a `roubo.yaml` in this repository. The name of its project is `id`. */
export function writeConfig(repoPath: string, id: string, config: Partial<RouboConfig>): void {
  const { project, ...rest } = makeConfig(config);
  fs.mkdirSync(path.join(repoPath, ".roubo"), { recursive: true });
  fs.writeFileSync(
    path.join(repoPath, ".roubo", "roubo.yaml"),
    stringify({ project: { ...project, name: id }, ...rest }),
  );
}

/** Give each test of the file its own folder, and no project and no bench. */
export function useLiveProjects(): LiveProjects {
  const live: LiveProjects = {
    dir: "",
    addProject(id, config = {}, repoPath = path.join(live.dir, `repo-${id}`)) {
      writeConfig(repoPath, id, config);
      return projectRegistry.registerProject(repoPath);
    },
    saveConfig(id, config) {
      const project = projectRegistry.getProject(id);
      if (!project) throw new Error(`project ${id} is not registered`);
      writeConfig(project.repoPath, id, config);
      return projectRegistry.reloadConfig(id);
    },
    addBench(record, runtime = {}) {
      const persisted = makePersistedBench(record);
      state.removeBench(persisted.projectId, persisted.id);
      state.addBench(persisted);
      return Object.assign(live.reload(persisted.projectId, persisted.id), runtime);
    },
    reload(projectId, benchId) {
      benchManager.__test.reloadFromState();
      const bench = benchManager.getBench(projectId, benchId);
      if (!bench) throw new Error(`bench ${benchId} of ${projectId} did not load`);
      return bench;
    },
    persisted: (projectId, benchId) =>
      state.loadState().benches.find((b) => b.projectId === projectId && b.id === benchId),
  };
  beforeEach(() => {
    live.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-live-")));
    clear();
  });
  afterEach(() => {
    clear();
    fs.rmSync(live.dir, { recursive: true, force: true });
  });
  return live;
}
