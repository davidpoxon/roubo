/**
 * HR-TC-020 (HR-NFR-003): the CPU use of the server returns to idle within 5 s of
 * the end of a recursive copy of a plugin with `node_modules`. The server runs in
 * the process of this test, so `process.cpuUsage()` is what the server and Vitest
 * use together. That the copy registers one time is in plugin-dir-watch.int.test.ts.
 *
 * Gated by RUN_PERF_HARNESS=1, as each performance harness.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../test/fake-network.js";
import { writePlugin } from "../test/live-plugins.js";
import { useLiveServer } from "../test/live-server.js";
import { quiet } from "../test/waits.js";

const RUN = process.env.RUN_PERF_HARNESS === "1";
const ID = "slow-copy";
const PACKAGES = 100;
const FILES_PER_PACKAGE = 20;
const BATCH = 10;
const IDLE_AFTER_MS = 5_000;
const WINDOW_MS = 5_000;
// An idle server uses less than 1 percent of a core over 10 minutes (HR-TC-049). One
// tick of its 5 s poll weighs more in a window of 5 s.
const IDLE_PERCENT = 5;

async function cpuPercent(ms: number): Promise<number> {
  const start = process.hrtime.bigint();
  const before = process.cpuUsage();
  await quiet({ settleMs: ms });
  const used = process.cpuUsage(before);
  return (100 * (used.user + used.system)) / (Number(process.hrtime.bigint() - start) / 1_000);
}

// A run without the gate starts no server.
describe.runIf(RUN)("HR-TC-020: the CPU time of the server after a copy of a plugin", () => {
  const server = useLiveServer();
  let source = "";

  beforeAll(() => {
    source = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-copy-source-"));
    writePlugin(source, "echo", { id: ID, kind: "integration" });
    for (let i = 0; i < PACKAGES; i++) {
      const dir = path.join(source, "node_modules", `dep-${i}`);
      fs.mkdirSync(dir, { recursive: true });
      for (let j = 0; j < FILES_PER_PACKAGE; j++) {
        fs.writeFileSync(path.join(dir, `file-${j}.js`), `module.exports = ${j};\n`);
      }
    }
  });
  afterAll(() => fs.rmSync(source, { recursive: true, force: true }));

  async function status(): Promise<string | undefined> {
    const answer = await fetch(`${server.origin}/api/plugins`);
    const { plugins } = (await answer.json()) as { plugins: { id: string; status: string }[] };
    return plugins.find(({ id }) => id === ID)?.status;
  }

  it("is that of an idle server 5 s after the end of the copy", async () => {
    // Package by package, so that the copy takes longer than one look of the watch.
    const target = path.join(server.plugins, ID);
    const copy = (name: string) =>
      fs.promises.cp(path.join(source, name), path.join(target, name), { recursive: true });
    for (const name of ["roubo-plugin.yaml", "index.cjs"]) await copy(name);
    const startedAt = process.cpuUsage();
    for (let i = 0; i < PACKAGES; i += BATCH) {
      for (let j = i; j < i + BATCH; j++) await copy(path.join("node_modules", `dep-${j}`));
      await quiet({ settleMs: 100 });
    }
    const copied = process.cpuUsage(startedAt);

    await quiet({ settleMs: IDLE_AFTER_MS });
    const percent = await cpuPercent(WINDOW_MS);

    process.stdout.write(
      `${JSON.stringify({
        kind: "perf-evidence",
        tc: "HR-TC-020",
        files: PACKAGES * FILES_PER_PACKAGE,
        copyCpuMs: Math.round((copied.user + copied.system) / 1_000),
        idleAfterMs: IDLE_AFTER_MS,
        windowMs: WINDOW_MS,
        cpuPercentOfOneCore: percent,
      })}\n`,
    );
    expect(await status()).toBe("enabled");
    expect(percent).toBeLessThan(IDLE_PERCENT);
  }, 60_000);
});
