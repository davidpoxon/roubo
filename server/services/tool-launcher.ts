import { benchConfig } from "../lib/bench-config.js";
import { exec, execFile } from "node:child_process";
import type { ComponentStatus, ResolvedTool, ToolResult } from "@roubo/shared";
import * as projectRegistry from "./project-registry.js";
import * as benchManager from "./bench-manager.js";
import { BenchError } from "./bench-manager.js";
import {
  buildTemplateContext,
  resolveTemplate,
  applyContainerOverrides,
  applyComponentUrlOverrides,
} from "./config-parser.js";
import { assertSafeWorkspacePath, UnsafePathError } from "../lib/safe-path.js";
import { isBenchOperable, benchNotOperableMessage } from "./bench-operability.js";
import { resolveAgentPreset, toolConfigToPreset } from "./agent-presets.js";
import { loadSettings } from "./state.js";

/**
 * Whether a tool's `requires` component has run far enough to enable the tool.
 * `running` is the steady-state answer, but `completed` counts too (#1206): a
 * one-shot component exits as soon as its work is done, so a tool gated on one
 * (for instance a browser entry opening the URL that one-shot reported) would
 * otherwise be permanently disabled the moment the component it depends on
 * succeeds.
 */
function isRequirementSatisfied(component: ComponentStatus | undefined): boolean {
  return component?.status === "running" || component?.status === "completed";
}

export function getResolvedTools(projectId: string, benchId: number): ResolvedTool[] {
  const project = projectRegistry.getProject(projectId);
  if (!project?.config)
    throw new BenchError(
      `Project '${projectId}' not found or has invalid config`,
      "PROJECT_NOT_FOUND",
    );

  const bench = benchManager.getBench(projectId, benchId);
  if (!bench)
    throw new BenchError(`Bench ${benchId} not found for project '${projectId}'`, "NOT_FOUND");

  const tools = project.config.tools;
  if (!tools || tools.length === 0) return [];

  const ctx = buildTemplateContext(
    benchConfig(bench, project.config),
    benchId,
    bench.workspacePath,
  );
  applyContainerOverrides(ctx, bench.assignedContainers);
  applyComponentUrlOverrides(ctx, bench.components);

  const hasUsers = (project.config.users?.length ?? 0) > 0;

  // One settings read for the whole list, not one per agent tool. This route is
  // polled every few seconds per open bench and `loadSettings` is uncached, so
  // resolving each preset off its own read re-parsed the settings file once per
  // agent tool per poll (#1062). Projects with no agent tools keep costing
  // zero reads.
  const defaultAgentPluginId = tools.some((tool) => tool.type === "agent")
    ? loadSettings().jigs?.defaultAgentPluginId
    : undefined;

  return tools.map((tool) => {
    const enabled = !tool.requires || isRequirementSatisfied(bench.components[tool.requires]);

    // An agent tool is a launch preset, not a browser or shell action: it is
    // resolved against the agent registry here and launched through terminal
    // session creation, never through `executeTool` (#1057).
    if (tool.type === "agent") {
      const preset = resolveAgentPreset(toolConfigToPreset(tool), "project", {
        defaultAgentPluginId,
      });
      return {
        name: tool.name,
        icon: preset.icon,
        type: "agent" as const,
        enabled: preset.unresolved === undefined,
        requiresUserPicker: false,
        preset,
      };
    }

    return {
      name: tool.name,
      icon: tool.icon ?? "",
      type: tool.type,
      url: tool.url ? resolveTemplate(tool.url, ctx) : undefined,
      command: tool.command ? resolveTemplate(tool.command, ctx) : undefined,
      requires: tool.requires,
      login: tool.login,
      enabled,
      requiresUserPicker: hasUsers && !!tool.login,
    };
  });
}

export async function executeTool(
  projectId: string,
  benchId: number,
  toolIndex: number,
  userName?: string,
): Promise<ToolResult> {
  const project = projectRegistry.getProject(projectId);
  if (!project?.config)
    return {
      success: false,
      error: `Project '${projectId}' not found or has invalid config`,
    };

  const bench = benchManager.getBench(projectId, benchId);
  if (!bench)
    return {
      success: false,
      error: `Bench ${benchId} not found for project '${projectId}'`,
    };

  // Refuse a non-operable bench (blank workspacePath, see bench-operability.ts): a
  // shell tool would otherwise run its command with cwd="" (the server's own working
  // directory).
  if (!isBenchOperable(bench))
    return {
      success: false,
      error: benchNotOperableMessage(),
    };

  const tools = project.config.tools;
  if (!tools || toolIndex < 0 || toolIndex >= tools.length) {
    return { success: false, error: `Invalid tool index: ${toolIndex}` };
  }

  const rawTool = tools[toolIndex];

  // Agent tools never reach the exec paths below (AP-TC-032). This path is
  // fire-and-forget `exec`, which for an agent preset would either do nothing
  // or, worse, leave a session-shaped nothing behind; an agent launch must go
  // through terminal session creation so the session id is minted first and the
  // plugin's launch descriptor drives the spawn.
  if (rawTool.type === "agent") {
    return {
      success: false,
      error: `Tool '${rawTool.name}' is an agent tool. Launch it from the bench Terminal tab, not the tools bar.`,
    };
  }

  const enabled = !rawTool.requires || isRequirementSatisfied(bench.components[rawTool.requires]);

  if (!enabled) {
    return {
      success: false,
      error: `Tool '${rawTool.name}' is disabled (required component '${rawTool.requires}' has not run)`,
    };
  }

  const hasUsers = (project.config.users?.length ?? 0) > 0;
  if (hasUsers && !!rawTool.login && !userName) {
    return {
      success: false,
      error: `Tool '${rawTool.name}' requires a user selection`,
    };
  }

  const selectedUser = userName
    ? project.config.users?.find((u) => u.name === userName)
    : undefined;

  // The persisted workspace path is interpolated into shell tool commands via
  // {{workspace}} and reaches exec, so validate it against the shell-safe
  // allowlist first (CodeQL #73, js/command-line-injection).
  let workspacePath: string;
  try {
    workspacePath = assertSafeWorkspacePath(bench.workspacePath);
  } catch (err) {
    if (err instanceof UnsafePathError) return { success: false, error: err.message };
    throw err;
  }

  const ctx = buildTemplateContext(benchConfig(bench, project.config), benchId, workspacePath);
  applyContainerOverrides(ctx, bench.assignedContainers);
  applyComponentUrlOverrides(ctx, bench.components);
  ctx.user = selectedUser?.properties;

  const url = rawTool.url ? resolveTemplate(rawTool.url, ctx) : undefined;
  const command = rawTool.command ? resolveTemplate(rawTool.command, ctx) : undefined;
  const login = rawTool.login
    ? {
        steps: rawTool.login.steps.map((step) =>
          step.value != null ? { ...step, value: resolveTemplate(step.value, ctx) } : step,
        ),
      }
    : undefined;

  try {
    if (rawTool.type === "browser" && url) {
      await execFileAsync("open", [url]);
    } else if (rawTool.type === "shell" && command) {
      await execAsync(command, workspacePath);
    } else {
      return {
        success: false,
        error: `Tool '${rawTool.name}' has no URL or command`,
      };
    }
    return { success: true, login };
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
}

function execFileAsync(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function execAsync(command: string, cwd?: string): Promise<void> {
  // exec is intentional: it passes the command to /bin/sh so the OS shell
  // handles argument quoting (e.g. `open -a "Rider" "/path with spaces"`).
  // All template values substituted into shell tool commands must be
  // trusted (allocated ports, developer-controlled roubo.yaml user properties),
  // never externally-sourced strings. Two values are trusted by validation
  // rather than by provenance: the workspace path, derived from a user-chosen
  // name and checked by assertSafeWorkspacePath in executeTool before
  // substitution (CodeQL #73); and a component's runtime-reported
  // `{{urls.<name>}}`, which is plugin-supplied and so is admitted only after
  // normalizeReportedUrl in bench-manager has rejected any whitespace or
  // shell-significant character. That runs on both routes into the field, the
  // reportStatus sink and rehydration from state.json, so neither a plugin nor
  // a tampered state file can put an unvetted string here (#1206).
  return new Promise((resolve, reject) => {
    exec(command, { cwd }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
