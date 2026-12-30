import { useEffect, useRef } from "react";
import type { BenchNotification } from "@roubo/shared";
import { isUnseen, isWaiting } from "../lib/notifications";
import { useDismissNotification, useMarkWaitSeen } from "./useBenches";

/**
 * Dismiss the notifications of the session whose terminal this page shows, or none for null.
 * A wait is only marked as seen: it goes on until the user answers, and the strip of each
 * terminal and the card of the pile show it for as long.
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
  const { mutate: markWaitSeen } = useMarkWaitSeen();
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
        (n) =>
          n.sourceSessionId === sessionId && isUnseen(n) && n.type !== "agent-exited-unexpectedly",
      )) {
        if (!dismissedNotifIds.current.has(notif.id)) {
          dismissedNotifIds.current.add(notif.id);
          const take = isWaiting(notif) ? markWaitSeen : dismissNotification;
          take({ projectId, benchId, notificationId: notif.id });
        }
      }
    };
    dismissSeen();
    window.addEventListener("focus", dismissSeen);
    return () => window.removeEventListener("focus", dismissSeen);
  }, [sessionId, projectId, benchId, dismissNotification, markWaitSeen, notifications]);
}
