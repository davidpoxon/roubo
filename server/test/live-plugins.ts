// Real plugins for a route test: the plugin manager finds them in the user
// plugins folder, starts them and holds their consent, as in the app.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import { stringify } from "yaml";
import type { PluginManifest } from "@roubo/shared";
import { upsertConsent } from "../services/plugin-consent-state.js";
import * as pluginManager from "../services/plugin-manager.js";
import { PLUGIN_FIXTURES } from "./plugin-roots.js";
import { makeManifest } from "../../shared/test/plugins.js";
import { waitFor } from "./waits.js";

export type LiveManifest = Pick<PluginManifest, "id" | "kind"> & Partial<PluginManifest>;

export interface LivePlugins {
  /** The folder of an installed plugin. */
  dirOf(id: string): string;
  /** Let a plugin end at each start, until the plugin manager gives it up. */
  crash(id: string): Promise<void>;
  /** Start a plugin that crashed or that is disabled. */
  start(id: string): Promise<void>;
}

// The plugins of the test file, each with the program that it runs. The plugin
// manager reads one folder, so all of them go there before it starts.
const installs: { program: string; manifest: LiveManifest }[] = [];
// The same for the plugins that ship with the app, which have a folder of their own.
const shipped: { program: string; manifest: LiveManifest }[] = [];
let root = "";
let bundled = "";
const dirOf = (id: string) => path.join(root, id);
const programFile = (id: string) => path.join(dirOf(id), "index.cjs");

/** The code of a plugin that runs this fixture from any folder. */
export const runProgram = (program: string): string =>
  `require(${JSON.stringify(path.join(PLUGIN_FIXTURES, program, "index.cjs"))});\n`;

function writeProgram(id: string): void {
  const program = installs.find((install) => install.manifest.id === id)?.program;
  if (program === undefined) throw new Error(`the test file did not install ${id}`);
  fs.writeFileSync(programFile(id), runProgram(program));
}

/** The `roubo-plugin.yaml` of a plugin whose code is in `index.cjs`. */
export function manifestYaml(manifest: LiveManifest): string {
  return stringify(
    makeManifest({
      name: manifest.id,
      roubo: "^1.4.0",
      entry: "./index.cjs",
      contractVersion: 1,
      ...manifest,
    } as Partial<PluginManifest>),
  );
}

/** Write the folder of a plugin that runs this fixture, and answer the folder. */
export function writePlugin(dir: string, program: string, manifest: LiveManifest): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "roubo-plugin.yaml"), manifestYaml(manifest));
  fs.writeFileSync(path.join(dir, "index.cjs"), runProgram(program));
  return dir;
}

function startInstalls(): void {
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-live-plugins-"));
    process.env.ROUBO_USER_PLUGINS_DIR = root;
    for (const { program, manifest } of installs) {
      writePlugin(dirOf(manifest.id), program, manifest);
      upsertConsent(manifest.id, []);
    }
    if (shipped.length > 0) {
      bundled = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-shipped-plugins-"));
      process.env.ROUBO_BUNDLED_PLUGINS_DIR = bundled;
      for (const { program, manifest } of shipped) {
        writePlugin(path.join(bundled, manifest.id), program, manifest);
      }
    }
    await pluginManager.initialize({ restartBackoffMs: [1] });
    for (const { manifest } of installs) {
      const { status, lastError } = pluginManager.getRecord(manifest.id) ?? {};
      // A manifest that names its range can ask for a host that this one is not.
      const refused = manifest.roubo !== undefined && status === "incompatible";
      if (status !== "enabled" && !refused) {
        throw new Error(`${manifest.id} is ${status}: ${lastError?.message}`);
      }
    }
  });
  afterAll(async () => {
    await pluginManager.shutdown();
    await pluginManager.__test.flushLogs();
    delete process.env.ROUBO_USER_PLUGINS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
    if (bundled) {
      delete process.env.ROUBO_BUNDLED_PLUGINS_DIR;
      fs.rmSync(bundled, { recursive: true, force: true });
    }
  });
}

/** Let these plugins ship with the app, for all the tests of the file. */
export function useShippedPlugins(program: string, manifests: LiveManifest[]): void {
  if (installs.length + shipped.length === 0) startInstalls();
  shipped.push(...manifests.map((manifest) => ({ program, manifest })));
}

/**
 * Install and start these plugins for all the tests of the file. `program` is
 * the folder of `services/__fixtures__/plugins` with the code that they run.
 */
export function useLivePlugins(program: string, manifests: LiveManifest[]): LivePlugins {
  if (installs.length + shipped.length === 0) startInstalls();
  installs.push(...manifests.map((manifest) => ({ program, manifest })));
  return {
    dirOf,
    async crash(id) {
      const pid = pluginManager.getRecord(id)?.pid;
      if (!pid) throw new Error(`${id} does not run`);
      fs.writeFileSync(programFile(id), "process.exit(1);\n");
      process.kill(pid, "SIGKILL");
      await waitFor(() => pluginManager.getRecord(id)?.status === "errored");
    },
    async start(id) {
      writeProgram(id);
      await pluginManager.restart(id);
    },
  };
}
