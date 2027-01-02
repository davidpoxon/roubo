/**
 * HR-TC-049 (HR-NFR-005): with 20 projects and 20 plugins, and nothing to do for
 * 10 minutes, the server uses less than 1 percent of one core. The server runs in
 * the process of this test, and so does the code of its watch process, so
 * `process.cpuUsage()` is what the two and Vitest use together. The plugins are
 * processes of their own and do not count.
 *
 * The watches of the server hold about 110 entries, over all chokidar instances.
 * Each project and each folder of the app has an instance of its own.
 *
 * Gated by RUN_PERF_HARNESS=1, as each performance harness.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import "../test/fake-network.js";
import type { FSWatcher } from "chokidar";
import type { WatchRequest } from "./watch-process.js";
import { writePlugin } from "../test/live-plugins.js";
import { saveJson, useLiveServer, writeProject } from "../test/live-server.js";
import { quiet } from "../test/waits.js";

const chokidar = vi.hoisted(() => ({ watchers: [] as FSWatcher[] }));

vi.mock("chokidar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("chokidar")>();
  return {
    ...actual,
    watch: (...args: Parameters<typeof actual.watch>) => {
      const watcher = actual.watch(...args);
      chokidar.watchers.push(watcher);
      return watcher;
    },
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    fork: (...args: Parameters<typeof actual.fork>) => {
      if (!String(args[0]).includes("watch-process")) return actual.fork(...args);
      const child = new EventEmitter();
      const serving = import("./watch-process.js").then(({ serveWatches }) =>
        serveWatches((event) => child.emit("message", event)),
      );
      const send = (request: WatchRequest) => void serving.then((take) => take(request));
      return Object.assign(child, { connected: true, send, unref: () => {}, kill: () => true });
    },
  };
});

const RUN = process.env.RUN_PERF_HARNESS === "1";
const COUNT = 20;
const IDLE_MS = 10 * 60_000;
// The work of the start ends before the window opens.
const SETTLE_MS = 20_000;
const BUDGET_PERCENT = 1;
// About 110. A watch that goes into a repository or a plugin folder holds many more.
const WATCHED_ENTRIES = { min: 95, max: 125 };

const ids = (name: string) => Array.from({ length: COUNT }, (_, i) => `${name}-${i + 1}`);

// A run without the gate starts no server.
describe.runIf(RUN)("HR-TC-049: the CPU time of an idle server", () => {
  const server = useLiveServer(({ plugins, stateFile }) => {
    saveJson(stateFile("projects.json"), {
      projects: ids("lantern").map((id, i) => writeProject(id, 41_000 + i * 50)),
    });
    for (const id of ids("idle")) {
      writePlugin(path.join(plugins, id), "echo", { id, kind: "integration" });
    }
  });

  async function read<T>(route: string): Promise<T> {
    return (await (await fetch(`${server.origin}${route}`)).json()) as T;
  }

  async function enabledPlugins(): Promise<number> {
    const { plugins } = await read<{ plugins: { id: string; status: string }[] }>("/api/plugins");
    return plugins.filter(({ id, status }) => id.startsWith("idle-") && status === "enabled")
      .length;
  }

  it(
    "20 projects and 20 plugins cost an idle server less than 1 percent of one core",
    async () => {
      expect(await read<unknown[]>("/api/projects")).toHaveLength(COUNT);
      expect(await enabledPlugins()).toBe(COUNT);
      await quiet({ settleMs: SETTLE_MS });

      const start = process.hrtime.bigint();
      const before = process.cpuUsage();
      await quiet({ settleMs: IDLE_MS });
      const used = process.cpuUsage(before);
      const elapsedMicros = Number(process.hrtime.bigint() - start) / 1_000;
      const percent = (100 * (used.user + used.system)) / elapsedMicros;

      const open = chokidar.watchers.filter((watcher) => !watcher.closed);
      const entries = open.flatMap((watcher) => Object.values(watcher.getWatched()).flat());
      process.stdout.write(
        `${JSON.stringify({
          kind: "perf-evidence",
          tc: "HR-TC-049",
          projects: COUNT,
          plugins: COUNT,
          idleMs: IDLE_MS,
          cpuPercentOfOneCore: percent,
          chokidarInstances: open.length,
          watchedEntries: entries.length,
        })}\n`,
      );

      expect(percent).toBeLessThan(BUDGET_PERCENT);
      expect(entries.length).toBeGreaterThanOrEqual(WATCHED_ENTRIES.min);
      expect(entries.length).toBeLessThanOrEqual(WATCHED_ENTRIES.max);
      // The plugins that the server held did not stop in the window.
      expect(await enabledPlugins()).toBe(COUNT);
    },
    IDLE_MS + SETTLE_MS + 60_000,
  );
});
