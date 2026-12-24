import { Router } from "express";
import type {
  AssignIssueRequest,
  ListIssuesParams,
  NormalizedComment,
  NormalizedIssue,
  PaginatedIssues,
} from "@roubo/shared";
import * as pluginManager from "../services/plugin-manager.js";
import { awaitPendingIntegrationSetup } from "../services/integration-migrations.js";
import { resolveSort, resolveSources } from "../services/plugin-activation.js";
import * as issueAssignment from "../services/issue-assignment.js";
import { assertGateOpen, fetchIssueForStart } from "../services/start-gate.js";
import { getSnapshot, recordSnapshot } from "../services/issue-snapshot-cache.js";
import { cutListQueryService } from "../services/cut-list-query-service.js";
import { getPluginSortFields } from "../services/plugin-sort-fields.js";
import { parseIntParam } from "./helpers.js";
import { getActivePluginOrRespond, fetchPluginComments } from "./plugin-route-helpers.js";
import { ServiceError } from "../services/service-error.js";
import { sendGitHubErrorResponse } from "./github-error-handler.js";
import { sendPluginRpcError } from "./plugin-rpc-error.js";

const router = Router();

router.get("/:projectId/issues", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  // Parse the query string. The cache, parameter, dedup, and stall logic all
  // live in CutListQueryService; the route only parses, delegates, serialises.
  const cursor: string | null =
    typeof req.query.cursor === "string" && req.query.cursor.length > 0 ? req.query.cursor : null;

  let pageSize = active.pageSize;
  if (typeof req.query.pageSize === "string") {
    const n = parseInt(req.query.pageSize, 10);
    if (Number.isFinite(n) && n > 0) pageSize = n;
  }

  const filters: ListIssuesParams["filters"] = {};
  if (typeof req.query.labels === "string" && req.query.labels.length > 0) {
    filters.labels = req.query.labels
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (typeof req.query.search === "string" && req.query.search.length > 0) {
    filters.search = req.query.search;
  }

  // Sort selection (CLI-FR-009). `sortBy` is a field id the active plugin
  // declared via `getSortFields`; `sortDir` is the direction (default `asc`,
  // the key-ascending fallback per CLI-FR-010). The query service folds these
  // into the listIssues params and the cache key, falling back to the
  // persisted per-project sort when the request carries none.
  const sortBy =
    typeof req.query.sortBy === "string" && req.query.sortBy.length > 0
      ? req.query.sortBy
      : undefined;
  const sortDir: "asc" | "desc" | undefined =
    req.query.sortDir === "desc" ? "desc" : req.query.sortDir === "asc" ? "asc" : undefined;

  // One-shot force-refresh flag from the cut-list refresh control (#654). When
  // true on a first-page request the query service bypasses the warm disk
  // snapshot, fetches live, and persists the fresh result. The in-memory
  // snapshot recording and errored/disabled fallback paths below are unchanged.
  const refresh = req.query.refresh === "true";

  const isFirstPage = cursor === null;
  const queryInput = { cursor, pageSize, filters, sortBy, sortDir, refresh };

  // Resolve the plugin-validated persisted sort once for the in-memory
  // fallback's `buildListParams` cache-key derivations below, so they match the
  // params the query service builds for the live RPC. Only the fallback path
  // (no live `sortBy`) consults it; when the request carries a sort the picker's
  // live selection wins and the persisted value is irrelevant to the key.
  let persistedSort: ReturnType<typeof resolveSort> | undefined;

  try {
    if (sortBy === undefined) {
      persistedSort = await cutListQueryService.resolvePersistedSort(
        req.params.projectId,
        active.pluginId,
      );
    }
    await awaitPendingIntegrationSetup(req.params.projectId);
    const result = await cutListQueryService.queryFirstOrPage(
      req.params.projectId,
      active,
      queryInput,
      persistedSort,
    );
    const body: PaginatedIssues = {
      items: result.items,
      nextCursor: result.nextCursor,
      stalled: result.stalled,
    };
    if (result.warnings) body.warnings = result.warnings;
    if (typeof result.excludedCount === "number") body.excludedCount = result.excludedCount;
    // Stale-while-revalidate signal (FR-002): surface the cache-state and, when
    // the warm snapshot was served, its capture timestamp so the client can
    // drive the warm / revalidating indicator. First-page-only: the disk cache
    // is first-page-only, so the signal is meaningful only there; paginated
    // (cursor > 0) responses omit it, matching the PaginatedIssues.cacheStatus
    // contract.
    if (isFirstPage) {
      body.cacheStatus = result.cacheStatus;
      if (result.snapshotCapturedAt) body.snapshotCapturedAt = result.snapshotCapturedAt;
    }
    // IP-FR-014: keep capturing every successful first-page response into the
    // in-memory snapshot cache so the errored/disabled fallback above has
    // something to serve. The persistent disk cache does not supersede this
    // in-memory fallback in this slice; the behaviour here is unchanged.
    if (isFirstPage) {
      const params = cutListQueryService.buildListParams(
        req.params.projectId,
        queryInput,
        persistedSort,
      );
      const pluginName =
        pluginManager.getRecord(active.pluginId)?.manifest?.name ?? active.pluginId;
      recordSnapshot(active.pluginId, req.params.projectId, params, body, pluginName, true);
    }
    res.json(body);
  } catch (err) {
    // IP-FR-014: when the active plugin is `errored` or `disabled` and we have a
    // first-page snapshot from a previous successful call, serve it so the
    // cut-list keeps rendering instead of going blank. `stale: true` lets the
    // client surface the matching banner (#274 tracks the UI work). We only
    // bridge first-page requests because the snapshot captures only the first
    // page; falling through on cursor > 0 keeps the client from looking up an
    // arbitrarily-stale tail page that no longer matches the first page. This
    // in-memory fallback is unchanged: the persistent disk cache (this slice)
    // does not yet supersede it.
    const record = pluginManager.getRecord(active.pluginId);
    if (isFirstPage && (record?.status === "errored" || record?.status === "disabled")) {
      // A plugin that does not run cannot say if it has the saved sort. It had it
      // when the last good page came, unless the sort is of another plugin (#1884).
      const params = cutListQueryService.buildListParams(
        req.params.projectId,
        queryInput,
        persistedSort ?? resolveSort(req.params.projectId),
      );
      const cached = getSnapshot(active.pluginId, req.params.projectId, params);
      if (cached) {
        const stale: PaginatedIssues = {
          ...cached.response,
          stale: true,
          snapshotCapturedAt: cached.capturedAt,
        };
        // NFR-009: log the stale serve so a degraded cut list is diagnosable.
        // Carries only cache-state and identity (plugin, project, plugin
        // status, snapshot age), never issue content, credentials, or tokens.
        console.warn(
          `[cut-list-cache] stale-serve plugin=${active.pluginId} project=${req.params.projectId} status=${record?.status} capturedAt=${cached.capturedAt}`,
        );
        res.json(stale);
        return;
      }
    }
    sendPluginRpcError(res, err);
  }
});

// Sort-fields discovery (CLI-FR-009/CLI-FR-011). Returns the active plugin's
// declared sort fields, or an empty array when the plugin omits `getSortFields`
// (host then renders no picker). Registered before the `:externalId` route so
// the literal `sort-fields` segment is not captured as an issue id.
router.get("/:projectId/issues/sort-fields", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  try {
    const fields = await getPluginSortFields(active.pluginId);
    res.json(fields);
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.get("/:projectId/issues/:externalId", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  try {
    const issue = await pluginManager.invoke<NormalizedIssue>(active.pluginId, "getIssue", {
      externalId: req.params.externalId,
    });
    res.json(issue);
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.post("/:projectId/issues/:externalId/transitions", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  const { transitionName } = (req.body ?? {}) as { transitionName?: unknown };
  if (typeof transitionName !== "string" || transitionName.length === 0) {
    res.status(400).json({ error: "transitionName is required and must be a non-empty string" });
    return;
  }

  try {
    const issue = await pluginManager.invoke<NormalizedIssue>(active.pluginId, "applyTransition", {
      externalId: req.params.externalId,
      transition: transitionName,
    });
    res.json(issue);
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.post("/:projectId/issues/:externalId/assign", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  const { assigneeExternalId } = (req.body ?? {}) as { assigneeExternalId?: unknown };
  if (typeof assigneeExternalId !== "string" || assigneeExternalId.length === 0) {
    res
      .status(400)
      .json({ error: "assigneeExternalId is required and must be a non-empty string" });
    return;
  }

  try {
    await pluginManager.invoke(active.pluginId, "assignIssue", {
      externalId: req.params.externalId,
      assigneeExternalId,
    });
    res.status(204).end();
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.delete("/:projectId/issues/:externalId/assign", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  const { assigneeExternalId } = (req.body ?? {}) as { assigneeExternalId?: unknown };
  if (typeof assigneeExternalId !== "string" || assigneeExternalId.length === 0) {
    res
      .status(400)
      .json({ error: "assigneeExternalId is required and must be a non-empty string" });
    return;
  }

  try {
    await pluginManager.invoke(active.pluginId, "unassignIssue", {
      externalId: req.params.externalId,
      assigneeExternalId,
    });
    res.status(204).end();
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.get("/:projectId/issues/:externalId/comments", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  try {
    const comments = await pluginManager.invoke<NormalizedComment[]>(
      active.pluginId,
      "getComments",
      { externalId: req.params.externalId },
    );
    res.json(comments);
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.get("/:projectId/labels", async (req, res) => {
  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  try {
    await awaitPendingIntegrationSetup(req.params.projectId);
    const labels = await pluginManager.invoke<string[]>(active.pluginId, "listLabels", {
      sources: resolveSources(req.params.projectId),
    });
    res.json(labels);
  } catch (err) {
    sendPluginRpcError(res, err);
  }
});

router.post("/:projectId/benches/:id/assign-issue", async (req, res) => {
  let benchId: number;
  try {
    benchId = parseIntParam(req.params.id, "bench id");
  } catch {
    res.status(400).json({ error: "Invalid bench id" });
    return;
  }
  const { externalId, appTheme } = req.body as AssignIssueRequest;

  if (!externalId || typeof externalId !== "string") {
    res.status(400).json({ error: "externalId is required and must be a string" });
    return;
  }

  const active = await getActivePluginOrRespond(req.params.projectId, res);
  if (!active) return;

  let issue: NormalizedIssue;
  try {
    // Bound the single getIssue read to the gate budget when enforcement is ON so
    // a hung plugin fails closed in ~3s instead of stalling for the 30s RPC default
    // (#917, VG-NFR-002). fetchIssueForStart returns the full issue, reused as
    // prefetchedIssue below so the request still issues one RPC.
    issue = await fetchIssueForStart(req.params.projectId, externalId, active.pluginId);
  } catch (err) {
    // A gate ServiceError (GATE_INDETERMINATE) is a clean 409, not a plugin RPC
    // failure: surface it as its own status. Genuine OFF-path plugin RPC errors
    // still route through sendPluginRpcError.
    if (err instanceof ServiceError) {
      res.status(err.statusCode).json({ ...err.data, error: err.message });
    } else {
      sendPluginRpcError(res, err);
    }
    return;
  }

  const comments = await fetchPluginComments(active.pluginId, externalId);

  try {
    // Hard start-gate (#722): same enforcement as create-and-assign. When
    // enforceIssueDependencies is ON, refuse to assign a unit whose upstream
    // verify gate has not passed, reusing the freshly fetched issue so no second
    // getIssue RPC is needed (VG-NFR-002). A blocked or indeterminate gate throws a
    // 409 ServiceError (GATE_BLOCKED / GATE_INDETERMINATE) before the git
    // checkout, so the branch is never created.
    await assertGateOpen(req.params.projectId, externalId, active.pluginId, {
      prefetchedIssue: issue,
    });

    const result = await issueAssignment.assignIssue(
      req.params.projectId,
      benchId,
      issue,
      comments,
      appTheme,
    );
    res.json(result);
  } catch (err) {
    if (err instanceof ServiceError) {
      res.status(err.statusCode).json({ ...err.data, error: err.message });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

router.delete("/:projectId/benches/:id/assign-issue", async (req, res) => {
  let benchId: number;
  try {
    benchId = parseIntParam(req.params.id, "bench id");
  } catch {
    res.status(400).json({ error: "Invalid bench id" });
    return;
  }

  try {
    const bench = await issueAssignment.unassignIssue(req.params.projectId, benchId);
    res.json(bench);
  } catch (err) {
    sendGitHubErrorResponse(res, err);
  }
});

export default router;
