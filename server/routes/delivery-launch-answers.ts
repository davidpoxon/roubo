// The answers of a route that launches the delivery session of a Spec Bench,
// and the start of the host session of a delivery of contract 3. The resume of
// routes/delivery.ts and the resume control of routes/delivery-v3-controls.ts
// (DCB-WU-012) start the host the same way and refuse it with the same codes:
//
//   409 DELIVERY_SESSION_LIVE + state: the session the bench launched still
//       runs or is starting, so the bench runs one host session (DCB-TC-103)
//   409 BENCH_UNAVAILABLE + status: the bench is clearing or in error
//   409 AGENT_PARAM_UNDECLARED + field, value, declared, agentPluginId: the
//       agent plugin no longer declares the model or the effort that the
//       bench keeps (DCB-TC-107)
//   502 DELIVERY_LAUNCH_FAILED: the session did not start
import type { Response } from "express";
import type { Bench } from "@roubo/shared";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import * as benchManager from "../services/bench-manager.js";
import {
  DeliveryAgentParamUndeclaredError,
  DeliveryLaunchBlockedError,
  deliveryLaunchBlock,
  launchDeliverySession,
  whenDeliveryBound,
  type DeliveryLaunchBlock,
} from "../services/delivery-session-launcher.js";

// A launch, a resume or a handout mints a new token, which revokes the one
// before it, so none goes ahead while the bench's own session runs or the bench
// is going.
// A resume passes the record's lifecycle state, which the refusal then names.
export function sendLaunchBlocked(
  res: Response,
  bench: Bench,
  block: DeliveryLaunchBlock,
  lifecycleState?: string,
): void {
  if (block === "session_live") {
    res.status(409).json({
      error:
        lifecycleState === undefined
          ? "The delivery session of this bench is still running"
          : `The delivery is ${lifecycleState} and the delivery session of this bench is still running`,
      code: "DELIVERY_SESSION_LIVE",
      ...(bench.deliverySessionId !== undefined && { sessionId: bench.deliverySessionId }),
      ...(lifecycleState !== undefined && { state: lifecycleState }),
    });
    return;
  }
  res.status(409).json({
    error: `The bench is ${block === "clearing" ? "being cleared" : "in error"}`,
    code: "BENCH_UNAVAILABLE",
    status: block,
  });
}

export function sendLaunchFailed(res: Response, err: unknown): void {
  // The bench keeps a model or an effort that its agent plugin no longer
  // declares: no session starts, and the bench opens the choice of the model.
  if (err instanceof DeliveryAgentParamUndeclaredError) {
    const { agentPluginId, field, value, declared } = err.undeclared;
    res.status(409).json({
      error: err.message,
      code: "AGENT_PARAM_UNDECLARED",
      agentPluginId,
      field,
      value,
      declared,
    });
    return;
  }
  const reason = err instanceof Error && err.message ? err.message : String(err);
  res.status(502).json({
    error: `The delivery session did not start: ${reason}`,
    code: "DELIVERY_LAUNCH_FAILED",
  });
}

/**
 * Starts the host session of the delivery of the record with the skill of the
 * new core, to resume it (DCB-WU-008). Answers the id of the session, or
 * undefined once a refusal is sent. It starts no session while the session of
 * the bench is live.
 */
export async function startV3Host(
  res: Response,
  bench: Bench,
  record: Pick<DeliveryV3Record, "delivery_id" | "phase">,
): Promise<{ sessionId: string | undefined } | undefined> {
  const state = record.phase;
  const early = deliveryLaunchBlock(bench);
  if (early !== undefined) {
    sendLaunchBlocked(res, bench, early, state);
    return undefined;
  }
  await benchManager.whenWorkspaceProvisioned(bench.projectId, bench.id);
  await whenDeliveryBound(bench.projectId, bench.id);
  try {
    const launched = await launchDeliverySession(bench, {
      resume: record.delivery_id,
      kernel: "next",
    });
    return { sessionId: launched.sessionId };
  } catch (err) {
    if (err instanceof DeliveryLaunchBlockedError) {
      sendLaunchBlocked(res, bench, err.block, state);
      return undefined;
    }
    sendLaunchFailed(res, err);
    return undefined;
  }
}
