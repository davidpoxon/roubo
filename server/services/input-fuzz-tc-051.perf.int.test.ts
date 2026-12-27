/**
 * HR-TC-051 (HR-NFR-005): bytes that are no valid input never crash the server.
 * 200 random byte strings go to each of `roubo.yaml`, `settings.json`,
 * `projects.json`, `state.json` and the manifest of a plugin, in turn. Each write
 * gives a line with `outcome=rejected`, and the server goes on to serve what it
 * had before.
 *
 * The server is a process of its own, because a crash is the end of a process.
 * The bytes come from a seed, so a run that fails can be repeated.
 *
 * It takes minutes, because a plugin folder waits a second before each read. So
 * RUN_PERF_HARNESS=1 gates it, as each performance harness.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makePersistedBench } from "../test/fixtures.js";
import { writePlugin } from "../test/live-plugins.js";
import { configFile, saveJson, writeProject } from "../test/live-server.js";
import { makeWaitFor } from "../test/waits.js";
import { getRouboDir } from "./state.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const WRITES = 200;
const SEED = 0x5eed_0051;
const MAX_BYTES = 512;
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** mulberry32: a number from 0 to 1 for each call, the same ones for the same seed. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

// Two bytes or more: the same single byte two times in a row is no change.
const randomBytes = (next: () => number): Buffer =>
  Buffer.from(
    Array.from({ length: 2 + Math.floor(next() * (MAX_BYTES - 1)) }, () =>
      Math.floor(next() * 256),
    ),
  );

describe.runIf(RUN)("HR-TC-051: random bytes in each input", () => {
  const stateFile = (name: string) => path.join(getRouboDir(), name);
  let plugins = "";
  let child: ChildProcess;
  let origin = "";
  let output = "";
  let ended: string | undefined;

  const waitFor = makeWaitFor(
    () => `the server ${ended ?? "runs"}; its output ends with:\n${output.slice(-2_000)}`,
    30_000,
  );

  beforeAll(async () => {
    plugins = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-fuzz-plugins-")));
    writePlugin(path.join(plugins, "tracker"), "echo", { id: "tracker", kind: "integration" });
    saveJson(stateFile("settings.json"), { theme: "dark" });
    saveJson(stateFile("projects.json"), { projects: [writeProject("lantern")] });
    saveJson(stateFile("state.json"), {
      benches: [makePersistedBench({ id: 3, projectId: "lantern", branch: "bench-3" })],
    });
    child = spawn(process.execPath, ["--import", "tsx", "index.ts"], {
      cwd: SERVER_DIR,
      // A key with no value is not passed on.
      env: {
        ...process.env,
        ROUBO_PRODUCTION: undefined,
        ROUBO_SEED_DIR: undefined,
        ROUBO_PORT: "0",
        ROUBO_USER_PLUGINS_DIR: plugins,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const take = (chunk: Buffer) => void (output += chunk.toString());
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.once("exit", (code, signal) => (ended = `ended with ${signal ?? code}`));
    await waitFor(() => /Roubo running on (\S+)/.test(output), 90_000);
    origin = /Roubo running on (\S+)/.exec(output)?.[1] ?? "";
    // The server listens before it arms its watches, and it arms the one of the
    // state files last. So save a valid file until a line names it, with a pause
    // between two saves that is longer than the settle window.
    let polls = 0;
    await waitFor(() => {
      if (polls++ % 50 === 0) fs.writeFileSync(stateFile(".env"), `HR_FUZZ=${polls}\n`);
      return output.includes(`${path.sep}.env outcome=applied `);
    });
  }, 100_000);

  afterAll(async () => {
    child.kill("SIGTERM");
    await waitFor(() => ended !== undefined);
    fs.rmSync(plugins, { recursive: true, force: true });
  }, 40_000);

  const read = async (route: string) => (await fetch(`${origin}${route}`)).json();

  /** What the server serves of each input. */
  async function served() {
    const { plugins: records } = (await read("/api/plugins")) as {
      plugins: { id: string; status: string; manifest: unknown; pid: number }[];
    };
    const tracker = records.find(({ id }) => id === "tracker");
    return {
      config: await read("/api/projects/lantern/config"),
      settings: await read("/api/settings"),
      projects: ((await read("/api/projects")) as { id: string }[]).map(({ id }) => id),
      benches: ((await read("/api/benches")) as { id: number; branch: string }[]).map(
        ({ id, branch }) => ({ id, branch }),
      ),
      plugin: { status: tracker?.status, manifest: tracker?.manifest, pid: tracker?.pid },
    };
  }

  it(
    `rejects each of ${WRITES} writes to each input, and serves the last good state`,
    async () => {
      const inputs = [
        { file: configFile("lantern"), unit: configFile("lantern") },
        ...["settings.json", "projects.json", "state.json"].map((name) => ({
          file: stateFile(name),
          unit: stateFile(name),
        })),
        {
          file: path.join(plugins, "tracker", "roubo-plugin.yaml"),
          unit: path.join(plugins, "tracker"),
        },
      ].map(({ file, unit }) => ({ file, line: ` path=${fs.realpathSync(unit)} ` }));
      const rejections = (line: string) =>
        output.split("\n").filter((l) => l.includes(line) && l.includes(" outcome=rejected "))
          .length;
      const good = await served();
      expect(good).toMatchObject({
        settings: { theme: "dark" },
        projects: ["lantern"],
        benches: [{ id: 3, branch: "bench-3" }],
        plugin: { status: "enabled" },
      });

      const next = generator(SEED);
      // Each input stays broken while the next ones get their bytes. The order is
      // the one of the case: a save of `roubo.yaml` is refused, and not rejected,
      // while `projects.json` does not name its project.
      for (const { file, line } of inputs) {
        for (let write = 1; write <= WRITES; write += 1) {
          fs.writeFileSync(file, randomBytes(next));
          await waitFor(() => rejections(line) === write);
        }
        expect(await served()).toEqual(good);
      }

      expect(inputs.map(({ line }) => rejections(line))).toEqual(inputs.map(() => WRITES));
      // The process that the test started is the one that answered.
      expect(ended).toBeUndefined();
      process.stdout.write(
        `${JSON.stringify({ kind: "perf-evidence", tc: "HR-TC-051", seed: SEED, writes: WRITES, inputs: inputs.length })}\n`,
      );
    },
    20 * 60_000,
  );
});
