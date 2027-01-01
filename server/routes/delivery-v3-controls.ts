// The controls of a delivery of contract 3 (DCB-WU-009), mounted under
// /api/projects beside the other v3 delivery routes.
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   POST /v3/controls
//     body {kind, target, data}: a control of contract 3 for the kernel.
//            `target` is the id of a decision for decision.answer,
//            decision.overturn and review.accept, and null for each
//            other kind
//     -> 201 {control_seq}: the v3 control store wrote the control for the
//            delivery of the record, with the next number of that delivery,
//            and woke a held read of the kernel (see
//            services/delivery-v3/control-store.ts). The control has a
//            contract that the kernel of the record knows
//        400 INVALID_BODY + field: the body is not an object of exactly the
//            keys kind, target and data, `kind` is not a string, `target` is
//            not an id or null, or `data` is not an object
//        400 OWN_ROUTE + kind: plan.confirm goes through POST
//            .../v3/plan-confirm, and ledger.accept through POST
//            .../v3/ledger-accept
//        400 NOT_OFFERED + kind: thread.message. The operator talks with the
//            host session in its terminal, and not on the bench (#2199)
//        400 UNKNOWN_KIND + kind: no contract has such a kind, such as
//            merge.request, merge.cancel or policy.accept
//        400 INVALID_CONTROL + errors: the control fails the control type of
//            the contract, the zod mirror of the copied control schema. The
//            store writes nothing
//        400 INVALID_CONTROL + errors for a settings.set (DCB-WU-031,
//            DCB-TC-135): the data names a setting other than open_cap and
//            round_limit, an open cap that is not a whole number of 0 or
//            more, or a round limit that is not a whole number of 1 or more.
//            Each error has the words that Steer shows, such as "Open cap: 0
//            or more" (see @roubo/shared/delivery-v3/selectors/settings). The
//            store writes nothing
//        409 NOT_V3_DELIVERY + contract: the view of the bench is not v3
//        409 CONTRACT_REFUSES + contract, kind: the contract of the record is
//            older than the kind. Contract 3.1.0 adds fix.add, finding.promote
//            and steering.withdraw (DCB-TC-167), and 3.4.0 finding.leave. The
//            store writes nothing
//        409 PHASE_REFUSES + phase, kind: the phase of the record does not
//            permit the kind (see @roubo/shared/delivery-v3/selectors/controls).
//            The store writes nothing
//        404 NOT_FOUND: no such bench. 404 NOT_SPEC_BENCH: not a Spec Bench
//
//   A resume in the phase wound_down (DCB-WU-012, DCB-TC-105). A wound-down
//   delivery has no host session to read the control, so the route starts one
//   first, as POST .../delivery/resume does,
//   and writes the control only once the session started:
//     -> 201 {control_seq, sessionId?}: the host session started, and the
//            store wrote the one `resume` that the new host reads
//        400 INVALID_CONTROL + errors: checked before the start, so no
//            session started and the store writes nothing
//        409 DELIVERY_SESSION_LIVE, BENCH_UNAVAILABLE, AGENT_PARAM_UNDECLARED
//            and 502 DELIVERY_LAUNCH_FAILED, as POST .../delivery/resume: no
//            session started, and the store writes nothing (see
//            delivery-launch-answers.ts). While the session of the bench is
//            live, the bench starts no second host session
//   A resume in the phase paused starts nothing: the host that paused reads it
//   (DCB-TC-089).
//
// The author of a control is the name of the git identity of the bench
// workspace.
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { Bench } from "@roubo/shared";
import {
  DELIVERY_V3_CONTRACT,
  controlContractOf,
  type DeliveryV3ControlKind,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import {
  contractAvailability,
  controlAvailability,
  isV3ControlKind,
} from "@roubo/shared/delivery-v3/selectors/controls";
import { settingsSetErrors } from "@roubo/shared/delivery-v3/selectors/settings";
import {
  issueV3Control,
  v3ControlErrors,
  type V3ControlInput,
} from "../services/delivery-v3/control-store.js";
import { readBenchDeliveryView } from "../services/delivery-v3/record-service.js";
import { resolveGitIdentity } from "../services/git-helpers.js";
import { startV3Host } from "./delivery-launch-answers.js";
import { specBenchOf } from "./delivery-v3.js";

const router = Router();

// A control writes state.json (CodeQL js/missing-rate-limiting). The operator
// sends one per press.
export const v3ControlRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// The kinds with a route of their own, and where each goes.
const OWN_ROUTES: Partial<Record<DeliveryV3ControlKind, string>> = {
  "plan.confirm": "POST .../delivery/v3/plan-confirm",
  "ledger.accept": "POST .../delivery/v3/ledger-accept",
};

/** The author of a control of the bench: the name of its git identity. */
export async function v3AuthorOf(bench: Bench): Promise<string> {
  const identity = await resolveGitIdentity(bench.workspacePath);
  return identity.name;
}

/** The v3 record of the bench, or undefined once the 409 is sent. */
export function v3RecordOrRefuse(bench: Bench, res: Response): DeliveryV3Record | undefined {
  const view = readBenchDeliveryView(bench);
  if (view.contract === "v3") return view.record;
  res.status(409).json({
    error: "The delivery of this bench is not of contract 3",
    code: "NOT_V3_DELIVERY",
    contract: view.contract,
  });
  return undefined;
}

/** Whether the contract of the record has the kind; once it does not, the 409 is sent. */
function contractPermits(
  record: DeliveryV3Record,
  kind: DeliveryV3ControlKind,
  res: Response,
): boolean {
  const availability = contractAvailability(record, kind);
  if (availability.available) return true;
  res.status(409).json({
    error: availability.reason,
    code: "CONTRACT_REFUSES",
    contract: record.contract,
    kind,
  });
  return false;
}

/** Whether the phase permits the kind; once it does not, the 409 is sent. */
export function phasePermits(
  record: DeliveryV3Record,
  kind: DeliveryV3ControlKind,
  res: Response,
): boolean {
  const availability = controlAvailability(record.phase, kind);
  if (availability.available) return true;
  res.status(409).json({
    error: availability.reason,
    code: "PHASE_REFUSES",
    phase: record.phase,
    kind,
  });
  return false;
}

/**
 * Writes the control and answers 201 {control_seq}, with `extra` beside it,
 * or 400 INVALID_CONTROL.
 */
export function issueAndAnswer(
  bench: Bench,
  record: DeliveryV3Record,
  input: V3ControlInput,
  author: string,
  res: Response,
  extra: Record<string, unknown> = {},
): void {
  const issued = issueV3Control(bench, record, input, author);
  if (!issued.ok) {
    invalidControl(res, record, issued.errors);
    return;
  }
  res.status(201).json({ control_seq: issued.control.control_seq, ...extra });
}

function invalidControl(res: Response, record: DeliveryV3Record, errors: string[]): void {
  res.status(400).json({
    error: `The control fails the control type of contract ${controlContractOf(record.contract)}: ${errors.join("; ")}`,
    code: "INVALID_CONTROL",
    errors,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidBody(res: Response, field: string, error: string): void {
  res.status(400).json({ error, code: "INVALID_BODY", field });
}

// The control of the body, or undefined once the 400 is sent.
function controlOfBody(req: Request, res: Response): V3ControlInput | undefined {
  const body: unknown = req.body;
  if (!isPlainObject(body)) {
    invalidBody(res, "body", "The body is an object {kind, target, data}");
    return undefined;
  }
  const extra = Object.keys(body).find((key) => !["kind", "target", "data"].includes(key));
  if (extra !== undefined) {
    invalidBody(res, extra, `The body has no key ${extra}: it holds kind, target and data`);
    return undefined;
  }
  const { kind, target, data } = body;
  if (typeof kind !== "string" || kind.length === 0) {
    invalidBody(res, "kind", "kind is the kind of a control");
    return undefined;
  }
  if (target !== null && (typeof target !== "string" || target.length === 0)) {
    invalidBody(res, "target", "target is the id of a decision, or null");
    return undefined;
  }
  if (!isPlainObject(data)) {
    invalidBody(res, "data", "data is an object");
    return undefined;
  }
  return { kind, target, data };
}

router.post(
  "/:projectId/benches/:id/delivery/v3/controls",
  v3ControlRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const input = controlOfBody(req, res);
    if (input === undefined) return;
    const { kind } = input;
    if (!isV3ControlKind(kind)) {
      res.status(400).json({
        error: `Contract ${DELIVERY_V3_CONTRACT} has no control of the kind ${kind}`,
        code: "UNKNOWN_KIND",
        kind,
      });
      return;
    }
    const own = OWN_ROUTES[kind];
    if (own !== undefined) {
      res.status(400).json({
        error: `A ${kind} goes through ${own}, not through this route`,
        code: "OWN_ROUTE",
        kind,
      });
      return;
    }
    if (kind === "thread.message") {
      res.status(400).json({
        error: "The bench sends no thread.message: talk with the host session in its terminal",
        code: "NOT_OFFERED",
        kind,
      });
      return;
    }
    // The author comes first: for each control but the resume of a wound-down
    // delivery, nothing awaits between the checks and the write.
    const author = await v3AuthorOf(bench);
    const record = v3RecordOrRefuse(bench, res);
    if (record === undefined) return;
    if (!contractPermits(record, kind, res)) return;
    if (!phasePermits(record, kind, res)) return;
    if (kind === "resume" && record.phase === "wound_down") {
      await resumeWoundDown(bench, record, input, author, res);
      return;
    }
    if (kind === "settings.set" && isPlainObject(input.data)) {
      const errors = settingsSetErrors(input.data);
      if (errors.length > 0) {
        invalidControl(res, record, errors);
        return;
      }
    }
    issueAndAnswer(bench, record, input, author, res);
  },
);

// The resume of a wound-down delivery: the control is checked first, so an
// invalid control starts no session. The host session starts next, and the
// control is written once it started, so a refused start leaves no `resume`
// for a later host. The record is read again after the start, for the number
// of the control: the kernel may have written it in the meantime. When that
// read finds no v3 record, such as a record that the new host is writing, the
// record of the checks gives the number: the session started, so the control
// is written.
async function resumeWoundDown(
  bench: Bench,
  record: DeliveryV3Record,
  input: V3ControlInput,
  author: string,
  res: Response,
): Promise<void> {
  const errors = v3ControlErrors(record, input, author);
  if (errors.length > 0) {
    invalidControl(res, record, errors);
    return;
  }
  const started = await startV3Host(res, bench, record);
  if (started === undefined) return;
  const view = readBenchDeliveryView(bench);
  const current =
    view.contract === "v3" && view.record.delivery_id === record.delivery_id ? view.record : record;
  issueAndAnswer(
    bench,
    current,
    input,
    author,
    res,
    started.sessionId === undefined ? {} : { sessionId: started.sessionId },
  );
}

export default router;
