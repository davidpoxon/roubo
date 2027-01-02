import { z } from "zod";
import { PersistedBenchSchema } from "./bench-record.js";

/**
 * One ResourceOwnershipLedger entry: the processes and compose projects the
 * host started on a single plugin's behalf, scoped to a single bench. The host
 * owns every handle, so the ledger is how the startup orphan sweep (#657)
 * can reap resources that escaped a plugin crash or a host restart (FR-015).
 *
 * Stored as a flat array of entries (not a nested `Record<pluginId, ...>`) so a
 * plugin-supplied `pluginId` never becomes an object key. That keeps the
 * persisted shape off the CodeQL prototype-pollution surface that indexing by a
 * user-controlled name would otherwise create.
 */
export const ResourceOwnershipEntrySchema = z.object({
  /** The plugin that owns these resources. May be plugin-supplied; never used as an object key. */
  pluginId: z.string(),
  /**
   * The project the bench belongs to. Part of the key because bench ids restart
   * at 1 in each project (#1499). Absent only on a row written before #1499;
   * the startup sweep reaps and clears such a row like any other.
   */
  projectId: z.string().optional(),
  /** The bench the resources belong to, within `projectId`. */
  benchId: z.number(),
  /** Opaque process-manager ids the host spawned for this (plugin, project, bench). */
  processIds: z.array(z.string()),
  /**
   * Compose project names the host brought up, or starts now: `roubo-<projectId>-bench-<N>`,
   * or a name that an imperative plugin chose, when Docker had nothing of it (#2047).
   */
  composeProjects: z.array(z.string()),
  /**
   * Compose projects that are stopped: by a Stop, by a crash of their plugin or by
   * the startup sweep (#2065), or because their start failed (#2059). Their
   * containers, networks or volumes still exist, so Clear takes them down (#2052). The
   * startup sweep leaves them: the bench can start them again. Absent until a project
   * was stopped.
   */
  stoppedComposeProjects: z.array(z.string()).optional(),
});
export type ResourceOwnershipEntry = z.infer<typeof ResourceOwnershipEntrySchema>;

export const MigrationRecordSchema = z.object({
  status: z.enum(["success", "rolled-back"]),
  /** ISO 8601: when the migration ran. */
  at: z.string(),
  reason: z.string().optional(),
  migratedProjectIds: z.array(z.string()),
});
export type MigrationRecord = z.infer<typeof MigrationRecordSchema>;

/**
 * `state.json` before the parse of each bench record. The server parses the records one by
 * one, so that one record that is not valid does not stop the others.
 */
export const StateFileSchema = z.object({
  benches: z.array(z.unknown()),
  /**
   * ResourceOwnershipLedger (FR-015): per-plugin, per-project, per-bench record
   * of host-owned processes and compose projects. Optional and additive, so a state.json
   * written before this field existed loads unchanged (no schema migration).
   */
  resourceOwnership: z.array(ResourceOwnershipEntrySchema).optional(),
  /**
   * Single commit point for the pre-plugin → plugin migration (WU-024 / #91).
   * Absent on pre-migration installs; bumped to 1 only after every migration
   * side-effect has succeeded. Used as the idempotency gate.
   */
  schemaVersion: z.number().optional(),
  /** The outcome of the last run of that migration, kept for diagnosis. */
  migration: MigrationRecordSchema.optional(),
  /**
   * Legacy one-time notice markers (marker id to ISO 8601 timestamp or the
   * `"seeded"` sentinel) written by older builds (#582). Nothing reads or
   * writes this key any more (#1278); it stays on the type so existing
   * `state.json` files that still carry it are tolerated and preserved.
   */
  notices: z.record(z.string(), z.string()).optional(),
});

/** `state.json`. */
export const PersistedStateSchema = StateFileSchema.extend({
  benches: z.array(PersistedBenchSchema),
});
export type PersistedState = z.infer<typeof PersistedStateSchema>;
