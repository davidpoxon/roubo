import { z } from "zod";

/**
 * Per-project settings. Keep this shape extensible: new per-project features
 * (e.g. per-project jig defaults, per-project Claude Code overrides)
 * should be added as new top-level keys alongside `worktreeSource`, not
 * nested inside it. A missing `settings` key in persisted state is
 * interpreted as all defaults. See `project-registry.ts` for the
 * "missing = on" defaulting rule (R4).
 */
export const ProjectSettingsSchema = z.object({
  worktreeSource: z.object({
    branchFromDefault: z.boolean(),
    pullLatest: z.boolean(),
  }),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

export const PersistedProjectEntrySchema = z.object({
  id: z.string(),
  repoPath: z.string(),
  settings: ProjectSettingsSchema.optional(),
});
export type PersistedProjectEntry = z.infer<typeof PersistedProjectEntrySchema>;

/** `projects.json`. */
export const PersistedProjectsSchema = z.object({
  projects: z.array(PersistedProjectEntrySchema),
});
export type PersistedProjects = z.infer<typeof PersistedProjectsSchema>;
