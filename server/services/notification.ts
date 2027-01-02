import { randomUUID } from "node:crypto";
import type {
  AgentLaunchFailure,
  Bench,
  BenchNotification,
  NotificationOrigin,
  NotificationPriority,
  NotificationType,
  SessionUnexpectedExit,
} from "@roubo/shared";
import * as benchManager from "./bench-manager.js";
import * as stateService from "./state.js";
import * as sseService from "./sse.js";
import { redactSecrets } from "./log-redaction.js";

// Notification types that represent "session is idle, waiting for user input".
// Cleared on fresh PTY output; the sticky session-scoped `agent-exited` is
// deliberately not in this set.
export const WAITING_NOTIFICATION_TYPES: ReadonlySet<NotificationType> = new Set([
  "terminal-waiting",
  "agent-waiting",
]);

// The sessions whose hook or notifier reported a wait, with no input since. What the
// agent reported can still be open when its work drops the notification, such as the
// request of a subagent, or when the report raised none. So the quiet that follows
// raises a hook one too. In memory only, because no session outlives the server.
const hookSinceInput = new Set<string>();

/**
 * Notes a report of a hook or a notifier that raises no notification. A later
 * quiescence raise of the session then has the origin `hook`, as after a report
 * that does raise one.
 */
export function noteHookReport(sessionId: string): void {
  hookSinceInput.add(sessionId);
}

/** Why a waiting notification left the stack, as the log line gives it. */
export type WaitingDropReason = "output" | "input" | "exit" | "dismissed" | "restart";

// One line for each waiting notification among the dropped ones (MBI-NFR-006).
function logDrops(bench: Bench, dropped: BenchNotification[], reason: WaitingDropReason): void {
  for (const { type, sourceSessionId } of dropped) {
    if (!WAITING_NOTIFICATION_TYPES.has(type)) continue;
    console.info(
      "[notifications] stack-drop type=%s bench=%s:%d session=%s reason=%s",
      type,
      bench.projectId,
      bench.id,
      sourceSessionId,
      reason,
    );
  }
}

// The metadata of a waiting notification, with its origin. A caller that names
// no origin has only a quiet terminal to go by. A repeat keeps the fields it
// does not carry, and never turns a live hook record into an inferred one.
function waitingMetadata(
  metadata: Record<string, unknown> | undefined,
  existing: BenchNotification | undefined,
  sessionId: string | undefined,
): Record<string, unknown> {
  if (metadata?.origin === "hook" && sessionId !== undefined) noteHookReport(sessionId);
  const fromHook =
    metadata?.origin === "hook" ||
    existing?.metadata?.origin === "hook" ||
    (sessionId !== undefined && hookSinceInput.has(sessionId));
  const origin: NotificationOrigin = fromHook ? "hook" : "quiescence";
  return { ...existing?.metadata, ...metadata, origin };
}

// Bench-level notification types that survive dismissBenchLevelForBench (AP-NFR-003,
// TODO: cite tracking issue once filed). A failed auto-launch, and a launch that fell
// back to an agent other than the configured default, have to stay visible until the
// user explicitly dismisses them; opening the bench must not clear them the way an
// ordinary bench-level notice is cleared.
const STICKY_BENCH_NOTIFICATION_TYPES: ReadonlySet<NotificationType> = new Set([
  "agent-launch-failed",
  "agent-fallback",
]);

function derivePriority(type: NotificationType): NotificationPriority {
  switch (type) {
    case "agent-waiting":
    case "terminal-waiting":
    case "bench-error":
    case "component-error":
    case "agent-exited":
    case "agent-exited-unexpectedly":
    case "agent-launch-failed":
      return "action-needed";
    case "bench-ready":
    case "agent-fallback":
      return "info";
  }
}

function persistBench(bench: Bench): void {
  // Notifications fire from live PTY streams and component lifecycle tails, so
  // this runs long after the caller captured its `bench` reference. Skip the
  // write once teardown has dropped the bench from the in-memory map, matching
  // the guard issue-assignment applies to its own background writes (#1191).
  // `updateBench` is a no-op for an absent record anyway; this just avoids the
  // pointless load/save.
  if (!benchManager.isBenchLive(bench.projectId, bench.id)) return;
  // updateBench replaces the whole record, so persist through the one complete
  // projection: a hand-listed subset here erased every field it forgot (variant,
  // focusedSpecPath, componentSetupState, componentUrls, and before #997
  // benchSetupComplete) on the next notification write.
  stateService.updateBench(stateService.toPersistedBench(bench));
}

export function createNotification(
  bench: Bench,
  type: NotificationType,
  sourceSessionId?: string,
  metadata?: Record<string, unknown>,
  launchFailure?: AgentLaunchFailure,
  unexpectedExit?: SessionUnexpectedExit,
): BenchNotification {
  // `capturedOutput` is raw PTY bytes about to be persisted to state.json, so it
  // gets the same redaction plugin logs already apply (log-redaction.ts).
  const redactedFailure =
    launchFailure?.capturedOutput !== undefined
      ? { ...launchFailure, capturedOutput: redactSecrets(launchFailure.capturedOutput) }
      : launchFailure;

  const existing = bench.notifications.find(
    (n) => n.type === type && n.sourceSessionId === sourceSessionId,
  );
  const waiting = WAITING_NOTIFICATION_TYPES.has(type);
  // A new report of the agent about a wait that the user has seen asks for attention
  // again. The windows and the desktop app know a new alert by its new id.
  const alertsAgain = existing?.seenAt !== undefined && metadata?.origin === "hook";
  if (waiting) metadata = waitingMetadata(metadata, existing, sourceSessionId);
  if (existing) {
    // A repeat that carries a payload replaces the whole payload, so a later
    // failure with only a message does not keep showing an earlier failure's
    // structured guidance. It persists and broadcasts only when the payload
    // actually differs: agent-waiting repeats on every idle tick with the same
    // label, and must not turn each tick into a state.json write.
    if (metadata === undefined && redactedFailure === undefined && unexpectedExit === undefined) {
      return existing;
    }
    if (alertsAgain) {
      existing.id = randomUUID();
      // A window that lost the frame shows only what is newer than the window.
      existing.createdAt = new Date().toISOString();
      delete existing.seenAt;
    }
    const changed =
      alertsAgain ||
      JSON.stringify(existing.metadata) !== JSON.stringify(metadata) ||
      JSON.stringify(existing.launchFailure) !== JSON.stringify(redactedFailure) ||
      JSON.stringify(existing.unexpectedExit) !== JSON.stringify(unexpectedExit);
    existing.metadata = metadata;
    existing.launchFailure = redactedFailure;
    existing.unexpectedExit = unexpectedExit;
    if (changed) {
      persistBench(bench);
      sseService.broadcast({
        type: "notifications",
        projectId: bench.projectId,
        benchId: bench.id,
        notifications: bench.notifications,
      });
    }
    return existing;
  }

  const notification: BenchNotification = {
    id: randomUUID(),
    type,
    priority: derivePriority(type),
    sourceSessionId,
    metadata,
    createdAt: new Date().toISOString(),
    launchFailure: redactedFailure,
    unexpectedExit,
  };
  bench.notifications.push(notification);
  if (waiting) {
    console.info(
      "[notifications] stack-raise type=%s bench=%s:%d session=%s origin=%s",
      type,
      bench.projectId,
      bench.id,
      sourceSessionId,
      metadata?.origin,
    );
  }
  persistBench(bench);
  sseService.broadcast({
    type: "notifications",
    projectId: bench.projectId,
    benchId: bench.id,
    notifications: bench.notifications,
  });
  return notification;
}

/** `command`: the workspace was ready, and the setup command of the project was not done. */
export type StoppedSetup = "workspace" | "command";

/**
 * Note on the record of a bench which part of its setup a quit stopped (#2355). The next
 * start reads it, so it stays when the user opens the bench, until the bench is set up or
 * started again.
 */
export function noteStoppedSetup(bench: Bench, part: StoppedSetup): void {
  createNotification(bench, "bench-error", undefined, { stoppedSetup: part });
}

const isStoppedSetupNote = (n: BenchNotification): boolean =>
  n.type === "bench-error" && n.metadata?.stoppedSetup !== undefined;

/** The part of the setup that a quit stopped, while nothing has set the bench up since. */
export function stoppedSetup(bench: Bench): StoppedSetup | null {
  const note = bench.notifications.find(isStoppedSetupNote);
  if (!note) return null;
  return note.metadata?.stoppedSetup === "command" ? "command" : "workspace";
}

/** Drop the note of `noteStoppedSetup`. */
export function dismissStoppedSetup(bench: Bench): void {
  dropBenchLevel(bench, (n) => !isStoppedSetupNote(n));
}

export function dismissBenchLevelForBench(bench: Bench): void {
  dropBenchLevel(
    bench,
    (n) =>
      n.sourceSessionId !== undefined ||
      STICKY_BENCH_NOTIFICATION_TYPES.has(n.type) ||
      isStoppedSetupNote(n),
  );
}

function dropBenchLevel(bench: Bench, keep: (notification: BenchNotification) => boolean): void {
  const before = bench.notifications.length;
  bench.notifications = bench.notifications.filter(keep);
  if (bench.notifications.length !== before) {
    persistBench(bench);
    sseService.broadcast({
      type: "notifications",
      projectId: bench.projectId,
      benchId: bench.id,
      notifications: bench.notifications,
    });
  }
}

export function dismissOne(bench: Bench, notificationId: string): void {
  const dropped = bench.notifications.filter((n) => n.id === notificationId);
  bench.notifications = bench.notifications.filter((n) => n.id !== notificationId);
  if (dropped.length > 0) {
    logDrops(bench, dropped, "dismissed");
    persistBench(bench);
    sseService.broadcast({
      type: "notifications",
      projectId: bench.projectId,
      benchId: bench.id,
      notifications: bench.notifications,
    });
  }
}

/**
 * Note that the user saw a wait in its terminal. The session still waits, so the
 * notification stays until output, input, the exit or a dismissal ends the wait.
 */
export function markWaitSeen(bench: Bench, notificationId: string): void {
  const wait = bench.notifications.find(
    ({ id, type }) => id === notificationId && WAITING_NOTIFICATION_TYPES.has(type),
  );
  if (!wait || wait.seenAt !== undefined) return;
  wait.seenAt = new Date().toISOString();
  persistBench(bench);
  sseService.broadcast({
    type: "notifications",
    projectId: bench.projectId,
    benchId: bench.id,
    notifications: bench.notifications,
  });
}

// Dismiss every notification of a session, because input was written into it.
// The input also ends the wait that its hook reported.
export function dismissBySession(bench: Bench, sessionId: string): void {
  hookSinceInput.delete(sessionId);
  const dropped = bench.notifications.filter((n) => n.sourceSessionId === sessionId);
  bench.notifications = bench.notifications.filter((n) => n.sourceSessionId !== sessionId);
  if (dropped.length > 0) {
    logDrops(bench, dropped, "input");
    persistBench(bench);
    sseService.broadcast({
      type: "notifications",
      projectId: bench.projectId,
      benchId: bench.id,
      notifications: bench.notifications,
    });
  }
}

// Dismiss only the "waiting for input" notifications for a session: used when
// the session proves that it is no longer idle, by fresh PTY output or by the report
// of a turn that waits for its own work, when its process exits
// and when a restart of the server ended it. Narrower than
// dismissBySession so we don't silently clear sticky session-scoped notifs
// like agent-exited. Safe to call when there's no match (returns false
// without persisting or broadcasting); callers may pre-check to skip the
// filter allocation on the hot path.
export function dismissWaitingForSession(
  bench: Bench,
  sessionId: string,
  reason: Extract<WaitingDropReason, "output" | "exit" | "restart">,
): boolean {
  // An ended session waits for nothing, so its hook report is spent.
  if (reason !== "output") hookSinceInput.delete(sessionId);
  const dropped = bench.notifications.filter(
    (n) => n.sourceSessionId === sessionId && WAITING_NOTIFICATION_TYPES.has(n.type),
  );
  if (dropped.length === 0) return false;
  bench.notifications = bench.notifications.filter((n) => !dropped.includes(n));
  logDrops(bench, dropped, reason);
  persistBench(bench);
  sseService.broadcast({
    type: "notifications",
    projectId: bench.projectId,
    benchId: bench.id,
    notifications: bench.notifications,
  });
  return true;
}

export function getNotifications(bench: Bench): BenchNotification[] {
  return [...bench.notifications];
}
