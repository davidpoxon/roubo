// The images of a visual case of a v3 delivery (DCP-WU-020), mounted under
// /api/projects beside the other v3 routes (routes/delivery-v3.ts).
//
//   GET /:projectId/benches/:id/delivery/v3/decisions/:decisionId/images/:side
//     -> 200 the image of the side `built` or `prototype`, with the content
//            type of its file
//        404 NOT_FOUND: another side, a decision that the record does not
//            have, a decision with no image for the side, or a path that does
//            not resolve to an image file in the `images` folder of the
//            delivery, `delivery/<delivery id>/images` (see lib/delivery-image.ts)
//        404 as GET .../delivery/view, with no such bench or no Spec Bench
import { Router } from "express";
import rateLimit from "express-rate-limit";
import type { Bench } from "@roubo/shared";
import { caseImageSideOf, decisionImageFile, sendDecisionImage } from "../lib/delivery-image.js";
import { benchDeliveryFolder } from "../lib/delivery-record-loader.js";
import { UnsafePathError } from "../lib/safe-path.js";
import { readBenchDeliveryView } from "../services/delivery-v3/record-service.js";
import { specBenchOf } from "./delivery-v3.js";

const router = Router();

// Each request reads a file (CodeQL js/missing-rate-limiting). A card reads two
// images, and a screen can show many cards, so the limit is wide.
const deliveryImageRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// The folder of the delivery, or null when its id names no folder of its own or
// the folder is a link out of the folder of the deliveries.
function deliveryFolderOf(bench: Bench, deliveryId: string): string | null {
  try {
    return benchDeliveryFolder(bench, deliveryId);
  } catch (err) {
    if (err instanceof UnsafePathError) return null;
    throw err;
  }
}

router.get(
  "/:projectId/benches/:id/delivery/v3/decisions/:decisionId/images/:side",
  deliveryImageRateLimiter,
  (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const side = caseImageSideOf(req.params.side);
    const view = side === null ? null : readBenchDeliveryView(bench);
    if (side === null || view?.contract !== "v3") {
      sendDecisionImage(res, null);
      return;
    }
    const folder = deliveryFolderOf(bench, view.record.delivery_id);
    sendDecisionImage(
      res,
      folder && decisionImageFile(view.record, String(req.params.decisionId), side, folder),
    );
  },
);

export default router;
