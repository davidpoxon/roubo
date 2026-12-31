import { z } from "zod";
import { JigSettingsSchema, type JigSettings } from "../config-schema.js";

export const THEME_MODES = ["light", "dark", "system"] as const;
export const ThemeModeSchema = z.enum(THEME_MODES);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const BenchSettingsSchema = z.object({
  enforceIssueDependencies: z.boolean(),
  autoStartComponents: z.boolean(),
  /** Application-wide cap on initialised benches. Positive integer (>= 1); absent means unlimited. */
  maxGlobal: z.number().optional(),
});
export type BenchSettings = z.infer<typeof BenchSettingsSchema>;

export const DEFAULT_BENCH_SETTINGS: BenchSettings = {
  enforceIssueDependencies: false,
  autoStartComponents: false,
};

export const TestBenchSettingsSchema = z.object({
  /** Master toggle for the TestBench feature. When false, no TestBench UI is offered. */
  enabled: z.boolean(),
});
export type TestBenchSettings = z.infer<typeof TestBenchSettingsSchema>;

export const DEFAULT_TESTBENCH_SETTINGS: TestBenchSettings = {
  enabled: true,
};

export const GitHubSettingsSchema = z.object({
  issueTypesCacheTtlSeconds: z.number(),
});
export type GitHubSettings = z.infer<typeof GitHubSettingsSchema>;

export const DEFAULT_GITHUB_SETTINGS: GitHubSettings = {
  issueTypesCacheTtlSeconds: 300,
};

export const DEFAULT_JIG_SETTINGS: JigSettings = {
  autoInject: true,
  autoExecute: true,
};

/**
 * One stored agent tool: a named launch preset binding an agent (a plugin id,
 * or the `default` sentinel), parameter overrides, and jig behavior.
 *
 * App-level presets carry a generated `id` and live in `~/.roubo/settings.json`.
 * Project-level presets come from `roubo.yaml tools:` and are keyed by name,
 * which is why a project's agent tool names must be unique within that project.
 */
export const AgentToolPresetSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string().optional(),
  /** A plugin id, or `default` to follow the app-level default agent. */
  agent: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
  /** A jig id, or one of the `__inherit__` / `__none__` sentinels. */
  jig: z.string().optional(),
});
export type AgentToolPreset = z.infer<typeof AgentToolPresetSchema>;

/**
 * `settings.json`. An install that is older than the agent plugins can have one
 * more key, which each save keeps (`hasLegacyAgentSettings` of the server). The
 * schema does not know it, so the result of a parse does not have it.
 *
 * Each group has its defaults here, also for a group that has only some of its fields. So
 * `{}` parses to the settings of a new install.
 */
export const UserPreferencesSchema = z.object({
  theme: ThemeModeSchema.default("dark"),
  jigs: JigSettingsSchema.extend({
    autoInject: z.boolean().default(DEFAULT_JIG_SETTINGS.autoInject),
    autoExecute: z.boolean().default(DEFAULT_JIG_SETTINGS.autoExecute),
  }).prefault({}),
  /**
   * App-level agent tool presets (AP-FR-008, #1057). Built-in presets are
   * never persisted here; only presets the user created in the editor are.
   */
  agentTools: z.array(AgentToolPresetSchema).optional(),
  benches: BenchSettingsSchema.extend({
    enforceIssueDependencies: z.boolean().default(DEFAULT_BENCH_SETTINGS.enforceIssueDependencies),
    autoStartComponents: z.boolean().default(DEFAULT_BENCH_SETTINGS.autoStartComponents),
  }).prefault({}),
  testBench: z
    .object({ enabled: z.boolean().default(DEFAULT_TESTBENCH_SETTINGS.enabled) })
    .prefault({}),
  github: z
    .object({
      issueTypesCacheTtlSeconds: z
        .number()
        .default(DEFAULT_GITHUB_SETTINGS.issueTypesCacheTtlSeconds),
    })
    .prefault({}),
});
/** The settings as a read of the file gives them. */
export type StoredPreferences = z.infer<typeof UserPreferencesSchema>;
/** The settings of a request, which can leave a group out. */
export type UserPreferences = Pick<StoredPreferences, "theme"> & Partial<StoredPreferences>;
