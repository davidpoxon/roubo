import "./test/fake-network.js";
import { saveJson, useLiveServer, writeProject } from "./test/live-server.js";
import { expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const forked = vi.hoisted(() => [] as { file: string; child: ChildProcess }[]);

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const fork = (...args: Parameters<typeof actual.fork>) => {
    const child = actual.fork(...args);
    forked.push({ file: String(args[0]), child });
    return child;
  };
  return { ...actual, fork };
});

const server = useLiveServer((live) => {
  const project = writeProject("lantern");
  fs.mkdirSync(path.join(project.repoPath, ".roubo", "jigs"));
  saveJson(live.stateFile("projects.json"), { projects: [project] });
});

// On macOS the close of a directory watch blocks its process, for seconds when the file
// event service is busy, and the end of the desktop app closes each watch of its process
// (#2350, #2388).
it("holds no file watch of its own, and ends the process that holds them at a shutdown", async () => {
  const watchProcesses = forked.filter(({ file }) => file.includes("watch-process"));
  expect(watchProcesses).toHaveLength(1);
  const [{ child: watchProcess }] = watchProcesses;
  const ended = new Promise((resolve) =>
    watchProcess.once("exit", (_code, signal) => resolve(signal)),
  );
  expect(process.getActiveResourcesInfo()).not.toContain("FSEventWrap");
  expect(watchProcess.exitCode).toBeNull();

  await server.stop();

  // No signal that the process handles: an exit of its own would close each watch.
  expect(await ended).toBe("SIGKILL");
});
