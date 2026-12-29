import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Bench, BenchNotification, BenchStatus, InputChangedEvent } from "@roubo/shared";
import type { DeliveryStreamFrame } from "@roubo/shared/delivery-bench";
import { formatNotification } from "../lib/notifications";
import { inputChangedQueryKeys, publishInputChanged } from "../lib/input-changed";
import { refreshQueries } from "../lib/issue-source-queries";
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

// How long the hook waits before it opens the stream again when the browser
// gave the connection up (readyState CLOSED). A connection that only dropped is
// reopened by the EventSource itself, after the retry delay the server sends.
export const SSE_RECONNECT_MS = 2_000;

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
    let source: EventSource | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    // Set once the connection errors; the next open is a reconnect.
    let interrupted = false;

    const onMessage = (event: MessageEvent<string>) => {
      let data: SseEvent;
      try {
        data = JSON.parse(event.data) as SseEvent;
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

      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({
        queryKey: ["bench", data.projectId, data.benchId],
      });

      if (window.roubo?.showNotification) {
        for (const n of data.notifications) {
          if (n.priority === "action-needed" && !firedIds.current.has(n.id)) {
            firedIds.current.add(n.id);
            const { title, body } = formatNotification(n);
            const routeTo = `roubo://project/${data.projectId}/bench/${String(data.benchId)}`;
            window.roubo.showNotification({ id: n.id, title, body, routeTo });
          }
        }
      }
    };

    const connect = () => {
      const next = new EventSource("/api/notifications/stream");
      source = next;
      next.onmessage = onMessage;
      next.onopen = () => {
        if (!interrupted) return;
        interrupted = false;
        // Every delivery frame sent while the stream was down is lost, so each
        // delivery read runs again (SB-TC-054).
        void queryClient.invalidateQueries({ queryKey: ["delivery"] });
      };
      next.onerror = (e) => {
        console.error("[useNotificationStream] SSE error:", e);
        interrupted = true;
        // CLOSED means the browser will not try again on its own.
        if (next.readyState === 2 && !disposed && reconnectTimer === undefined) {
          next.close();
          reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            if (!disposed) connect();
          }, SSE_RECONNECT_MS);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [queryClient]);
}
