import type { PluginManifest } from "./plugin-manifest-schema.js";

export type PluginStatus = "enabled" | "disabled" | "errored" | "incompatible" | "invalid";

export type PluginSource = "bundled" | "user";

export interface RestartEvent {
  at: string;
  reason: "unexpected-exit" | "spawn-failed" | "sandbox-fallback";
  exitCode: number | null;
}

export interface PluginError {
  code: string;
  message: string;
  methodName?: string;
  // The status of the plugin, on the error of a call to a plugin that does not
  // run (`plugin-not-enabled`). It tells a plugin that the user turned off
  // from one that is enabled and has an error (#1874).
  pluginStatus?: PluginStatus;
}

export interface LogLine {
  ts: string;
  source: "stdout" | "stderr" | "host";
  level?: "info" | "warn" | "error";
  text: string;
}

/**
 * A structured, user-visible notice that the docker isolation tier could not
 * engage for the plugin's directory. Surfaced on PluginRecord so callers of
 * listInstalled() can present an actionable remediation rather than relying
 * only on the log line (#746).
 */
export interface IsolationNotice {
  kind: "docker-mount-unshared";
  pluginDir: string;
  message: string;
  at: string;
}

export interface PluginRecord {
  id: string;
  manifest: PluginManifest | null;
  manifestPath: string;
  pluginDir: string;
  source: PluginSource;
  status: PluginStatus;
  lastError: PluginError | null;
  restartHistory: RestartEvent[];
  pid: number | null;
  isolationNotices?: IsolationNotice[];
  // Marketplace install provenance (CPHMTP-FR-005 / CPHMTP-FR-006, #966).
  // Additive and OPTIONAL: `source` above says only how the plugin reached the
  // machine (bundled with the app vs installed by the user), never WHICH
  // marketplace source served it, and every record predating the provenance
  // ledger simply omits these, so no migration is needed.
  //
  // Absent FAILS CLOSED to unverified. Every install path now stamps a row: a
  // first-party seed, a marketplace install, and the raw git / local paths all
  // record one (#981), so the client grades trust by
  // the ledger row rather than the plugin's self-asserted id. A record with no
  // provenance fields (in practice one predating the ledger) therefore reads as
  // unverified, never first-party (CPHMTP-NFR-001, #977).
  //
  // Stamped when a record is rebuilt from disk, read from the provenance ledger
  // (~/.roubo/plugins-provenance.json) that the install commit wrote: the record
  // itself is re-derived from the plugin directory on every load and cannot carry
  // the choice forward on its own.
  //
  // `sourceId` is the marketplace source the consumer explicitly chose at install
  // (`first-party` or a registered source's slug); `sourceUrl` is that source's
  // catalog URL, retained so the record still reads standalone once the source row
  // is removed; `unverified` is true when the chosen source is unsigned. Rendering
  // the persistent unverified badge from these fields across every plugin surface
  // is #977.
  //
  // `orphaned` is true once the source this plugin was installed from has been
  // removed from the registry (#968). It is stamped onto the ledger at
  // removal time rather than recomputed here by joining against the source
  // registry, so the plugin keeps reading as orphaned across restarts. Absent
  // means not orphaned. The removal UX that consumes it is #980.
  sourceId?: string;
  sourceUrl?: string;
  unverified?: boolean;
  orphaned?: boolean;
  /**
   * True when a swap of this plugin's process (HR-FR-009) left a bench resource
   * that did not re-bind, or a new process that did not start. It sits beside
   * `status` rather than in it: the plugin may still be `enabled`, and the bench
   * resources are left running. Derived by the host on each read; absent on a
   * record the host did not build.
   */
  stale?: boolean;
}
