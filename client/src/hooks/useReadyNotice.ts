import { useState, useSyncExternalStore } from "react";
import type { RunningSession } from "@roubo/shared";
import { useUpdateScreenFixture } from "./useUpdateScreenFixture";
import { readyReturnOf, useUpdatesState, type ReadyReturn } from "./useUpdatesState";

const STORAGE_KEY = "roubo-ready-notice-closed";

/** A user who changes the release channel comes back to a build whose notice he closed. */
const MAX_CLOSED = 10;

/** The versions whose notice the user closed, one on each line, the newest first. */
function readClosed(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeClosed(version: string): void {
  const versions = [
    version,
    ...readClosed()
      .split("\n")
      .filter((other) => other !== version),
  ];
  try {
    localStorage.setItem(STORAGE_KEY, versions.slice(0, MAX_CLOSED).join("\n"));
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
  /** The build when it is a return, and null for an update. */
  readyReturn: ReadyReturn | null;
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
  const [closedHere, setClosedHere] = useState<string[]>([]);

  const fixture = screen.status === "found" ? screen.fixture : null;
  let state = updater.status === "known" ? updater.state : null;
  if (screen.status !== "off") state = fixture?.state ?? null;
  if (state?.support !== "full" || !state.ready) return null;

  const { version } = state.ready;
  // A screen does not depend on what the user closed before, and leaves no trace of its own.
  const closedBefore = fixture ? [fixture.noticeClosedFor] : stored.split("\n");
  return {
    version,
    readyReturn: readyReturnOf(state),
    isClosed: closedHere.includes(version) || closedBefore.includes(version),
    close: () => {
      setClosedHere([...closedHere, version]);
      if (!fixture) writeClosed(version);
    },
    sessions: fixture?.sessions,
  };
}
