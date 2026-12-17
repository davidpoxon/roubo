import { useQuery } from "@tanstack/react-query";
import type { AgentPluginState, DeliveryAgentParamField, ProjectAgentState } from "@roubo/shared";
import * as api from "../lib/api";

// What the Set up Spec Bench dialog needs to name the model and the effort a
// delivery session starts with when the operator makes no choice (DCB-WU-008):
// the default agent plugin of Roubo, and the settings of the project and of
// Roubo for each agent. The queries share their keys with useSettings and
// useProjectAgents, so the dialog reads the same cache as the settings screens.

export interface DeliveryAgentSettings {
  /** The default agent plugin of Roubo, as stored. */
  defaultAgentPluginId: string | undefined;
  /** The agents of the project, with their overrides and the defaults of Roubo. */
  projectAgents: ProjectAgentState[] | undefined;
}

export function useDeliveryAgentSettings(
  projectId: string,
  enabled: boolean,
): DeliveryAgentSettings {
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: api.fetchSettings,
    staleTime: Infinity,
    enabled,
  });
  const projectAgents = useQuery({
    queryKey: ["project-agents", projectId],
    queryFn: () => api.fetchProjectAgents(projectId),
    staleTime: 30_000,
    enabled: enabled && projectId.length > 0,
    retry: false,
  });
  return {
    defaultAgentPluginId: settings.data?.jigs?.defaultAgentPluginId,
    projectAgents: projectAgents.data?.agents,
  };
}

/**
 * The agent a launch with no chosen agent runs, as the server resolves it: the
 * default agent of Roubo when it can run, and otherwise the one agent that can
 * run, when there is exactly one.
 */
export function resolveDefaultDeliveryAgent<T extends Pick<AgentPluginState, "id">>(
  available: T[],
  defaultAgentPluginId: string | undefined,
): T | undefined {
  const named = available.find((agent) => agent.id === defaultAgentPluginId);
  if (named !== undefined) return named;
  return available.length === 1 ? available[0] : undefined;
}

/** Where the setting of a field comes from when the operator makes no choice. */
export interface InheritedAgentSetting {
  source: "project" | "roubo";
  value: string;
}

/**
 * The setting of `field` that a session of `agent` starts with when the
 * operator makes no choice: the override of the project, then the default of
 * Roubo. Undefined when neither sets it, and the agent keeps its own default.
 */
export function inheritedAgentSetting(
  agent: Pick<AgentPluginState, "id" | "config">,
  field: DeliveryAgentParamField,
  projectAgents: ProjectAgentState[] | undefined,
): InheritedAgentSetting | undefined {
  const project = projectAgents?.find((entry) => entry.id === agent.id);
  const override = project?.overrides[field];
  if (typeof override === "string" && override.length > 0) {
    return { source: "project", value: override };
  }
  const roubo = project?.appDefaults[field] ?? agent.config?.[field];
  if (typeof roubo === "string" && roubo.length > 0) return { source: "roubo", value: roubo };
  return undefined;
}
