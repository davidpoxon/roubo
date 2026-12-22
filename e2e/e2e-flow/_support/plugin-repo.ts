import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext } from "@playwright/test";

// A community plugin repository for the install journeys (IP-TC-159,
// IP-TC-160), and the git server that the app clones it from.
//
// The install flow takes a git URL and refuses a `file://` URL and a path, so a
// journey that installs "from a git URL" needs a real git server. `git daemon`
// serves the repository over `git://127.0.0.1:<port>/`, which the URL check of
// the installer accepts and which supports the shallow clone that it runs.
//
// The repository holds a manifest and a one-line entry that runs the e2e stub,
// as the other stub fixtures do. The entry resolves after the install, because
// the app installs a plugin as a sibling of the stub under the e2e user plugin
// directory (`e2e/fixtures/`, see playwright.config.ts).

/** The directory that the e2e server takes user plugins from. */
const USER_PLUGINS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../fixtures",
);

/** The id, the name and the version of the community plugin. */
export const COMMUNITY_PLUGIN = {
  id: "acme-custom",
  name: "Acme Tracker",
  version: "1.0.0",
  host: "tracker.acme.example",
  slot: "token",
  slotScope: "read",
  slotDescription: "Reads the issues of Acme Tracker.",
  tokenFieldTitle: "Personal access token",
} as const;

const MANIFEST = `id: ${COMMUNITY_PLUGIN.id}
name: ${COMMUNITY_PLUGIN.name}
version: ${COMMUNITY_PLUGIN.version}
description: Community plugin of the install journeys. Runs the e2e stub. Not for production.
kind: integration
roubo: ^1.0.0
entry: ./index.mjs
configSchema:
  type: object
  required:
    - ${COMMUNITY_PLUGIN.slot}
  properties:
    ${COMMUNITY_PLUGIN.slot}:
      type: string
      title: ${COMMUNITY_PLUGIN.tokenFieldTitle}
      format: password
    sources:
      type: array
      items:
        type: object
        required:
          - kind
          - externalId
        properties:
          kind:
            type: string
          externalId:
            type: string
permissions:
  network:
    hosts:
      - ${COMMUNITY_PLUGIN.host}
  credentials:
    slots:
      - slot: ${COMMUNITY_PLUGIN.slot}
        scope: ${COMMUNITY_PLUGIN.slotScope}
        description: ${COMMUNITY_PLUGIN.slotDescription}
  filesystem:
    paths: []
  processes: false
`;

const ENTRY = `import "../stubbed-plugin/dist/index.js";\n`;

export interface ServedPluginRepo {
  /** The git URL of the repository. */
  url: string;
  /** Stop the git server and remove the repository. */
  stop(): Promise<void>;
}

function git(cwd: string, args: string[]): void {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Roubo e2e",
      "-c",
      "user.email=e2e@roubo.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "pipe" },
  );
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address() as net.AddressInfo;
      probe.close(() => resolve(address.port));
    });
  });
}

async function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Write the community plugin to a new repository and serve it with `git daemon`. */
export async function servePluginRepo(): Promise<ServedPluginRepo> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-e2e-plugin-repo-")));
  const repo = path.join(root, COMMUNITY_PLUGIN.id);
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "roubo-plugin.yaml"), MANIFEST);
  fs.writeFileSync(path.join(repo, "index.mjs"), ENTRY);
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  git(repo, ["add", "roubo-plugin.yaml", "index.mjs"]);
  git(repo, ["commit", "--quiet", "--message", "Acme Tracker 1.0.0"]);

  // The daemon program itself, and not `git daemon`: one process to stop.
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf-8" }).trim();
  const port = await freePort();
  const daemon: ChildProcess = spawn(
    path.join(execPath, "git-daemon"),
    [
      "--reuseaddr",
      "--listen=127.0.0.1",
      `--port=${port}`,
      `--base-path=${root}`,
      "--export-all",
      root,
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise<void>((resolve) => daemon.once("exit", () => resolve()));
  await expect
    .poll(() => accepts(port), { message: "the git server accepts a connection", timeout: 10_000 })
    .toBe(true);

  return {
    url: `git://127.0.0.1:${port}/${COMMUNITY_PLUGIN.id}`,
    async stop() {
      daemon.kill("SIGTERM");
      await exited;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * Take the community plugin out of the app and out of the user plugin
 * directory, so that each run starts with it not installed. An install leaves
 * the plugin in `e2e/fixtures/<id>`, POST /test/__reset does not remove it, and
 * a directory that a stopped run left there refuses the next install.
 *
 * Call it after POST /test/__reset: the app refuses to uninstall a plugin that
 * a project still uses.
 */
export async function removeCommunityPlugin(request: APIRequestContext): Promise<void> {
  const listed = await request.get("/api/plugins");
  expect(listed.status(), "GET /api/plugins").toBe(200);
  const { plugins } = (await listed.json()) as { plugins: { id: string }[] };
  const refused: string[] = [];
  for (const plugin of plugins.filter((each) => each.id === COMMUNITY_PLUGIN.id)) {
    const removed = await request.delete(`/api/plugins/${plugin.id}`);
    refused.push(...(removed.ok() ? [] : [`${removed.status()} ${await removed.text()}`]));
  }
  expect(refused, `DELETE /api/plugins/${COMMUNITY_PLUGIN.id}`).toEqual([]);
  fs.rmSync(path.join(USER_PLUGINS_DIR, COMMUNITY_PLUGIN.id), { recursive: true, force: true });
}
