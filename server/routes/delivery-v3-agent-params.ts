// The model and the effort of a Spec Bench's main delivery session
// (DCB-WU-008), mounted under /api/projects beside the delivery routes.
//
// Base: /api/projects/:projectId/benches/:id/delivery
//
//   PUT /agent-params
//     body {model?, effort?}
//     -> 200 {agentParams}: the bench keeps the body as its deliveryAgentParams,
//            and each later launch, resume or launch again of its main session
//            hands them to the agent as per-launch settings. A key that is
//            absent leaves the setting of the project or of Roubo in effect, so
//            `{}` clears the choice.
//        400 INVALID_BODY + field: the body is not an object of these keys, or
//            a value is not a non-empty string
//        400 INVALID_AGENT_PARAMS + field: the delivery agent of the bench does
//            not declare the value in its configSchema, or declares no choice
//            for the field (see checkDeliveryAgentParams)
//        404 NOT_FOUND: no such bench. 404 NOT_SPEC_BENCH: not a Spec Bench
//
// The delivery agent of a bench is the agent plugin chosen at set-up, or the
// default agent plugin, resolved as a launch resolves it.
import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  DELIVERY_AGENT_PARAM_FIELDS,
  type DeliveryAgentParamField,
  type DeliveryAgentParams,
} from "@roubo/shared";
import * as benchManager from "../services/bench-manager.js";
import * as stateService from "../services/state.js";
import { listAgents } from "../services/agent-plugin-registry.js";
import { resolveLaunchAgentId } from "../services/agent-launch-pipeline.js";
import { readChoiceProbe } from "../services/agent-probe-runner.js";
import { materializeChoices } from "../services/choice-materializer.js";
import { specBenchOf } from "./delivery-v3.js";

const router = Router();

// A write changes the bench and saves state.json (CodeQL
// js/missing-rate-limiting). The set-up dialog writes once for each choice.
const agentParamsRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

/**
 * The agent plugin that runs the delivery of a bench: the one chosen at set-up,
 * or the default agent plugin as a launch resolves it. Undefined when none
 * resolves.
 */
export function deliveryAgentIdOf(chosen: string | undefined): string | undefined {
  if (chosen !== undefined) return chosen;
  const settings = stateService.loadSettings();
  return resolveLaunchAgentId({
    ...(settings.jigs?.defaultAgentPluginId !== undefined && {
      defaultAgentPluginId: settings.jigs.defaultAgentPluginId,
    }),
  });
}

// The values of one closed list of a property: a bare `enum`, or a `oneOf` or
// `anyOf` whose every branch is a `{const}`. Only string values count, since a
// choice of the dialog is a string. Undefined when the property declares no
// closed list, such as a free-text field.
function closedStrings(property: unknown): string[] | undefined {
  if (property === null || typeof property !== "object") return undefined;
  const def = property as { enum?: unknown; oneOf?: unknown; anyOf?: unknown };
  let values: unknown[] | undefined;
  if (Array.isArray(def.enum) && def.enum.length > 0) {
    values = def.enum;
  } else {
    const branches = Array.isArray(def.oneOf) ? def.oneOf : def.anyOf;
    if (
      Array.isArray(branches) &&
      branches.length > 0 &&
      branches.every((b) => b !== null && typeof b === "object" && "const" in b)
    ) {
      values = branches.map((b) => (b as { const: unknown }).const);
    }
  }
  const strings = values?.filter((value): value is string => typeof value === "string");
  return strings !== undefined && strings.length > 0 ? strings : undefined;
}

/**
 * The values that an agent plugin declares for the model and the effort in its
 * configSchema, with the choices of its probes merged in as the AI Agents
 * screen reads them. A field with no closed list is absent: the agent declares
 * no such choice, and the set-up dialog shows no such field.
 */
export function declaredAgentParamChoices(
  agentPluginId: string | undefined,
): Partial<Record<DeliveryAgentParamField, string[]>> {
  if (agentPluginId === undefined) return {};
  const manifest = listAgents().find((m) => m.id === agentPluginId);
  if (manifest === undefined) return {};
  const { configSchema } = materializeChoices(
    manifest.configSchema,
    manifest.choiceProbes,
    (field) => readChoiceProbe(manifest.id, field),
  );
  const properties = (configSchema as { properties?: Record<string, unknown> } | undefined)
    ?.properties;
  const choices: Partial<Record<DeliveryAgentParamField, string[]>> = {};
  for (const field of DELIVERY_AGENT_PARAM_FIELDS) {
    if (properties === undefined || !Object.hasOwn(properties, field)) continue;
    const values = closedStrings(properties[field]);
    if (values !== undefined) choices[field] = values;
  }
  return choices;
}

export type DeliveryAgentParamsCheck =
  | { ok: true; params: DeliveryAgentParams }
  | { ok: false; code: "INVALID_BODY" | "INVALID_AGENT_PARAMS"; field: string; error: string };

/**
 * Checks a body of {model?, effort?} against the values that the delivery agent
 * declares. Each key that is given must be a non-empty string and one of the
 * declared values of its field; no other key is taken.
 */
export function checkDeliveryAgentParams(
  raw: unknown,
  agentPluginId: string | undefined,
): DeliveryAgentParamsCheck {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      field: "agentParams",
      error: "The agent params must be an object of model and effort",
    };
  }
  const body = raw as Record<string, unknown>;
  const extra = Object.keys(body).find(
    (key) => !(DELIVERY_AGENT_PARAM_FIELDS as readonly string[]).includes(key),
  );
  if (extra !== undefined) {
    return {
      ok: false,
      code: "INVALID_BODY",
      field: extra,
      error: `Unknown agent param '${extra}': the agent params take only ${DELIVERY_AGENT_PARAM_FIELDS.join(" and ")}`,
    };
  }
  const params: DeliveryAgentParams = {};
  const given = DELIVERY_AGENT_PARAM_FIELDS.filter((field) => body[field] !== undefined);
  const choices = given.length > 0 ? declaredAgentParamChoices(agentPluginId) : {};
  for (const field of given) {
    const value = body[field];
    if (typeof value !== "string" || value.length === 0) {
      return {
        ok: false,
        code: "INVALID_BODY",
        field,
        error: `${field}, when given, must be a non-empty string`,
      };
    }
    const declared = choices[field];
    if (declared === undefined || !declared.includes(value)) {
      return {
        ok: false,
        code: "INVALID_AGENT_PARAMS",
        field,
        error:
          declared === undefined
            ? `The delivery agent declares no ${field} to choose`
            : `The delivery agent does not declare the ${field} '${value}': choose one of ${declared.join(", ")}`,
      };
    }
    params[field] = value;
  }
  return { ok: true, params };
}

router.put("/:projectId/benches/:id/delivery/agent-params", agentParamsRateLimiter, (req, res) => {
  const bench = specBenchOf(req, res);
  if (!bench) return;
  const checked = checkDeliveryAgentParams(
    req.body,
    deliveryAgentIdOf(bench.deliveryAgentPluginId),
  );
  if (!checked.ok) {
    res.status(400).json({ error: checked.error, code: checked.code, field: checked.field });
    return;
  }
  bench.deliveryAgentParams = checked.params;
  if (benchManager.isBenchLive(bench.projectId, bench.id)) {
    stateService.updateBench(stateService.toPersistedBench(bench));
  }
  res.json({ agentParams: checked.params });
});

export default router;
