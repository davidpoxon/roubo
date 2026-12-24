// The plugins that the plugin manager would list.
import type { PluginManifest, PluginRecord } from "@roubo/shared";

/** The permissions of a plugin that may do nothing, with `overrides`. */
export function makePermissions(
  overrides: Partial<PluginManifest["permissions"]> = {},
): PluginManifest["permissions"] {
  return {
    network: { hosts: [] },
    credentials: { slots: [] },
    filesystem: { paths: [] },
    processes: false,
    ...overrides,
  };
}

/** The manifest of a plugin that may do nothing. */
export function makeManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: "test-plugin",
    name: "Test plugin",
    version: "1.0.0",
    description: "A test plugin",
    kind: "integration",
    roubo: "^1.0.0",
    entry: "dist/index.js",
    permissions: makePermissions(),
    ...overrides,
  } as PluginManifest;
}

/** The manifest of the agent plugin `claude-code`. */
export function makeAgentManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return makeManifest({
    id: "claude-code",
    name: "Claude Code",
    kind: "agent",
    roubo: "^1.4.0",
    ...overrides,
  } as Partial<PluginManifest>);
}

/** The record of a user plugin that is disabled and has no manifest. */
export function makePluginRecord(overrides: Partial<PluginRecord> = {}): PluginRecord {
  const id = overrides.id ?? "echo";
  return {
    id,
    manifest: null,
    manifestPath: `/p/${id}/roubo-plugin.yaml`,
    pluginDir: `/p/${id}`,
    source: "user",
    status: "disabled",
    lastError: null,
    restartHistory: [],
    pid: null,
    ...overrides,
  };
}

/** The record of the bundled agent plugin `claude-code`, which is enabled. */
export function makeAgentRecord(overrides: Partial<PluginRecord> = {}): PluginRecord {
  return makePluginRecord({
    id: "claude-code",
    manifest: makeAgentManifest(),
    source: "bundled",
    status: "enabled",
    ...overrides,
  });
}

/** The error of a plugin that does not serve `method`. */
export function methodNotFound(method: string): Error & { code: string } {
  return Object.assign(new Error(`Method not found: ${method}`), { code: "MethodNotFound" });
}
