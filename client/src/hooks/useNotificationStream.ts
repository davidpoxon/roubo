import { useEffect, useRef } from "react";
import { useQueryClient, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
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

/** The keys of each read of the benches: the lists, and each bench by itself. */
const BENCH_KEYS: QueryKey[] = [["benches"], ["bench"]];

/**
 * Read these queries again after their first read, for each one whose first read still runs.
 * The server can have answered that read before the change, and until a query has data, a
 * refetch only joins the read that runs.
 */
function readAgainAfterFirstRead(queryClient: QueryClient, queryKeys: QueryKey[]): void {
  const inFirstRead = new Set(
    queryKeys.flatMap((queryKey) =>
      queryClient.getQueryCache().findAll({
        queryKey,
        fetchStatus: "fetching",
        predicate: ({ state }) => state.data === undefined,
      }),
    ),
  );
  if (inFirstRead.size === 0) return;
  const filters = { predicate: (query: Query) => inFirstRead.has(query) };
  void queryClient.refetchQueries(filters).then(() => queryClient.refetchQueries(filters));
}

export function useNotificationStream(): void {
  const queryClient = useQueryClient();
  // Tracks notification IDs for which a native OS notification has already been shown.
  // Per-hook-instance so tests stay isolated and the set resets on component remount.
  const firedIds = useRef(new Set<string>());

  useEffect(() => {
    // When the page began to load. The stream of the page before it ended then.
    const openedAt = performance.timeOrigin;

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
      const benchKey = ["bench", data.projectId, data.benchId];
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: benchKey });
      readAgainAfterFirstRead(queryClient, [["benches"], benchKey]);

      showNew(data.projectId, data.benchId, data.notifications);
    };

    // Shows each notification whose frame was lost. One from before this window opened
    // is not new, and the main process drops one that another window sent already.
    const showMissed = async () => {
      if (!window.roubo?.showNotification) return;
      try {
        for (const { projectId, id, notifications } of await fetchAllBenches()) {
          const missed = notifications.filter((n) => Date.parse(n.createdAt) >= openedAt);
          showNew(projectId, id, missed);
        }
      } catch (err) {
        console.error("[useNotificationStream] missed notifications not read:", err);
      }
    };

    // The page read its benches a moment before, so a notification can be among the lost
    // frames. The other reads stay as they are, or each load of a page would run them twice.
    const onOpen = () => {
      for (const queryKey of BENCH_KEYS) void queryClient.refetchQueries({ queryKey });
      readAgainAfterFirstRead(queryClient, BENCH_KEYS);
      void showMissed();
    };

    // Each kind of frame can be among the lost ones, so each read that a frame
    // refreshes runs again (SB-TC-054). No other read does: an open digest stays as it
    // is on purpose (useV3Digest).
    const onResume = () => {
      refreshQueries(queryClient, [["delivery"], ...allInputQueryKeys()]);
      readAgainAfterFirstRead(queryClient, BENCH_KEYS);
      void showMissed();
    };

    return openNotificationStream({ onFrame, onOpen, onResume });
  }, [queryClient]);
}
