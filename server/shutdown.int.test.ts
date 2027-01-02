import "./test/fake-network.js";
import { saveJson, useLiveServer, writeProject } from "./test/live-server.js";
import { expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const openWatches = () =>
  process.getActiveResourcesInfo().filter((resource) => resource === "FSEventWrap").length;

const server = useLiveServer((live) => {
  const project = writeProject("lantern");
  fs.mkdirSync(path.join(project.repoPath, ".roubo", "jigs"));
  saveJson(live.stateFile("projects.json"), { projects: [project] });
});

// On macOS the close of a directory watch blocks the process, for seconds when the file
// event service is busy, and the end of the process frees the watches at once (#2350).
it("closes no file watch at a shutdown", async () => {
  const probe = fs.watch(server.plugins);
  const close = vi.spyOn(Object.getPrototypeOf(probe) as fs.FSWatcher, "close");
  probe.close();
  expect(close).toHaveBeenCalledOnce();
  const open = openWatches();

  await server.stop();

  expect(open).toBeGreaterThan(1);
  expect(close).toHaveBeenCalledOnce();
});
