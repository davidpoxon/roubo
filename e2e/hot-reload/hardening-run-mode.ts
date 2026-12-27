// Which Roubo the browser tests drive (HR-TC-053). E2E_RUN_MODE names it:
//
//   - `built`, the default: the built server, which also serves the built client.
//   - `dev`: the two processes of `npm run dev`, which are the server and the client
//     from their sources, for each worker.
//   - `packaged`: the server and the client in the packaged app of macOS, run by the
//     executable of the app. Its state is in `~/.roubo`, below the home directory
//     that the run made. The tests open the page in Chromium and not in the window of
//     the app.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkerServer } from "../worker-servers.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKAGES = path.join(REPO_ROOT, "electron", "out");

interface ServerProcess {
  command: string;
  /** Playwright waits until this address answers. */
  url: string;
  env: Record<string, string>;
}

interface RunMode {
  /** The address that the tests open. */
  baseUrl(server: WorkerServer): string;
  /** What Playwright starts for the worker. */
  processes(server: WorkerServer): ServerProcess[];
}

// The check stops the run when the build is not of the code here (#2112).
const afterBuildCheck = (command: string) => `node scripts/check-e2e-build.mjs && ${command}`;

// `ROUBO_PRODUCTION` comes from the terminal of a released app (issue #877). The
// server would then use `<home>/.roubo`, and it refuses to start with ROUBO_E2E.
// Every reader checks for a value, so an empty text overrides the inherited one.
const NOT_PRODUCTION = { ROUBO_PRODUCTION: "" };

const devClientPort = ({ port }: WorkerServer) => port + 100;

/** The executable of the packaged app, and the server inside it. */
function packagedApp(): { executable: string; entry: string } {
  const folder = fs.existsSync(PACKAGES)
    ? fs.readdirSync(PACKAGES).find((name) => name.startsWith("Roubo-darwin-"))
    : undefined;
  if (folder === undefined) {
    throw new Error(
      `E2E_RUN_MODE=packaged needs a packaged app in ${PACKAGES}. docs/development.md says how to make it.`,
    );
  }
  const contents = path.join(PACKAGES, folder, "Roubo.app", "Contents");
  const archive = path.join(contents, "Resources", "app.asar");
  // The build check does not look at the package, which holds a copy of the build.
  const packagedAt = fs.statSync(archive).mtimeMs;
  for (const output of ["server/dist/index.js", "client/dist/index.html"]) {
    const built = fs.statSync(path.join(REPO_ROOT, output), { throwIfNoEntry: false });
    if (built !== undefined && built.mtimeMs > packagedAt) {
      throw new Error(`The packaged app is older than ${output}. Package the app again.`);
    }
  }
  return {
    executable: path.join(contents, "MacOS", "roubo"),
    entry: path.join(archive, "resources", "server", "dist", "index.js"),
  };
}

/** Let a test find the state of the packaged app where it finds that of each other server. */
function linkDevState(home: string): void {
  const link = path.join(home, ".roubo-dev", path.basename(REPO_ROOT));
  if (fs.existsSync(link)) return;
  const state = path.join(home, ".roubo");
  for (const dir of [state, path.dirname(link)]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(state, link);
}

const MODES: Record<string, RunMode> = {
  built: {
    baseUrl: ({ baseUrl }) => baseUrl,
    processes: ({ baseUrl }) => [
      {
        command: afterBuildCheck("npm run start -w server"),
        url: baseUrl,
        env: NOT_PRODUCTION,
      },
    ],
  },
  dev: {
    baseUrl: (server) => `http://127.0.0.1:${devClientPort(server)}`,
    processes: (server) => [
      {
        // The stub plugins run from their build in this mode too.
        command: afterBuildCheck("npm run dev:server"),
        url: `${server.baseUrl}/api/projects`,
        env: NOT_PRODUCTION,
      },
      {
        command:
          "npm run dev:client -- -- --config ../e2e/hot-reload/hardening-dev-client.config.ts",
        url: `http://127.0.0.1:${devClientPort(server)}`,
        env: { DEV_PORT: String(devClientPort(server)), DEV_API_PORT: String(server.port) },
      },
    ],
  },
  packaged: {
    baseUrl: ({ baseUrl }) => baseUrl,
    processes: ({ baseUrl, home }) => {
      const { executable, entry } = packagedApp();
      linkDevState(home);
      return [
        {
          command: afterBuildCheck(`"${executable}" "${entry}"`),
          url: baseUrl,
          env: {
            ELECTRON_RUN_AS_NODE: "1",
            // The app sets it for itself. The server accepts it from an e2e run
            // only with the second one, and only in a home that the run made.
            ROUBO_PRODUCTION: "1",
            ROUBO_E2E_PACKAGED: "1",
          },
        },
      ];
    },
  },
};

function runMode(name: string): RunMode {
  if (!Object.hasOwn(MODES, name)) {
    throw new Error(`E2E_RUN_MODE must be ${Object.keys(MODES).join(", ")}, not "${name}".`);
  }
  return MODES[name];
}

export const RUN_MODE = runMode(process.env.E2E_RUN_MODE || "built");
