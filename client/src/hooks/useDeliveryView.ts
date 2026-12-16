import { useContext } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";
import * as api from "../lib/api";

// The view of a Spec Bench's delivery (DCB-FR-002): the tab switch reads it to
// select the reader, and the v3 tab draws from it.
//
// The key sits under the bench's delivery key (`["delivery", projectId,
// benchId]`, see useDelivery), so each delivery frame and the
// reconnect of the stream read it again. A frame with `change: "record"` is
// never skipped (see useNotificationStream). The read also runs on an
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
 *   old       a record of the old contract, or a view that no read returned:
 *             the old surfaces read their own data and show their own errors,
 *             as before. A read that fails after a good one keeps the reader
 *             of the good one.
 *   none      no record file
 *   v3        a record of contract 3
 *   unknown   a record of a major that Roubo does not read
 *   invalid   a record that cannot be read
 */
export type DeliveryReader = "pending" | DeliveryView["contract"];

export function deliveryReaderOf(query: {
  isPending: boolean;
  isError: boolean;
  errorUpdatedAt?: number;
  data?: DeliveryView | undefined;
}): DeliveryReader {
  // A failed refetch keeps the view it held, so the surface stays on its reader.
  if (query.data !== undefined) return query.data.contract;
  if (query.isError) return "old";
  // A read that failed and holds no data goes back to pending while it reads
  // again. The old surfaces stay mounted meanwhile, so they keep their state.
  if (query.isPending && (query.errorUpdatedAt ?? 0) > 0) return "old";
  if (query.isPending) return "pending";
  return "old";
}

/**
 * Whether the component sits under a query client. A surface with none (a
 * test that renders it bare) cannot read the view, and shows its old view.
 */
export function useHasQueryClient(): boolean {
  return useContext(QueryClientContext) !== undefined;
}
