import { Router } from "express";
import type {
  IntegrationCaptionKey,
  IntegrationConfig,
  IntegrationConfigUpdate,
  IntegrationOverride,
  PluginRecord,
  ProjectIntegrationState,
  SourceCandidatesResponse,
  SourceOptionsResult,
  SourceSelection,
} from "@roubo/shared";
import { IntegrationConfigSchema, SourceEntrySchema } from "@roubo/shared";
import { z } from "zod";
import * as projectRegistry from "../services/project-registry.js";
import * as pluginManager from "../services/plugin-manager.js";
import {
  IntegrationOverrideError,
  getEffectiveWithGlobal,
  loadOverride,
  saveOverride,
} from "../services/integration-overrides.js";
import {
  errorMessage,
  persistSecretFields,
  runIntegrationTest,
} from "../services/integration-test.js";
import { forgetProjectActivation, resolveSources } from "../services/plugin-activation.js";
import {
  PromoteIntegrationError,
  promoteIntegrationToCommitted,
} from "../services/promote-integration.js";
import { awaitPendingIntegrationSetup } from "../services/integration-migrations.js";
import { filterAdvancedAgainstManifest } from "../services/plugin-config-filter.js";
import { getPluginFacetOptions, getPluginFilterFacets } from "../services/plugin-filter-facets.js";
import { cutListQueryService } from "../services/cut-list-query-service.js";

const router = Router();

function isEmptyBlock(block: IntegrationConfig | null | undefined): boolean {
  if (!block) return true;
  return Object.keys(block).length === 0;
}

function deriveCaptionKey(
  committed: IntegrationConfig | null,
  override: IntegrationConfig | null,
): IntegrationCaptionKey {
  const hasCommitted = !isEmptyBlock(committed);
  const hasOverride = !isEmptyBlock(override);
  if (hasCommitted && hasOverride) return "yaml-and-override";
  if (hasCommitted) return "yaml-only";
  if (hasOverride) return "override-only";
  return "none";
}

function buildState(projectId: string): ProjectIntegrationState {
  const project = projectRegistry.getProject(projectId);
  if (!project) throw new ProjectNotFoundError();

  const committed: IntegrationConfig | null = project.config?.integration ?? null;
  const overrideEnvelope = loadOverride(projectId);
  const override: IntegrationConfig | null = overrideEnvelope?.integration ?? null;
  const effective = getEffectiveWithGlobal(committed ?? undefined, overrideEnvelope);

  let plugin: ProjectIntegrationState["plugin"] = null;
  if (effective.plugin) {
    const installed = pluginManager.listInstalled();
    const record = installed.find((r) => r.id === effective.plugin) ?? null;
    plugin = {
      id: effective.plugin,
      installed: record !== null,
      status: record?.status ?? null,
      source: record?.source,
      manifest: record?.manifest
        ? {
            name: record.manifest.name,
            icon: record.manifest.icon,
            configSchema: record.manifest.configSchema,
            permissions: record.manifest.permissions,
            defaultIntegrationConfig: record.manifest.defaultIntegrationConfig,
          }
        : null,
    };
  }

  // A committed integration that disagrees with the effective (override-
  // resolved) one means teammates would resolve a different integration than
  // the one running locally. Flag a difference along either host-determining
  // axis: the plugin id, or the instance for multi-instance plugins like ghe
  // (committed `{plugin: ghe, instance: A}` vs effective instance B still
  // points teammates at the wrong server). Only flag when committed names a
  // plugin; an absent committed plugin is "not configured", not a mismatch.
  const committedInstance = committed?.instance ?? null;
  const effectiveInstance = effective.instance ?? null;
  const integrationMismatch =
    committed?.plugin &&
    effective.plugin &&
    (committed.plugin !== effective.plugin || committedInstance !== effectiveInstance)
      ? {
          committedPlugin: committed.plugin,
          effectivePlugin: effective.plugin,
          committedInstance,
          effectiveInstance,
        }
      : null;

  return {
    effective,
    committed,
    override,
    plugin,
    captionKey: deriveCaptionKey(committed, override),
    integrationMismatch,
  };
}

function findPlugin(pluginId: string): PluginRecord | null {
  return pluginManager.listInstalled().find((r) => r.id === pluginId) ?? null;
}

const TestConnectionBodySchema = z
  .object({
    config: z.record(z.string(), z.unknown()),
  })
  .strict();

// Mirrors `IntegrationConfigSchema` but drops `plugin` and `pluginSource`
// (switching the plugin is the existing PUT route's job) and `pageSize` (not
// configurable from this dialog in v1).
const IntegrationConfigUpdateSchema = IntegrationConfigSchema.pick({
  instance: true,
  sources: true,
  advanced: true,
  capturedUserId: true,
  excludedStatusCategories: true,
}).strict();

class ProjectNotFoundError extends Error {
  constructor() {
    super("Project not found");
    this.name = "ProjectNotFoundError";
  }
}

function validateSourceCandidatesResponse(raw: unknown): SourceCandidatesResponse {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("plugin returned a non-object response");
  }
  const obj = raw as Record<string, unknown>;
  const shape = obj.shape;
  if (
    shape !== "multi-list" &&
    shape !== "categorized-multi-list" &&
    shape !== "searchable-categorized"
  ) {
    throw new Error(`plugin returned unknown shape: ${JSON.stringify(shape)}`);
  }
  if (shape === "multi-list") {
    if (!Array.isArray(obj.items)) {
      throw new Error("multi-list response must include an items array");
    }
    for (const item of obj.items) {
      if (
        item === null ||
        typeof item !== "object" ||
        typeof (item as Record<string, unknown>).externalId !== "string" ||
        typeof (item as Record<string, unknown>).label !== "string"
      ) {
        throw new Error("multi-list item missing required externalId or label");
      }
    }
  } else if (shape === "categorized-multi-list") {
    if (!Array.isArray(obj.categories)) {
      throw new Error("categorized-multi-list response must include a categories array");
    }
    for (const cat of obj.categories) {
      if (
        cat === null ||
        typeof cat !== "object" ||
        typeof (cat as Record<string, unknown>).id !== "string" ||
        typeof (cat as Record<string, unknown>).label !== "string" ||
        !Array.isArray((cat as Record<string, unknown>).items)
      ) {
        throw new Error("category missing required id, label, or items");
      }
    }
  } else {
    // searchable-categorized: no items inline; the plugin declares which
    // categories are searchable. Each category's options arrive via the
    // source-options RPC.
    if (!Array.isArray(obj.searchableCategories)) {
      throw new Error("searchable-categorized response must include a searchableCategories array");
    }
    for (const cat of obj.searchableCategories) {
      if (
        cat === null ||
        typeof cat !== "object" ||
        typeof (cat as Record<string, unknown>).id !== "string" ||
        typeof (cat as Record<string, unknown>).label !== "string"
      ) {
        throw new Error("searchable category missing required id or label");
      }
    }
  }
  return raw as SourceCandidatesResponse;
}

function validateSourceSelectionBody(body: unknown): SourceSelection {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Invalid body: { sources: Record<string, SourceEntry[]> } required");
  }
  const sources = (body as Record<string, unknown>).sources;
  if (sources === null || typeof sources !== "object" || Array.isArray(sources)) {
    throw new Error("Invalid body: sources must be an object");
  }
  const out: SourceSelection = {};
  for (const [key, value] of Object.entries(sources as Record<string, unknown>)) {
    if (!Array.isArray(value)) {
      throw new Error(`Invalid body: sources.${key} must be an array`);
    }
    const list: SourceSelection[string] = [];
    for (const entry of value) {
      if (typeof entry === "string") {
        list.push(entry);
        continue;
      }
      const parsed = SourceEntrySchema.safeParse(entry);
      if (!parsed.success) {
        throw new Error(`Invalid body: sources.${key} entry: ${parsed.error.message}`);
      }
      const data = parsed.data;
      // The schema also accepts numbers and primitive numerics; the persisted
      // SourceSelection only carries string-or-object entries, so normalize.
      if (typeof data === "number") {
        list.push(String(data));
      } else if (typeof data === "string") {
        list.push(data);
      } else {
        const normalized: Exclude<SourceSelection[string][number], string> = {
          externalId: String(data.externalId),
        };
        // Display label + secondary line captured at pick time, preserved so the
        // chips and Settings tile render the source's name (not its raw id) on
        // reload without a re-fetch.
        if (data.label !== undefined) {
          normalized.label = data.label;
        }
        if (data.sublabel !== undefined) {
          normalized.sublabel = data.sublabel;
        }
        // Jira project-first scope and per-kind modifiers (jira-self-hosted
        // searchable picker). Preserved verbatim so scoped board / filter /
        // epic / mine sources round-trip through save.
        if (data.project !== undefined) {
          normalized.project = data.project;
        }
        if (data.boardMode !== undefined) {
          normalized.boardMode = data.boardMode;
        }
        if (data.mineScope !== undefined) {
          normalized.mineScope = data.mineScope;
        }
        if (data.includeCodeQLAlerts !== undefined) {
          normalized.includeCodeQLAlerts = data.includeCodeQLAlerts;
        }
        if (data.includeSecretScanningAlerts !== undefined) {
          normalized.includeSecretScanningAlerts = data.includeSecretScanningAlerts;
        }
        if (data.includeDependabotAlerts !== undefined) {
          normalized.includeDependabotAlerts = data.includeDependabotAlerts;
        }
        list.push(normalized);
      }
    }
    out[key] = list;
  }
  return out;
}

router.get("/:projectId/integration", (req, res) => {
  try {
    res.json(buildState(req.params.projectId));
  } catch (err) {
    if (err instanceof ProjectNotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof IntegrationOverrideError) {
      res.status(500).json({ error: err.message, code: err.code, fieldErrors: err.fieldErrors });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

router.put("/:projectId/integration/override", (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const body = req.body as { plugin?: unknown };
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    typeof body.plugin !== "string" ||
    body.plugin.length === 0
  ) {
    res.status(400).json({ error: "Invalid body: { plugin: string } required" });
    return;
  }
  const plugin: string = body.plugin;

  // Only an integration plugin can be the issue source of a project (#1868).
  // A plugin that is not installed has no manifest to read, and stays
  // accepted: the project page then offers its install.
  const manifest = findPlugin(plugin)?.manifest;
  if (manifest && manifest.kind !== "integration") {
    res.status(400).json({
      error: `${manifest.name} is not an integration plugin, so it cannot be the issue source of a project.`,
      code: "NOT_AN_INTEGRATION_PLUGIN",
    });
    return;
  }

  try {
    // Switching the plugin clears sources (they are plugin-specific) but
    // preserves any user-set instance; the override schema lets every field
    // be independently optional.
    const existing = loadOverride(req.params.projectId);
    const next: IntegrationOverride = {
      schemaVersion: 1,
      integration: {
        ...(existing?.integration ?? {}),
        plugin,
      },
    };
    delete next.integration.sources;

    saveOverride(req.params.projectId, next);
    // Switching plugin: any cached activation for this project (against the
    // old plugin) is meaningless. Cheaper to forget all and let the next
    // call re-push than to track per-plugin entries here.
    forgetProjectActivation(req.params.projectId);
    res.json(buildState(req.params.projectId));
  } catch (err) {
    if (err instanceof IntegrationOverrideError) {
      res.status(400).json({ error: err.message, code: err.code, fieldErrors: err.fieldErrors });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

// Promote the effective (override-resolved) plugin + instance into the
// committed roubo.yaml so teammates inherit it. The switch flow only ever
// writes the per-user override; this is the explicit "push it to the team
// config" action surfaced by the mismatch warning and the switch dialog's
// "also update roubo.yaml" checkbox.
router.post("/:projectId/integration/promote", (req, res) => {
  try {
    promoteIntegrationToCommitted(req.params.projectId);
    res.json(buildState(req.params.projectId));
  } catch (err) {
    if (err instanceof PromoteIntegrationError) {
      const status = err.code === "PROJECT_NOT_FOUND" ? 404 : 400;
      res.status(status).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof IntegrationOverrideError) {
      res.status(400).json({ error: err.message, code: err.code, fieldErrors: err.fieldErrors });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post("/:projectId/integration/test", async (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const parsed = TestConnectionBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid body: { config: object } required" });
    return;
  }

  // Resolve the active plugin from the effective integration config so the
  // dialog cannot point at a plugin that hasn't been chosen for this project.
  const committed = project.config?.integration ?? undefined;
  let overrideEnvelope: IntegrationOverride | null = null;
  try {
    overrideEnvelope = loadOverride(req.params.projectId);
  } catch (err) {
    if (!(err instanceof IntegrationOverrideError)) throw err;
  }
  const effective = getEffectiveWithGlobal(committed, overrideEnvelope);
  const pluginId = effective.plugin;
  if (!pluginId) {
    res.status(503).json({ error: "no-active-integration" });
    return;
  }

  const record = findPlugin(pluginId);
  if (!record || record.status !== "enabled") {
    res.status(503).json({
      error: "plugin-not-enabled",
      pluginId,
      status: record?.status ?? null,
    });
    return;
  }

  try {
    await persistSecretFields(pluginId, record.manifest, parsed.data.config);
  } catch (err) {
    res.status(500).json({
      error: "credential-store-failed",
      message: errorMessage(err),
    });
    return;
  }

  const result = await runIntegrationTest(record, parsed.data.config, { effective });
  res.json(result);
});

router.put("/:projectId/integration/config", (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const parsed = IntegrationConfigUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid body",
      fieldErrors: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    });
    return;
  }
  const update = parsed.data as IntegrationConfigUpdate;

  try {
    const existing = loadOverride(req.params.projectId);
    // Issue #1069: resolve the active plugin across all three config layers,
    // exactly as the GET handler above does. Consulting the per-project
    // override alone refused every project whose plugin comes from the
    // committed roubo.yaml, even though the integration was fully working.
    const effective = getEffectiveWithGlobal(project.config?.integration, existing);
    const activePluginId = effective.plugin;
    if (!activePluginId) {
      // Nothing anywhere names a plugin, so there is no active integration to
      // write config for.
      res.status(409).json({ error: "no-active-integration" });
      return;
    }

    // Shallow per-top-level-key replace. Arrays inside `sources` are
    // replaced wholesale, matching the FR-023 contract. Seed from the override
    // only: `plugin` is deliberately not copied down, so a committed or global
    // plugin is never shadowed by a per-user copy that could go stale.
    const nextIntegration: IntegrationConfig = { ...(existing?.integration ?? {}) };
    // CLI-FR-004 / CLI-NFR-009: gate the cut-list eviction below on an actual
    // instance change (jira-a -> jira-b), so a config-only edit (e.g.
    // excludedStatusCategories) does not needlessly churn the cache. Compare
    // against the effective instance: an override-less project has no instance
    // in the override, which used to read as a change on every save.
    const instanceChanged = update.instance !== undefined && effective.instance !== update.instance;
    if (update.instance !== undefined) nextIntegration.instance = update.instance;
    if (update.sources !== undefined) nextIntegration.sources = update.sources;
    if (update.advanced !== undefined) {
      // #231: strip any keys not in the active plugin's manifest schema
      // before writing, so stale leftovers from earlier schema versions
      // don't keep round-tripping through the per-project override file.
      const manifest =
        pluginManager.listInstalled().find((r) => r.id === activePluginId)?.manifest ?? null;
      const cleaned = filterAdvancedAgainstManifest(
        activePluginId,
        update.advanced,
        manifest,
        "persist-project",
      );
      if (cleaned) {
        nextIntegration.advanced = cleaned;
      } else {
        delete nextIntegration.advanced;
      }
    }
    if (update.capturedUserId !== undefined) {
      nextIntegration.capturedUserId = update.capturedUserId;
    }
    if (update.excludedStatusCategories !== undefined) {
      // JSS-FR-010: the Configure dialog's status-category toggle. Shallow-replaces
      // the committed value in the per-project override; the next GET /issues
      // re-resolves the cut list because we forget the cached activation below.
      nextIntegration.excludedStatusCategories = update.excludedStatusCategories;
    }

    const next: IntegrationOverride = {
      schemaVersion: 1,
      integration: nextIntegration,
    };
    saveOverride(req.params.projectId, next);
    // CLI-FR-004 / CLI-NFR-009: when the integration instance actually changed,
    // evict the project's persisted cut-list snapshots for the old instance and
    // log a reconfiguration-attributed discard event. The cache key already
    // folds in the instance hash, so a stale entry can never be served across
    // instances; this proactively drops it (instead of waiting for an LRU/age
    // sweep) and makes the reconfiguration observable. Never throws.
    if (instanceChanged) {
      cutListQueryService.evictProject(req.params.projectId, "integration-reconfigured");
    }
    // Any source-bound call after this must re-push to pick up the new
    // instance / sources / advanced settings.
    forgetProjectActivation(req.params.projectId);
    res.json(buildState(req.params.projectId));
  } catch (err) {
    if (err instanceof IntegrationOverrideError) {
      res.status(400).json({ error: err.message, code: err.code, fieldErrors: err.fieldErrors });
      return;
    }
    res.status(500).json({ error: errorMessage(err) });
  }
});

router.get("/:projectId/integration/sources", async (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const committed: IntegrationConfig | null = project.config?.integration ?? null;
  const overrideEnvelope = loadOverride(req.params.projectId);
  const effective = getEffectiveWithGlobal(committed ?? undefined, overrideEnvelope);

  if (!effective.plugin) {
    res.status(409).json({ error: "No active integration plugin for this project" });
    return;
  }

  try {
    const raw = await pluginManager.invoke<unknown>(effective.plugin, "listSourceCandidates", {
      config: effective,
    });
    const response = validateSourceCandidatesResponse(raw);
    res.json(response);
  } catch (err) {
    res.status(502).json({ error: `Plugin listSourceCandidates failed: ${errorMessage(err)}` });
  }
});

// Discover the connected instance's live status categories (#461) to
// seed the Configure dialog's exclusion toggle. Always returns 200 with a
// `supported` flag: any failure (no active plugin, MethodNotFound, network /
// auth error) yields `{ supported: false, categories: [] }` so the dialog
// falls back to its canonical set and stays usable. Caching/refresh of this
// list is deferred (#461).
router.get("/:projectId/integration/status-categories", async (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  // A corrupt override file or an unsafe projectId makes loadOverride throw;
  // treat it as "no override" so discovery still falls back gracefully rather
  // than 500ing the dialog.
  let overrideEnvelope: IntegrationOverride | null;
  try {
    overrideEnvelope = loadOverride(req.params.projectId);
  } catch {
    overrideEnvelope = null;
  }
  const committed: IntegrationConfig | null = project.config?.integration ?? null;
  const effective = getEffectiveWithGlobal(committed ?? undefined, overrideEnvelope);

  if (!effective.plugin) {
    res.json({ supported: false, categories: [] });
    return;
  }

  try {
    const raw = await pluginManager.invoke<unknown>(effective.plugin, "listStatusCategories", {
      config: effective,
    });
    // Enforce the string[] contract at the untyped JSON-RPC boundary so a
    // misbehaving plugin can never leak non-string values into the toggle.
    if (!Array.isArray(raw) || !raw.every((c): c is string => typeof c === "string")) {
      res.json({ supported: false, categories: [] });
      return;
    }
    res.json({ supported: true, categories: raw });
  } catch {
    res.json({ supported: false, categories: [] });
  }
});

router.get("/:projectId/integration/filter-facets", async (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const committed: IntegrationConfig | null = project.config?.integration ?? null;
  const overrideEnvelope = loadOverride(req.params.projectId);
  const effective = getEffectiveWithGlobal(committed ?? undefined, overrideEnvelope);

  if (!effective.plugin) {
    res.status(409).json({ error: "No active integration plugin for this project" });
    return;
  }

  try {
    const facets = await getPluginFilterFacets(effective.plugin);
    res.json(facets);
  } catch (err) {
    res.status(502).json({ error: `Plugin filterFacets failed: ${errorMessage(err)}` });
  }
});

router.get("/:projectId/integration/facet-options", async (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const facetId = req.query.facetId;
  if (typeof facetId !== "string" || facetId.length === 0) {
    res.status(400).json({ error: "Missing required query param: facetId" });
    return;
  }
  const search = req.query.search;
  if (search !== undefined && typeof search !== "string") {
    res.status(400).json({ error: "search must be a string" });
    return;
  }

  const committed: IntegrationConfig | null = project.config?.integration ?? null;
  const overrideEnvelope = loadOverride(req.params.projectId);
  const effective = getEffectiveWithGlobal(committed ?? undefined, overrideEnvelope);

  if (!effective.plugin) {
    res.status(409).json({ error: "No active integration plugin for this project" });
    return;
  }

  try {
    await awaitPendingIntegrationSetup(req.params.projectId);
    const options = await getPluginFacetOptions(effective.plugin, {
      facetId,
      sources: resolveSources(req.params.projectId),
      ...(typeof search === "string" && search.length > 0 ? { search } : {}),
    });
    res.json(options);
  } catch (err) {
    res.status(502).json({ error: `Plugin getFacetOptions failed: ${errorMessage(err)}` });
  }
});

// Scoped, paginated, type-ahead source search (JSS-WU-002). Mirrors the
// facet-options route's validate-and-forward shape, adding category / scope /
// cursor. The active plugin's `getSourceOptions` does the per-category Jira
// search; the host stays a thin proxy.
const SOURCE_OPTION_CATEGORIES = new Set(["project", "board", "filter", "epic"]);

router.get("/:projectId/integration/source-options", async (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const category = req.query.category;
  if (typeof category !== "string" || !SOURCE_OPTION_CATEGORIES.has(category)) {
    res.status(400).json({ error: "category must be one of: project, board, filter, epic" });
    return;
  }
  const search = req.query.search;
  if (search !== undefined && typeof search !== "string") {
    res.status(400).json({ error: "search must be a string" });
    return;
  }
  const cursorParam = req.query.cursor;
  if (cursorParam !== undefined && typeof cursorParam !== "string") {
    res.status(400).json({ error: "cursor must be a string" });
    return;
  }
  let scope: { project?: string[] } | undefined;
  const scopeParam = req.query.scope;
  if (scopeParam !== undefined) {
    if (typeof scopeParam !== "string") {
      res.status(400).json({ error: "scope must be a JSON string" });
      return;
    }
    try {
      scope = JSON.parse(scopeParam) as { project?: string[] };
    } catch {
      res.status(400).json({ error: "scope must be valid JSON" });
      return;
    }
  }

  const committed: IntegrationConfig | null = project.config?.integration ?? null;
  const overrideEnvelope = loadOverride(req.params.projectId);
  const effective = getEffectiveWithGlobal(committed ?? undefined, overrideEnvelope);

  if (!effective.plugin) {
    res.status(409).json({ error: "No active integration plugin for this project" });
    return;
  }

  try {
    await awaitPendingIntegrationSetup(req.params.projectId);
    const result = await pluginManager.invoke<SourceOptionsResult>(
      effective.plugin,
      "getSourceOptions",
      {
        category,
        ...(scope !== undefined ? { scope } : {}),
        ...(typeof search === "string" && search.length > 0 ? { search } : {}),
        ...(typeof cursorParam === "string" ? { cursor: cursorParam } : {}),
        config: effective,
      },
      { timeoutMs: 5_000 },
    );
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: `Plugin getSourceOptions failed: ${errorMessage(err)}` });
  }
});

router.put("/:projectId/integration/sources", (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  let sources: SourceSelection;
  try {
    sources = validateSourceSelectionBody(req.body);
  } catch (err) {
    res.status(400).json({ error: errorMessage(err) });
    return;
  }

  try {
    const existing = loadOverride(req.params.projectId);
    const next: IntegrationOverride = {
      schemaVersion: 1,
      integration: {
        ...(existing?.integration ?? {}),
      },
    };
    if (Object.keys(sources).length === 0) {
      delete next.integration.sources;
    } else {
      next.integration.sources = sources;
    }

    saveOverride(req.params.projectId, next);
    forgetProjectActivation(req.params.projectId);
    res.json(buildState(req.params.projectId));
  } catch (err) {
    if (err instanceof IntegrationOverrideError) {
      res.status(400).json({ error: err.message, code: err.code, fieldErrors: err.fieldErrors });
      return;
    }
    res.status(500).json({ error: errorMessage(err) });
  }
});

export default router;
