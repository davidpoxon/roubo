import { useState, useSyncExternalStore } from "react";
import type { RunningSession } from "@roubo/shared";
import { useUpdateScreenFixture } from "./useUpdateScreenFixture";
import { useUpdatesState } from "./useUpdatesState";

const STORAGE_KEY = "roubo-ready-notice-closed";

/** The version whose notice the user closed last, in this window or in another one. */
function readClosed(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeClosed(version: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, version);
  } catch {
    // Without storage, the notice stays closed until this window loads again.
  }
}

/** Another window changed the storage. The browser sends no event to the window that wrote. */
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

export interface ReadyBuildNotice {
  /** The version of the build that a restart installs. */
  version: string;
  /** The user closed the notice of this build. */
  isClosed: boolean;
  close: () => void;
  /** The running work of a screen fixture. Undefined to ask the server. */
  sessions: RunningSession[] | null | undefined;
}

/** The notice of the build that is ready, or null while none is. */
export function useReadyNotice(): ReadyBuildNotice | null {
  const updater = useUpdatesState();
  const screen = useUpdateScreenFixture();
  const stored = useSyncExternalStore(subscribe, readClosed);
  const [closedHere, setClosedHere] = useState<string | null>(null);

  const fixture = screen.status === "found" ? screen.fixture : null;
  let state = updater.status === "known" ? updater.state : null;
  if (screen.status !== "off") state = fixture?.state ?? null;
  if (state?.support !== "full" || !state.ready) return null;

  const { version } = state.ready;
  // A screen does not depend on what the user closed before, and leaves no trace of its own.
  const closedBefore = fixture ? fixture.noticeClosedFor : stored;
  return {
    version,
    isClosed: version === closedHere || version === closedBefore,
    close: () => {
      setClosedHere(version);
      if (!fixture) writeClosed(version);
    },
    sessions: fixture?.sessions,
  };
}
