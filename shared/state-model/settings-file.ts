import { z } from "zod";
import { JigSettingsSchema } from "../config-schema.js";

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

export const TestBenchSettingsSchema = z.object({
  /** Master toggle for the TestBench feature. When false, no TestBench UI is offered. */
  enabled: z.boolean(),
});
export type TestBenchSettings = z.infer<typeof TestBenchSettingsSchema>;

export const GitHubSettingsSchema = z.object({
  issueTypesCacheTtlSeconds: z.number(),
});
export type GitHubSettings = z.infer<typeof GitHubSettingsSchema>;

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
 */
export const UserPreferencesSchema = z.object({
  theme: ThemeModeSchema,
  jigs: JigSettingsSchema.optional(),
  /**
   * App-level agent tool presets (AP-FR-008, #1057). Built-in presets are
   * never persisted here; only presets the user created in the editor are.
   */
  agentTools: z.array(AgentToolPresetSchema).optional(),
  benches: BenchSettingsSchema.optional(),
  testBench: TestBenchSettingsSchema.optional(),
  github: GitHubSettingsSchema.optional(),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;
