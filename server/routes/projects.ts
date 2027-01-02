import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import fs from "node:fs";
import path from "node:path";
import * as YAML from "yaml";
import * as projectRegistry from "../services/project-registry.js";
import { ProjectRegistryError } from "../services/project-registry.js";
import { parseConfig, validateConfigObject } from "../services/config-parser.js";
import { scanRepo } from "../services/repo-scanner.js";
import * as pluginManager from "../services/plugin-manager.js";
import { resolveActivePlugin } from "../services/active-plugin.js";
import { ensurePluginActivated, resolveSources } from "../services/plugin-activation.js";
import { awaitPendingIntegrationSetup } from "../services/integration-migrations.js";
import { atomicWrite } from "../services/state.js";
import { writeRouboConfig } from "../services/write-roubo-config.js";
import { resolveWithin, resolveWithinRoots, allowedRoots } from "../lib/safe-path.js";
import {
  getIntegrationFields,
  setIntegrationFields,
  touchesIntegrationFields,
  IntegrationFieldsError,
} from "../services/project-integration-fields.js";
import {
  deriveAndPersistGithubSources,
  deriveGithubSources,
  GITHUB_FAMILY_PLUGIN_IDS,
} from "../services/derive-github-sources.js";
import { sendGitHubErrorResponse } from "./github-error-handler.js";
import { namesARepository } from "@roubo/shared/project-repo";
import { sendPluginRpcError } from "./plugin-rpc-error.js";
import type {
  RegisterProjectRequest,
  SaveConfigRequest,
  ValidateConfigRequest,
  CheckConfigRequest,
  ProjectIssueTypesV2Response,
  IntegrationFieldsUpdate,
} from "@roubo/shared";

const router = Router();

/**
 * Builds a descriptive top-level error message from a failed config validation.
 * Clients render the per-field `errors[]`, but any caller that only surfaces the
 * top-level `error` string (e.g. a bare `err.message`) should still learn which
 * fields are at fault rather than seeing a generic "Invalid config". Falls back
 * to the plain label when there are no field-level errors (e.g. a YAML-parse or
 * legacy-key failure that only populates `errors`).
 */
function describeInvalidConfig(parseResult: ReturnType<typeof validateConfigObject>): string {
  const paths = (parseResult.fieldErrors ?? []).map((e) => e.path || "(root)");
  if (paths.length === 0) return "Invalid config";
  const unique = [...new Set(paths)];
  const verb = unique.length === 1 ? "needs" : "need";
  return `Invalid config: ${unique.join(", ")} ${verb} attention`;
}

// Defence-in-depth rate limit on the repo-scan surface. Roubo runs as a
// localhost-only service, but /check-config and /scan both take a user-supplied
// directory path and touch it from disk (fs.existsSync + parseConfig / scanRepo),
// so we cap requests per minute per IP to keep a runaway caller from hammering
// the filesystem. Applied per-route (not router-wide) because projects.ts shares
// the /api/projects mount with the bench, terminal, testbench and other routers.
// Mirrors the pattern in plugins-github-oauth.ts and satisfies CodeQL
// js/missing-rate-limiting (#87, #84).
const scanRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

/**
 * The github.com / GHE plugins emit alerts as NormalizedIssue with these
 * issueType strings (see roubo-plugins plugins/github-com/src/shared/
 * mapper.ts). They are not
 * GitHub-native Issue Types, so they never appear in the plugin's
 * listIssueTypes response; we append them here so the blueprint-by-issue-type
 * mapping UI can target alert categories.
 */
const GITHUB_FAMILY_SECURITY_ISSUE_TYPES = [
  "security-code-scanning",
  "security-secret-scanning",
  "security-dependabot",
] as const;

router.get("/", (_req, res) => {
  const projects = projectRegistry.getProjects();
  res.json(projects);
});

router.post("/", (req, res) => {
  const { repoPath } = req.body as RegisterProjectRequest;

  if (!repoPath || typeof repoPath !== "string") {
    res.status(400).json({ error: "repoPath is required" });
    return;
  }

  try {
    const project = projectRegistry.registerProject(repoPath);
    res.status(201).json(project);
  } catch (err) {
    if (err instanceof ProjectRegistryError) {
      const status = err.code === "DUPLICATE" ? 409 : err.code === "PORT_CONFLICT" ? 409 : 400;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.post("/check-config", scanRateLimiter, (req, res) => {
  const { repoPath } = req.body as CheckConfigRequest;
  if (!repoPath || typeof repoPath !== "string" || repoPath.includes("\0")) {
    res.status(400).json({ error: "repoPath is required" });
    return;
  }
  // Confine the user-supplied directory to the same roots /scan and the
  // filesystem browser restrict to (home + ROUBO_FILESYSTEM_ROOTS).
  // resolveWithinRoots returns the resolved path from inside its
  // containment-guarded branch, the shape CodeQL's js/path-injection suite
  // recognises as a sanitizer, so the value reaching existsSync / parseConfig
  // is already laundered (CodeQL #52).
  const resolved = resolveWithinRoots(allowedRoots(), repoPath);
  if (resolved === null) {
    res.status(403).json({ error: "Path is outside the allowed roots" });
    return;
  }
  if (!fs.existsSync(resolved)) {
    res.json({
      hasConfig: false,
      configValid: false,
      alreadyRegistered: false,
      error: "Directory not found",
    });
    return;
  }

  const result = parseConfig(resolved);
  if (!result.valid || !result.config) {
    const isNotFound = result.errors?.some((e) => e.includes("not found"));
    const existingProject = projectRegistry.getProjects().find((p) => p.repoPath === resolved);
    res.json({
      hasConfig: !isNotFound,
      configValid: false,
      alreadyRegistered: !!existingProject,
      project: existingProject ?? undefined,
      error: isNotFound ? undefined : result.errors?.join("; "),
    });
    return;
  }

  const projectName = result.config.project.name;
  const existing = projectRegistry.getProject(projectName);
  const preview = {
    name: projectName,
    displayName: result.config.project.displayName,
    ports: Object.entries(result.config.ports ?? {}).map(([name, p]) => ({
      name,
      base: p.base,
    })),
    benchCap: result.config.benches.max,
  };
  res.json({
    hasConfig: true,
    configValid: true,
    projectName,
    displayName: result.config.project.displayName,
    alreadyRegistered: !!existing,
    project: existing ?? undefined,
    preview,
  });
});

router.post("/scan", scanRateLimiter, async (req, res) => {
  const { repoPath } = req.body as { repoPath?: string };
  if (!repoPath || typeof repoPath !== "string" || repoPath.includes("\0")) {
    res.status(400).json({ error: "repoPath is required" });
    return;
  }
  // Confine the user-supplied directory to the same roots the filesystem
  // browser restricts to (home + ROUBO_FILESYSTEM_ROOTS). resolveWithinRoots
  // returns the resolved path from inside its containment-guarded branch, the
  // shape CodeQL's js/path-injection suite recognises as a sanitizer, so the
  // value reaching existsSync / scanRepo is already laundered (CodeQL #53).
  const safePath = resolveWithinRoots(allowedRoots(), repoPath);
  if (safePath === null) {
    res.status(403).json({ error: "Path is outside the allowed roots" });
    return;
  }
  if (!fs.existsSync(safePath)) {
    res.status(404).json({ error: `Directory not found: ${safePath}` });
    return;
  }
  try {
    const result = await scanRepo(safePath);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post("/validate-config", (req, res) => {
  const { config, currentProjectId } = req.body as ValidateConfigRequest;
  if (!config) {
    res.status(400).json({ error: "config is required" });
    return;
  }

  const parseResult = validateConfigObject(config);
  const errors = parseResult.valid ? [] : (parseResult.fieldErrors ?? []);

  const portConflicts = parseResult.valid
    ? projectRegistry.checkPortConflictsForConfig(config, currentProjectId)
    : [];

  res.json({
    valid: parseResult.valid && portConflicts.length === 0,
    errors,
    portConflicts,
  });
});

router.get("/:projectId/issue-types", async (req, res) => {
  const active = resolveActivePlugin(req.params.projectId);
  if (!active) {
    const body: ProjectIssueTypesV2Response = {
      configured: false,
      reason: "not-connected",
      types: [],
    };
    res.json(body);
    return;
  }

  try {
    await ensurePluginActivated(req.params.projectId, active.pluginId);
    // The plugin contract returns IssueTypeOption[] ({id, name}); the existing
    // ProjectIssueTypesV2Response shape (and the IssueTypeMappingsSection
    // component that renders it) both use string names, so flatten on the way
    // out. Without this map the client renders `{id, name}` objects directly
    // as React children and crashes with React error #68.
    await awaitPendingIntegrationSetup(req.params.projectId);
    const rawTypes = await pluginManager.invoke<Array<{ id: string; name: string }>>(
      active.pluginId,
      "listIssueTypes",
      { sources: resolveSources(req.params.projectId) },
    );
    const types = rawTypes.map((t) => t.name);
    if (GITHUB_FAMILY_PLUGIN_IDS.has(active.pluginId)) {
      // Append alert-category issue types, dedupe (case-sensitive match against
      // whatever the GitHub-native catalog returned).
      const seen = new Set(types);
      for (const securityType of GITHUB_FAMILY_SECURITY_ISSUE_TYPES) {
        if (!seen.has(securityType)) {
          types.push(securityType);
          seen.add(securityType);
        }
      }
    }
    const body: ProjectIssueTypesV2Response = { configured: true, types };
    res.json(body);
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

// Defence-in-depth rate limit on the config-save surface. Roubo runs as a
// localhost-only service, but this handler takes a user-supplied repoPath and
// writes roubo.yaml to disk (fs.mkdirSync + atomicWrite), so we cap requests per
// minute per IP to prevent a runaway caller from saturating disk I/O. Applied
// per-route (not router-wide) because projects.ts shares the /api/projects mount
// with the bench, terminal, testbench and other routers. Mirrors the pattern in
// plugins-github-oauth.ts and satisfies CodeQL js/missing-rate-limiting (#89).
const saveConfigRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

router.post("/save-config", saveConfigRateLimiter, (req, res) => {
  const { repoPath, config } = req.body as SaveConfigRequest;
  if (!repoPath || typeof repoPath !== "string" || repoPath.includes("\0") || !config) {
    res.status(400).json({ error: "repoPath and config are required" });
    return;
  }

  const parseResult = validateConfigObject(config);
  if (!parseResult.valid) {
    res.status(400).json({
      error: describeInvalidConfig(parseResult),
      errors: parseResult.fieldErrors ?? [],
      details: parseResult.errors ?? [],
    });
    return;
  }

  try {
    const configPath = writeRouboConfig(repoPath, config);

    // Re-parse the project registered at the written repoPath, whatever name
    // the saved config gives: an edit that renames project.name still writes
    // the registered project's roubo.yaml, and the watch takes the write as
    // the app's own, so this is the only re-parse it gets. reloadConfig sends
    // no event for an applied write (HR-TC-041) and reports a rejected one.
    try {
      const written = path.resolve(repoPath);
      const registered = projectRegistry
        .getProjects()
        .find((p) => path.resolve(p.repoPath) === written);
      if (registered) {
        projectRegistry.reloadConfig(registered.id);
      }
    } catch {
      // reload failed but save succeeded: not a fatal error
    }

    res.json({ path: configPath, config });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// The manual reload: applies what is on disk with no hash dedupe, and logs and
// notifies like a watched save (HR-FR-017).
router.post("/:projectId/reload-config", (req, res) => {
  try {
    const project = projectRegistry.reloadConfigManually(req.params.projectId);
    res.json(project);
  } catch (err) {
    if (err instanceof ProjectRegistryError) {
      const status = err.code === "NOT_FOUND" ? 404 : 400;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.delete("/:projectId", async (req, res) => {
  try {
    const force = req.query.force === "true" || req.query.force === "1";
    await projectRegistry.unregisterProject(req.params.projectId, { force });
    res.status(204).send();
  } catch (err) {
    if (err instanceof ProjectRegistryError) {
      const isConflict = err.code === "HAS_BENCHES" || err.code === "HAS_LEFT_OUT_BENCHES";
      const status = err.code === "NOT_FOUND" ? 404 : isConflict ? 409 : 400;
      // Spread the code-specific details (HAS_BENCHES carries benchCount /
      // benchIds) so the client can explain what forcing would drop (#1191).
      res.status(status).json({ error: err.message, code: err.code, ...(err.details ?? {}) });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.get("/:projectId/config", (req, res) => {
  const project = projectRegistry.getProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  if (!project.configValid) {
    // Surface the path-keyed field errors alongside the joined message so an
    // invalid component binding renders per-path at config-load (#884).
    res.status(400).json({
      error: project.configError,
      configValid: false,
      fieldErrors: project.fieldErrors ?? [],
    });
    return;
  }
  res.json({ config: project.config, configValid: true });
});

// Defence-in-depth rate limit on the config-file surface. Roubo runs as a
// localhost-only service, but these handlers touch roubo.yaml on disk: the GET
// reads it (fs.readFileSync) and the PUT validates and writes it (fs.mkdirSync +
// atomicWrite), so we cap requests per minute per IP to prevent a runaway caller
// from saturating disk I/O. Applied per-route (not router-wide) because
// projects.ts shares the /api/projects mount with the bench, terminal,
// testbench and other routers. Mirrors the pattern in plugins-github-oauth.ts
// and satisfies CodeQL js/missing-rate-limiting (GET #91, PUT #93).
const configRawRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

router.get(
  "/:projectId/config/raw",
  configRawRateLimiter,
  (req: Request<{ projectId: string }>, res: Response) => {
    const project = projectRegistry.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const configPath = resolveWithin(project.repoPath, ".roubo", "roubo.yaml");
    try {
      const content = fs.readFileSync(configPath, "utf-8");
      res.json({ yaml: content });
    } catch {
      res.status(404).json({ error: "Config file not found on disk" });
    }
  },
);

router.get("/:projectId/integration/fields", (req, res) => {
  try {
    const fields = getIntegrationFields(req.params.projectId);
    res.json(fields);
  } catch (err) {
    if (err instanceof IntegrationFieldsError) {
      const status =
        err.code === "PROJECT_NOT_FOUND" ? 404 : err.code === "CONFIG_INVALID" ? 400 : 500;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.put("/:projectId/integration/fields", async (req, res) => {
  const update = req.body as IntegrationFieldsUpdate;
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    res.status(400).json({ error: "Request body must be an object" });
    return;
  }
  try {
    const fields = setIntegrationFields(req.params.projectId, update);
    // Best-effort sources derivation: writing fields succeeded, so the response
    // is shaped from `fields` regardless of whether derivation runs. Errors
    // inside deriveAndPersistGithubSources are already logged and swallowed.
    void deriveAndPersistGithubSources(req.params.projectId);
    res.json(fields);
  } catch (err) {
    if (err instanceof IntegrationFieldsError) {
      const status =
        err.code === "PROJECT_NOT_FOUND"
          ? 404
          : err.code === "NO_ACTIVE_PLUGIN" || err.code === "PLUGIN_NOT_SUPPORTED"
            ? 409
            : err.code === "INVALID_FIELD" || err.code === "CONFIG_INVALID"
              ? 400
              : 500;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

// `repo` of the query is the Repository field of the Configure dialog as the
// user has it, which may not be saved yet (#1878). With no `repo`, the sources
// are those of the saved repository.
router.get("/:projectId/integration/derived-sources", async (req, res) => {
  const given = req.query.repo;
  let repo: string | undefined;
  if (given !== undefined) {
    if (typeof given !== "string" || !namesARepository(given)) {
      res.status(400).json({
        error: "repo must be owner/name or the full URL of a repository",
        code: "INVALID_REPO",
      });
      return;
    }
    repo = given.trim();
  }
  try {
    const derived = await deriveGithubSources(req.params.projectId, { repo });
    res.json(derived.preview);
  } catch (err) {
    // Surface GitHub-domain failures (e.g. ORG_APPROVAL_REQUIRED when the repo's
    // org has not approved the Roubo OAuth app) with a stable code + params so
    // the preview UI can render an actionable message instead of a generic miss.
    sendGitHubErrorResponse(res, err);
  }
});

router.put(
  "/:projectId/config/raw",
  configRawRateLimiter,
  (req: Request<{ projectId: string }>, res: Response) => {
    const project = projectRegistry.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const { yaml: rawYaml } = req.body as { yaml: unknown };
    if (typeof rawYaml !== "string") {
      res.status(400).json({ error: "yaml must be a string" });
      return;
    }

    let parsed: unknown;
    try {
      parsed = YAML.parse(rawYaml);
    } catch (err) {
      const yamlErr = err as {
        linePos?: [{ line: number; col: number }, { line: number; col: number }];
        message: string;
      };
      res.status(400).json({
        yamlError: {
          line: yamlErr.linePos?.[0].line ?? 1,
          column: yamlErr.linePos?.[0].col ?? 1,
          message: yamlErr.message,
        },
      });
      return;
    }

    const parseResult = validateConfigObject(parsed);
    if (!parseResult.valid) {
      res.status(400).json({
        error: describeInvalidConfig(parseResult),
        errors: parseResult.fieldErrors ?? [],
        details: parseResult.errors ?? [],
      });
      return;
    }

    // WU-057 migration shim: PUT /config/raw still writes the full YAML, but
    // when it touches plugin-owned fields (repo, github.project, submodules)
    // we log a one-line deprecation so call-sites can be migrated to
    // /integration/fields. Both paths write to the same roubo.yaml, so the
    // two stores never disagree during the migration window.
    if (touchesIntegrationFields(parsed)) {
      console.warn(
        `[deprecated] PUT /projects/${req.params.projectId}/config/raw set plugin-owned fields ` +
          "(repo / github.project / submodules); prefer PUT /integration/fields.",
      );
    }

    try {
      const dir = resolveWithin(project.repoPath, ".roubo");
      fs.mkdirSync(dir, { recursive: true });
      const configPath = resolveWithin(dir, "roubo.yaml");
      atomicWrite(configPath, rawYaml);

      try {
        projectRegistry.reloadConfig(req.params.projectId);
      } catch {
        // reload failure is non-fatal: save succeeded
      }

      res.json({ path: configPath });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

export default router;
