import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DeliveryAgentParams } from "@roubo/shared";
import * as api from "../lib/api";
import { deliveryQueryKey } from "./useDelivery";

// The relaunch of the host session of a delivery of contract 3 (DCB-WU-011).
// The relaunch is POST /delivery/resume: the delivery goes on from its record,
// with the kernel of the record.
//
//   relaunch     With the session of the bench live in Roubo, it opens the
//                `live` dialog, which offers the terminal of that session and
//                starts nothing: the bench runs one host session (DCB-TC-103).
//                Otherwise it starts the host with the model and the effort
//                that the bench keeps.
//   changeModel  Opens the `model` dialog, which changes the model and the
//                effort before the start.
//   startWith    Writes the model and the effort with PUT /agent-params
//                first, so the bench keeps them for each later relaunch, and
//                then starts the host (DCB-TC-106).
//
// The server can still refuse the start. DELIVERY_SESSION_LIVE opens the
// `live` dialog. AGENT_PARAM_UNDECLARED, a kept model or effort that the agent
// plugin no longer declares, keeps the error of the plugin and opens the
// `model` dialog: no session starts with another model (DCB-TC-107).
//
// `start` replaces POST /delivery/resume as the start, for a delivery whose
// host comes back through a control: a wound-down delivery of contract 3
// starts its host with its `resume` control (DCB-WU-012). `askModel` opens the
// `model` dialog with the error of the plugin, for a start that another
// control refused with AGENT_PARAM_UNDECLARED.

export type RelaunchDialogKind = "live" | "model";

/** The error code of a kept value that the agent plugin no longer declares. */
export const AGENT_PARAM_UNDECLARED = "AGENT_PARAM_UNDECLARED";

export interface HostRelaunch {
  // The dialog that is open, or null.
  dialog: RelaunchDialogKind | null;
  close: () => void;
  relaunch: () => void;
  changeModel: () => void;
  askModel: (pluginError: string) => void;
  startWith: (agentParams: DeliveryAgentParams) => void;
  isStarting: boolean;
  // The error of the agent plugin that the `model` dialog shows, or null.
  pluginError: string | null;
  // Any other error of the last start, or null.
  error: string | null;
}

export function useHostRelaunch(
  projectId: string,
  benchId: number,
  sessionLive: boolean,
  hostSeenAt: string | null,
  start: () => Promise<unknown> = () => api.resumeDelivery(projectId, benchId),
): HostRelaunch {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<RelaunchDialogKind | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A new beat says that the host is back. An open dialog and the errors of the
  // last start are then about a stop that is over.
  const [seenAt, setSeenAt] = useState(hostSeenAt);
  if (hostSeenAt !== seenAt) {
    setSeenAt(hostSeenAt);
    setDialog(null);
    setPluginError(null);
    setError(null);
  }

  const starting = useMutation({
    mutationFn: async (agentParams: DeliveryAgentParams | undefined) => {
      if (agentParams !== undefined) {
        await api.setDeliveryAgentParams(projectId, benchId, agentParams);
      }
      return start();
    },
    onMutate: () => setError(null),
    onSuccess: () => {
      setDialog(null);
      setPluginError(null);
    },
    onError: (err) => {
      const code = err instanceof api.ApiError ? err.code : undefined;
      if (code === AGENT_PARAM_UNDECLARED) {
        setPluginError(err.message);
        setDialog("model");
        return;
      }
      if (code === "DELIVERY_SESSION_LIVE") {
        setDialog("live");
        return;
      }
      setError(err.message);
    },
    // A start records a new session on the bench, starts a terminal and
    // changes what the bench keeps, so the view, the bench list and the
    // terminals of the bench are read again.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: deliveryQueryKey(projectId, benchId) }),
        queryClient.invalidateQueries({ queryKey: ["benches"] }),
        queryClient.invalidateQueries({ queryKey: ["terminals", projectId, benchId] }),
      ]),
  });

  return {
    dialog,
    close: () => setDialog(null),
    relaunch: () => {
      if (sessionLive) {
        setDialog("live");
        return;
      }
      starting.mutate(undefined);
    },
    changeModel: () => setDialog("model"),
    askModel: (message) => {
      setPluginError(message);
      setDialog("model");
    },
    startWith: (agentParams) => starting.mutate(agentParams),
    isStarting: starting.isPending,
    pluginError,
    error,
  };
}
