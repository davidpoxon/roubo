/** Names one window of the desktop app, and what it shows. */
type RouboWindowKey = "main" | `bench:${string}:${number}` | `facet:${string}:${number}:${string}`;

/** The answer to a call that opens a window. */
interface RouboWindowOpened {
  /**
   * `focused`: the window was open already. `warned`: it opened, and is the
   * fourth one. `refused`: it did not open, because `cap` windows are open.
   */
  status: "opened" | "focused" | "warned" | "refused";
  /** How many windows are open after the call, without the main window. */
  open: number;
  cap: number;
}

interface RouboSessionRef {
  projectId: string;
  benchId: number;
  sessionId: string;
}

interface RouboUpdatesKnownBuild {
  version: string;
  kind?: "draft" | "stable";
  buildDate?: string;
}

interface RouboUpdatesFeedBuild {
  version: string;
  kind: "draft" | "stable";
  buildDate: string;
  size: number;
  isStateOlder?: true;
}

/**
 * A copy of `UpdatesState` of `shared/update-contracts.ts`, which describes the
 * fields. The desktop app reads this file too, and its build cannot import from `shared`.
 */
interface RouboUpdatesState {
  support: "full" | "none";
  reason?: "development" | "platform" | "architecture";
  running: RouboUpdatesKnownBuild;
  channel: "stable" | "edge";
  phase: "current" | "checking" | "downloading" | "ready" | "failed";
  checkedAt?: string;
  error?: { reason: "timeout" | "unreachable" | "bad-feed" | "download-failed"; message: string };
  offered?: RouboUpdatesFeedBuild;
  wanted?: RouboUpdatesFeedBuild;
  ready?: RouboUpdatesFeedBuild;
  returnedFrom?: RouboUpdatesKnownBuild;
  failedReturn?: RouboUpdatesKnownBuild;
  chosen?: RouboUpdatesKnownBuild;
  droppedChoice?: RouboUpdatesKnownBuild;
  cancel?: { version: string; phase: "running" | "failed" };
  notesShownFor?: string;
  targets: Array<RouboUpdatesFeedBuild & { drops: string[]; held: boolean; blocked: boolean }>;
}

/** The notes of one build: a copy of `NotesFile` of `shared/update-contracts.ts`. */
interface RouboUpdateNotes {
  version: string;
  reviewed: boolean;
  body: string;
}

interface Window {
  roubo?: {
    onDeepLink: (callback: (url: string) => void) => () => void;
    onNavigate: (callback: (path: string) => void) => () => void;
    getAppVersion: () => Promise<string>;
    platform: string;
    setTitleBarOverlayTheme: (theme: "light" | "dark") => void;
    setBadgeCount: (count: number) => void;
    writeClipboard: (text: string) => Promise<boolean>;
    /** With an id, the desktop app shows the notification one time for all windows. */
    showNotification: (req: {
      id?: string;
      title: string;
      body: string;
      /** The link that a click opens, when there is no `session`. */
      routeTo?: string;
      /** The session that a click shows, in the window that has it. */
      session?: RouboSessionRef;
    }) => void;
    /** The key of the window that shows this page. */
    windowKey: RouboWindowKey;
    /**
     * `route` is the page of this bench, with a query or a hash, and is that page when it
     * is left out. A window that is open already keeps its page, whatever the route. The
     * promise rejects for an id or a route that is not allowed, and while Roubo quits.
     */
    openBenchWindow: (
      projectId: string,
      benchId: number,
      route?: string,
    ) => Promise<RouboWindowOpened>;
    tearOffTerminal: (
      projectId: string,
      benchId: number,
      sessionId: string,
    ) => Promise<RouboWindowOpened>;
    /**
     * Close the window of `key`, or the window of this page. The last window stays open,
     * because Roubo quits without one.
     */
    closeWindow: (key?: RouboWindowKey) => Promise<void>;
    /** The user asked for a session, and this window came to the front to show it. */
    onFocusSession: (callback: (session: RouboSessionRef) => void) => () => void;
    listWindows: () => Promise<{ keys: RouboWindowKey[] }>;
    onWindowsChanged: (callback: (windows: { keys: RouboWindowKey[] }) => void) => () => void;
    layout: {
      /** The split tree of each bench, by `<projectId>:<benchId>`. */
      get: () => Promise<Record<string, unknown>>;
      /** Keep the split tree of a bench. `null` removes it. */
      setSplit: (benchKey: string, tree: unknown) => Promise<void>;
    };
    /** Another window changed the split tree of a bench. */
    onLayoutChanged: (callback: (change: { benchKey: string }) => void) => () => void;
    /** The updater. A call that changes something gives nothing: the new state comes to `onState`. */
    updates: {
      getState: () => Promise<RouboUpdatesState>;
      onState: (callback: (state: RouboUpdatesState) => void) => () => void;
      check: () => Promise<void>;
      setChannel: (channel: RouboUpdatesState["channel"]) => Promise<void>;
      /** Update to the build of this version, or return to it. */
      chooseTarget: (version: string) => Promise<void>;
      cancelReady: () => Promise<void>;
      /** Install the ready build now. */
      applyNow: () => Promise<void>;
      /** `none` when the feed does not have the notes, `null` when they cannot be read now. */
      getNotes: (version: string) => Promise<RouboUpdateNotes | "none" | null>;
      markNotesShown: (version: string) => Promise<void>;
    };
  };
}
