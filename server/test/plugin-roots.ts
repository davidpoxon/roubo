// The two directories that the plugin manager reads, for one test.
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** The spawnable plugins of the service tests. */
export const PLUGIN_FIXTURES = path.join(import.meta.dirname, "../services/__fixtures__/plugins");

export interface PluginRoots {
  cleanup(): Promise<void>;
}

/**
 * New plugin roots with the fixtures `bundled` in the bundled one. Import the
 * plugin manager after this call, because it reads the two variables then.
 */
export async function mountPluginRoots(bundled: string[]): Promise<PluginRoots> {
  const root = await mkdtemp(path.join(tmpdir(), "roubo-plugin-roots-"));
  const bundledDir = path.join(root, "bundled");
  const userDir = path.join(root, "user");
  await mkdir(bundledDir, { recursive: true });
  await mkdir(userDir, { recursive: true });
  // A link, not a copy, so that a fixture finds `vscode-jsonrpc/node` in the
  // node_modules of the repository.
  for (const id of bundled) {
    await symlink(path.join(PLUGIN_FIXTURES, id), path.join(bundledDir, id), "dir");
  }
  process.env.ROUBO_BUNDLED_PLUGINS_DIR = bundledDir;
  process.env.ROUBO_USER_PLUGINS_DIR = userDir;
  return {
    cleanup: async () => {
      delete process.env.ROUBO_BUNDLED_PLUGINS_DIR;
      delete process.env.ROUBO_USER_PLUGINS_DIR;
      await rm(root, { recursive: true, force: true });
    },
  };
}
