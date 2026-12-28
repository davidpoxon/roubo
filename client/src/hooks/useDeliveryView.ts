import { useQuery } from "@tanstack/react-query";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import * as api from "../lib/api";

// The view of a Spec Bench's delivery (DCB-FR-002): the tab switch reads it to
// select the reader, and the v3 tab draws from it.
//
// The key sits under the bench's delivery key (`["delivery", projectId,
// benchId]`, see useDelivery), so each delivery frame and the reconnect of the
// stream read it again (see useNotificationStream). The read also runs on an
// interval: a record that changed while the stream was down shows, and the
// server keeps watching the record file of a bench whose view a client reads
// (see server/services/delivery-v3/record-service.ts).

export const DELIVERY_VIEW_REFETCH_MS = 5_000;

export function deliveryViewQueryKey(projectId: string, benchId: number) {
  return ["delivery", projectId, benchId, "view"] as const;
}

export function useDeliveryView(projectId: string, benchId: number) {
  return useQuery({
    queryKey: deliveryViewQueryKey(projectId, benchId),
    queryFn: (): Promise<DeliveryView> => api.fetchDeliveryView(projectId, benchId),
    retry: false,
    refetchInterval: DELIVERY_VIEW_REFETCH_MS,
  });
}

/**
 * The reader that a surface of the bench selects its view by:
 *
 *   pending   the view has not been read yet
 *   unread    no read returned the view. A read that fails after a good one
 *             keeps the reader of the good one.
 *   none      no record file, or a record of the retired major 1
 *   v3        a record of contract 3
 *   unknown   a record of a major that Roubo does not read
 *   invalid   a record that cannot be read
 */
export type DeliveryReader = "pending" | "unread" | DeliveryView["contract"];

export function deliveryReaderOf(query: {
  isPending: boolean;
  errorUpdatedAt?: number;
  data?: DeliveryView | undefined;
}): DeliveryReader {
  // A failed refetch keeps the view it held, so the surface stays on its reader.
  if (query.data !== undefined) return query.data.contract;
  // A read that failed and holds no data goes back to pending while it reads
  // again. The surface keeps its error meanwhile.
  return query.isPending && (query.errorUpdatedAt ?? 0) === 0 ? "pending" : "unread";
}
