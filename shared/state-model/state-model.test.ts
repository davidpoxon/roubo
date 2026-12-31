import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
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

/** A state file as the newest build writes it, with each key that it can have. */
function writtenFile(name: string): unknown {
  const text = readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf-8");
  return name.endsWith(".yaml") ? YAML.parse(text) : JSON.parse(text);
}

const SCHEMAS: Array<[fixture: string, schema: z.ZodType]> = [
  ["projects.json", PersistedProjectsSchema],
  ["state.json", PersistedStateSchema],
  ["settings.json", UserPreferencesSchema],
  ["auth.json", PersistedAuthSchema],
  ["plugins-consent.json", PluginConsentStateSchema],
  ["plugins-state.json", PluginEnableStateSchema],
  ["plugins-provenance.json", PluginProvenanceStateSchema],
  ["marketplace-sources.json", MarketplaceSourcesStateSchema],
  ["permissions.json", ProjectPermissionsSchema],
  ["integrations.yaml", IntegrationOverrideSchema],
  ["agents.yaml", AgentOverrideSchema],
  ["gate-overrides.json", GateOverridesFileSchema],
  ["window-layout.json", WindowLayoutSchema],
];

describe("the schemas of the state files", () => {
  // A schema drops a key that it does not know, so an equal result also shows
  // that the schema has each key of the file.
  it.each(SCHEMAS)("keeps each key of %s as the newest build writes it", (fixture, schema) => {
    const written = writtenFile(fixture);

    expect(schema.parse(written)).toEqual(written);
  });
});
