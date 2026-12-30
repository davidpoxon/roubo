import { useEffect, useRef } from "react";
import type { BenchNotification } from "@roubo/shared";
import { useDismissNotification } from "./useBenches";

/**
 * Dismiss the notifications of the session whose terminal this page shows, or none for null.
 *
 * A ref tracks already-dismissed IDs so each notification is dismissed exactly once per
 * mount even though `notifications` gets a new array reference on every poll. The set
 * clears when the session changes so switching back re-dismisses any new notifications that
 * arrived in the interim. A dismissal holds for every window, so it waits until this page
 * has the focus: another window can cover this one, and then the user has not seen the
 * notice.
 */
export function useDismissSeenNotifications(
  projectId: string,
  benchId: number,
  sessionId: string | null,
  notifications: BenchNotification[],
): void {
  const { mutate: dismissNotification } = useDismissNotification();
  const dismissedNotifIds = useRef(new Set<string>());
  useEffect(() => {
    dismissedNotifIds.current.clear();
  }, [sessionId]);
  useEffect(() => {
    const dismissSeen = () => {
      if (!sessionId || !document.hasFocus()) return;
      // An agent that died unexpectedly is the one notice that must outlive looking
      // at its terminal: a tab is the active one by default, so dismissing it here
      // would clear the record within a poll of it being raised. It is dismissed
      // from the bench view's own notice instead.
      for (const notif of notifications.filter(
        (n) => n.sourceSessionId === sessionId && n.type !== "agent-exited-unexpectedly",
      )) {
        if (!dismissedNotifIds.current.has(notif.id)) {
          dismissedNotifIds.current.add(notif.id);
          dismissNotification({ projectId, benchId, notificationId: notif.id });
        }
      }
    };
    dismissSeen();
    window.addEventListener("focus", dismissSeen);
    return () => window.removeEventListener("focus", dismissSeen);
  }, [sessionId, projectId, benchId, dismissNotification, notifications]);
}
