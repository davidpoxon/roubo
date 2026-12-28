// The routes that start, continue and hand out the delivery session of a Spec
// Bench (SB-FR-002, SB-FR-003, SB-FR-009), and the summary of its spec. The
// reads of the delivery and its controls are in ./delivery-v3.ts.
//
// Endpoints (mounted under /api/projects):
//   GET  /:projectId/benches/:id/delivery/spec-summary
//     -> 200 SpecBenchSpecSummary {slug, units, gates}: the units and the gates
//            of the spec in the bench workspace
//        400 INVALID_SLUG, or WORK_UNITS_INVALID + errors
//   POST /:projectId/benches/:id/delivery/launch
//     -> 202 {sessionId?}: a launch-mode bench's session launched again with no
//            resume argument, while the bench has no delivery (the create-time
//            launch failed, or the session ended before it wrote the record)
//        409 DELIVERY_RECORD_PRESENT: the bench has a record of contract 3,
//            which can resume
//        409 DELIVERY_NOT_LAUNCH_MODE: an attached bench launches no fresh
//            delivery
//        409 DELIVERY_VERSION_MISMATCH, DELIVERY_INVALID, DELIVERY_SESSION_LIVE,
//            BENCH_UNAVAILABLE and AGENT_PARAM_UNDECLARED, as resume
//   POST /:projectId/benches/:id/delivery/resume
//     -> 202 {resume, sessionId?}: the session launched again with the resume
//            argument of the record, from any phase but `complete` (DCB-WU-008)
//        409 DELIVERY_RECORD_MISSING: the bench has no delivery to resume
//        409 WRONG_LIFECYCLE_STATE + state: the phase of the record is complete
//        409 DELIVERY_VERSION_MISMATCH + found, supported: the record is of a
//            major that Roubo does not read
//        409 DELIVERY_INVALID + errors: the record cannot be read, or it fails
//            the check of contract 3
//        409 DELIVERY_SESSION_LIVE + state: the session the bench launched still
//            runs or is starting. The relaunch of a stopped host is this resume,
//            so the bench runs one host session (DCB-TC-103)
//        409 BENCH_UNAVAILABLE: the bench is clearing or in error
//        409 AGENT_PARAM_UNDECLARED + field, value, declared, agentPluginId: the
//            agent plugin no longer declares the model or the effort that the
//            bench keeps; no session starts (DCB-TC-107)
//   POST /:projectId/benches/:id/delivery/attach
//     -> 201 the launch descriptor with a fresh token, for the session that
//            already runs the delivery; launches nothing. The same
//            DELIVERY_SESSION_LIVE, BENCH_UNAVAILABLE and
//            DELIVERY_VERSION_MISMATCH 409s as resume
//   Each answers 404 NOT_FOUND with no such bench, and 404 NOT_SPEC_BENCH for a
//   bench of another variant.
//
// A bench whose workspace holds a record of the retired major has no delivery
// here (see selectDeliveryReader). The handout's body carries the plain token,
// so it is sent with Cache-Control: no-store and nothing here logs it.
import path from "node:path";
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { Bench } from "@roubo/shared";
import type { SpecBenchSpecSummary } from "@roubo/shared/delivery-bench";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { DELIVERY_READ_MAJORS } from "@roubo/shared/delivery-v3/view";
import {
  readBenchDeliveryRecordContract,
  type BenchDeliveryRecordContract,
} from "../lib/delivery-record-loader.js";
import { UnsafePathError } from "../lib/safe-path.js";
import * as benchManager from "../services/bench-manager.js";
import * as workUnitLoader from "../services/work-unit-loader.js";
import {
  DeliveryLaunchBlockedError,
  deliveryLaunchBlock,
  handOutDeliveryToken,
  launchDeliverySession,
  whenDeliveryBound,
} from "../services/delivery-session-launcher.js";
import { sendLaunchBlocked, sendLaunchFailed, startV3Host } from "./delivery-launch-answers.js";

const router = Router();

// Every handler reads the spec folder, so each is rate-limited (CodeQL
// js/missing-rate-limiting).
const deliveryReadRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});
const deliveryWriteRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

function specBenchOf(req: Request, res: Response): Bench | undefined {
  const projectId = String(req.params.projectId);
  const benchId = Number(req.params.id);
  const bench = Number.isInteger(benchId) ? benchManager.getBench(projectId, benchId) : undefined;
  if (!bench) {
    res.status(404).json({ error: "Bench not found", code: "NOT_FOUND" });
    return undefined;
  }
  if (bench.variant !== "specbench" || !bench.focusedSpecPath) {
    res.status(404).json({ error: "Bench is not a Spec Bench", code: "NOT_SPEC_BENCH" });
    return undefined;
  }
  return bench;
}

// The units and gates of the spec the bench delivers, read from the bench
// workspace. The read needs no delivery record, so the Delivery tab can show
// what the session is about to deliver while it starts.
router.get("/:projectId/benches/:id/delivery/spec-summary", deliveryReadRateLimiter, (req, res) => {
  const bench = specBenchOf(req, res);
  if (!bench) return;
  const slug = path.basename(bench.focusedSpecPath ?? "");
  try {
    const units = workUnitLoader.loadAllUnitsForSlug(bench.workspacePath, slug);
    const gates = units.filter((unit) => unit.kind === "verify").length;
    const body: SpecBenchSpecSummary = { slug, units: units.length - gates, gates };
    res.json(body);
  } catch (err) {
    if (err instanceof UnsafePathError) {
      res.status(400).json({ error: err.message, code: "INVALID_SLUG" });
      return;
    }
    if (err instanceof workUnitLoader.WorkUnitsValidationError) {
      res.status(400).json({ error: err.message, code: "WORK_UNITS_INVALID", errors: err.errors });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

function sendIfUnreadMajor(res: Response, contract: BenchDeliveryRecordContract): boolean {
  if (contract.reader !== "unknown") return false;
  const majors = DELIVERY_READ_MAJORS.join(", ");
  res.status(409).json({
    code: "DELIVERY_VERSION_MISMATCH",
    error: `The delivery record is at contract version ${contract.found}, and this bench reads major version ${majors}`,
    found: contract.found,
    supported: majors,
  });
  return true;
}

function sendIfInvalidRecord(res: Response, contract: BenchDeliveryRecordContract): boolean {
  if (contract.reader !== "invalid") return false;
  res.status(409).json({
    code: "DELIVERY_INVALID",
    error: contract.error,
    errors: [contract.error],
  });
  return true;
}

router.post(
  "/:projectId/benches/:id/delivery/launch",
  deliveryWriteRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    if (bench.deliveryBindMode !== "launch") {
      res.status(409).json({
        error: "An attached Spec Bench launches no delivery session of its own",
        code: "DELIVERY_NOT_LAUNCH_MODE",
      });
      return;
    }
    const contract = readBenchDeliveryRecordContract(bench);
    if (contract.reader === "v3") {
      res.status(409).json({
        error: "The bench already has a delivery record: resume the delivery instead",
        code: "DELIVERY_RECORD_PRESENT",
      });
      return;
    }
    if (sendIfUnreadMajor(res, contract) || sendIfInvalidRecord(res, contract)) return;
    const early = deliveryLaunchBlock(bench);
    if (early !== undefined) {
      sendLaunchBlocked(res, bench, early);
      return;
    }
    await benchManager.whenWorkspaceProvisioned(bench.projectId, bench.id);
    await whenDeliveryBound(bench.projectId, bench.id);
    try {
      const launched = await launchDeliverySession(bench);
      res.status(202).json({
        ...(launched.sessionId !== undefined && { sessionId: launched.sessionId }),
      });
    } catch (err) {
      if (err instanceof DeliveryLaunchBlockedError) {
        sendLaunchBlocked(res, bench, err.block);
        return;
      }
      sendLaunchFailed(res, err);
    }
  },
);

router.post(
  "/:projectId/benches/:id/delivery/resume",
  deliveryWriteRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const contract = readBenchDeliveryRecordContract(bench);
    if (sendIfUnreadMajor(res, contract) || sendIfInvalidRecord(res, contract)) return;
    if (contract.reader !== "v3") {
      res.status(409).json({
        error: "The bench has no delivery to resume",
        code: "DELIVERY_RECORD_MISSING",
      });
      return;
    }
    await resumeV3Delivery(res, bench, contract.record);
  },
);

// Resumes the delivery of a record of contract 3 (DCB-WU-008). The phase of the
// record is its lifecycle state: a complete delivery has nothing to resume, and
// each other phase resumes.
async function resumeV3Delivery(
  res: Response,
  bench: Bench,
  record: DeliveryV3Record,
): Promise<void> {
  const state = record.phase;
  if (state === "complete") {
    res.status(409).json({
      error: "The delivery is complete: there is nothing to resume",
      code: "WRONG_LIFECYCLE_STATE",
      state,
    });
    return;
  }
  const started = await startV3Host(res, bench, record);
  if (started === undefined) return;
  res.status(202).json({
    resume: record.delivery_id,
    ...(started.sessionId !== undefined && { sessionId: started.sessionId }),
  });
}

router.post(
  "/:projectId/benches/:id/delivery/attach",
  deliveryWriteRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    if (sendIfUnreadMajor(res, readBenchDeliveryRecordContract(bench))) return;
    await whenDeliveryBound(bench.projectId, bench.id);
    try {
      const descriptor = handOutDeliveryToken(bench);
      // The body carries the plain token: nothing may keep a copy of it.
      res.set("Cache-Control", "no-store");
      res.status(201).json(descriptor);
    } catch (err) {
      if (err instanceof DeliveryLaunchBlockedError) {
        sendLaunchBlocked(res, bench, err.block);
        return;
      }
      throw err;
    }
  },
);

export default router;
