import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";

/** A session that the user asked for with a click on its desktop notification. */
export interface AskedSession {
  sessionId: string;
  /** When the user asked, epoch ms. */
  askedAt: number;
}

/**
 * Go to the page of a bench, and ask it for one session. The request is a part of the
 * navigation, so it goes when an unsaved form keeps the user on another page.
 */
export function useAskForSession(): (session: RouboSessionRef) => void {
  const navigate = useNavigate();
  return useCallback(
    ({ projectId, benchId, sessionId }) => {
      const asked: AskedSession = { sessionId, askedAt: Date.now() };
      void navigate(`/projects/${projectId}/benches/${benchId}`, { state: { asked } });
    },
    [navigate],
  );
}

/** The session that the user asked this page for, until the page calls `endAsk`. */
export function useAskedSession(): { asked: AskedSession | null; endAsk: () => void } {
  const location = useLocation();
  const navigate = useNavigate();
  // Without this, a reload or the way back would ask again.
  const endAsk = useCallback(
    () => void navigate(location, { replace: true, state: null }),
    [navigate, location],
  );
  const { asked = null } = (location.state ?? {}) as { asked?: AskedSession };
  return { asked, endAsk };
}
