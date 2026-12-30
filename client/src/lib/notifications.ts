import type {
  Bench,
  BenchNotification,
  NotificationOrigin,
  NotificationType,
  NotificationPriority,
} from "@roubo/shared";

/** Whether a notification still asks for attention. A wait that the user has seen does not. */
export const isUnseen = ({ seenAt }: Pick<BenchNotification, "seenAt">): boolean =>
  seenAt === undefined;

export function getHighestPriority(all: BenchNotification[]): NotificationPriority | null {
  const notifications = all.filter(isUnseen);
  if (notifications.length === 0) return null;
  if (notifications.some((n) => n.priority === "action-needed")) return "action-needed";
  if (notifications.some((n) => n.priority === "info")) return "info";
  return null;
}

export function hasActionNeeded(notifications: BenchNotification[]): boolean {
  return getHighestPriority(notifications) === "action-needed";
}

export function collectActionNeeded(benches: Bench[]): BenchNotification[] {
  return benches.flatMap((b) =>
    b.notifications.filter((n) => n.priority === "action-needed" && isUnseen(n)),
  );
}

/** Whether a notification says that its session waits for the user, who can have seen it. */
export const isWaiting = ({ type }: Pick<BenchNotification, "type">): boolean =>
  type === "agent-waiting" || type === "terminal-waiting";

/**
 * The id of the waiting notification of a session, for the strip of its terminal (#1119).
 * The id rather than a boolean, so a dismissal and a fresh waiting notification that both
 * land inside one poll gap still read as a change and show the strip again.
 */
export function waitingNotificationId(
  notifications: BenchNotification[],
  sessionId: string,
): string | undefined {
  return notifications.find((n) => n.sourceSessionId === sessionId && isWaiting(n))?.id;
}

/**
 * What says that the session waits. For a waiting notification only
 * (`agent-waiting`, `terminal-waiting`): the origin of each other type has no
 * meaning. A record with no origin reads as inferred from a quiet terminal.
 */
export function getNotificationOrigin(notification: BenchNotification): NotificationOrigin {
  return notification.metadata?.origin === "hook" ? "hook" : "quiescence";
}

// Every entry names no specific product (see docs/brand.md): any agent plugin's
// session raises these, and core has known nothing about a particular agent
// since #1114.
const notificationMessages: Record<NotificationType, { title: string; body: string }> = {
  "agent-waiting": {
    title: "Agent needs input",
    body: "An AI coding agent session is waiting for your response",
  },
  "terminal-waiting": {
    title: "Terminal needs attention",
    body: "A terminal session is waiting for input",
  },
  "bench-error": {
    title: "Bench error",
    body: "A bench has encountered an error",
  },
  "component-error": {
    title: "Component error",
    body: "A component has encountered an error",
  },
  "agent-exited": {
    title: "Agent exited",
    body: "An agent session has ended",
  },
  "agent-exited-unexpectedly": {
    title: "Agent ended unexpectedly",
    body: "An AI coding agent session was killed or exited with an error",
  },
  "bench-ready": { title: "Bench ready", body: "A bench is ready to use" },
  "agent-launch-failed": {
    title: "Agent did not start",
    body: "A bench was created but its agent session never opened",
  },
  "agent-fallback": {
    title: "Agent changed",
    body: "The configured default agent was unavailable, so a different one was used",
  },
};

export function formatNotification(notification: BenchNotification): {
  title: string;
  body: string;
} {
  return notificationMessages[notification.type] ?? { title: "Notification", body: "" };
}
