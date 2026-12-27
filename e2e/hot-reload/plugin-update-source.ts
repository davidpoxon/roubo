// The marketplace source of the HR-TC-012 journey: a catalog with the `database`
// plugin, and the release that its entry names.
//
// The entries of the first-party e2e catalog have no real digest, so the app
// refuses to install one. A registered source has a digest for each release, and
// the app downloads, unpacks and checks it as it does for a user. The source is
// plain HTTP on the loopback address, which a registration permits with
// `allowHttp`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, type APIRequestContext } from "@playwright/test";
import type { MarketplaceCatalogEntry } from "@roubo/shared";
import { WORKER_SERVER } from "../worker-servers.js";

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "hot-reload-plugin-update",
);

/** The compose file of the database, for the fixture project to commit. */
export const COMPOSE_FIXTURE = path.join(FIXTURE, "docker-compose.yml");

export const PLUGIN_ID = "database";

export interface PluginSource {
  /** Serve a new release of the plugin, and have the app read the catalog again. */
  release(request: APIRequestContext, version: string): Promise<void>;
  stop(): Promise<void>;
}

/** The files of one release, by name. */
function packageFiles(version: string): Record<string, string> {
  const manifest = fs.readFileSync(path.join(FIXTURE, "database-plugin.yaml"), "utf-8");
  const runtime = pathToFileURL(path.join(FIXTURE, "database-runtime.mjs")).href;
  return {
    "index.mjs": `import ${JSON.stringify(runtime)};\n`,
    "roubo-plugin.yaml": manifest.replace(/^version: .*$/m, `version: ${version}`),
  };
}

/** The digest that the installer compares: each name and its content, by name. */
function digestOf(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const name of Object.keys(files).sort()) hash.update(`${name}\0${files[name]}\0`);
  return `sha256-${hash.digest("hex")}`;
}

/** Start the source. It serves no plugin until its first release. */
export async function startPluginSource(): Promise<PluginSource> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-e2e-plugin-source-"));
  let entries: MarketplaceCatalogEntry[] = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/catalog.json") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ entries }));
      return;
    }
    const archive = path.join(root, path.basename(req.url ?? ""));
    if (!archive.endsWith(".tgz") || !fs.existsSync(archive)) {
      res.writeHead(404).end();
      return;
    }
    res.end(fs.readFileSync(archive));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    async release(request, version) {
      const files = packageFiles(version);
      const dir = path.join(root, version);
      fs.mkdirSync(dir);
      for (const [name, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, name), text);
      }
      const archive = `${PLUGIN_ID}-${version}.tgz`;
      execFileSync("tar", ["-czf", path.join(root, archive), "-C", dir, ...Object.keys(files)], {
        // Without it, the tar of macOS adds a file for the attributes of each file.
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
      entries = [
        {
          id: PLUGIN_ID,
          name: "Database",
          kind: "component",
          version,
          summary: "The database plugin of the HR-TC-012 journey.",
          source: { type: "release", assetUrl: `${origin}/${archive}` },
          provenance: `e2e@${PLUGIN_ID}`,
          integrity: digestOf(files),
          verified: false,
        },
      ];
      // The app keeps a catalog for a minute. A registration drops the kept one,
      // also when the source is registered already, which answers 409.
      const registered = await request.post("/api/marketplace/sources", {
        data: { url: `${origin}/catalog.json`, allowHttp: true },
      });
      expect([201, 409], "precondition: register the plugin source").toContain(registered.status());
    },
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * Take `database` out of the first-party catalog of the server under test, by
 * making that catalog unreachable with no copy of it on disk. Two sources with
 * one plugin id make the app ask which one to update from, and the case has one
 * catalog. POST /test/__reset makes the catalog reachable again.
 */
export async function emptyFirstPartyCatalog(request: APIRequestContext): Promise<void> {
  const states = path.join(WORKER_SERVER.home, ".roubo-dev");
  for (const checkout of fs.readdirSync(states)) {
    fs.rmSync(path.join(states, checkout, "marketplace"), { recursive: true, force: true });
  }
  const res = await request.post("/test/__set-marketplace-reachable", {
    data: { reachable: false },
  });
  expect(res.status(), "precondition: the first-party catalog is unreachable").toBe(200);
}

/**
 * Give the server under test the Docker settings of the user. Its home directory
 * is its own, and Docker looks there for the `compose` command and for the
 * address of the daemon, which Docker Desktop keeps in the home of the user.
 */
export function linkDockerSettings(): void {
  const settings = path.join(os.homedir(), ".docker");
  const link = path.join(WORKER_SERVER.home, ".docker");
  if (fs.existsSync(settings) && !fs.existsSync(link)) {
    fs.symlinkSync(settings, link, "junction");
  }
}

/** Uninstall the plugin. A reset does not remove an installed plugin. */
export async function uninstallPlugin(request: APIRequestContext): Promise<void> {
  const removed = await request.delete(`/api/plugins/${PLUGIN_ID}`);
  expect([200, 404], `DELETE /api/plugins/${PLUGIN_ID}: ${await removed.text()}`).toContain(
    removed.status(),
  );
  fs.rmSync(path.join(WORKER_SERVER.plugins, PLUGIN_ID), { recursive: true, force: true });
}

/** Install the plugin from the marketplace, as a user does, and turn it on. */
export async function installPlugin(request: APIRequestContext): Promise<void> {
  const preview = await request.post(`/api/marketplace/plugins/${PLUGIN_ID}/install`, { data: {} });
  expect(preview.status(), `precondition: install ${PLUGIN_ID}: ${await preview.text()}`).toBe(200);
  const { stagingToken } = (await preview.json()) as { stagingToken: string };
  // The confirm also records the consent.
  const confirm = await request.post(`/api/plugins/install/${stagingToken}/confirm`, { data: {} });
  expect(confirm.status(), `precondition: confirm ${PLUGIN_ID}: ${await confirm.text()}`).toBe(201);
  const enable = await request.post(`/api/plugins/${PLUGIN_ID}/enable`);
  expect(enable.status(), `precondition: enable ${PLUGIN_ID}: ${await enable.text()}`).toBe(204);
}
