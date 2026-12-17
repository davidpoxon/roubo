// The model and the effort of a Spec Bench's main delivery session
// (DCB-WU-008, DCB-WU-011): the values that the delivery agent of the bench
// declares for them, and the check of a choice against those values.
//
// PUT /agent-params and the create of a bench check a choice before the bench
// keeps it (routes/delivery-v3-agent-params.ts, routes/benches.ts). The
// launcher checks the kept choice again before each launch, since the agent
// plugin can stop declaring a value after the bench kept it
// (services/delivery-session-launcher.ts). Each check reads the outcomes of
// freshenDeliveryAgentChoices, so a choice probe answers it with the choices of
// now.
//
// The delivery agent of a bench is the agent plugin chosen at set-up, or the
// default agent plugin, resolved as a launch resolves it.
import {
  DELIVERY_AGENT_PARAM_FIELDS,
  type DeliveryAgentParamField,
  type DeliveryAgentParams,
} from "@roubo/shared";
import * as stateService from "./state.js";
import { listAgents } from "./agent-plugin-registry.js";
import { resolveLaunchAgentId } from "./agent-launch-pipeline.js";
import {
  readChoiceProbe,
  refreshChoiceProbes,
  type ChoiceProbeOutcomes,
} from "./agent-probe-runner.js";
import { materializeChoices } from "./choice-materializer.js";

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

// The outcome of the choice probe of one field: the outcome of the run that the
// caller awaited when it gives one (see freshenDeliveryAgentChoices), else the
// last outcome that the probe keeps.
function probeOutcomeOf(
  agentPluginId: string,
  field: string,
  fresh: ChoiceProbeOutcomes | undefined,
) {
  return fresh !== undefined && Object.hasOwn(fresh, field)
    ? fresh[field]
    : readChoiceProbe(agentPluginId, field);
}

/**
 * The values that an agent plugin declares for the model and the effort in its
 * configSchema, with the choices of its probes merged in as the AI Agents
 * screen reads them. A field with no closed list is absent: the agent declares
 * no such choice, and the set-up dialog shows no such field. `fresh` holds the
 * outcomes of a run of the probes (see freshenDeliveryAgentChoices).
 */
export function declaredAgentParamChoices(
  agentPluginId: string | undefined,
  fresh?: ChoiceProbeOutcomes,
): Partial<Record<DeliveryAgentParamField, string[]>> {
  if (agentPluginId === undefined) return {};
  const manifest = listAgents().find((m) => m.id === agentPluginId);
  if (manifest === undefined) return {};
  const { configSchema } = materializeChoices(
    manifest.configSchema,
    manifest.choiceProbes,
    (field) => probeOutcomeOf(manifest.id, field, fresh),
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

/**
 * Runs the choice probes of the delivery agent and resolves to their outcomes,
 * which a check then takes as `fresh`, so that it reads the choices of now
 * (DCB-TC-107). Without it, a probe that no screen read in the last minute has
 * no answer, and the check would skip its field. Never rejects; resolves at
 * once, to no outcome, for an agent that declares no probe or does not resolve.
 */
export async function freshenDeliveryAgentChoices(
  agentPluginId: string | undefined,
): Promise<ChoiceProbeOutcomes | undefined> {
  if (agentPluginId === undefined) return undefined;
  const manifest = listAgents().find((m) => m.id === agentPluginId);
  if (manifest?.choiceProbes === undefined) return undefined;
  return refreshChoiceProbes(manifest.id, manifest.choiceProbes, manifest.agentInstallLocations);
}

/**
 * The fields of the model and the effort whose choices come from a choice
 * probe of the agent plugin that has no answer to read: its run failed, or it
 * has not run (see freshenDeliveryAgentChoices). The values of such a field are
 * not known, so no value of it counts as undeclared.
 */
export function unresolvedProbeFields(
  agentPluginId: string | undefined,
  fresh?: ChoiceProbeOutcomes,
): Set<DeliveryAgentParamField> {
  const fields = new Set<DeliveryAgentParamField>();
  if (agentPluginId === undefined) return fields;
  const manifest = listAgents().find((m) => m.id === agentPluginId);
  const probes = manifest?.choiceProbes;
  if (manifest === undefined || probes === undefined) return fields;
  for (const field of DELIVERY_AGENT_PARAM_FIELDS) {
    if (!Object.hasOwn(probes, field)) continue;
    if (probeOutcomeOf(manifest.id, field, fresh)?.status !== "ok") fields.add(field);
  }
  return fields;
}

export type DeliveryAgentParamsCheck =
  | { ok: true; params: DeliveryAgentParams }
  | { ok: false; code: "INVALID_BODY" | "INVALID_AGENT_PARAMS"; field: string; error: string };

/**
 * Checks a body of {model?, effort?} against the values that the delivery agent
 * declares. Each key that is given must be a non-empty string and one of the
 * declared values of its field; no other key is taken. A caller runs
 * freshenDeliveryAgentChoices first and passes its outcomes as `fresh`. A
 * field whose choice probe failed then
 * takes any non-empty string (see unresolvedProbeFields), since its values are
 * not known, and the launcher checks the kept value again at each launch.
 */
export function checkDeliveryAgentParams(
  raw: unknown,
  agentPluginId: string | undefined,
  fresh?: ChoiceProbeOutcomes,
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
  const choices = given.length > 0 ? declaredAgentParamChoices(agentPluginId, fresh) : {};
  const unknown =
    given.length > 0
      ? unresolvedProbeFields(agentPluginId, fresh)
      : new Set<DeliveryAgentParamField>();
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
    if (!unknown.has(field) && (declared === undefined || !declared.includes(value))) {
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

/** A kept value that the delivery agent no longer declares. */
export interface UndeclaredAgentParam {
  agentPluginId: string;
  // The name of the agent plugin, as its manifest gives it.
  agentName: string;
  field: DeliveryAgentParamField;
  value: string;
  // The values that the agent declares for the field now; empty when it
  // declares no choice for it.
  declared: string[];
}

/**
 * The first value of `params` that the agent plugin no longer declares, or
 * undefined when the agent declares each one. A launch with such a value would
 * start the session with a model or an effort that the agent cannot run, or
 * would let the agent fall back to another one, so the launcher refuses it
 * (DCB-TC-107). An agent that no longer resolves is the launch's own error.
 * The caller runs freshenDeliveryAgentChoices first and passes its outcomes as
 * `fresh`. A field whose choice probe failed is not checked (see unresolvedProbeFields): its kept value may still
 * be declared, and a refusal would stop a valid relaunch.
 */
export function findUndeclaredAgentParam(
  params: DeliveryAgentParams | undefined,
  agentPluginId: string | undefined,
  fresh?: ChoiceProbeOutcomes,
): UndeclaredAgentParam | undefined {
  if (params === undefined || agentPluginId === undefined) return undefined;
  const given = DELIVERY_AGENT_PARAM_FIELDS.filter((field) => params[field] !== undefined);
  if (given.length === 0) return undefined;
  // An agent plugin that is not installed declares nothing, and the launch
  // gives its own error for it.
  if (!listAgents().some((m) => m.id === agentPluginId)) return undefined;
  const choices = declaredAgentParamChoices(agentPluginId, fresh);
  const unknown = unresolvedProbeFields(agentPluginId, fresh);
  for (const field of given) {
    const value = params[field];
    if (value === undefined || unknown.has(field)) continue;
    const declared = choices[field] ?? [];
    if (declared.includes(value)) continue;
    const manifest = listAgents().find((m) => m.id === agentPluginId);
    return {
      agentPluginId,
      agentName: manifest?.name ?? agentPluginId,
      field,
      value,
      declared,
    };
  }
  return undefined;
}

/** The error of an undeclared value, in the words of the agent plugin's choices. */
export function undeclaredAgentParamText(undeclared: UndeclaredAgentParam): string {
  const head = `The agent plugin ${undeclared.agentName} no longer declares the ${undeclared.field} '${undeclared.value}'`;
  return undeclared.declared.length === 0
    ? `${head}, and declares no ${undeclared.field} to choose.`
    : `${head}. Choose one of ${undeclared.declared.join(", ")}.`;
}
