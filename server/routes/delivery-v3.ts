// The delivery routes of contract 3 (DCB-FR-002, DCB-FR-005), mounted under
// /api/projects beside the routes of the delivery session (routes/delivery.ts).
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   GET /view
//     -> 200 DeliveryView (see @roubo/shared/delivery-v3/view): the reader of
//            the bench's record file and, for a record of contract 3, the
//            view {contract: "v3", now, record, controls, history,
//            session, forgeOrigin}. Each fact of the view comes from the
//            record file, but for forgeOrigin, the forge origin of the
//            project from `project.repo` of its roubo.yaml. A
//            bench with no record, or with a record of the retired major 1,
//            answers {contract: "none"}, one of a major Roubo does not read
//            {contract: "unknown", found, supported}, and one that cannot be
//            read {contract: "invalid", error}. A record that cannot be read
//            keeps the last good view for up to 10 seconds, and
//            an unsafe record path gives the read error at once (see
//            services/delivery-v3/record-service.ts). The read also watches
//            the record file, so a change of it sends the delivery frame with
//            `change: "record"` on GET /api/notifications/stream.
//        404 NOT_FOUND: no such bench. 404 NOT_SPEC_BENCH: not a Spec Bench
//
//   GET /v3/timeline?unit=<id>
//     -> 200 {events}: the events the bench accepted for the delivery of its
//            v3 record, oldest first and newest last; with `unit`, only the
//            events about that unit
//        409 NOT_V3_DELIVERY + contract: the view of the bench is not v3
//        400 INVALID_QUERY + field: `unit` is not one non-empty id
//        404 as GET /view
//
//   GET /v3/activity
//     -> 200 DeliveryV3ActivityResponse (see @roubo/shared/delivery-v3/activity):
//            {activity}, what each agent does right now, from the activity file
//            that the kernel keeps in the folder of the delivery, or null when
//            no file tells it (see lib/delivery-activity.ts)
//        409 NOT_V3_DELIVERY, 404 as GET /v3/timeline
//
//   GET /v3/digest, POST /v3/digest/seen: see routes/delivery-v3-digest.ts
//   POST /v3/controls: see routes/delivery-v3-controls.ts
//   POST /v3/plan-confirm: see routes/delivery-v3-plan.ts
//   POST /v3/ledger-accept: see routes/delivery-v3-ledger.ts
//   GET /v3/decisions/:decisionId/images/:side: see routes/delivery-images.ts
//
// The `controls` of a v3 view are the controls of the bench's v3 control
// store that the kernel has not handled yet (DCB-WU-009).
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { Bench } from "@roubo/shared";
import type { DeliveryV3ActivityResponse } from "@roubo/shared/delivery-v3/activity";
import type { DeliveryV3Event, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { readBenchDeliveryActivity } from "../lib/delivery-activity.js";
import * as benchManager from "../services/bench-manager.js";
import { readBenchDeliveryView } from "../services/delivery-v3/record-service.js";
import { v3Timeline } from "../services/delivery-v3/event-log.js";

const router = Router();

// A view read stats the record file and may read it (CodeQL
// js/missing-rate-limiting). The client reads the view on an interval and on
// each frame, so the limit is wide.
const deliveryViewRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// The tab reads the activity every 2 seconds while an agent runs, so it has a
// limit of its own and takes no read from the view.
const deliveryActivityRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

/** The v3 record of the bench, or undefined once the 409 is sent. */
function v3RecordOf(bench: Bench, res: Response): DeliveryV3Record | undefined {
  const view = readBenchDeliveryView(bench);
  if (view.contract === "v3") return view.record;
  res.status(409).json({
    error: "The delivery of this bench is not of contract 3",
    code: "NOT_V3_DELIVERY",
    contract: view.contract,
  });
  return undefined;
}

/** The Spec Bench of the request, or undefined once the 404 is sent. */
export function specBenchOf(req: Request, res: Response): Bench | undefined {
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

router.get("/:projectId/benches/:id/delivery/view", deliveryViewRateLimiter, (req, res) => {
  const bench = specBenchOf(req, res);
  if (!bench) return;
  res.json(readBenchDeliveryView(bench));
});

router.get("/:projectId/benches/:id/delivery/v3/timeline", deliveryViewRateLimiter, (req, res) => {
  const bench = specBenchOf(req, res);
  if (!bench) return;
  const unit = req.query.unit;
  if (unit !== undefined && (typeof unit !== "string" || unit.length === 0)) {
    res.status(400).json({
      error: "unit must be one non-empty unit id",
      code: "INVALID_QUERY",
      field: "unit",
    });
    return;
  }
  const record = v3RecordOf(bench, res);
  if (!record) return;
  const events: DeliveryV3Event[] = v3Timeline(bench.projectId, bench.id, record.delivery_id, unit);
  res.json({ events });
});

router.get(
  "/:projectId/benches/:id/delivery/v3/activity",
  deliveryActivityRateLimiter,
  (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const record = v3RecordOf(bench, res);
    if (!record) return;
    const answer: DeliveryV3ActivityResponse = {
      activity: readBenchDeliveryActivity(bench, record.delivery_id),
    };
    res.json(answer);
  },
);

export default router;
