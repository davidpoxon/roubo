import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// One Roubo server for each Playwright worker (#1974), so that spec files can
// run at the same time. Each spec calls POST /test/__reset, which wipes the
// state of its server, so two specs cannot share one.
//
// A worker and its server have a port and three directories of their own:
//
//   - `home` holds the state of the server. It is never the home of the
//     developer (#1839): the server resolves its state directory from the home
//     directory, and a reset with the home of the developer would remove the
//     registered projects and benches of the developer. /test/__reset refuses
//     that directory.
//   - `tmp` is the temp directory. It holds the files that a spec and the stub
//     agents find at a fixed name (agent-plugins/_support/*-path.mjs), and the
//     fixture projects of the server.
//   - `plugins` is where the server finds the user plugins, installs one, and
//     writes the logs of all. It has a link to each plugin of e2e/fixtures. The
//     logs of a plugin go to `plugins/<its id>/logs`, so no link has the id of a
//     plugin as its name: the logs would go through it into the repository.
//
// Playwright loads the config, and so this file, in the runner and again in each
// worker. The runner makes the directories, removes them when it exits, and
// hands their path to the workers in the environment. Playwright gives each
// worker its number in TEST_PARALLEL_INDEX before it loads the config.

export interface WorkerServer {
  port: number;
  baseUrl: string;
  home: string;
  tmp: string;
  plugins: string;
}

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const FIRST_PORT = Number(process.env.E2E_SERVER_PORT ?? 3336);

/** How many spec files run at the same time, each with a server of its own. */
export const WORKERS = workerCount(process.env.E2E_WORKERS || "2");

/** The server of each worker, in the order of the worker numbers. */
export const WORKER_SERVERS: readonly WorkerServer[] = serversIn(
  process.env.ROUBO_E2E_HOME || makeRunDir(),
);

/** The server of this worker. The runner, which runs no test, gets the first. */
export const WORKER_SERVER = ownServer(process.env.TEST_PARALLEL_INDEX);

function workerCount(asked: string): number {
  const count = Number(asked);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`E2E_WORKERS must be a whole number from 1, not "${asked}".`);
  }
  return count;
}

function serversIn(runDir: string): WorkerServer[] {
  return Array.from({ length: WORKERS }, (_, index) => {
    const own = path.join(runDir, String(index));
    return {
      port: FIRST_PORT + index,
      baseUrl: `http://localhost:${FIRST_PORT + index}`,
      home: path.join(own, "home"),
      tmp: path.join(own, "tmp"),
      plugins: path.join(own, "plugins"),
    };
  });
}

function makeRunDir(): string {
  // The real path: the temp directory of macOS is behind a link, and a home
  // directory is not.
  const runDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-e2e-")));
  process.env.ROUBO_E2E_HOME = runDir;
  process.on("exit", () => {
    fs.rmSync(runDir, { recursive: true, force: true });
  });
  const stubs = fs
    .readdirSync(FIXTURES)
    .filter((name) => fs.existsSync(path.join(FIXTURES, name, "roubo-plugin.yaml")));
  for (const { home, tmp, plugins } of serversIn(runDir)) {
    for (const dir of [home, tmp, plugins]) fs.mkdirSync(dir, { recursive: true });
    // A junction, because Windows lets every account make one.
    for (const name of stubs) {
      fs.symlinkSync(path.join(FIXTURES, name), path.join(plugins, `link-${name}`), "junction");
    }
  }
  return runDir;
}

function ownServer(index: string | undefined): WorkerServer {
  const own = WORKER_SERVERS[Number(index ?? 0)];
  if (own === undefined) {
    throw new Error(
      `Worker ${index} has no server: this run started ${WORKERS}. Set the number of workers with E2E_WORKERS, not with --workers.`,
    );
  }
  // A path that a spec builds from the temp directory is then the one that the
  // server and its stub agents build.
  if (index !== undefined) {
    for (const name of ["TMPDIR", "TMP", "TEMP"]) process.env[name] = own.tmp;
  }
  return own;
}
