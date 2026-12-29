import { useEffect } from "react";
import { useNavigate } from "react-router";
import { benchWindowKey, showBenchWindow, windowKey } from "../lib/window-mode";

export function useDeepLink(): void {
  const navigate = useNavigate();
  useEffect(() => {
    if (!window.roubo) return;
    return window.roubo.onDeepLink((url) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "roubo:") return;
        if (parsed.hostname === "project") {
          const parts = parsed.pathname.split("/").filter(Boolean);
          // The id of a project can have a dot. The URL parser removes `.` and `..`.
          const ID_RE = /^[\w.-]+$/;
          if (
            parts.length === 3 &&
            parts[1] === "bench" &&
            ID_RE.test(parts[0]) &&
            ID_RE.test(parts[2])
          ) {
            const [projectId, , benchId] = parts;
            navigate(`/projects/${projectId}/benches/${benchId}`);
            // The window of the bench can show that page already, and then the page does not
            // see a new visit. This request clears the notifications of the bench there.
            if (windowKey() === benchWindowKey(projectId, Number(benchId))) {
              showBenchWindow(projectId, Number(benchId)).catch(() => undefined);
            }
          }
        }
      } catch {
        // ignore malformed URLs
      }
    });
  }, [navigate]);
}
