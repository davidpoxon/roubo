import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { askForSession } from "../lib/asked-session";
import { setBenchActiveTab } from "./useBenchViewState";
import { useVisitBench } from "./useVisitBench";

/** Show the session of a desktop notification that the user clicked, on the page of its bench. */
export function useFocusSession(): void {
  const visitBench = useVisitBench();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      window.roubo?.onFocusSession((session) => {
        const { projectId, benchId } = session;
        setBenchActiveTab(projectId, benchId, "terminal");
        askForSession(session);
        visitBench(projectId, benchId);
        // The list on the page can be older than the session.
        void queryClient.invalidateQueries({ queryKey: ["terminals", projectId, benchId] });
      }),
    [visitBench, queryClient],
  );
}
