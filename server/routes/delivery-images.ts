// The images of a visual case of a v3 delivery (DCP-WU-020), mounted under
// /api/projects beside the other v3 routes (routes/delivery-v3.ts).
//
//   GET /:projectId/benches/:id/delivery/v3/decisions/:decisionId/images/:side
//     -> 200 the image of the side `built` or `prototype`, with the content
//            type of its file
//        404 NOT_FOUND: another side, a decision that the record does not
//            have, a decision with no image for the side, or a path that does
//            not resolve to an image file in the `images` folder of the
//            delivery (see lib/delivery-image.ts)
//        404 as GET .../delivery/view, with no such bench or no Spec Bench
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { caseImageSideOf, decisionImageFile, sendDecisionImage } from "../lib/delivery-image.js";
import { benchDeliveryFolder } from "../lib/delivery-record-loader.js";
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

router.get(
  "/:projectId/benches/:id/delivery/v3/decisions/:decisionId/images/:side",
  deliveryImageRateLimiter,
  (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const side = caseImageSideOf(req.params.side);
    const view = side === null ? null : readBenchDeliveryView(bench);
    // A view of contract 3 comes from a record in a safe spec folder, so the
    // folder of the delivery resolves.
    sendDecisionImage(
      res,
      side !== null && view?.contract === "v3"
        ? decisionImageFile(
            view.record,
            String(req.params.decisionId),
            side,
            benchDeliveryFolder(bench),
          )
        : null,
    );
  },
);

export default router;
