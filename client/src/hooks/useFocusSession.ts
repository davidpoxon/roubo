import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAskForSession } from "./useAskedSession";

/** Show the session of a desktop notification that the user clicked, on the page of its bench. */
export function useFocusSession(): void {
  const askForSession = useAskForSession();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      window.roubo?.onFocusSession((session) => {
        askForSession(session);
        // The list on the page can be older than the session.
        const { projectId, benchId } = session;
        void queryClient.invalidateQueries({ queryKey: ["terminals", projectId, benchId] });
      }),
    [askForSession, queryClient],
  );
}
