import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Bench, BenchNotification, BenchStatus, InputChangedEvent } from "@roubo/shared";
import type { DeliveryStreamFrame } from "@roubo/shared/delivery-bench";
import { formatNotification, isUnseen } from "../lib/notifications";
import { fetchAllBenches } from "../lib/api";
import {
  allInputQueryKeys,
  inputChangedQueryKeys,
  publishInputChanged,
} from "../lib/input-changed";
import { refreshQueries } from "../lib/issue-source-queries";
import { openNotificationStream } from "../lib/notification-stream";
import { deliveryQueryKey } from "./useDelivery";

interface NotificationsEvent {
  type: "notifications";
  projectId: string;
  benchId: number;
  notifications: BenchNotification[];
}

interface BenchStatusEvent {
  type: "bench-status";
  projectId: string;
  benchId: number;
  status: BenchStatus;
}

type SseEvent = NotificationsEvent | BenchStatusEvent | InputChangedEvent | DeliveryStreamFrame;

// A delivery frame (SB-FR-008) says that the bench accepted events, or that its
// record file changed (DCB-FR-003). It carries neither, so each read of the
// bench's delivery runs again: the invalidation matches the key as a prefix.
function applyDeliveryFrame(queryClient: QueryClient, frame: DeliveryStreamFrame): void {
  void queryClient.invalidateQueries({
    queryKey: deliveryQueryKey(frame.projectId, frame.benchId),
  });
}

// Patches one bench in the bench caches in place, with no refetch.
function patchBench(
  queryClient: QueryClient,
  projectId: string,
  benchId: number,
  patch: Partial<Bench>,
): void {
  queryClient.setQueryData<Bench>(["bench", projectId, benchId], (prev) =>
    prev ? { ...prev, ...patch } : prev,
  );
  queryClient.setQueriesData<Bench[]>({ queryKey: ["benches"] }, (prev) =>
    Array.isArray(prev)
      ? prev.map((b) => (b.projectId === projectId && b.id === benchId ? { ...b, ...patch } : b))
      : prev,
  );
}

export function useNotificationStream(): void {
  const queryClient = useQueryClient();
  // Tracks notification IDs for which a native OS notification has already been shown.
  // Per-hook-instance so tests stay isolated and the set resets on component remount.
  const firedIds = useRef(new Set<string>());

  useEffect(() => {
    const openedAt = Date.now();

    const showNew = (projectId: string, benchId: number, notifications: BenchNotification[]) => {
      if (!window.roubo?.showNotification) return;
      for (const n of notifications) {
        if (n.priority === "action-needed" && isUnseen(n) && !firedIds.current.has(n.id)) {
          firedIds.current.add(n.id);
          const { title, body } = formatNotification(n);
          const routeTo = `roubo://project/${projectId}/bench/${String(benchId)}`;
          const session = n.sourceSessionId && { projectId, benchId, sessionId: n.sourceSessionId };
          window.roubo.showNotification({
            id: n.id,
            title,
            body,
            routeTo,
            ...(session && { session }),
          });
        }
      }
    };

    const onFrame = (frame: string) => {
      let data: SseEvent;
      try {
        data = JSON.parse(frame) as SseEvent;
      } catch {
        return;
      }

      if (data.type === "delivery") {
        applyDeliveryFrame(queryClient, data);
        return;
      }

      if (data.type === "input-changed") {
        // A watched input changed (HR-FR-016): refresh only the changed
        // input's keys, so the screen, selection, scroll and unsent input
        // stay, and hand the event to the notice list.
        refreshQueries(queryClient, inputChangedQueryKeys(data));
        publishInputChanged(data);
        return;
      }

      if (data.type === "bench-status") {
        // Patch caches in place so the bench card transitions in a single render
        // frame, with no refetch round-trip and no flicker.
        patchBench(queryClient, data.projectId, data.benchId, { status: data.status });
        return;
      }

      // The frame has all notifications of the bench, so the page shows them at once. The
      // reads after it bring what the frame does not have, such as a new bench.
      patchBench(queryClient, data.projectId, data.benchId, { notifications: data.notifications });
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({
        queryKey: ["bench", data.projectId, data.benchId],
      });

      showNew(data.projectId, data.benchId, data.notifications);
    };

    // Shows each notification whose frame was lost. One from before this window opened
    // is not new, and the main process drops one that another window sent already.
    const showMissed = async () => {
      for (const { projectId, id, notifications } of await fetchAllBenches()) {
        const missed = notifications.filter((n) => Date.parse(n.createdAt) >= openedAt);
        showNew(projectId, id, missed);
      }
    };

    // Each kind of frame can be among the lost ones, so each read that a frame
    // refreshes runs again (SB-TC-054). No other read does: an open digest stays as it
    // is on purpose (useV3Digest).
    const onResume = () => {
      refreshQueries(queryClient, [["delivery"], ...allInputQueryKeys()]);
      if (!window.roubo?.showNotification) return;
      showMissed().catch((err: unknown) => {
        console.error("[useNotificationStream] missed notifications not read:", err);
      });
    };

    return openNotificationStream({ onFrame, onResume });
  }, [queryClient]);
}
