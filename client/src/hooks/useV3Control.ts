import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import {
  selectControlEntries,
  type V3ControlEntry,
} from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { V3ControlRequest } from "@roubo/shared/delivery-v3/selectors/plan";
import * as api from "../lib/api";
import { deliveryViewQueryKey } from "./useDeliveryView";

// Sends one control of a v3 delivery for the kernel (DCB-WU-009) from a card
// of the Delivery tab, and reads the view again, so the control shows as sent
// at once. The answer is the `control_seq` of the control, or null when the
// bench refused it; `error` then holds the reason.
//
// `sent` holds each control that this bench sent. Once the kernel handles a
// control, the view no longer lists it, and the record keeps only the seq and
// the reason of a refusal, so the sent control is the only place left that
// says what was refused. Under a V3SentControlsProvider the list belongs to
// the Delivery tab: it outlives a card or a talk that unmounts when the tab
// changes its screen. With no provider, each component keeps its own list.
//
// The view holds a history of the controls of the bench too (DCB-WU-012),
// which the server keeps, so the state of a control stays after a reload.
// useV3ControlEntries joins the two: each control that the bench sent, with
// its state.
//
// A resume of a wound-down delivery starts its host session (see
// routes/delivery-v3-controls.ts), so after a resume the bench list and the
// terminals of the bench are read again too, as after a relaunch.

/** A control that this bench sent, with its seq. */
export interface SentV3Control {
  projectId: string;
  benchId: number;
  seq: number;
  request: V3ControlRequest;
}

interface SentControlsStore {
  sent: readonly SentV3Control[];
  add: (control: SentV3Control) => void;
}

const SentControlsContext = createContext<SentControlsStore | null>(null);

/** Keeps the sent controls of the components under it, for as long as it is mounted. */
export function V3SentControlsProvider({ children }: { children: ReactNode }) {
  const [sent, setSent] = useState<readonly SentV3Control[]>([]);
  const add = useCallback((control: SentV3Control) => {
    setSent((current) => [...current, control]);
  }, []);
  const value = useMemo(() => ({ sent, add }), [sent, add]);
  return createElement(SentControlsContext.Provider, { value }, children);
}

export function useV3Control(projectId: string, benchId: number) {
  const queryClient = useContext(QueryClientContext);
  const shared = useContext(SentControlsContext);
  const [local, setLocal] = useState<readonly SentV3Control[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const all = shared === null ? local : shared.sent;
  const sent = useMemo(
    () => all.filter((control) => control.projectId === projectId && control.benchId === benchId),
    [all, projectId, benchId],
  );

  // `onRefused` gets the code and the message of a refused send, for a caller
  // that offers a way on, such as the model dialog after AGENT_PARAM_UNDECLARED.
  async function send(
    request: V3ControlRequest,
    onRefused?: (code: string | undefined, message: string) => void,
  ): Promise<number | null> {
    setSending(true);
    setError(null);
    try {
      const answer = await api.sendDeliveryV3Control(projectId, benchId, request);
      const control = { projectId, benchId, seq: answer.control_seq, request };
      if (shared === null) setLocal((current) => [...current, control]);
      else shared.add(control);
      return answer.control_seq;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      onRefused?.(err instanceof api.ApiError ? err.code : undefined, message);
      return null;
    } finally {
      setSending(false);
      void queryClient?.invalidateQueries({ queryKey: deliveryViewQueryKey(projectId, benchId) });
      if (request.kind === "resume") {
        void queryClient?.invalidateQueries({ queryKey: ["benches"] });
        void queryClient?.invalidateQueries({ queryKey: ["terminals", projectId, benchId] });
      }
    }
  }

  return { send, sending, error, setError, sent };
}

/**
 * Each control that the bench sent for the delivery of the view, the oldest
 * first, with its state: the ones that this page sent (`sent` of
 * useV3Control) and the ones of the view.
 */
export function useV3ControlEntries(
  view: Pick<DeliveryV3View, "record" | "controls" | "history">,
  sent: readonly SentV3Control[],
): V3ControlEntry[] {
  return useMemo(
    () =>
      selectControlEntries(view.record, {
        controls: view.controls,
        history: view.history,
        own: sent.map((control) => ({ seq: control.seq, request: control.request })),
      }),
    [view.record, view.controls, view.history, sent],
  );
}
