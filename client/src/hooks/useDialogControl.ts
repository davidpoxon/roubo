import { useCallback, useContext, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { ApiError } from "../lib/api";
import { deliveryViewQueryKey } from "./useDeliveryView";

// The control that a dialog of the v3 Delivery tab sends through a route of its
// own: the confirmation of a proposed plan and the accept of a changed ledger
// (DCB-WU-050). The tab holds this state and not the dialog, because the dialog
// can close before the answer comes. The strip then shows the error, and the
// dialog that opens again still knows that a request waits.

/** A control that the dialog sent, with its seq. */
export interface SentDialogControl<Request> {
  seq: number;
  request: Request;
}

export interface DialogControl<Request> {
  sent: readonly SentDialogControl<Request>[];
  sending: boolean;
  /**
   * The error of the last send, or null. For a refusal of the bench (409),
   * `recordState` is the state of the record that the dialog gave with the
   * request, because the refusal is about the record too. Else it is null.
   */
  error: { request: Request; recordState: string | null; message: string } | null;
  send: (request: Request, recordState?: string) => Promise<void>;
  clearError: () => void;
}

export function useDialogControl<Request>(
  projectId: string,
  benchId: number,
  post: (projectId: string, benchId: number, request: Request) => Promise<{ control_seq: number }>,
): DialogControl<Request> {
  const queryClient = useContext(QueryClientContext);
  const [sent, setSent] = useState<readonly SentDialogControl<Request>[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<DialogControl<Request>["error"]>(null);

  async function send(request: Request, recordState?: string): Promise<void> {
    setSending(true);
    setError(null);
    try {
      const answer = await post(projectId, benchId, request);
      setSent((current) => [...current, { seq: answer.control_seq, request }]);
    } catch (err) {
      setError({
        request,
        recordState: err instanceof ApiError && err.status === 409 ? (recordState ?? null) : null,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSending(false);
      void queryClient?.invalidateQueries({ queryKey: deliveryViewQueryKey(projectId, benchId) });
    }
  }

  const clearError = useCallback(() => setError(null), []);
  return { sent, sending, error, send, clearError };
}
