import "./test/fake-network.js";
import { saveJson, useLiveServer, writeProject } from "./test/live-server.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import type { Bench } from "@roubo/shared";
import { allowConsole } from "../shared/test/console.js";
import { getWorkspacePath } from "./services/state.js";
import { initRepository } from "./test/repository.js";

const workspacePath = getWorkspacePath("lantern", 1);
/** The user's own work in the workspace of the record. */
const work = path.join(workspacePath, "not-committed.txt");

// The record moves down in the file when a new bench gets one.
const allowLeftOut = () => allowConsole("warn", /record \d+ of state\.json was left out/);
beforeEach(allowLeftOut);

const server = useLiveServer((live) => {
  allowLeftOut();
  const project = writeProject("lantern");
  initRepository(project.repoPath);
  const settings = { worktreeSource: { branchFromDefault: false, pullLatest: false } };
  saveJson(live.stateFile("projects.json"), { projects: [{ ...project, settings }] });
  // A hand edit left the record with no valid project.
  saveJson(live.stateFile("state.json"), { benches: [{ id: 1, projectId: 7, workspacePath }] });
  fs.mkdirSync(workspacePath, { recursive: true });
  fs.writeFileSync(work, "");
});

describe("a bench whose record is not valid at the start (#2363)", () => {
  it("keeps its workspace when a new bench is made", async () => {
    const made = await request(server.origin).post("/api/projects/lantern/benches").send({});
    const bench = made.body as Bench;
    expect(bench.workspacePath).not.toBe(workspacePath);
    await vi.waitFor(async () => {
      const shown = await request(server.origin).get(`/api/projects/lantern/benches/${bench.id}`);
      expect((shown.body as Bench).status).toBe("idle");
    });
    expect(fs.existsSync(work)).toBe(true);
  });

  it.each(["", "?force=true"])("keeps its project registered (%s)", async (query) => {
    const refused = await request(server.origin).delete(`/api/projects/lantern${query}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      error: expect.stringContaining(`the record of bench 1 (${workspacePath}) in state.json`),
      code: "HAS_LEFT_OUT_BENCHES",
      leftOut: [`bench 1 (${workspacePath})`],
    });
    const listed = await request(server.origin).get("/api/projects").expect(200);
    expect(listed.body).toHaveLength(1);
    expect(fs.existsSync(work)).toBe(true);
  });
});
