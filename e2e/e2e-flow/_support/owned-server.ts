import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A Roubo server that one spec owns, on a home directory of its own.
//
// The server of a Playwright worker starts one time and `/test/__reset` clears
// its state. A journey about the first start of the app (IP-TC-158) needs the
// opposite: state that is on disk before the server starts, and a second start
// on the same state. So the spec writes a home directory, starts the built
// server on it, and starts it again.
//
// A journey that needs a server with a setting of its own (IP-TC-156, which
// points the GitHub sign-in at a local fake) owns its server for that reason.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SERVER_DIR = path.join(REPO_ROOT, "server");
const BUNDLED_PLUGINS_DIR = path.join(REPO_ROOT, "e2e", "fixtures", "bundled-overlays");
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

export interface OwnedHome {
  /** The home directory of the server. */
  home: string;
  /** Where the server keeps its state: the `~/.roubo` of a released app. */
  stateDir: string;
  remove(): void;
}

export interface OwnedServer {
  baseUrl: string;
  /** What the server wrote to its log until now. */
  output(): string;
  stop(): Promise<void>;
}

export function makeOwnedHome(): OwnedHome {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-e2e-home-")));
  // A server that is not the released app keeps its state under
  // ~/.roubo-dev/<the name of its checkout> (server/services/state.ts).
  const stateDir = path.join(home, ".roubo-dev", path.basename(REPO_ROOT));
  fs.mkdirSync(stateDir, { recursive: true });
  return {
    home,
    stateDir,
    remove: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("no free port"));
      });
    });
  });
}

/**
 * Start the built server on `home`, and wait until it answers. `env` adds to
 * the environment of the server.
 */
export async function startOwnedServer(
  owned: OwnedHome,
  env: Record<string, string> = {},
): Promise<OwnedServer> {
  const port = await freePort();
  const baseUrl = `http://localhost:${port}`;
  const userPluginsDir = path.join(owned.home, "plugins");
  fs.mkdirSync(userPluginsDir, { recursive: true });

  const child = spawn(process.execPath, ["dist/index.js"], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      HOME: owned.home,
      USERPROFILE: owned.home,
      ROUBO_PORT: String(port),
      // The in-memory keyring and the /test routes. The bundled plugins are the
      // e2e overlays, so no start of this server reaches a real service.
      ROUBO_E2E: "1",
      ROUBO_BUNDLED_PLUGINS_DIR: BUNDLED_PLUGINS_DIR,
      ROUBO_USER_PLUGINS_DIR: userPluginsDir,
      // A terminal of a released app can carry these (#877).
      ROUBO_PRODUCTION: "",
      ROUBO_SEED_DIR: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  let exitCode: number | null | undefined;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", (code) => {
      exitCode = code;
      resolve();
    });
  });

  const stop = async (): Promise<void> => {
    if (exitCode !== undefined) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  };

  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    if (exitCode !== undefined) {
      throw new Error(`The owned server exited with code ${exitCode} at start:\n${output}`);
    }
    const answered = await fetch(`${baseUrl}/api/system/status`).then(
      (res) => res.ok,
      () => false,
    );
    if (answered) return { baseUrl, output: () => output, stop };
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`The owned server did not answer in ${START_TIMEOUT_MS} ms:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
