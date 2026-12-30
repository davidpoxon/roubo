import { useEffect } from "react";
import { useVisitBench } from "./useVisitBench";

export function useDeepLink(): void {
  const visitBench = useVisitBench();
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
            visitBench(parts[0], parts[2]);
          }
        }
      } catch {
        // ignore malformed URLs
      }
    });
  }, [visitBench]);
}
