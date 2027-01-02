import "./test/fake-network.js";
import { saveJson, useLiveServer, writeProject } from "./test/live-server.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import type { Bench, PersistedState } from "@roubo/shared";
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

const benchUrl = (bench: Bench) => `/api/projects/lantern/benches/${bench.id}`;
const readBench = async (bench: Bench) =>
  (await request(server.origin).get(benchUrl(bench)).expect(200)).body as Bench;

/**
 * The stopped setup that state.json notes on this bench, and undefined for a bench with no
 * record. The second start of a test is in the same process, so what it shows can also come from
 * memory.
 */
function noteInFile(bench: Bench): unknown[] | undefined {
  const text = fs.readFileSync(server.stateFile("state.json"), "utf-8");
  const record = (JSON.parse(text) as PersistedState).benches.find(({ id }) => id === bench.id);
  return record && (record.notifications ?? []).map(({ metadata }) => metadata?.stoppedSetup);
}

/** Quit while a new bench is in `step`, and start Roubo again. Gives the bench as it was. */
async function quitDuring(step: "setup" | "checkout"): Promise<Bench> {
  const made = await request(server.origin).post("/api/projects/lantern/benches").send({});
  await waitFor(() => fs.existsSync(mark(step)));

  await server.stop();

  const state = fs.readFileSync(server.stateFile("state.json"), "utf-8");
  fs.writeFileSync(mark("go"), "");
  await quiet({ settleMs: 50 });
  expect(fs.readFileSync(server.stateFile("state.json"), "utf-8")).toBe(state);
  expect(fs.existsSync(mark(`${step}-ended`))).toBe(false);
  const part = step === "setup" ? "command" : "workspace";
  expect(noteInFile(made.body as Bench)).toEqual([part]);
  await server.start();
  return made.body as Bench;
}

describe("a quit while a new bench is set up (#2355)", () => {
  it("ends the setup command, and a start of the bench runs it again and keeps its files", async () => {
    const bench = await quitDuring("setup");

    expect(await readBench(bench)).toMatchObject({
      status: "error",
      error: expect.stringContaining("Start the bench"),
    });
    const work = path.join(bench.workspacePath, "not-committed.txt");
    fs.writeFileSync(work, "");
    await request(server.origin)
      .post(`${benchUrl(bench)}/start`)
      .expect(200);
    await vi.waitFor(async () => {
      const shown = await readBench(bench);
      expect(shown.provisioningSteps[0]).toMatchObject({ id: "bench-setup", status: "done" });
      expect(shown.notifications).toEqual([]);
    });
    expect(fs.existsSync(mark("setup-ended"))).toBe(true);
    expect(fs.existsSync(work)).toBe(true);
  });

  it("notes a stopped setup also after a Clear that failed before it", async () => {
    allowConsole("error", "lantern");
    const made = await request(server.origin).post("/api/projects/lantern/benches").send({});
    const bench = made.body as Bench;
    await waitFor(() => fs.existsSync(mark("setup")));
    const folder = path.dirname(bench.workspacePath);
    fs.chmodSync(folder, 0o555);
    try {
      await request(server.origin)
        .delete(`${benchUrl(bench)}?removeWorkspace=true&force=true`)
        .expect(202);
      await vi.waitFor(async () => expect((await readBench(bench)).status).toBe("error"));
    } finally {
      fs.chmodSync(folder, 0o755);
    }
    fs.rmSync(mark("setup"));
    await request(server.origin)
      .post(`${benchUrl(bench)}/start`)
      .expect(200);
    await waitFor(() => fs.existsSync(mark("setup")));

    await server.stop();

    expect(noteInFile(bench)).toEqual(expect.arrayContaining(["command"]));
    await server.start();
  });

  it("waits for a Clear that removes a workspace which was not ready", async () => {
    fs.writeFileSync(mark("hold-checkout"), "");
    const made = await request(server.origin).post("/api/projects/lantern/benches").send({});
    const bench = made.body as Bench;
    await waitFor(() => fs.existsSync(mark("checkout")));
    const clear = `${benchUrl(bench)}?removeWorkspace=true&force=true`;
    await request(server.origin).delete(clear).expect(202);

    await server.stop();

    expect(fs.existsSync(bench.workspacePath)).toBe(false);
    expect(noteInFile(bench)).toBeUndefined();
    await server.start();
  });

  it("keeps a record of a bench whose Clear failed, and which had none", async () => {
    allowConsole("error", "lantern");
    fs.writeFileSync(mark("hold-checkout"), "");
    const made = await request(server.origin).post("/api/projects/lantern/benches").send({});
    const bench = made.body as Bench;
    await waitFor(() => fs.existsSync(mark("checkout")));
    const folder = path.dirname(bench.workspacePath);
    fs.chmodSync(folder, 0o555);
    try {
      await request(server.origin)
        .delete(`${benchUrl(bench)}?removeWorkspace=true&force=true`)
        .expect(202);
      await vi.waitFor(async () => expect((await readBench(bench)).status).toBe("error"));
      await server.stop();
    } finally {
      fs.chmodSync(folder, 0o755);
    }

    expect(noteInFile(bench)).toEqual(["workspace"]);
    await server.start();
  });

  it("ends the checkout, and Cleanup & Retry prepares the workspace again", async () => {
    fs.writeFileSync(mark("hold-checkout"), "");
    const bench = await quitDuring("checkout");

    expect(await readBench(bench)).toMatchObject({
      status: "error",
      error: expect.stringContaining("Cleanup & Retry"),
    });
    await request(server.origin)
      .post(`${benchUrl(bench)}/cleanup-and-retry`)
      .expect(200);
    await vi.waitFor(async () => {
      const shown = await readBench(bench);
      expect(shown).toMatchObject({ status: "idle", notifications: [] });
      expect(shown.error).toBeUndefined();
    });
  });
});
