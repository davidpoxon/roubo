/**
 * Project register, re-path and unregister reach every watch (HR-FR-014,
 * HR-US-007). The state files, the project registry, the bench manager, the jig
 * manager, both watches and the routes run as in the app, over the home
 * directory of the test. Nothing here has a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import type { PersistedProjects } from "@roubo/shared";
import jigsRouter from "../routes/jigs.js";
import projectsRouter from "../routes/projects.js";
import * as fileWatch from "./file-watch.js";
import * as jigManager from "./jig-manager.js";
import * as registry from "./project-registry.js";
import { resetForTests as resetRepathMarks } from "./project-repath-state.js";
import { resetSelfWriteTokens } from "./self-write-tokens.js";
import * as state from "./state.js";
import { startStateDirWatch, stopStateDirWatch } from "./state-dir-watch.js";
import { appWith } from "../test/app.js";
import { armed } from "../test/config-watch.js";
import { makeConfig } from "../test/fixtures.js";
import { inputEventsOf } from "../test/input-events.js";
import { useLiveProjects } from "../test/live-projects.js";
import { useStreamedFrames } from "../test/sse-frames.js";
import { makeWaitFor, quiet } from "../test/waits.js";
import { allowConsole } from "../../shared/test/console.js";

const live = useLiveProjects();
const streamed = useStreamedFrames();
const events = () => inputEventsOf(streamed);
const projectsApp = appWith("/", projectsRouter);
const jigsApp = appWith("/", jigsRouter);

const WATCH = { settleMs: 50, rearmPollMs: 100 };
const PROJECTS_FILE = path.join(state.getRouboDir(), "projects.json");
const DEVELOPER = path.join(os.homedir(), "Developer");
const LANTERN = path.join(DEVELOPER, "lantern");

let lines: string[];
let stopJigWatches: () => void;
const waitFor = makeWaitFor(
  () => `log so far:\n${lines.join("\n")}\nevents: ${JSON.stringify(events())}`,
);

const benchesMax = (id: string) => registry.getProject(id)?.config?.benches.max;
const listed = () => state.loadProjects().projects.map((p) => p.id);

/** Save the roubo.yaml of a folder by hand, with this number of benches. */
function saveYaml(repoPath: string, name: string, max: number, base = 4100): void {
  const { project, ...rest } = makeConfig();
  fs.mkdirSync(path.join(repoPath, ".roubo", "jigs"), { recursive: true });
  fs.writeFileSync(
    path.join(repoPath, ".roubo", "roubo.yaml"),
    // JSON is YAML.
    JSON.stringify({
      ...rest,
      project: { ...project, name },
      ports: Object.fromEntries(
        Object.keys(rest.ports).map((k, i) => [k, { base: base + i * 20 }]),
      ),
      benches: { ...rest.benches, max },
    }),
  );
}

function saveJig(repoPath: string): void {
  fs.writeFileSync(
    path.join(repoPath, ".roubo", "jigs", "triage.md"),
    "---\nname: Triage\ndescription: Sort the issues\n---\nDo the thing.\n",
  );
}

/** A hand edit of projects.json: a plain write, not the atomic write of the app. */
function handEdit(change: (data: PersistedProjects) => PersistedProjects["projects"]): void {
  const data = JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf-8")) as PersistedProjects;
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify({ projects: change(data) }));
}

async function jigIds(projectId: string): Promise<string[]> {
  const res = await request(jigsApp).get(`/${projectId}/jigs`);
  return (res.body as { id: string }[]).map((jig) => jig.id);
}

beforeEach(async () => {
  resetSelfWriteTokens();
  resetRepathMarks();
  lines = allowConsole("info", "[input-watcher] surface=");
  allowConsole("info", "[cut-list-cache] discard project-evicted");
  saveYaml(LANTERN, "lantern", 3);
  registry.registerProject(LANTERN);
  registry.watchProjectConfigs(WATCH);
  stopJigWatches = jigManager.watchProjectJigs();
  await armed("lantern");
  await startStateDirWatch(WATCH);
});

afterEach(async () => {
  await stopStateDirWatch();
  stopJigWatches();
  jigManager.stopAllWatchers();
  jigManager.invalidateCache();
  await registry.unwatchProjectConfigs();
  fs.rmSync(DEVELOPER, { recursive: true, force: true });
});

describe("project add, re-path and remove", () => {
  it("HR-TC-026: a project added to projects.json by hand is listed, and its roubo.yaml watch is armed", async () => {
    const lantern2 = path.join(DEVELOPER, "lantern-2");
    saveYaml(lantern2, "lantern-2", 3, 4300);
    handEdit((data) => [...data.projects, { id: "lantern-2", repoPath: lantern2 }]);

    await waitFor(() => events().length === 1);
    expect(events()[0]).toEqual({
      type: "input-changed",
      surface: "project-config",
      outcome: "applied",
      projectId: "lantern-2",
      input: "projects.json",
      summary: "Project lantern-2 registered from ~/Developer/lantern-2.",
    });
    // The cut list shows the issues of each project of this list.
    const list = await request(projectsApp).get("/").expect(200);
    expect(list.body).toMatchObject([{ id: "lantern" }, { id: "lantern-2", configValid: true }]);

    await armed("lantern-2");
    saveYaml(lantern2, "lantern-2", 4, 4300);
    await waitFor(() => events().length === 2);
    expect(events()[1]).toMatchObject({
      outcome: "applied",
      projectId: "lantern-2",
      summary: "Project lantern-2: roubo.yaml applied.",
    });
    expect(benchesMax("lantern-2")).toBe(4);
  });

  it("HR-TC-032: a re-path moves the roubo.yaml watch and the jig watch to the new path", async () => {
    const moved = path.join(DEVELOPER, "lantern-moved");
    fs.renameSync(LANTERN, moved);
    handEdit(() => [{ id: "lantern", repoPath: moved }]);

    await waitFor(() => events().some((e) => e.input === "projects.json"));
    expect(events().at(-1)).toMatchObject({
      outcome: "applied",
      projectId: "lantern",
      summary: "Project lantern now at ~/Developer/lantern-moved.",
    });

    await armed("lantern");
    saveYaml(moved, "lantern", 5);
    await waitFor(() => benchesMax("lantern") === 5);
    await waitFor(() => events().at(-1)?.summary === "Project lantern: roubo.yaml applied.");

    // Read the list first, so that only the watch can bring the new jig in.
    expect(await jigIds("lantern")).not.toContain("triage");
    saveJig(moved);
    await waitFor(() =>
      jigManager.listJigsForProject("lantern").some((jig) => jig.id === "triage"),
    );
    expect(await jigIds("lantern")).toContain("triage");
  });

  it.each([
    [
      "through the app",
      0,
      async () => {
        await request(projectsApp).delete("/lantern").expect(204);
      },
    ],
    [
      "from projects.json by hand",
      1,
      async () => {
        handEdit(() => []);
        await waitFor(() => events().length === 1);
        expect(events()[0]).toMatchObject({
          outcome: "applied",
          projectId: "lantern",
          summary: "Project lantern unregistered.",
        });
      },
    ],
  ])(
    "HR-TC-033: a project removed %s is no longer listed, and a later save gives no notice and no log line",
    async (_how, notices, remove) => {
      // Arm the jig watch again, to see it close.
      const open = vi.spyOn(fileWatch, "openWatch");
      jigManager.startWatchers("lantern", LANTERN);
      const closeJigWatch = vi.spyOn(open.mock.results[0].value as fileWatch.FileWatch, "close");

      await remove();
      await quiet(WATCH);
      const list = await request(projectsApp).get("/").expect(200);
      expect(list.body).toEqual([]);
      expect(closeJigWatch).toHaveBeenCalledOnce();

      const linesBefore = lines.filter((line) => line.includes(LANTERN));
      saveYaml(LANTERN, "lantern", 6);
      await quiet({ ...WATCH, pollMs: WATCH.rearmPollMs });
      expect(events()).toHaveLength(notices);
      expect(lines.filter((line) => line.includes(LANTERN))).toEqual(linesBefore);
    },
  );

  it("puts a project with a bench back into projects.json, and keeps the refused notice", async () => {
    live.addBench({ id: 2, projectId: "lantern" });
    // The write of the bench is one of the app, and is not what the test waits for.
    await quiet(WATCH);
    handEdit(() => []);

    await waitFor(() => events().length === 1);
    await waitFor(() => listed().length === 1);
    await quiet({ ...WATCH, pollMs: WATCH.rearmPollMs });

    // A later applied event of the file would clear the notice.
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      outcome: "refused",
      projectId: "lantern",
      summary: "Project lantern not unregistered: bench 2 of lantern is active. Clear it first.",
    });
    expect(listed()).toEqual(["lantern"]);
    expect(registry.getProject("lantern")).toBeDefined();
  });

  it("keeps the notice of a rejected entry through an app write, and applies the entry once it is valid", async () => {
    const lantern2 = path.join(DEVELOPER, "lantern-2");
    // The ports of lantern.
    saveYaml(lantern2, "lantern-2", 3);
    handEdit((data) => [...data.projects, { id: "lantern-2", repoPath: lantern2 }]);
    await waitFor(() => events().length === 1);
    expect(events()[0]).toMatchObject({ outcome: "rejected", input: "projects.json" });

    registry.updateProjectSettings("lantern", {
      worktreeSource: { branchFromDefault: false, pullLatest: false },
    });
    await quiet(WATCH);
    expect(events()).toHaveLength(1);
    expect(registry.getProject("lantern-2")).toBeUndefined();

    // The write of the unregister takes the other project of these ports away.
    await registry.unregisterProject("lantern");
    await waitFor(() => events().length > 1);
    expect(events().at(-1)).toMatchObject({
      outcome: "applied",
      summary: "Project lantern-2 registered from ~/Developer/lantern-2.",
    });
    expect(registry.getProjects().map((p) => p.id)).toEqual(["lantern-2"]);
  });
});
