import { useContext, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { V3ControlRequest } from "@roubo/shared/delivery-v3/selectors/plan";
import * as api from "../lib/api";
import { deliveryViewQueryKey } from "./useDeliveryView";

// Sends one control of a v3 delivery for the kernel (DCB-WU-009) from a card
// of the Delivery tab, and reads the view again, so the control shows as sent
// at once. The answer is the `control_seq` of the control, or null when the
// bench refused it; `error` then holds the reason.

export function useV3Control(projectId: string, benchId: number) {
  const queryClient = useContext(QueryClientContext);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(request: V3ControlRequest): Promise<number | null> {
    setSending(true);
    setError(null);
    try {
      const sent = await api.sendDeliveryV3Control(projectId, benchId, request);
      return sent.control_seq;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setSending(false);
      void queryClient?.invalidateQueries({ queryKey: deliveryViewQueryKey(projectId, benchId) });
    }
  }

  return { send, sending, error, setError };
}
