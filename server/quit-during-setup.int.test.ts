import "./test/fake-network.js";
import { saveJson, useLiveServer, writeProject } from "./test/live-server.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import type { Bench } from "@roubo/shared";
import { allowConsole } from "../shared/test/console.js";
import { initRepository } from "./test/repository.js";
import { makeWaitFor, quiet } from "./test/waits.js";

const marks = path.join(os.homedir(), "marks");
const mark = (name: string) => path.join(marks, name);

/** A command that says it runs, and ends only when the test lets it. */
const waits = (name: string) =>
  `touch ${mark(name)}; until [ -e ${mark("go")} ]; do sleep 0.05; done; touch ${mark(`${name}-ended`)}`;

const server = useLiveServer((live) => {
  const project = writeProject("lantern", 41_000, {
    benches: { max: 5, setup: waits("setup"), shell: "/bin/sh" },
  });
  initRepository(project.repoPath);
  // Git runs this hook at the end of `worktree add`.
  const hook = path.join(project.repoPath, ".git", "hooks", "post-checkout");
  fs.mkdirSync(path.dirname(hook));
  fs.writeFileSync(
    hook,
    `#!/bin/sh\n[ -e ${mark("hold-checkout")} ] || exit 0\n${waits("checkout")}\n`,
    { mode: 0o755 },
  );
  const settings = { worktreeSource: { branchFromDefault: false, pullLatest: false } };
  saveJson(live.stateFile("projects.json"), { projects: [{ ...project, settings }] });
});

const waitFor = makeWaitFor(() => `marks: ${fs.readdirSync(marks).join(", ")}`);

beforeEach(() => {
  // The registry of this process still has the project at the second start.
  allowConsole("warn", "project lantern is listed twice");
  fs.rmSync(marks, { recursive: true, force: true });
  fs.mkdirSync(marks);
});

describe.each(["setup", "checkout"])("a quit while the %s of a new bench runs (#2355)", (step) => {
  it("ends the step, and changes no state after the stop", async () => {
    if (step === "checkout") fs.writeFileSync(mark("hold-checkout"), "");
    const made = await request(server.origin).post("/api/projects/lantern/benches").send({});
    const url = `/api/projects/lantern/benches/${(made.body as Bench).id}`;
    await waitFor(() => fs.existsSync(mark(step)));

    await server.stop();

    const state = fs.readFileSync(server.stateFile("state.json"), "utf-8");
    fs.writeFileSync(mark("go"), "");
    await quiet({ settleMs: 50 });
    expect(fs.readFileSync(server.stateFile("state.json"), "utf-8")).toBe(state);
    expect(fs.existsSync(mark(`${step}-ended`))).toBe(false);

    // The next start shows what happened, and the bench can be set up again.
    await server.start();
    const shown = await request(server.origin).get(url).expect(200);
    expect(shown.body).toMatchObject({ status: "error", error: expect.stringContaining("quit") });
    await request(server.origin).post(`${url}/cleanup-and-retry`).expect(200);
    await vi.waitFor(async () => {
      const again = (await request(server.origin).get(url)).body as Bench;
      expect(again).toMatchObject({ status: "idle", notifications: [] });
      expect(again.error).toBeUndefined();
    });
  });
});
