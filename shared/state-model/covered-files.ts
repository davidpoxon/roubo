import type { z } from "zod";
import { AgentOverrideSchema, IntegrationOverrideSchema } from "../config-schema.js";
import { GateOverridesFileSchema } from "../gate-overrides-contract.js";
import { MarketplaceSourcesStateSchema } from "../marketplace-sources-schema.js";
import { PluginConsentStateSchema } from "../plugin-consent-schema.js";
import { PluginEnableStateSchema } from "../plugin-enable-state-schema.js";
import { PluginProvenanceStateSchema } from "../plugin-provenance-schema.js";
import { PersistedAuthSchema } from "./auth-file.js";
import { ProjectPermissionsSchema } from "./permissions-file.js";
import { PersistedProjectsSchema } from "./projects-file.js";
import { UserPreferencesSchema } from "./settings-file.js";
import { PersistedStateSchema } from "./state-file.js";
import { WindowLayoutSchema } from "./window-layout-file.js";

/** The folder that a path starts from: `~/.roubo`, or the data folder of the desktop app. */
export type StateRoot = "roubo" | "userData";

/** A state file, or a folder of them, whose shape changes only with a numbered step. */
export interface CoveredFile {
  id: string;
  root: StateRoot;
  /** The path below the root, with `/` between its parts. */
  path: string;
  /** A `folder` covers each file in it and in its subfolders. */
  kind: "file" | "folder";
  encoding: "json" | "yaml";
  /** The shape of the file. For a folder, the shape of each file that it covers. */
  schema: z.ZodType;
}

/**
 * Each state file that the numbered steps cover, in the shape in which this build
 * writes it.
 *
 * A file that an older build wrote can fail its schema, also after step 1, which
 * changes no file. The app corrects some of the older content when it reads a file,
 * but not all of it, so do not take a file of format 1 as valid for its schema.
 *
 * No step covers `terminal-sessions`, `marketplace`, `issue-snapshots`, `logs`,
 * `workspaces`, `plugins`, `bin` and `jigs`, so they are not here.
 */
export const COVERED_FILES: readonly CoveredFile[] = [
  {
    id: "projects",
    root: "roubo",
    path: "projects.json",
    kind: "file",
    encoding: "json",
    schema: PersistedProjectsSchema,
  },
  {
    id: "state",
    root: "roubo",
    path: "state.json",
    kind: "file",
    encoding: "json",
    schema: PersistedStateSchema,
  },
  {
    id: "settings",
    root: "roubo",
    path: "settings.json",
    kind: "file",
    encoding: "json",
    schema: UserPreferencesSchema,
  },
  {
    id: "auth",
    root: "roubo",
    path: "auth.json",
    kind: "file",
    encoding: "json",
    schema: PersistedAuthSchema,
  },
  {
    id: "plugins-consent",
    root: "roubo",
    path: "plugins-consent.json",
    kind: "file",
    encoding: "json",
    schema: PluginConsentStateSchema,
  },
  {
    id: "plugins-state",
    root: "roubo",
    path: "plugins-state.json",
    kind: "file",
    encoding: "json",
    schema: PluginEnableStateSchema,
  },
  {
    id: "plugins-provenance",
    root: "roubo",
    path: "plugins-provenance.json",
    kind: "file",
    encoding: "json",
    schema: PluginProvenanceStateSchema,
  },
  {
    id: "marketplace-sources",
    root: "roubo",
    path: "marketplace-sources.json",
    kind: "file",
    encoding: "json",
    schema: MarketplaceSourcesStateSchema,
  },
  {
    id: "permissions",
    root: "roubo",
    path: "permissions",
    kind: "folder",
    encoding: "json",
    schema: ProjectPermissionsSchema,
  },
  {
    id: "integrations",
    root: "roubo",
    path: "integrations",
    kind: "folder",
    encoding: "yaml",
    schema: IntegrationOverrideSchema,
  },
  {
    // The defaults of an agent and the overrides of a project have the same shape
    // (`AgentProjectOverrideSchema`).
    id: "agents",
    root: "roubo",
    path: "agents",
    kind: "folder",
    encoding: "yaml",
    schema: AgentOverrideSchema,
  },
  {
    id: "gate-overrides",
    root: "roubo",
    path: "gate-overrides",
    kind: "folder",
    encoding: "json",
    schema: GateOverridesFileSchema,
  },
  {
    id: "window-layout",
    root: "userData",
    path: "window-layout.json",
    kind: "file",
    encoding: "json",
    schema: WindowLayoutSchema,
  },
];
