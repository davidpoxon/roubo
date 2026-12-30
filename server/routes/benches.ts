import { Router } from "express";
import * as benchManager from "../services/bench-manager.js";
import { BenchError } from "../services/bench-manager.js";
import { serializeBench } from "../services/bench-serializer.js";
import { getDirtyState } from "../services/git-state.js";
import * as notificationService from "../services/notification.js";
import * as toolService from "../services/tool-launcher.js";
import { listAgentPresets } from "../services/agent-presets.js";
import * as issueAssignment from "../services/issue-assignment.js";
import * as projectRegistry from "../services/project-registry.js";
import * as pluginManager from "../services/plugin-manager.js";
import { resolveActivePlugin } from "../services/active-plugin.js";
import { assertGateOpen, fetchIssueForStart } from "../services/start-gate.js";
import { RouteError, parseIntParam } from "./helpers.js";
import {
  getActivePluginOrRespond,
  fetchPluginComments,
  resolveActivePluginQuiet,
} from "./plugin-route-helpers.js";
import { sendPluginRpcError } from "./plugin-rpc-error.js";
import { ServiceError } from "../services/service-error.js";
import { isAlertExternalId } from "../services/alert-external-id.js";
import { assignedIssueFetchId } from "../services/issue-formatting.js";
import { bindDeliveryOnCreate } from "../services/delivery-session-launcher.js";
import {
  describeAgentNotAvailable,
  isAgentNotAvailable,
  resolveAgent,
} from "../services/agent-plugin-registry.js";
import {
  checkDeliveryAgentParams,
  deliveryAgentIdOf,
  freshenDeliveryAgentChoices,
} from "../services/delivery-agent-params.js";
import {
  BENCH_VARIANTS,
  DEFAULT_SPEC_BENCH_DECISION_MODE,
  SPEC_BENCH_BIND_MODES,
  SPEC_BENCH_DECISION_MODES,
  isBenchVariant,
  isSpecBenchDecisionMode,
} from "@roubo/shared";
import type {
  Bench,
  DeliveryAgentParams,
  CreateBenchRequest,
  AssignContainerRequest,
  ExecuteToolRequest,
  NormalizedIssue,
  SpecBenchBindMode,
  SpecBenchDeliveryRequest,
} from "@roubo/shared";

const router = Router();

/**
 * The bench as the client reads it, with the derived `stale` flag
 * (HR-FR-004). Every bench this router sends goes through it.
 */
function wire(bench: Bench): Bench;
function wire(bench: Bench | undefined): Bench | undefined;
function wire(bench: Bench | undefined): Bench | undefined {
  return bench && serializeBench(bench);
}

function handleCreateBenchError(res: import("express").Response, err: unknown) {
  if (err instanceof ServiceError) {
    res.status(err.statusCode).json({ ...err.data, error: err.message });
  } else if (err instanceof BenchError) {
    const status =
      err.code === "PROJECT_NOT_FOUND"
        ? 404
        : err.code === "NO_BENCHES" || err.code === "GLOBAL_CAP_REACHED"
          ? 409
          : 400;
    res.status(status).json({ error: err.message, code: err.code });
  } else {
    res.status(500).json({ error: (err as Error).message });
  }
}

function handleBenchError(res: import("express").Response, err: unknown) {
  if (err instanceof RouteError) {
    res.status(err.statusCode).json({ error: err.message });
  } else if (err instanceof BenchError) {
    const status = ["NOT_FOUND", "PROJECT_NOT_FOUND", "CONTAINER_NOT_FOUND"].includes(err.code)
      ? 404
      : 400;
    // A COMPONENT_NOT_BOUND error whose bound plugin is merely uninstalled carries
    // where it can be installed from (CPHMTP-FR-008, #978). Spread it through
    // so the client can offer install-from-<source> / pick-a-source rather than
    // re-resolving the sources itself. Every other error omits the key entirely, so
    // an absent `resolution` keeps meaning "no install affordance". A bound-but-
    // unconsented plugin instead carries `consent.pluginId` (#991) so the
    // bench page can open an actionable consent prompt; likewise absent otherwise.
    res.status(status).json({
      error: err.message,
      code: err.code,
      ...(err.resolution ? { resolution: err.resolution } : {}),
      ...(err.consent ? { consent: err.consent } : {}),
    });
  } else {
    res.status(500).json({ error: (err as Error).message });
  }
}

router.get("/:projectId/benches", (req, res) => {
  let benches = benchManager.getBenches(req.params.projectId);
  const issue = parseInt(req.query.issue as string, 10);
  if (!isNaN(issue)) {
    // The ?issue= filter targets GitHub issue numbers. Alert-backed benches reuse
    // assignedIssue.number for the alert number, so skip them to avoid colliding
    // with a real issue #N. See #297.
    benches = benches.filter(
      (b) => b.assignedIssue?.number === issue && !isAlertExternalId(b.assignedIssue?.externalId),
    );
  }
  res.json(benches.map((b) => wire(b)));
});

router.post("/:projectId/benches", async (req, res) => {
  const {
    branch,
    externalId,
    branchConflictResolution,
    variant,
    focusedSpecPath,
    delivery,
    appTheme,
  } = req.body as CreateBenchRequest;

  // A variant the server does not know is refused before anything else, so a
  // typo never falls through to the plain-bench path and claims a bench
  // (SB-TC-002).
  if (variant !== undefined && !isBenchVariant(variant)) {
    res.status(400).json({
      error: `Unknown variant '${String(variant)}': variant must be one of ${BENCH_VARIANTS.join(", ")}`,
      code: "INVALID_VARIANT",
    });
    return;
  }

  // Spec Bench create (SB-FR-001). It claims a number, ports and a workspace
  // through the same createBench path as every bench, and binds a spec folder.
  // The folder is validated for containment and existence inside
  // bench-manager.createBench (BenchError "INVALID_FOCUS" -> 400).
  if (variant === "specbench") {
    if (typeof focusedSpecPath !== "string" || focusedSpecPath.length === 0) {
      res.status(400).json({
        error: "focusedSpecPath must be a non-empty string for a specbench variant",
        code: "INVALID_FOCUS",
      });
      return;
    }
    const mode = (delivery as { mode?: unknown } | undefined)?.mode;
    if (
      typeof delivery !== "object" ||
      delivery === null ||
      typeof mode !== "string" ||
      !(SPEC_BENCH_BIND_MODES as readonly string[]).includes(mode)
    ) {
      res.status(400).json({
        error: `delivery.mode must be one of ${SPEC_BENCH_BIND_MODES.join(", ")} for a specbench variant`,
        code: "INVALID_DELIVERY",
      });
      return;
    }
    // The decision mode the session starts in (SB-FR-031): attended unless the
    // request asks for auto, and the agent plugin it launches with: the default
    // unless the request names one (#1616). Only a launch hands them to a
    // session, so attach ignores both; an unknown value is refused before any
    // bench is claimed.
    let deliveryRequest: SpecBenchDeliveryRequest = { mode: mode as SpecBenchBindMode };
    if (mode === "launch") {
      const decisionMode = (delivery as { decisionMode?: unknown }).decisionMode;
      if (decisionMode !== undefined && !isSpecBenchDecisionMode(decisionMode)) {
        res.status(400).json({
          error: `Unknown decision mode '${String(decisionMode)}': delivery.decisionMode must be one of ${SPEC_BENCH_DECISION_MODES.join(", ")}`,
          code: "INVALID_DECISION_MODE",
        });
        return;
      }
      const agentPluginId = (delivery as { agentPluginId?: unknown }).agentPluginId;
      if (agentPluginId !== undefined) {
        if (typeof agentPluginId !== "string" || agentPluginId.length === 0) {
          res.status(400).json({
            error: "delivery.agentPluginId must be a non-empty string",
            code: "INVALID_AGENT",
          });
          return;
        }
        const resolved = resolveAgent(agentPluginId);
        if (isAgentNotAvailable(resolved)) {
          res.status(400).json({
            error: describeAgentNotAvailable(resolved),
            code: "INVALID_AGENT",
          });
          return;
        }
      }
      // The model and the effort of the main session: each must be a value the
      // delivery agent declares, and an absent key leaves the setting of the
      // project or of Roubo in effect. A client of an earlier version also
      // sends `kernel`, which is ignored: one skill runs each delivery.
      const rawAgentParams = (delivery as { agentParams?: unknown }).agentParams;
      let agentParams: DeliveryAgentParams | undefined;
      if (rawAgentParams !== undefined) {
        const deliveryAgentId = deliveryAgentIdOf(agentPluginId as string | undefined);
        const fresh = await freshenDeliveryAgentChoices(deliveryAgentId);
        const checked = checkDeliveryAgentParams(rawAgentParams, deliveryAgentId, fresh);
        if (!checked.ok) {
          res.status(400).json({
            error: checked.error,
            code: checked.code === "INVALID_BODY" ? "INVALID_AGENT_PARAMS" : checked.code,
            field: checked.field,
          });
          return;
        }
        agentParams = checked.params;
      }
      deliveryRequest = {
        mode: "launch",
        decisionMode: decisionMode ?? DEFAULT_SPEC_BENCH_DECISION_MODE,
        ...(agentPluginId !== undefined && { agentPluginId }),
        ...(agentParams !== undefined && { agentParams }),
      };
    }
    try {
      const bench = benchManager.createBench(req.params.projectId, undefined, {
        variant: "specbench",
        focusedSpecPath,
        delivery: deliveryRequest,
      });
      res.status(201).json(wire(bench));
      // Once the workspace exists: launch mode starts the delivery session,
      // attach mode launches nothing; its token is minted when POST
      // /delivery/attach hands it out (SB-FR-002, SB-FR-003).
      void bindDeliveryOnCreate(bench);
    } catch (err) {
      handleCreateBenchError(res, err);
    }
    return;
  }

  // TestBench-variant create (#459). A TestBench has no issue/branch coupling: it
  // binds a focused spec instead. Validation + containment of focusedSpecPath
  // happens inside bench-manager.createBench (BenchError "INVALID_FOCUS" -> 400).
  if (variant === "testbench") {
    if (typeof focusedSpecPath !== "string" || focusedSpecPath.length === 0) {
      res
        .status(400)
        .json({ error: "focusedSpecPath must be a non-empty string for a testbench variant" });
      return;
    }
    try {
      const bench = benchManager.createBench(req.params.projectId, undefined, {
        variant: "testbench",
        focusedSpecPath,
      });
      res.status(201).json(wire(bench));
    } catch (err) {
      if (err instanceof BenchError) {
        const status =
          err.code === "PROJECT_NOT_FOUND"
            ? 404
            : err.code === "NO_BENCHES" || err.code === "GLOBAL_CAP_REACHED"
              ? 409
              : 400;
        res.status(status).json({ error: err.message, code: err.code });
      } else {
        res.status(500).json({ error: (err as Error).message });
      }
    }
    return;
  }

  // Combined create-and-assign flow by externalId, for any active integration
  // (plain GitHub issues, security alerts, Jira keys, etc.). The issue is fetched
  // (and, for alerts, redacted) by the active plugin's getIssue, so the host only
  // ever sees the NormalizedIssue (FR-043, NFR-012).
  if (externalId !== undefined) {
    if (typeof externalId !== "string" || externalId.length === 0) {
      res.status(400).json({ error: "externalId must be a non-empty string" });
      return;
    }

    // #915: when enforcement is ON and there is no active integration plugin,
    // run the gate before getActivePluginOrRespond so the refusal surfaces the
    // gate-state contract (409 GATE_INDETERMINATE, per NFR-003 / TC-033) rather
    // than the generic 503 no-active-integration that would otherwise fire first
    // and hide the gate reason. With enforcement OFF, assertGateOpen is a no-op
    // (no pluginId, no prefetchedIssue) and the 503 below is preserved unchanged.
    if (!resolveActivePlugin(req.params.projectId)) {
      try {
        await assertGateOpen(req.params.projectId, externalId, undefined);
      } catch (err) {
        handleCreateBenchError(res, err);
        return;
      }
    }

    const active = await getActivePluginOrRespond(req.params.projectId, res);
    if (!active) return;

    let issue: NormalizedIssue;
    try {
      // Bound the single getIssue read to the gate budget when enforcement is ON
      // so a hung plugin fails closed in ~3s instead of stalling for the 30s RPC
      // default (#917, NFR-002). fetchIssueForStart returns the full issue, which
      // is reused as prefetchedIssue below so the request still issues one RPC.
      issue = await fetchIssueForStart(req.params.projectId, externalId, active.pluginId);
    } catch (err) {
      // A gate ServiceError (GATE_INDETERMINATE) is a clean 409, not a plugin RPC
      // failure: route it through handleCreateBenchError so it is not remapped by
      // sendPluginRpcError. Genuine OFF-path plugin RPC errors still surface as
      // plugin-RPC errors.
      if (err instanceof ServiceError) {
        handleCreateBenchError(res, err);
      } else {
        sendPluginRpcError(res, err);
      }
      return;
    }

    const comments = await fetchPluginComments(active.pluginId, externalId);

    try {
      // Hard start-gate (#722): when enforceIssueDependencies is ON, refuse to
      // create-and-assign a unit whose upstream verify gate has not passed. The
      // freshly fetched issue is reused so no second getIssue RPC is needed
      // (NFR-002). A blocked or indeterminate gate throws a 409 ServiceError
      // (GATE_BLOCKED / GATE_INDETERMINATE) routed through handleCreateBenchError,
      // so no bench is created.
      await assertGateOpen(req.params.projectId, externalId, active.pluginId, {
        prefetchedIssue: issue,
      });

      const result = await issueAssignment.createBenchAndAssignFromIssue(
        req.params.projectId,
        issue,
        comments,
        branchConflictResolution,
        appTheme,
      );
      if (result.status === "conflict") {
        res.status(409).json(result);
        return;
      }
      res.status(201).json(result);
    } catch (err) {
      handleCreateBenchError(res, err);
    }
    return;
  }

  // Existing flow: create bench without issue
  if (branch !== undefined) {
    if (typeof branch !== "string" || !branch || !/^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/.test(branch)) {
      res.status(400).json({
        error:
          "Invalid branch name. Only alphanumeric characters, slashes, underscores, dots, and hyphens are allowed.",
      });
      return;
    }
  }

  try {
    const bench = benchManager.createBench(req.params.projectId, branch);
    res.status(201).json(wire(bench));
  } catch (err) {
    if (err instanceof BenchError) {
      const status =
        err.code === "PROJECT_NOT_FOUND"
          ? 404
          : err.code === "NO_BENCHES" || err.code === "GLOBAL_CAP_REACHED"
            ? 409
            : 400;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.get("/:projectId/benches/:id", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = benchManager.getBench(req.params.projectId, benchId);
    if (!bench) {
      res.status(404).json({ error: "Bench not found" });
      return;
    }

    let enrichedBench = bench;
    if (
      bench.assignedIssue &&
      projectRegistry.resolveEnforceIssueDependencies(req.params.projectId)
    ) {
      // Blocking info is plugin-provided: re-fetch the assigned issue via the
      // active integration and read its blockedBy (externalIds). Best-effort and
      // informational, so any failure (no active plugin, RPC error) is silent.
      const active = await resolveActivePluginQuiet(req.params.projectId);
      if (active) {
        try {
          const issue = await pluginManager.invoke<NormalizedIssue>(active.pluginId, "getIssue", {
            externalId: assignedIssueFetchId(req.params.projectId, bench.assignedIssue),
          });
          if (issue.blockedBy.length > 0) {
            enrichedBench = {
              ...bench,
              assignedIssue: { ...bench.assignedIssue, blockedBy: issue.blockedBy },
            };
          }
        } catch {
          // Blocking data is informational; fail silently
        }
      }
    }

    res.json(wire(enrichedBench));
  } catch (err) {
    handleBenchError(res, err);
  }
});

router.delete("/:projectId/benches/:id", async (req, res) => {
  const removeWorkspace = req.query.removeWorkspace === "true";
  const force = req.query.force === "true";

  try {
    const benchId = parseIntParam(req.params.id, "bench id");

    if (removeWorkspace) {
      const bench = benchManager.getBench(req.params.projectId, benchId);
      if (!bench) {
        res.status(404).json({ error: "Bench not found" });
        return;
      }

      // getDirtyState treats a blank-workspacePath bench (allowlist-rejected, see
      // bench-manager.initialize()) as clean, so this never probes git with cwd="".
      const dirtyState = await getDirtyState(bench);
      if (!dirtyState.clean && !force) {
        res.status(409).json({
          error: "Bench has uncommitted work; pass force=true to override",
          code: "bench-dirty",
          reasons: dirtyState.reasons,
        });
        return;
      }
    }

    const bench = benchManager.teardownBench(req.params.projectId, benchId, removeWorkspace);
    res.status(202).json(wire(bench));
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      const status = err.code === "NOT_FOUND" ? 404 : 400;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.post("/:projectId/benches/:id/cleanup-and-retry", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = await benchManager.cleanupAndRetryBench(req.params.projectId, benchId);
    res.json(wire(bench));
    // The retry re-provisions the workspace from scratch, so a Spec Bench binds
    // to its delivery again once it exists: launch mode starts the session that
    // the failed round never started (SB-FR-002). The delivery record went with
    // the old workspace.
    if (bench.variant === "specbench") void bindDeliveryOnCreate(bench);
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      const status =
        err.code === "NOT_FOUND" || err.code === "PROJECT_NOT_FOUND"
          ? 404
          : err.code === "INVALID_STATE"
            ? 409
            : 400;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.post("/:projectId/benches/:id/start", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = benchManager.startAllComponents(req.params.projectId, benchId);
    res.json(wire(bench));
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

// 'Restart with new config' (HR-FR-005): stop the components, take a new
// snapshot of the live roubo.yaml, and start them again. Answers as Start does,
// with the bench whose components are starting.
router.post("/:projectId/benches/:id/restart-with-config", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = await benchManager.restartBenchWithConfig(req.params.projectId, benchId);
    res.json(wire(bench));
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      const status =
        err.code === "NOT_FOUND" || err.code === "PROJECT_NOT_FOUND"
          ? 404
          : err.code === "INVALID_STATE"
            ? 409
            : 400;
      res.status(status).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.post("/:projectId/benches/:id/stop", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    await benchManager.stopAllComponents(req.params.projectId, benchId);
    const bench = benchManager.getBench(req.params.projectId, benchId);
    res.json(wire(bench));
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.post("/:projectId/benches/:id/components/:name/start", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    await benchManager.startComponent(req.params.projectId, benchId, req.params.name);
    const bench = benchManager.getBench(req.params.projectId, benchId);
    res.json(wire(bench));
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      // This route is the one that surfaces an actionable missing-plugin error:
      // per-component Start is non-resilient, so a COMPONENT_NOT_BOUND throw
      // propagates here rather than being recorded on the component's status.
      // Carry the resolution through so the dialog can offer install-from-<source>
      // (CPHMTP-FR-008, #978), and the consent payload so a bound-but-
      // unconsented plugin surfaces an actionable consent prompt on the bench page
      // (#991, AC3): this is exactly where the resumed start's consent-gate
      // 400 lands. Kept as its own 400 rather than routed through handleBenchError,
      // which would remap this route's NOT_FOUND codes to 404.
      res.status(400).json({
        error: err.message,
        code: err.code,
        ...(err.resolution ? { resolution: err.resolution } : {}),
        ...(err.consent ? { consent: err.consent } : {}),
      });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.post("/:projectId/benches/:id/components/:name/stop", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    await benchManager.stopComponent(req.params.projectId, benchId, req.params.name);
    const bench = benchManager.getBench(req.params.projectId, benchId);
    res.json(wire(bench));
  } catch (err) {
    if (err instanceof RouteError) {
      res.status(err.statusCode).json({ error: err.message });
    } else if (err instanceof BenchError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  }
});

router.get("/:projectId/benches/:id/components/:name/logs", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const parsedTail = parseInt(req.query.tail as string, 10);
    const tail = Number.isNaN(parsedTail) ? 200 : parsedTail;
    const logs = benchManager.getComponentLogs(
      req.params.projectId,
      benchId,
      req.params.name,
      tail,
    );
    res.json({ logs });
  } catch (err) {
    handleBenchError(res, err);
  }
});

// Recorded privileged broker calls for this bench (#680). Returns AuditEntry[] in
// chronological order, optionally filtered to a single plugin via ?pluginId=.
router.get("/:projectId/benches/:id/audit-log", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const pluginId = typeof req.query.pluginId === "string" ? req.query.pluginId : undefined;
    const entries = benchManager.queryAuditLog(req.params.projectId, benchId, pluginId);
    res.json(entries);
  } catch (err) {
    handleBenchError(res, err);
  }
});

// ── Tool routes ──

router.get("/:projectId/benches/:id/tools", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const tools = toolService.getResolvedTools(req.params.projectId, benchId);
    res.json(tools);
  } catch (err) {
    handleBenchError(res, err);
  }
});

router.post("/:projectId/benches/:id/tools/:index/execute", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const index = parseIntParam(req.params.index, "tool index");
    const { userName } = (req.body ?? {}) as ExecuteToolRequest;
    const result = await toolService.executeTool(req.params.projectId, benchId, index, userName);
    if (!result.success) {
      res.status(400).json(result);
    } else {
      res.json(result);
    }
  } catch (err) {
    handleBenchError(res, err);
  }
});

// ── Agent tool preset routes (AP-FR-008, AP-FR-009, #1057) ──

// Bench-independent by design: a preset is a launch configuration, not bench
// state, so every bench in the project offers the same list. Built-in presets
// come first, then app-level presets, then the project's own `roubo.yaml`
// entries (AP-TC-026). Each entry is resolved on read, so the response reflects
// the default agent as it stands right now (AP-TC-031, AP-TC-039).
router.get("/:projectId/agent-presets", (req, res) => {
  try {
    res.json({ presets: listAgentPresets(req.params.projectId) });
  } catch (err) {
    handleBenchError(res, err);
  }
});

// ── Notification routes ──

router.delete("/:projectId/benches/:id/notifications", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = benchManager.getBench(req.params.projectId, benchId);
    if (!bench) {
      res.status(404).json({ error: "Bench not found" });
      return;
    }
    notificationService.dismissBenchLevelForBench(bench);
    res.json(notificationService.getNotifications(bench));
  } catch (err) {
    handleBenchError(res, err);
  }
});

router.delete("/:projectId/benches/:id/notifications/:notificationId", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = benchManager.getBench(req.params.projectId, benchId);
    if (!bench) {
      res.status(404).json({ error: "Bench not found" });
      return;
    }
    notificationService.dismissOne(bench, req.params.notificationId);
    res.json(notificationService.getNotifications(bench));
  } catch (err) {
    handleBenchError(res, err);
  }
});

router.post("/:projectId/benches/:id/notifications/:notificationId/seen", (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = benchManager.getBench(req.params.projectId, benchId);
    if (!bench) {
      res.status(404).json({ error: "Bench not found" });
      return;
    }
    notificationService.markWaitSeen(bench, req.params.notificationId);
    res.json(notificationService.getNotifications(bench));
  } catch (err) {
    handleBenchError(res, err);
  }
});

// ── Container assignment routes ──

router.post("/:projectId/benches/:id/assign-container", async (req, res) => {
  const { containerId, component } = req.body as AssignContainerRequest;

  if (!containerId || !component) {
    res.status(400).json({ error: "containerId and component are required" });
    return;
  }

  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = await benchManager.assignContainer(
      req.params.projectId,
      benchId,
      component,
      containerId,
    );
    res.json(wire(bench));
  } catch (err) {
    handleBenchError(res, err);
  }
});

router.delete("/:projectId/benches/:id/assign-container/:component", async (req, res) => {
  try {
    const benchId = parseIntParam(req.params.id, "bench id");
    const bench = await benchManager.unassignContainer(
      req.params.projectId,
      benchId,
      req.params.component,
    );
    res.json(wire(bench));
  } catch (err) {
    handleBenchError(res, err);
  }
});

export default router;
