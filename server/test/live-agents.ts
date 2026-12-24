// Real agent plugins for a route test: the plugin manager finds them in the user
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

export type AgentManifest = Pick<PluginManifest, "id"> & Partial<PluginManifest>;

/** Install and start these agents for all the tests of the file. */
export function useLiveAgents(manifests: AgentManifest[]): void {
  let root = "";
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-live-agents-"));
    process.env.ROUBO_USER_PLUGINS_DIR = root;
    const program = path.join(PLUGIN_FIXTURES, "agent-echo", "index.cjs");
    for (const manifest of manifests) {
      const dir = path.join(root, manifest.id);
      fs.mkdirSync(dir);
      fs.writeFileSync(
        path.join(dir, "roubo-plugin.yaml"),
        stringify({
          name: manifest.id,
          version: "1.0.0",
          description: "An agent of a test",
          kind: "agent",
          roubo: "^1.4.0",
          entry: "./index.cjs",
          contractVersion: 1,
          permissions: {
            network: { hosts: [] },
            credentials: { slots: [] },
            filesystem: { paths: [] },
            processes: false,
          },
          ...manifest,
        }),
      );
      fs.writeFileSync(path.join(dir, "index.cjs"), `require(${JSON.stringify(program)});\n`);
      upsertConsent(manifest.id, []);
    }
    await pluginManager.initialize();
    for (const { id, status, lastError } of pluginManager.listInstalled()) {
      if (status !== "enabled") throw new Error(`${id} is ${status}: ${lastError?.message}`);
    }
  });
  afterAll(async () => {
    await pluginManager.shutdown();
    await pluginManager.__test.flushLogs();
    delete process.env.ROUBO_USER_PLUGINS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });
}
