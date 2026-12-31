import { z } from "zod";
import { AgentCliStepSchema } from "../plugin-manifest-schema.js";

// The notifications that a bench record of state.json carries, with the two
// failures of an agent session that a notification can hold.

/**
 * The closed set of ways an agent launch fails (launch-failure spike AC4). Every class
 * ends in an actionable surface, which is the whole point: AP-NFR-003 allows no
 * silent dead terminal.
 */
export const AgentLaunchFailureClassSchema = z.enum([
  "missing-binary",
  "host-install-broken",
  "below-floor-version",
  "version-probe-failed",
  "launch-failure",
  "workspace-unavailable",
]);
export type AgentLaunchFailureClass = z.infer<typeof AgentLaunchFailureClassSchema>;

/** The recovery affordances a failure surface offers (AP-TC-075 S001-O03). */
export const AgentLaunchFailureActionSchema = z.enum(["open-plugin-settings", "retry"]);
export type AgentLaunchFailureAction = z.infer<typeof AgentLaunchFailureActionSchema>;

/**
 * One agent launch failure, structured so the terminal pane can render the
 * prototype's error panel (message, captured agent output, recovery actions)
 * rather than a bare exit code (AP-FR-015).
 *
 * `capturedOutput` is the merged PTY stream, ANSI-stripped and truncated: a PTY
 * has no separate stderr fd, so for an early-exit failure the buffer IS the
 * agent's error text.
 */
export const AgentLaunchFailureSchema = z.object({
  class: AgentLaunchFailureClassSchema,
  /** One-sentence headline naming what failed. */
  message: z.string(),
  /** What the user can do about it. */
  guidance: z.string().optional(),
  /**
   * The install or update step the agent plugin declares for this failure, from
   * its manifest `agentInstallGuidance` (APCC-NFR-003). `guidance` already names it in
   * prose; this carries it structured, so the panel can offer the command to
   * copy and the URL as a link. Absent when the plugin declares no such step.
   */
  remedy: AgentCliStepSchema.optional(),
  capturedOutput: z.string().optional(),
  agentPluginId: z.string().optional(),
  agentName: z.string().optional(),
  detectedVersion: z.string().optional(),
  minVersion: z.string().optional(),
  testedCeiling: z.string().optional(),
  exitCode: z.number().optional(),
  timeToExitMs: z.number().optional(),
  actions: z.array(AgentLaunchFailureActionSchema),
});
export type AgentLaunchFailure = z.infer<typeof AgentLaunchFailureSchema>;

/**
 * An agent session that ended after it had launched fine, by a nonzero exit or a
 * signal, rather than by the user closing the tab, a stop, or an app quit. It is
 * the durable counterpart of the early-exit `AgentLaunchFailure`: that one is
 * about a session that never started, this one about a session that died later.
 */
export const SessionUnexpectedExitSchema = z.object({
  /**
   * The code the process reported. `null` when the child was killed by a signal
   * directly, since it then never produced one. A wrapper that reports a killed
   * child as 128 + n carries that code here and the decoded name in `signal`.
   */
  exitCode: z.number().nullable(),
  /** Signal name (`SIGKILL`), or `null` for an ordinary nonzero exit. */
  signal: z.string().nullable(),
  /** Milliseconds from spawn to exit. */
  timeToExitMs: z.number(),
  /** ISO timestamp of the exit. */
  endedAt: z.string(),
  agentPluginId: z.string().optional(),
});
export type SessionUnexpectedExit = z.infer<typeof SessionUnexpectedExitSchema>;

export const NotificationTypeSchema = z.enum([
  "agent-exited",
  "agent-waiting",
  "terminal-waiting",
  "bench-ready",
  "bench-error",
  "component-error",
  "agent-launch-failed",
  "agent-fallback",
  "agent-exited-unexpectedly",
]);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationPrioritySchema = z.enum(["info", "action-needed"]);
export type NotificationPriority = z.infer<typeof NotificationPrioritySchema>;

export const BenchNotificationSchema = z.object({
  id: z.string(),
  type: NotificationTypeSchema,
  priority: NotificationPrioritySchema,
  sourceSessionId: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
  /**
   * When the user saw this wait in its terminal, ISO 8601. Only a waiting notification
   * has it. The session still waits, so the notification stays until the wait ends, but
   * it asks for no more attention: no mark, badge or desktop notification shows for it.
   */
  seenAt: z.string().optional(),
  /**
   * Present only on `agent-launch-failed`: the structured failure an auto-launch
   * produced, carried whole so the bench detail view can render the same panel
   * the terminal route shows for an interactive launch (AP-FR-015, AP-NFR-003).
   */
  launchFailure: AgentLaunchFailureSchema.optional(),
  /**
   * Present only on `agent-exited-unexpectedly`: what ended the session, carried
   * whole so the bench detail view can name the signal or exit code without
   * reading the terminal.
   */
  unexpectedExit: SessionUnexpectedExitSchema.optional(),
});
export type BenchNotification = z.infer<typeof BenchNotificationSchema>;
