// The whole server in the test process, as `npm start` starts it: every service,
// every watch of a file and the HTTP routes. Its state directory is below the home
// that `setup-home.ts` gives each test file. The keychain is always the stand-in,
// which this module loads before the server: a save of `auth.json` writes to it.
// Import `fake-network.ts` before this module when the test needs no network.
import { keychain } from "./live-keychain.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach } from "vitest";
import type { RouboConfig } from "@roubo/shared";
import { allowConsole } from "../../shared/test/console.js";
import { startServer, type ServerHandle } from "../index.js";
import * as credentialStore from "../services/credential-store.js";
import { getRouboDir } from "../services/state.js";
import { writeConfig } from "./live-projects.js";

export interface LiveServer {
  /** The address of the server. */
  origin: string;
  /** The user plugins folder. */
  plugins: string;
  /** The path of a state file, such as `settings.json`. */
  stateFile(name: string): string;
  /** Stop the server, as a quit does. */
  stop(): Promise<void>;
  /** Start the server again after a stop, on a new port. */
  start(): Promise<void>;
}

/** The folder that holds the project `id`: `~/Developer/<id>`. */
export const projectFolder = (id: string): string => path.join(os.homedir(), "Developer", id);

/** The `roubo.yaml` of the project `id`. */
export const configFile = (id: string): string =>
  path.join(projectFolder(id), ".roubo", "roubo.yaml");

/** Write the folder of a project, and answer its entry in `projects.json`. */
export function writeProject(
  id: string,
  base = 41_000,
  config: Partial<RouboConfig> = {},
): { id: string; repoPath: string } {
  writeConfig(projectFolder(id), id, { ports: { frontend: { base } }, ...config });
  return { id, repoPath: projectFolder(id) };
}

/** Write a JSON file whole, as an editor saves it. */
export function saveJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// The server names each step of its start, and each watch what it did.
function allowRoutineLines(): void {
  allowConsole(
    "log",
    /^(Initializing|Running migration check|Migration: bumped|State format: step |Sweeping|Reconciling|Loading persisted|Starting|Roubo running on|\[plugin-manager\] held for consent at launch)/,
  );
  allowConsole("info", /^\[(input-watcher|plugin-manager|plugin-dir-watch|state-dir-watch)\] /);
  // With no network and no GitHub plugin, the start can read neither.
  allowConsole("warn", /^marketplace: catalog fetch failed, /);
  allowConsole("warn", /^\[derive-github-sources\] derivation failed for project /);
}

// A module that loads the credential store before the stand-in gives the server the
// real keychain, and the server deletes and writes secrets there.
async function requireKeychainStandIn(): Promise<void> {
  keychain.hold("live-server", "probe", "stand-in");
  if ((await credentialStore.get("live-server", "probe")) !== "stand-in") {
    throw new Error("Import live-keychain.ts first: the server would use the real keychain.");
  }
}

/**
 * Start one server for all the tests of the file. `prepare` writes what is on the
 * disk before the start.
 */
export function useLiveServer(prepare: (server: LiveServer) => void = () => {}): LiveServer {
  const server: LiveServer = {
    origin: "",
    plugins: "",
    stateFile: (name) => path.join(getRouboDir(), name),
    stop: async () => handle?.shutdown(),
    start: async () => {
      handle = await startServer({ port: 0 });
      server.origin = `http://127.0.0.1:${handle.port}`;
    },
  };
  let handle: ServerHandle | undefined;
  beforeAll(async () => {
    allowRoutineLines();
    await requireKeychainStandIn();
    server.plugins = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "roubo-live-server-plugins-")),
    );
    process.env.ROUBO_USER_PLUGINS_DIR = server.plugins;
    prepare(server);
    await server.start();
  }, 60_000);
  beforeEach(allowRoutineLines);
  afterAll(async () => {
    allowRoutineLines();
    await server.stop();
    delete process.env.ROUBO_USER_PLUGINS_DIR;
    fs.rmSync(server.plugins, { recursive: true, force: true });
  });
  return server;
}
