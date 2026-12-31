import { z } from "zod";

/**
 * Per-project settings. Keep this shape extensible: new per-project features
 * (e.g. per-project jig defaults, per-project Claude Code overrides)
 * should be added as new top-level keys alongside `worktreeSource`, not
 * nested inside it.
 */
export const ProjectSettingsSchema = z.object({
  worktreeSource: z.object({
    branchFromDefault: z.boolean(),
    pullLatest: z.boolean(),
  }),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  worktreeSource: {
    branchFromDefault: true,
    pullLatest: true,
  },
};

export const PersistedProjectEntrySchema = z.object({
  id: z.string(),
  repoPath: z.string(),
  /**
   * This inverts the usual "missing field = false" convention: a record from before the
   * settings of a project existed has both toggles ON (PRD R4,
   * `specs/prd-worktree-source-settings.md`). A new setting needs a default that is right
   * for each project that is there already.
   */
  settings: ProjectSettingsSchema.default(() => structuredClone(DEFAULT_PROJECT_SETTINGS)),
});
/** A record as it can be in the file, with or without its settings. */
export type PersistedProjectEntry = z.input<typeof PersistedProjectEntrySchema>;

/** `projects.json`. */
export const PersistedProjectsSchema = z.object({
  projects: z.array(PersistedProjectEntrySchema),
});
export type PersistedProjects = z.input<typeof PersistedProjectsSchema>;
