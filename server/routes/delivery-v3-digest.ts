// The digest routes of a delivery of contract 3 (DCB-WU-003), mounted under
// /api/projects beside the other v3 routes (routes/delivery-v3.ts).
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   GET /v3/digest
//     -> 200 V3Digest {lastViewedSeq, seq, complete, entries} (see
//            @roubo/shared/delivery-v3/digest): what changed since the
//            operator last viewed the delivery, read from the v3 event log of
//            the bench above the bench's deliveryLastViewedSeq. No entry before
//            the first view, nor for a last view of another delivery or above
//            both the current seq and the seq of the record. `complete` is
//            false when the log no longer holds each event above the last view;
//            the digest then adds what waits for the operator in the record.
//        409 NOT_V3_DELIVERY + contract: the view of the bench is not v3
//        404 NOT_FOUND / NOT_SPEC_BENCH: as GET /view
//
//   POST /v3/digest/seen  body {seq?}
//     -> 204 the bench's deliveryLastViewedSeq set to the current seq of the
//            digest (the highest seq that the log holds, or the seq of the
//            record when it holds none), or to `seq` when it is given and not
//            above it, with the delivery id in deliveryLastViewedDeliveryId,
//            and saved. It never stores less than a saved view of the same
//            delivery that the GET accepts. The next digest
//            lists only what comes after it, and an event still on its way
//            when the record is ahead of the log is never marked seen before
//            the digest can list it.
//        400 INVALID_BODY + field `seq`: given and not a non-negative integer
//        409 and 404 as GET /v3/digest
//
// The bench keeps one last view for both contracts. The delivery id that goes
// with it keeps a view of one delivery from counting for another.
import { Router, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { Bench } from "@roubo/shared";
import { deriveV3Digest, v3DigestSeq, type V3Digest } from "@roubo/shared/delivery-v3/digest";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as benchManager from "../services/bench-manager.js";
import * as stateService from "../services/state.js";
import { readBenchDeliveryView } from "../services/delivery-v3/record-service.js";
import { v3Timeline } from "../services/delivery-v3/event-log.js";
import { specBenchOf } from "./delivery-v3.js";

const router = Router();

// A read reads the record file (CodeQL js/missing-rate-limiting). The client
// reads the digest once each time the view opens.
const digestReadRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// A mark may write the state file.
const digestSeenRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

/** The v3 view of the bench, or undefined once the 409 is sent. */
function v3ViewOf(bench: Bench, res: Response): DeliveryV3View | undefined {
  const view = readBenchDeliveryView(bench);
  if (view.contract !== "v3") {
    res.status(409).json({
      error: "The delivery of this bench is not of contract 3",
      code: "NOT_V3_DELIVERY",
      contract: view.contract,
    });
    return undefined;
  }
  return view;
}

router.get("/:projectId/benches/:id/delivery/v3/digest", digestReadRateLimiter, (req, res) => {
  const bench = specBenchOf(req, res);
  if (!bench) return;
  const view = v3ViewOf(bench, res);
  if (!view) return;
  const body: V3Digest = deriveV3Digest({
    record: view.record,
    events: v3Timeline(bench.projectId, bench.id, view.record.delivery_id),
    lastViewedSeq: bench.deliveryLastViewedSeq ?? null,
    lastViewedDeliveryId: bench.deliveryLastViewedDeliveryId ?? null,
  });
  res.json(body);
});

router.post(
  "/:projectId/benches/:id/delivery/v3/digest/seen",
  digestSeenRateLimiter,
  (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const seen: unknown = (req.body as { seq?: unknown } | undefined)?.seq;
    if (
      seen !== undefined &&
      (typeof seen !== "number" || !Number.isSafeInteger(seen) || seen < 0)
    ) {
      res.status(400).json({
        error: "seq must be a non-negative integer seq when it is given",
        code: "INVALID_BODY",
        field: "seq",
      });
      return;
    }
    const view = v3ViewOf(bench, res);
    if (!view) return;
    const current = v3DigestSeq(
      view.record,
      v3Timeline(bench.projectId, bench.id, view.record.delivery_id),
    );
    // A view of an older seq stores that seq, so the events after it stay in
    // the next digest; never one above the current seq. A saved view of the
    // same delivery that the digest accepts (not above both the current seq
    // and the seq of the record) is a floor: the log may be behind it after a
    // restart, and the events up to it were seen.
    const marked = seen === undefined ? current : Math.min(seen, current);
    const saved =
      bench.deliveryLastViewedDeliveryId === view.record.delivery_id &&
      bench.deliveryLastViewedSeq !== null &&
      bench.deliveryLastViewedSeq !== undefined &&
      bench.deliveryLastViewedSeq <= Math.max(current, view.record.seq)
        ? bench.deliveryLastViewedSeq
        : null;
    bench.deliveryLastViewedSeq = saved === null ? marked : Math.max(saved, marked);
    bench.deliveryLastViewedDeliveryId = view.record.delivery_id;
    if (benchManager.isBenchLive(bench.projectId, bench.id)) {
      stateService.updateBench(stateService.toPersistedBench(bench));
    }
    res.status(204).end();
  },
);

export default router;
