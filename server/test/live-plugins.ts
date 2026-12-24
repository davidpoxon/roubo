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
import { makeManifest } from "./plugins.js";

export type LiveManifest = Pick<PluginManifest, "id" | "kind"> & Partial<PluginManifest>;

export interface LivePlugins {
  /** The folder of an installed plugin. */
  dirOf(id: string): string;
}

// The plugins of the test file, each with the program that it runs. The plugin
// manager reads one folder, so all of them go there before it starts.
const installs: { program: string; manifest: LiveManifest }[] = [];
let root = "";
const dirOf = (id: string) => path.join(root, id);

function startInstalls(): void {
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-live-plugins-"));
    process.env.ROUBO_USER_PLUGINS_DIR = root;
    for (const { program, manifest } of installs) {
      const entry = path.join(PLUGIN_FIXTURES, program, "index.cjs");
      fs.mkdirSync(dirOf(manifest.id));
      fs.writeFileSync(
        path.join(dirOf(manifest.id), "roubo-plugin.yaml"),
        stringify(
          makeManifest({
            name: manifest.id,
            roubo: "^1.4.0",
            entry: "./index.cjs",
            contractVersion: 1,
            ...manifest,
          } as Partial<PluginManifest>),
        ),
      );
      fs.writeFileSync(
        path.join(dirOf(manifest.id), "index.cjs"),
        `require(${JSON.stringify(entry)});\n`,
      );
      upsertConsent(manifest.id, []);
    }
    await pluginManager.initialize();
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
  });
}

/**
 * Install and start these plugins for all the tests of the file. `program` is
 * the folder of `services/__fixtures__/plugins` with the code that they run.
 */
export function useLivePlugins(program: string, manifests: LiveManifest[]): LivePlugins {
  if (installs.length === 0) startInstalls();
  installs.push(...manifests.map((manifest) => ({ program, manifest })));
  return { dirOf };
}
