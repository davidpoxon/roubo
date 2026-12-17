// The confirmation of the plan of a delivery of contract 3 (DCB-WU-009),
// mounted under /api/projects beside the other v3 delivery routes.
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   POST /v3/plan-confirm
//     body {plan_hash, overrides, soft_budget_usd, mode}: the hash of the plan
//            that the operator saw, the model and the effort of each unit that
//            the operator changed ([{unit, model, effort}], empty for none),
//            the soft budget in USD (null for none) and the mode of the run
//            (attended or auto)
//     -> 201 {control_seq}: the v3 control store wrote one plan.confirm for
//            the delivery of the record. A null soft budget goes to the kernel
//            as 0, which contract 3.0.0 reads as no soft budget
//        400 INVALID_BODY + field: the body is not of that shape, or an
//            override names a unit that the plan does not hold
//        409 PLAN_CHANGED + plan_hash: the plan of the record no longer has
//            the hash that the body names; `plan_hash` is the hash of the
//            record. The store writes nothing (DCB-TC-043)
//        409 NOT_V3_DELIVERY, 409 PHASE_REFUSES, 400 INVALID_CONTROL, 404
//            NOT_FOUND and 404 NOT_SPEC_BENCH as POST .../v3/controls (see
//            routes/delivery-v3-controls.ts)
//
// The kernel checks the hash again when it reads the control. A plan that
// changed after this check and before that read makes the kernel refuse the
// control, and the record shows the refusal in `controls.refused`
// (DCB-TC-042).
import { Router, type Response } from "express";
import type { PlanConfirmRequest } from "@roubo/shared/delivery-v3/selectors/plan";
import {
  issueAndAnswer,
  phasePermits,
  v3AuthorOf,
  v3ControlRateLimiter,
  v3RecordOrRefuse,
} from "./delivery-v3-controls.js";
import { specBenchOf } from "./delivery-v3.js";

const router = Router();

const BODY_KEYS = ["plan_hash", "overrides", "soft_budget_usd", "mode"];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function invalidBody(res: Response, field: string, error: string): undefined {
  res.status(400).json({ error, code: "INVALID_BODY", field });
  return undefined;
}

// The confirmation of the body, or undefined once the 400 is sent.
function confirmationOf(body: unknown, res: Response): PlanConfirmRequest | undefined {
  if (!isPlainObject(body)) {
    return invalidBody(
      res,
      "body",
      "The body is an object {plan_hash, overrides, soft_budget_usd, mode}",
    );
  }
  const extra = Object.keys(body).find((key) => !BODY_KEYS.includes(key));
  if (extra !== undefined) return invalidBody(res, extra, `The body has no key ${extra}`);
  const { plan_hash, overrides, soft_budget_usd, mode } = body;
  if (!isId(plan_hash)) return invalidBody(res, "plan_hash", "plan_hash is the hash of the plan");
  if (!Array.isArray(overrides)) {
    return invalidBody(res, "overrides", "overrides is a list of {unit, model, effort}");
  }
  const checked: PlanConfirmRequest["overrides"] = [];
  for (const [index, item] of overrides.entries()) {
    if (
      !isPlainObject(item) ||
      Object.keys(item).length !== 3 ||
      !isId(item.unit) ||
      !isId(item.model) ||
      !isId(item.effort)
    ) {
      return invalidBody(
        res,
        `overrides.${index}`,
        "Each override is an object {unit, model, effort} of three ids",
      );
    }
    checked.push({ unit: item.unit, model: item.model, effort: item.effort });
  }
  if (
    soft_budget_usd !== null &&
    (typeof soft_budget_usd !== "number" ||
      !Number.isFinite(soft_budget_usd) ||
      soft_budget_usd < 0)
  ) {
    return invalidBody(
      res,
      "soft_budget_usd",
      "soft_budget_usd is an amount in USD of 0 or more, or null for no soft budget",
    );
  }
  if (mode !== "attended" && mode !== "auto") {
    return invalidBody(res, "mode", "mode is attended or auto");
  }
  return { plan_hash, overrides: checked, soft_budget_usd, mode };
}

router.post(
  "/:projectId/benches/:id/delivery/v3/plan-confirm",
  v3ControlRateLimiter,
  async (req, res) => {
    const bench = specBenchOf(req, res);
    if (!bench) return;
    const confirmation = confirmationOf(req.body, res);
    if (confirmation === undefined) return;
    // The author comes first: nothing awaits between the checks and the write.
    const author = await v3AuthorOf(bench);
    const record = v3RecordOrRefuse(bench, res);
    if (record === undefined) return;
    if (!phasePermits(record, "plan.confirm", res)) return;
    if (record.plan.hash !== confirmation.plan_hash) {
      res.status(409).json({
        error: "The plan changed after the view showed it. Read the new plan, then confirm it.",
        code: "PLAN_CHANGED",
        plan_hash: record.plan.hash,
      });
      return;
    }
    const units = new Set(record.plan.units.map((unit) => unit.id));
    const unknown = confirmation.overrides.findIndex((override) => !units.has(override.unit));
    if (unknown !== -1) {
      invalidBody(
        res,
        `overrides.${unknown}.unit`,
        `The plan holds no unit ${String(confirmation.overrides[unknown]?.unit)}`,
      );
      return;
    }
    issueAndAnswer(
      bench,
      record,
      {
        kind: "plan.confirm",
        target: null,
        data: {
          plan_hash: confirmation.plan_hash,
          overrides: confirmation.overrides,
          soft_budget_usd: confirmation.soft_budget_usd ?? 0,
          mode: confirmation.mode,
        },
      },
      author,
      res,
    );
  },
);

export default router;
