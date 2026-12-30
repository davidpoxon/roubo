import { useCallback } from "react";
import { useNavigate } from "react-router";
import { benchWindowKey, showBenchWindow, windowKey } from "../lib/window-mode";

/** Go to the page of a bench because the user asked for it outside this page. */
export function useVisitBench(): (projectId: string, benchId: string | number) => void {
  const navigate = useNavigate();
  return useCallback(
    (projectId, benchId) => {
      void navigate(`/projects/${projectId}/benches/${benchId}`);
      // The window of the bench can show that page already, and then the page does not
      // see a new visit. This request clears the notifications of the bench there.
      if (windowKey() === benchWindowKey(projectId, Number(benchId))) {
        showBenchWindow(projectId, Number(benchId)).catch(() => undefined);
      }
    },
    [navigate],
  );
}
