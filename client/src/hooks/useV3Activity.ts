import { useQuery } from "@tanstack/react-query";
import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import * as api from "../lib/api";

// What the agents of a v3 delivery do right now (DCB-FR-085). The kernel looks
// at them every 2 seconds and tells no one of a change, so the tab reads on the
// same interval, only while `enabled`. The key is not under the bench's
// delivery key: a delivery frame says that the record changed, which is not the
// activity.
//
// A read that fails keeps the last activity, which tells nothing once it is old
// (see selectAgentNow).

export const ACTIVITY_REFETCH_MS = 2_000;

export function useV3Activity(
  projectId: string,
  benchId: number,
  enabled: boolean,
): DeliveryV3Activity | null {
  const read = useQuery({
    queryKey: ["delivery-v3-activity", projectId, benchId],
    queryFn: () => api.fetchDeliveryV3Activity(projectId, benchId),
    retry: false,
    refetchInterval: ACTIVITY_REFETCH_MS,
    enabled,
  });
  return read.data?.activity ?? null;
}
