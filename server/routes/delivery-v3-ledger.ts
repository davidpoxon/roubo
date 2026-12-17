// The accept of a changed ledger of a delivery of contract 3 (DCB-WU-030),
// mounted under /api/projects beside the other v3 delivery routes.
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   POST /v3/ledger-accept
//     body {digest}: the digest of the change of the ledger that the view
//            showed (`ledger.pending.digest` of the record it read)
//     -> 201 {control_seq}: the v3 control store wrote one ledger.accept with
//            that digest for the delivery of the record (DCB-TC-129)
//        400 INVALID_BODY + field: the body is not an object of exactly the
//            key digest, or the digest is not a non-empty string
//        409 NO_PENDING: `ledger.pending` of the record is null, so there is
//            no change to accept. The store writes nothing (DCB-TC-130)
//        409 LEDGER_CHANGED + digest: the digest of the body is not
//            `ledger.pending.digest`; `digest` is the digest of the record.
//            The store writes nothing (DCB-TC-130)
//        409 LEDGER_INVALID + ledger_error: the change has an `error`, so the
//            kernel cannot read it and nothing can accept it until the file
//            is corrected or restored; `ledger_error` is that error. The
//            store writes nothing (DCB-TC-130, DCB-TC-131)
//        409 NOT_V3_DELIVERY, 409 PHASE_REFUSES, 400 INVALID_CONTROL, 404
//            NOT_FOUND and 404 NOT_SPEC_BENCH as POST .../v3/controls (see
//            routes/delivery-v3-controls.ts)
//
// The kernel checks the digest again when it reads the control. A ledger that
// changed after this check and before that read makes the kernel refuse the
// control, and the record shows the refusal in `controls.refused`.
import { Router, type Response } from "express";
import type { LedgerAcceptRequest } from "@roubo/shared/delivery-v3/selectors/ledger";
import {
  issueAndAnswer,
  phasePermits,
  v3AuthorOf,
  v3ControlRateLimiter,
  v3RecordOrRefuse,
} from "./delivery-v3-controls.js";
import { specBenchOf } from "./delivery-v3.js";

const router = Router();

function invalidBody(res: Response, field: string, error: string): undefined {
  res.status(400).json({ error, code: "INVALID_BODY", field });
  return undefined;
}

// The accept of the body, or undefined once the 400 is sent.
function acceptOf(body: unknown, res: Response): LedgerAcceptRequest | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return invalidBody(res, "body", "The body is an object {digest}");
  }
  const fields = body as Record<string, unknown>;
  const extra = Object.keys(fields).find((key) => key !== "digest");
  if (extra !== undefined) return invalidBody(res, extra, `The body has no key ${extra}`);
  const { digest } = fields;
  if (typeof digest !== "string" || digest.length === 0) {
    return invalidBody(res, "digest", "digest is the digest of the change that the view showed");
  }
  return { digest };
}

router.post(
  "/:projectId/benches/:id/delivery/v3/ledger-accept",
  v3ControlRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const accept = acceptOf(req.body, res);
    if (accept === undefined) return;
    // The author comes first: nothing awaits between the checks and the write.
    const author = await v3AuthorOf(bench);
    const record = v3RecordOrRefuse(bench, res);
    if (record === undefined) return;
    if (!phasePermits(record, "ledger.accept", res)) return;
    const pending = record.ledger.pending;
    if (pending === null) {
      res.status(409).json({
        error: "The ledger has no change to accept.",
        code: "NO_PENDING",
      });
      return;
    }
    if (pending.digest !== accept.digest) {
      res.status(409).json({
        error: "The ledger changed after the view showed it. Read the new change, then accept it.",
        code: "LEDGER_CHANGED",
        digest: pending.digest,
      });
      return;
    }
    if (pending.error !== null) {
      res.status(409).json({
        // The message leaves the error of the kernel out: a client shows the
        // message as it is, while `ledger_error` carries the error for a
        // client that escapes it (see selectors/ledger.ts).
        error:
          "The kernel cannot read the changed ledger, so it cannot be accepted. Correct or restore the file.",
        code: "LEDGER_INVALID",
        ledger_error: pending.error,
      });
      return;
    }
    issueAndAnswer(
      bench,
      record,
      { kind: "ledger.accept", target: null, data: { digest: accept.digest } },
      author,
      res,
    );
  },
);

export default router;
